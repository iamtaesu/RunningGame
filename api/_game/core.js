'use strict';

// 달리기 게임 핵심 로직: 방 · 참가 · 동기화 · 단계 전환 · 결과 확정.
// 저장소(store)와 시계(now), 난수(random)를 인자로 받고 HTTP를 모른다.
// 규칙에 어긋나면 GameError(status, 한국어 문장)를 던진다.
//
// 서버에는 타이머가 없다. 단계 전환은 순위판 캐시를 다시 계산할 때 방에 적힌 시각과
// 지금 시각을 비교해서 한다(게으른 전환). 같은 전환은 SETNX 잠금으로 한 요청만 한다.
// 방을 바꾸는 모든 쓰기는 방 버전 비교(casRoom)로 하고, 겹쳐서 지면 다시 읽어 시도한다.
// 참가는 joinPlayer(50명·이름 예약을 한 번에)로, 결과 확정·리셋의 참가자 고치기는 hsetExisting으로 한다.

const crypto = require('node:crypto');
const S = require('../../game/shared.js');

const C = S.C;
const TTL = C.ROOM_TTL_S;
// 결과 확정·다음 라운드 잠금(game:fin·game:next)의 만료(초). 잠금을 잡은 요청이 방 쓰기에 실패하면
// 그 요청이 잠금을 지우고 끝낸다. 지우지도 못하고 죽은 경우에만 이 시간 뒤 다른 요청이 다시 확정한다
// (같은 시드·같은 결과). 방 만료와 같은 6시간이면 방이 그대로 멈춘다.
const LOCK_TTL_S = 8;
const GAMES = ['tap', 'obstacle'];
const CHEERS = ['clap', 'fire', 'cheer'];
const CHEER_MAX = 10;
const PLAY_PHASES = ['COUNTDOWN', 'PLAYING'];

const KEYS = {
  room: (code) => 'game:room:' + code,
  players: (code) => 'game:players:' + code,
  run: (code, runId) => 'game:run:' + code + ':' + runId,
  cheer: (code) => 'game:cheer:' + code,
  board: (code) => 'game:board:' + code,
  fin: (code, runId) => 'game:fin:' + code + ':' + runId,
  next: (code, runId) => 'game:fin:' + code + ':' + runId + ':next',
  // 방 버전(정수). 방 JSON은 이 값이 기대값일 때만 쓴다(casRoom).
  ver: (code) => 'game:ver:' + code,
  // 이름 예약: 이름 → 토큰. 같은 이름 두 명이 동시에 들어와도 한 명만 그 이름을 갖는다.
  names: (code) => 'game:names:' + code,
  // 참가 재시도: 휴대폰이 만든 nonce → 토큰(NONCE_TTL_S). 같은 nonce의 두 번째 참가는 같은 참가자를 돌려준다.
  nonce: (code, nonce) => 'game:nonce:' + code + ':' + nonce,
};

const NONCE_TTL_S = 600;
const NONCE_RE = /^[A-Za-z0-9]{8,40}$/;
// 방 쓰기(casRoom)가 다른 요청과 겹쳐 실패하면 다시 읽어 시도하는 최대 횟수.
const CAS_TRIES = 3;
// 참가 이름이 겹치면 다음 번호 이름으로 시도하는 최대 횟수.
const NAME_TRIES = 5;

// reason: 404 중 저장된 세션·진행자 정보를 지워도 되는 경우의 표지('room-gone' | 'not-member').
class GameError extends Error {
  constructor(status, message, reason) {
    super(message);
    this.name = 'GameError';
    this.status = status;
    if (reason) this.reason = reason;
  }
}

function fail(status, message, reason) {
  throw new GameError(status, message, reason);
}

function roomGone() {
  fail(404, '방을 찾을 수 없습니다', 'room-gone');
}

function notMember() {
  fail(404, '이 방의 참가자가 아닙니다. 다시 참가해 주세요', 'not-member');
}

// 판 시드: (방 코드, 방 createdAt, runId)의 해시. 같은 입력이면 같은 시드(1 이상)라,
// 잠금이 만료된 뒤 다시 열거나 두 요청이 동시에 열어도 코스가 같다.
function seedFor(code, createdAt, runId) {
  const h = crypto.createHash('sha256').update(String(code) + ':' + String(createdAt || 0) + ':' + String(runId)).digest();
  return 1 + (h.readUInt32BE(0) % 2147483646);
}

function parseJson(raw, fallback) {
  if (raw == null) return fallback;
  try {
    const value = JSON.parse(raw);
    return value == null ? fallback : value;
  } catch (error) {
    return fallback;
  }
}

function finite(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function round2(v) {
  return Math.round((Number(v) || 0) * 100) / 100;
}

// 캐시 신선 기준(ms): 경기 중 전광판 동기화 주기(C.POLL.screen.play), 라운드 결과 1500,
// 로비·시상 10000. 로비·시상에는 시각에 따른 전환이 없고, 참가·진행자 동작·내보내기는 캐시를 지운다.
const RESULT_FRESH_MS = 1500;
const IDLE_FRESH_MS = 10000;
function freshMs(phase) {
  if (PLAY_PHASES.includes(phase)) return C.POLL.screen.play;
  if (phase === 'ROUND_RESULT') return RESULT_FRESH_MS;
  return IDLE_FRESH_MS;
}

// 그 판의 COUNTDOWN이 시작된 시각. 이 시각까지 들어온 사람만 그 판에 뛴다.
function runFrom(room) {
  return finite(room.startAt) ? room.startAt - C.COUNTDOWN_MS : -Infinity;
}

// 본 게임은 생존 여부와 관전(watch)으로만 정한다. 도중에 들어온 사람은 이미 watch다.
// (입장 시각으로 거르면, 같은 ms에 여럿이 들어와 joinedAt이 1ms씩 밀린 사람이 생존자인데도
//  판에서 빠져 탈락 계산과 생존자 수가 어긋난다.) 연습은 COUNTDOWN 시작까지 들어온 사람만 뛴다.
function isRunner(room, p) {
  if (room.mode === 'main') return p.alive !== false && !p.watch;
  return p.joinedAt <= runFrom(room);
}

// 판 시작부터 at까지 낼 수 있는 최대 거리.
function limitAt(room, at) {
  return S.maxDistance(Math.min(at, room.endAt) - room.startAt);
}

// 다음에 일어날 전환의 종류. 순수 함수.
//   'play'     COUNTDOWN → PLAYING
//   'finalize' PLAYING → 결과 확정(ROUND_RESULT 또는 FINISHED)
//   'next'     ROUND_RESULT → LOBBY(연습) 또는 다음 라운드 COUNTDOWN(본 게임)
function pendingTransition(room, now) {
  if (!room) return null;
  if (room.phase === 'COUNTDOWN' && now >= room.startAt) return 'play';
  if (room.phase === 'PLAYING' && now >= room.endAt + C.GRACE_MS) return 'finalize';
  if (room.phase === 'ROUND_RESULT' && now >= room.resultUntil) return 'next';
  return null;
}

// 캐시가 다음 전환 시각을 넘었으면 나이와 상관없이 낡은 것으로 본다.
function boardStale(board, now) {
  if (!board) return true;
  if (now - board.at >= freshMs(board.phase)) return true;
  return pendingTransition(board, now) != null;
}

function createCore(options) {
  const opts = options || {};
  const store = opts.store;
  if (!store) throw new Error('저장소가 필요합니다');
  const now = opts.now || Date.now;
  const random = opts.random || (() => crypto.randomBytes(4).readUInt32BE(0) / 4294967296);

  function hex(len) {
    let out = '';
    for (let i = 0; i < len; i += 1) out += Math.floor(random() * 16).toString(16);
    return out;
  }

  function shortId() {
    const abc = 'abcdefghijkmnpqrstuvwxyz23456789';
    let out = '';
    for (let i = 0; i < 8; i += 1) out += abc[Math.floor(random() * abc.length)];
    return out;
  }

  function newSeed() {
    return 1 + Math.floor(random() * 2147483646);
  }

  function checkCode(code) {
    const text = String(code == null ? '' : code).trim();
    if (!/^\d{4}$/.test(text)) roomGone();
    return text;
  }

  function storedPlayer(p) {
    const stored = Object.assign({}, p);
    delete stored.token;
    return JSON.stringify(stored);
  }

  // 방 쓰기. 방 버전이 ver일 때만 방을 쓰고(casRoom), 성공한 요청만 딸린 쓰기를 한다:
  //   plan.extra    파이프라인 명령(방과 딸린 키의 만료 연장을 함께 보낸다)
  //   plan.players  고칠 참가자들(hsetExisting: 내보낸 사람은 되살리지 않는다)
  //   plan.dropBoard 마지막에 순위판 캐시를 지운다
  // 다른 요청이 먼저 방을 바꿨으면 false(호출한 쪽이 다시 읽어 시도한다).
  async function commitRoom(code, room, ver, plan) {
    const p = plan || {};
    const ok = await store.casRoom(KEYS.room(code), KEYS.ver(code), ver, JSON.stringify(room), TTL);
    if (!ok) return false;
    const fix = p.players || [];
    const cmds = [
      ...(p.extra || []),
      ['EXPIRE', KEYS.players(code), TTL],
      ['EXPIRE', KEYS.cheer(code), TTL],
      ['EXPIRE', KEYS.names(code), TTL],
    ];
    if (p.dropBoard && !fix.length) cmds.push(['DEL', KEYS.board(code)]);
    await Promise.all([
      store.pipeline(cmds),
      ...fix.map((pl) => store.hsetExisting(KEYS.players(code), pl.token, storedPlayer(pl))),
    ]);
    if (p.dropBoard && fix.length) await store.del(KEYS.board(code));
    return true;
  }

  // 새 판을 연다: runId+1, 시드(seedFor), COUNTDOWN. run 해시는 자리표시 필드로 만들어 만료를 건다.
  // startAt을 주면 그 시각에 출발한다(리셋 직후 시작). 없으면 t + COUNTDOWN_MS.
  function openRun(code, room, t, patch, startAtOverride) {
    const runId = (room.runId || 0) + 1;
    const startAt = finite(startAtOverride) ? startAtOverride : t + C.COUNTDOWN_MS;
    const next = Object.assign({}, room, patch, {
      phase: 'COUNTDOWN',
      runId,
      seed: seedFor(code, room.createdAt, runId),
      startAt,
      endAt: startAt + C.ROUND_MS,
      resultUntil: null,
      result: null,
      version: (room.version || 0) + 1,
    });
    const extra = [
      ['HSET', KEYS.run(code, runId), '_', '1'],
      ['EXPIRE', KEYS.run(code, runId), TTL],
    ];
    return { room: next, extra };
  }

  function parsePlayers(raw) {
    const list = [];
    for (const token of Object.keys(raw || {})) {
      const p = parseJson(raw[token], null);
      if (p && p.id) list.push(Object.assign({ token }, p));
    }
    list.sort((a, b) => a.joinedAt - b.joinedAt || (a.id < b.id ? -1 : 1));
    return list;
  }

  // 전광판 레인 순서. game/render.js의 laneOrder와 같은 비교(lane → joinedAt → id 문자열)다.
  // 서버가 그림 모듈을 불러오지 않도록 비교만 옮겨 두었다.
  function laneOrderOf(rows) {
    const n = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : Infinity);
    return (rows || []).slice().sort((a, b) => {
      const la = n(a.lane);
      const lb = n(b.lane);
      if (la !== lb) return la - lb;
      const ja = n(a.joinedAt);
      const jb = n(b.joinedAt);
      if (ja !== jb) return ja - jb;
      return String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0;
    });
  }

  function parseRun(raw) {
    const out = {};
    for (const token of Object.keys(raw || {})) {
      if (token === '_') continue;
      const v = parseJson(raw[token], null);
      if (v && finite(v.d)) out[token] = v;
    }
    return out;
  }

  function parseCheer(raw) {
    const out = {};
    for (const kind of CHEERS) out[kind] = Number((raw || {})[kind]) || 0;
    return out;
  }

  // 그 판의 순위. 거리는 확정·순위 계산 때 한 번 더 상한으로 자른다.
  function rankRun(room, players, run, at) {
    const limit = limitAt(room, at);
    const rows = players.filter((p) => isRunner(room, p)).map((p) => {
      const r = run[p.token];
      return {
        id: p.id,
        name: p.name,
        d: r ? round2(Math.min(Math.max(0, r.d), limit)) : 0,
        reachedAt: r && finite(r.reachedAt) ? r.reachedAt : null,
        joinedAt: p.joinedAt,
        token: p.token,
        seq: r && finite(r.seq) ? r.seq : null,
        alive: p.alive !== false,
        watch: !!p.watch,
      };
    });
    return S.rankRows(rows);
  }

  // 결과 확정. 잠금에 성공한 요청만 부른다. {room, fix, players}를 돌려준다(fix: 탈락으로 고칠 참가자).
  function finalize(code, room, players, run, t) {
    const ranked = rankRun(room, players, run, room.endAt);
    const cutting = room.mode === 'main' && room.round !== 'final';
    const cut = cutting ? S.cutCount(ranked.length) : 0;
    const outIds = new Set(ranked.slice(ranked.length - cut).map((r) => r.id));
    const fix = [];
    const nextPlayers = players.map((p) => {
      if (!outIds.has(p.id)) return p;
      const changed = Object.assign({}, p, { alive: false, outRound: room.round });
      fix.push(changed);
      return changed;
    });
    const rows = ranked.map((r) => ({ id: r.id, name: r.name, d: r.d, rank: r.rank, out: outIds.has(r.id) }));
    const result = {
      round: room.mode === 'main' ? room.round : null,
      label: S.roundLabel(room.mode, room.round),
      rows,
      top5: rows.slice(0, 5),
    };
    const patch = { result, version: (room.version || 0) + 1 };
    if (room.mode === 'main' && room.round === 'final') {
      patch.phase = 'FINISHED';
      patch.resultUntil = null;
    } else {
      patch.phase = 'ROUND_RESULT';
      patch.resultUntil = t + (room.mode === 'practice' ? C.PRACTICE_RESULT_MS : C.RESULT_MS);
    }
    patch.heldMs = 0; // 이 결과 화면에서 '+10초'(hold)로 늘린 합계(C.HOLD_MAX_MS까지)
    return { room: Object.assign({}, room, patch), extra: [], fix, players: nextPlayers };
  }

  // 확정된 결과의 탈락자 중 참가자 해시에 아직 생존으로 남은 사람(확정 뒤 참가자 쓰기가 실패한 경우).
  // 다음 라운드를 열 때 함께 고쳐, 탈락자가 살아난 채 다음 라운드가 시작되지 않게 한다.
  function unappliedOuts(room, players) {
    if (room.mode !== 'main' || !room.result || !Array.isArray(room.result.rows)) return [];
    const outIds = new Set(room.result.rows.filter((r) => r.out).map((r) => r.id));
    return players
      .filter((p) => outIds.has(p.id) && p.alive !== false)
      .map((p) => Object.assign({}, p, { alive: false, outRound: room.result.round }));
  }

  // ROUND_RESULT 다음: 연습은 LOBBY, 본 게임은 다음 라운드 COUNTDOWN.
  function nextStage(code, room, players, t) {
    const fix = unappliedOuts(room, players);
    if (fix.length) {
      const byToken = new Map(fix.map((p) => [p.token, p]));
      players = players.map((p) => byToken.get(p.token) || p);
    }
    if (room.mode !== 'main') {
      const next = Object.assign({}, room, {
        phase: 'LOBBY',
        mode: null,
        round: null,
        startAt: null,
        endAt: null,
        resultUntil: null,
        result: null,
        version: (room.version || 0) + 1,
      });
      return { room: next, extra: [], fix, players };
    }
    const alive = players.filter((p) => p.alive !== false && !p.watch).length;
    const round = S.nextRound(room.round, alive);
    return Object.assign(openRun(code, room, t, { round }), { fix, players });
  }

  // 순위판 캐시 만들기(토큰은 _priv에만 넣고 응답에서 지운다).
  // ver: 계산 때 읽은 방 버전 키 값(_priv.ver). 캐시를 쓸 때 지금 방 버전과 비교한다(saveBoard).
  function buildBoard(code, room, players, run, cheer, t, ver) {
    const inRun = PLAY_PHASES.includes(room.phase);
    let rows;
    const tok = {};
    if (inRun) {
      const ranked = rankRun(room, players, run, t);
      rows = ranked.map((r) => {
        tok[r.token] = { id: r.id, run: true, d: r.d, seq: r.seq };
        return { id: r.id, name: r.name, d: r.d, reachedAt: r.reachedAt, rank: r.rank, alive: r.alive, watch: r.watch };
      });
    } else if ((room.phase === 'ROUND_RESULT' || room.phase === 'FINISHED') && room.result) {
      const byId = new Map(players.map((p) => [p.id, p]));
      rows = room.result.rows.filter((r) => byId.has(r.id)).map((r) => {
        const p = byId.get(r.id);
        return { id: r.id, name: p.name, d: r.d, reachedAt: null, rank: r.rank, alive: p.alive !== false, watch: !!p.watch };
      });
    } else {
      rows = players.map((p) => ({
        id: p.id, name: p.name, d: 0, reachedAt: null, rank: null, alive: p.alive !== false, watch: !!p.watch,
      }));
    }
    for (const p of players) if (!tok[p.token]) tok[p.token] = { id: p.id, run: false, d: 0, seq: null };
    const main = room.mode === 'main';
    const aliveCount = main ? players.filter((p) => p.alive !== false && !p.watch).length : players.length;
    const cutting = main && room.round !== 'final' && inRun;
    return {
      at: t,
      code,
      game: room.game,
      mode: room.mode,
      phase: room.phase,
      round: room.round,
      roundLabel: room.mode ? S.roundLabel(room.mode, room.round) : '',
      runId: room.runId,
      seed: room.seed,
      startAt: room.startAt,
      endAt: room.endAt,
      resultUntil: room.resultUntil,
      heldMs: room.phase === 'ROUND_RESULT' ? Number(room.heldMs) || 0 : 0, // '+10초'로 늘린 합계(전광판 버튼 회색 판단)
      version: room.version,
      total: players.length,
      alive: aliveCount,
      safeRank: cutting ? S.safeRank(rows.length) : null,
      rows,
      players: players.map((p) => ({
        id: p.id, name: p.name, alive: p.alive !== false, watch: !!p.watch, outRound: p.outRound == null ? null : p.outRound,
      })),
      result: room.result || null,
      cheer,
      _priv: { host: room.hostToken, tok, ver: Number(ver) || 0 },
    };
  }

  // 방·참가자·판·응원을 파이프라인 한 번으로 읽는다. guessRunId는 이전 캐시의 runId.
  // ver: 방 버전 키 값(없으면 0). 방을 쓸 때 casRoom의 기대값이다.
  async function readAll(code, guessRunId) {
    const cmds = [
      ['GET', KEYS.room(code)],
      ['HGETALL', KEYS.players(code)],
      ['HGETALL', KEYS.cheer(code)],
      ['GET', KEYS.ver(code)],
    ];
    if (guessRunId > 0) cmds.push(['HGETALL', KEYS.run(code, guessRunId)]);
    const res = await store.pipeline(cmds);
    const room = parseJson(res[0], null);
    if (!room) return null;
    let runRaw = guessRunId > 0 ? res[4] : {};
    if (room.runId > 0 && room.runId !== guessRunId) runRaw = await store.hgetall(KEYS.run(code, room.runId));
    return {
      room,
      players: parsePlayers(res[1]),
      cheer: parseCheer(res[2]),
      run: parseRun(runRaw),
      ver: Number(res[3]) || 0,
    };
  }

  // 순위판을 다시 계산한다. 필요한 전환을 하고 캐시를 쓴다.
  // 다른 요청이 전환을 잡고 있으면 이전 캐시(없으면 지금 방 그대로의 판)를 돌려준다.
  // 방 쓰기가 다른 요청과 겹쳐 실패하면 다시 읽어 최대 CAS_TRIES번 시도한다(잡은 잠금은 그대로 쓴다).
  // 돌려주는 ver는 지금 방의 버전 키 값이다(진행자 동작이 이어서 방을 쓸 때의 기대값).
  // 잡은 잠금이 있는데 방 쓰기에 실패하면(예외·CAS_TRIES번 겹침) 잠금을 지우고 끝낸다.
  // 그래서 다음 요청이 LOCK_TTL_S를 기다리지 않고 바로 다시 확정한다. 지우기도 실패하면 만료를 기다린다.
  async function recompute(code, prev) {
    const held = new Set();
    const release = async () => {
      if (!held.size) return;
      const keys = [...held];
      held.clear();
      try {
        await store.pipeline(keys.map((k) => ['DEL', k]));
      } catch (error) {
        // 잠금 만료(LOCK_TTL_S)가 대신한다.
      }
    };
    try {
      return await recomputeHeld(code, prev, held, release);
    } catch (error) {
      await release();
      throw error;
    }
  }

  // 순위판 캐시 쓰기. 순위판에는 계산 때의 방 버전(ver)이 _priv.ver로 들어 있다.
  // 쓰는 파이프라인에서 방 버전을 함께 읽어, 그사이 방이 바뀌었으면(예: 로비 재계산 중 진행자의 '시작')
  // 방금 쓴 낡은 순위판을 지운다. 방을 바꾼 쪽은 방 쓰기 뒤 순위판을 지우므로(dropBoard),
  // 어느 순서로 겹쳐도 낡은 순위판이 캐시에 남지 않는다.
  async function saveBoard(code, board) {
    const res = await store.pipeline([
      ['SET', KEYS.board(code), JSON.stringify(board), 'EX', TTL],
      ['GET', KEYS.ver(code)],
    ]);
    if ((Number(res[1]) || 0) !== board._priv.ver) await store.del(KEYS.board(code));
  }

  async function recomputeHeld(code, prev, held, release) {
    const t = now();
    let data = await readAll(code, prev ? prev.runId : 0);
    if (!data) return null;
    const busy = (d) => {
      if (prev) return { board: prev, room: null };
      return { board: buildBoard(code, d.room, d.players, d.run, d.cheer, t, d.ver), room: null, uncached: true };
    };
    for (let attempt = 1; ; attempt += 1) {
      let { room, players, run, ver } = data;
      let conflict = false;
      for (let guard = 0; guard < 6; guard += 1) {
        const kind = pendingTransition(room, t);
        if (!kind) break;
        let step;
        if (kind === 'play') {
          step = { room: Object.assign({}, room, { phase: 'PLAYING', version: (room.version || 0) + 1 }), extra: [] };
        } else {
          const lockKey = kind === 'finalize' ? KEYS.fin(code, room.runId) : KEYS.next(code, room.runId);
          if (!held.has(lockKey)) {
            if (!(await store.setnx(lockKey, String(t), { ex: LOCK_TTL_S }))) return busy(data);
            held.add(lockKey);
          }
          step = kind === 'finalize' ? finalize(code, room, players, run, t) : nextStage(code, room, players, t);
        }
        if (!(await commitRoom(code, step.room, ver, { extra: step.extra, players: step.fix }))) {
          conflict = true;
          break;
        }
        ver += 1;
        room = step.room;
        if (step.players) players = step.players;
        if (kind === 'next') run = {};
      }
      if (!conflict) {
        const board = buildBoard(code, room, players, run, data.cheer, t, ver);
        await saveBoard(code, board);
        return { board, room, players, ver };
      }
      if (attempt >= CAS_TRIES) {
        await release();
        return busy(data);
      }
      data = await readAll(code, room.runId);
      if (!data) return null;
    }
  }

  // 캐시 우선. force면 무조건 다시 계산한다.
  async function board(code, force) {
    const prev = parseJson(await store.get(KEYS.board(code)), null);
    if (!force && prev && !boardStale(prev, now())) return prev;
    const out = await recompute(code, prev);
    if (!out) roomGone();
    return out.board;
  }

  function publicBoard(b) {
    const out = Object.assign({}, b);
    delete out._priv;
    return out;
  }

  // ── 공개 함수 ──────────────────────────────────────────────

  async function createRoom() {
    for (let i = 0; i < 10; i += 1) {
      const code = String(1000 + Math.floor(random() * 9000));
      const t = now();
      const room = {
        code,
        hostToken: hex(32),
        game: 'tap',
        mode: null,
        phase: 'LOBBY',
        round: null,
        runId: 0,
        seed: newSeed(),
        startAt: null,
        endAt: null,
        resultUntil: null,
        result: null,
        version: 1,
        createdAt: t,
      };
      // 버전 키가 없을 때(0)만 쓴다. 이미 쓰는 코드면 다른 코드를 뽑는다.
      if (await store.casRoom(KEYS.room(code), KEYS.ver(code), 0, JSON.stringify(room), TTL)) {
        return { code, hostToken: room.hostToken, now: t };
      }
    }
    return fail(503, '방을 만들 수 없습니다. 잠시 뒤 다시 시도해 주세요');
  }

  async function screenView(code, hostToken) {
    const c = checkCode(code);
    const b = await board(c, false);
    const isHost = !!hostToken && String(hostToken) === b._priv.host;
    return Object.assign(publicBoard(b), { isHost, now: now() });
  }

  function joined(token, p, t) {
    return { token, id: p.id, name: p.name, watch: !!p.watch, now: t };
  }

  // 참가. 50명 확인과 이름 예약은 joinPlayer 한 번으로 원자적으로 한다.
  // nonce(8~40자 영숫자)가 있으면 game:nonce:<code>:<nonce> → 토큰을 10분 둔다. 같은 nonce로 다시 오면
  // 그 토큰으로 참가를 이어서 하고, 이미 참가했으면 같은 {token, id, name}을 돌려준다(유령 참가자 방지).
  async function join(code, name, nonce) {
    const c = checkCode(code);
    S.cleanName(name, []); // 빈 이름·긴 이름은 저장소를 읽기 전에 거절한다(400)
    const n = typeof nonce === 'string' && NONCE_RE.test(nonce) ? nonce : null;
    let token = hex(32);
    const cmds = [
      ['GET', KEYS.room(c)],
      ['HGETALL', KEYS.players(c)],
    ];
    if (n) cmds.push(['SET', KEYS.nonce(c, n), token, 'NX', 'EX', NONCE_TTL_S], ['GET', KEYS.nonce(c, n)]);
    const res = await store.pipeline(cmds);
    const room = parseJson(res[0], null);
    if (!room) roomGone();
    const players = parsePlayers(res[1]);
    const t = now();
    // 같은 nonce의 다시 보낸 참가: 앞 요청의 토큰을 이어 쓴다.
    const retry = !!n && !res[2] && typeof res[3] === 'string' && res[3] !== token;
    if (retry) {
      token = res[3];
      const mine = players.find((p) => p.token === token);
      if (mine) return joined(token, mine, t);
    }
    // 앞 요청이 이미 이 토큰으로 참가했는지(겹쳐 온 재시도). 있으면 그 참가자를 돌려준다.
    const already = async () => {
      if (!retry) return null;
      const p = parseJson(await store.hget(KEYS.players(c), token), null);
      return p && p.id ? joined(token, p, now()) : null;
    };
    const full = () => fail(409, '방이 가득 찼습니다(' + C.MAX_PLAYERS + '명)');
    if (players.length >= C.MAX_PLAYERS) {
      const prior = await already();
      if (prior) return prior;
      full();
    }
    const watch = room.mode === 'main' && room.phase !== 'FINISHED';
    // 입장 순서가 겹치지 않게 joinedAt은 앞 사람보다 1ms 이상 뒤로 둔다(같은 ms에 들어와도 순서 유지).
    const last = players.reduce((m, p) => Math.max(m, Number(p.joinedAt) || 0), 0);
    const joinedAt = Math.max(t, last + 1);
    const id = shortId();
    const taken = players.map((p) => p.name);
    for (let i = 0; i < NAME_TRIES; i += 1) {
      const clean = S.cleanName(name, taken);
      const player = { id, name: clean, joinedAt, alive: true, outRound: null, watch };
      const r = await store.joinPlayer({
        playersKey: KEYS.players(c),
        namesKey: KEYS.names(c),
        token,
        name: clean,
        json: JSON.stringify(player),
        max: C.MAX_PLAYERS,
        ttlS: TTL,
      });
      if (r === 'ok') {
        await store.pipeline([
          ['EXPIRE', KEYS.room(c), TTL],
          ['EXPIRE', KEYS.ver(c), TTL],
          ['DEL', KEYS.board(c)],
        ]);
        return { token, id, name: clean, watch, now: t };
      }
      const prior = await already();
      if (prior) return prior;
      if (r === 'full') full();
      taken.push(clean);
    }
    return fail(409, '같은 닉네임이 많습니다. 다른 닉네임으로 참가해 주세요');
  }

  function lobbyOf(room) {
    return Object.assign({}, room, {
      phase: 'LOBBY',
      mode: null,
      round: null,
      startAt: null,
      endAt: null,
      resultUntil: null,
      result: null,
      version: (room.version || 0) + 1,
    });
  }

  // 리셋: 순위판 재계산(잠금 대기)을 거치지 않고 방을 직접 읽어 LOBBY로 쓴다.
  // 지금 판의 결과 확정·다음 라운드 잠금도 지운다(멈춘 방의 탈출구).
  // 방 쓰기가 겹치면 다시 읽어 최대 CAS_TRIES번, 그래도 안 되면 409.
  async function resetRoom(c, hostToken) {
    for (let attempt = 0; attempt < CAS_TRIES; attempt += 1) {
      const res = await store.pipeline([
        ['GET', KEYS.room(c)],
        ['HGETALL', KEYS.players(c)],
        ['GET', KEYS.ver(c)],
      ]);
      const room = parseJson(res[0], null);
      if (!room) roomGone();
      if (!hostToken || String(hostToken) !== room.hostToken) fail(403, '진행자만 할 수 있습니다');
      const players = parsePlayers(res[1]);
      const extra = [];
      if (room.runId > 0) extra.push(['DEL', KEYS.fin(c, room.runId)], ['DEL', KEYS.next(c, room.runId)]);
      const plan = { extra, players: revived(players), dropBoard: true };
      // resetAt: 리셋 직후 시작하면 출발을 늦춘다(startAfterReset).
      const next = Object.assign(lobbyOf(room), { resetAt: now() });
      if (await commitRoom(c, next, Number(res[2]) || 0, plan)) {
        const b = await board(c, true);
        return Object.assign(publicBoard(b), { isHost: true, now: now() });
      }
    }
    return fail(409, '다시 시도해 주세요');
  }

  // 연습·본 게임의 출발 시각. 리셋(시상의 '다시 하기' 포함) 뒤 C.POLL.player.done(10초) 안에 시작하면
  // 시상 화면에서 10초마다 확인하던 휴대폰도 카운트다운을 처음부터 보도록
  // resetAt + POLL.player.done + COUNTDOWN_MS에 출발한다('준비'가 그만큼 길어진다). 그 밖에는 null(지금 + COUNTDOWN_MS).
  function startAfterReset(room, t) {
    if (!finite(room.resetAt) || t - room.resetAt >= C.POLL.player.done) return null;
    return room.resetAt + C.POLL.player.done + C.COUNTDOWN_MS;
  }

  // 진행자 동작 하나를 계산한다. {room, extra, players}(방에 쓸 것) 또는 규칙 위반이면 GameError.
  function planAction(c, room, players, input, t) {
    const action = input.action;
    const notNow = () => fail(409, '지금은 할 수 없습니다');
    if (action === 'game') {
      if (room.phase !== 'LOBBY') notNow();
      if (!GAMES.includes(input.game)) fail(400, '게임 종류가 올바르지 않습니다');
      return { room: Object.assign({}, room, { game: input.game, version: room.version + 1 }) };
    }
    if (action === 'practice') {
      if (room.phase !== 'LOBBY') notNow();
      if (players.length < 1) fail(409, '참가자가 1명 이상이어야 합니다');
      return openRun(c, room, t, { mode: 'practice', round: null }, startAfterReset(room, t));
    }
    if (action === 'start') {
      if (room.phase !== 'LOBBY' && room.phase !== 'FINISHED') notNow();
      if (players.length < 2) fail(409, '참가자가 2명 이상이어야 합니다');
      const opened = openRun(c, room, t, { mode: 'main', round: S.nextRound(0, players.length) }, startAfterReset(room, t));
      return Object.assign(opened, { players: revived(players) });
    }
    if (action === 'end') {
      // 카운트다운 중에 끝내면 전원 0m 동점이라 입장 순서로 탈락이 갈린다. 그래서 거절한다.
      if (room.phase === 'COUNTDOWN') fail(409, '카운트다운 중에는 끝낼 수 없습니다');
      if (room.phase !== 'PLAYING') notNow();
      // 지금 + END_NOTICE_MS에 끝낸다. 휴대폰이 다음 동기화로 끝 시각을 미리 받아 같은 시각에 멈추고,
      // 그 뒤 온 거리는 새 endAt까지의 최대 거리로 잘린다. 이미 그보다 일찍 끝나는 판은 늘리지 않는다.
      const endAt = Math.min(room.endAt, t + C.END_NOTICE_MS);
      return { room: Object.assign({}, room, { endAt, version: room.version + 1 }) };
    }
    if (action === 'hold') {
      // 라운드 결과 화면 '+10초': resultUntil을 C.HOLD_MS 늘린다. 한 결과 화면에서 합쳐 C.HOLD_MAX_MS까지.
      // 다 쓴 뒤의 누름은 오류 없이 그대로 둔다(휴대폰은 단계가 같아 결과 화면을 그대로 유지한다).
      if (room.phase !== 'ROUND_RESULT' || !finite(room.resultUntil)) notNow();
      const used = Math.max(0, Number(room.heldMs) || 0);
      const add = Math.max(0, Math.min(C.HOLD_MS, C.HOLD_MAX_MS - used));
      return {
        room: Object.assign({}, room, {
          resultUntil: room.resultUntil + add,
          heldMs: used + add,
          version: room.version + 1,
        }),
      };
    }
    if (action === 'kick') {
      const target = players.find((p) => p.id === input.id);
      if (!target) fail(404, '참가자를 찾을 수 없습니다');
      return {
        room: Object.assign({}, room, { version: room.version + 1 }),
        extra: [
          ['HDEL', KEYS.players(c), target.token],
          ['HDEL', KEYS.names(c), target.name],
        ],
      };
    }
    return fail(400, '알 수 없는 동작입니다');
  }

  async function hostAction(code, hostToken, body) {
    const c = checkCode(code);
    const input = body || {};
    if (input.action === 'reset') return resetRoom(c, hostToken);
    for (let attempt = 0; attempt < CAS_TRIES; attempt += 1) {
      const prev = parseJson(await store.get(KEYS.board(c)), null);
      const out = await recompute(c, prev);
      if (!out) roomGone();
      if (!out.room) fail(409, '결과를 정리하는 중입니다. 잠시 뒤 다시 시도해 주세요');
      if (!hostToken || String(hostToken) !== out.room.hostToken) fail(403, '진행자만 할 수 있습니다');
      const plan = planAction(c, out.room, out.players, input, now());
      const ok = await commitRoom(c, plan.room, out.ver, {
        extra: plan.extra,
        players: plan.players,
        dropBoard: true,
      });
      if (ok) {
        const b = await board(c, true);
        return Object.assign(publicBoard(b), { isHost: true, now: now() });
      }
    }
    return fail(409, '다시 시도해 주세요');
  }

  // 생존으로 되돌려야 하는 참가자 목록(리셋·본 게임 시작). 이미 생존·참가 상태인 사람은 쓰지 않는다.
  function revived(players) {
    return players
      .filter((p) => p.alive === false || p.outRound != null || p.watch)
      .map((p) => Object.assign({}, p, { alive: true, outRound: null, watch: false }));
  }

  // 참가자 동기화. 직전 캐시 기준으로 단계를 검사하고, 쓸 값만 파이프라인 한 번으로 쓴다.
  async function sync(code, body) {
    const c = checkCode(code);
    const input = body || {};
    const token = String(input.token || '');
    if (!token) notMember();
    let b = await board(c, false);
    if (!b._priv.tok[token]) {
      b = await board(c, true);
      if (!b._priv.tok[token]) notMember();
    }
    const t = now();
    const mine = b._priv.tok[token];
    const me = b.players.find((p) => p.id === mine.id);
    const cmds = [];

    // 거리: 경기 중(직전 캐시 기준) · 지금 판 · 그 판에 뛰는 사람 · 판 끝 + GRACE 전.
    if (
      finite(input.d) &&
      PLAY_PHASES.includes(b.phase) &&
      Number(input.runId) === b.runId &&
      mine.run &&
      t >= b.startAt &&
      t < b.endAt + C.GRACE_MS
    ) {
      const elapsed = Math.min(t, b.endAt) - b.startAt;
      const d = round2(Math.min(Math.max(0, input.d), S.maxDistance(elapsed)));
      const seq = finite(input.seq) ? input.seq : 0;
      const reachedAt = finite(input.reachedAt) ? Math.min(Math.max(0, input.reachedAt), elapsed) : elapsed;
      const older = (finite(mine.seq) && seq <= mine.seq) || d < (mine.d || 0);
      if (!older) {
        cmds.push(['HSET', KEYS.run(c, b.runId), token, JSON.stringify({ d, reachedAt, seq })]);
      }
    }

    // 응원: 탈락자·관전자만. 한 번에 종류마다 최대 10개.
    // HINCRBY는 키가 없으면 만료 없이 만들므로 같은 파이프라인에서 만료를 건다.
    if (input.cheer && typeof input.cheer === 'object' && me && (!me.alive || me.watch)) {
      let cheered = false;
      for (const kind of CHEERS) {
        const n = Math.min(CHEER_MAX, Math.floor(Number(input.cheer[kind]) || 0));
        if (n > 0) {
          cmds.push(['HINCRBY', KEYS.cheer(c), kind, n]);
          cheered = true;
        }
      }
      if (cheered) cmds.push(['EXPIRE', KEYS.cheer(c), TTL]);
    }
    if (cmds.length) await store.pipeline(cmds);

    return syncView(b, mine.id, me, t);
  }

  function syncView(b, id, player, t) {
    const pick = (r) => ({ id: r.id, name: r.name, d: r.d, rank: r.rank });
    const idx = b.rows.findIndex((r) => r.id === id);
    const row = idx >= 0 ? b.rows[idx] : null;
    const ranked = b.rows[0] && b.rows[0].rank != null;
    const cutRow = b.safeRank ? b.rows[b.safeRank - 1] : null;
    // 첫 탈락자(safeRank+1 순위)의 거리. 칩은 같은 순위판 안의 값끼리 비교한다.
    const outRow = cutRow ? b.rows[b.safeRank] : null;
    // 그 판 레인 번호(1부터): 전광판 render.js laneOrder와 같은 순서(lane → joinedAt → id).
    const inRun = PLAY_PHASES.includes(b.phase);
    const lane = inRun && row ? laneOrderOf(b.rows).findIndex((r) => r.id === id) + 1 : null;
    return {
      now: t,
      at: b.at,
      phase: b.phase,
      mode: b.mode,
      game: b.game,
      round: b.round,
      roundLabel: b.roundLabel,
      runId: b.runId,
      seed: b.seed,
      startAt: b.startAt,
      endAt: b.endAt,
      resultUntil: b.resultUntil,
      total: b.total,
      alive: b.alive,
      safeRank: b.safeRank,
      me: {
        id,
        name: player ? player.name : '',
        rank: row ? row.rank : null,
        d: row ? row.d : 0,
        alive: player ? player.alive : true,
        watch: player ? player.watch : false,
        outRound: player ? player.outRound : null,
        lane: lane || null,
      },
      top5: ranked ? b.rows.slice(0, 5).map(pick) : [],
      near: ranked && idx >= 0 ? b.rows.slice(Math.max(0, idx - 2), idx + 3).map(pick) : [],
      cutoff: cutRow ? { rank: b.safeRank, d: cutRow.d, outD: outRow ? outRow.d : null } : null,
      result: b.result,
      cheer: b.cheer,
    };
  }

  return { createRoom, screenView, hostAction, join, sync };
}

module.exports = { createCore, GameError, KEYS, LOCK_TTL_S, pendingTransition, seedFor, freshMs };
