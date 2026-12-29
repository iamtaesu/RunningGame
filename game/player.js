// 달리기 게임 휴대폰 화면(참가자).
// 내 캐릭터는 로컬 물리(GameShared)로 입력 즉시 움직이고, 거리는 POLL 주기마다 /api/game/sync로 보낸다.
// 서버 응답이 단계·순위의 기준이다. 테스트할 수 있게 순수 함수(model)·입력 문(createInputGate)·
// 동기화기(createSyncer)·저장 복구(restoreSession)를 나누고, 브라우저에서만 화면을 띄운다.
// 서버에서 받은 글(닉네임 등)은 textContent와 캔버스 fillText로만 넣는다.
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./shared.js'), require('./render.js'), null);
  } else {
    root.GamePlayer = factory(root.GameShared, root.GameRender, root);
  }
})(typeof self !== 'undefined' ? self : this, function (Shared, Render, win) {
  'use strict';

  const C = Shared.C;
  const STORE_KEY = 'game:v1';
  const CHEER_KINDS = ['clap', 'fire', 'cheer'];
  const CHEER_MAX = 10; // 서버가 한 번에 받는 종류별 최대 수
  const CHEER_PENDING_MAX = 20; // 보내기 전에 모아 두는 종류별 최대 수(넘는 누름은 버린다)
  const TIMEOUT_PLAY_MS = 2500; // 경기 중(COUNTDOWN·PLAYING) 요청 시간 제한
  const TIMEOUT_MS = 5000; // 그 밖 요청 시간 제한
  const TIMEOUT_FINAL_MS = 600; // 판 끝 마지막 거리 전송 한 번의 시간 제한(유예 GRACE_MS 안에서 다시 보낼 수 있게 짧게)
  const FINAL_TRIES = 3; // 마지막 거리 전송 최대 시도 횟수
  const WAKE_PHASES = ['COUNTDOWN', 'PLAYING', 'ROUND_RESULT']; // 화면 꺼짐 방지를 잡는 단계
  const TEXT = Object.freeze({
    net: '연결이 불안정합니다',
    portrait: '휴대폰을 세로로 들어 주세요',
    noLeave: '경기 중에는 나갈 수 없습니다',
    cheerHint: '아래 버튼으로 응원을 보내 주세요',
    lobbySub: '진행자가 시작하면 자동으로 시작합니다. 화면을 켜 두세요',
    watching: '이번 게임은 관전 중입니다',
    waitTitle: '다음 판부터 함께 뜁니다',
    waitSub: '이번 판이 끝날 때까지 기다려 주세요',
    nextRound: '곧 다음 라운드가 시작됩니다',
    nextCheer: '다음 라운드부터 응원 모드입니다',
    nextLobby: '곧 대기실로 돌아갑니다',
    nextReset: '진행자가 다시 시작하면 자동으로 넘어갑니다',
    tapHint: '연타!',
    tapWait: '출발하면 연타!',
    feverHint: '🔥 피버 타임! 🔥',
    stepWait: '출발하면 번갈아 누르세요',
    kicked: '진행자가 방에서 내보냈습니다. 다시 참가할 수 있습니다',
    roomGone: '방이 끝났습니다. 새 QR을 찍어 주세요',
    joinSub: '방 코드와 닉네임을 넣고 참가하세요',
    joinBtn: '참가하기',
    joining: '참가하는 중…',
  });
  const SAMPLES = 5; // 시계 차이 추정에 쓰는 최근 표본 수
  const RETRY_MS = 300; // 마지막 거리·참가 재전송 간격
  const JOIN_TRIES = 3; // 참가 요청 최대 시도 횟수(같은 nonce)
  const NONCE_ABC = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const PLAY_PHASES = ['COUNTDOWN', 'PLAYING'];
  const HUD_SCENES = ['countdown', 'playing', 'cheer', 'wait']; // 위쪽 HUD가 있는 화면(끊김 알림을 HUD 안에 띄운다)
  const LIVE_SCENES = ['countdown', 'playing']; // 남색 경기 화면(body.game-live). 그 밖(참가·대기실·응원·관전·결과)은 크림
  const MINUS = '−';
  const GAMES = Object.freeze({
    tap: { name: '무작정 달리기', how: '아래 판을 아무 데나 빠르게 연타하세요. 마지막 5초는 피버 타임(1.3배)!', tips: [] },
    obstacle: {
      name: '장애물 달리기',
      how: '',
      // 로비 조작법 카드에 한 줄씩 보인다.
      tips: ['왼발·오른발 번갈아', '같은 발 두 번은 안 나갑니다', '버튼이 노랗게 켜지면 점프', '진흙탕은 위 버튼 4번'],
    },
  });
  // 물리 피드백 이벤트 → 알림 글. small은 작은 알림, vibrate는 진동 ms.
  const FEEDBACK = Object.freeze({
    tangle: { text: '스텝 꼬임!', kind: 'tangle' },
    fall: { text: '꽈당!', kind: 'fall', vibrate: 200 },
    splash: { text: '첨벙!', kind: 'splash' },
    jumpOk: { text: '퍼펙트!', kind: 'jump' },
    clear: { text: '통과!', kind: 'clear' },
    mudIn: { text: '진흙! 위 버튼 4번!', kind: 'mud', vibrate: 100 },
    tooEarly: { text: '아직!', kind: 'early', small: true },
  });
  const EVENT_AGE_MAX = 1000; // 이벤트 시각이 지금보다 이만큼 넘게 지났으면 이상한 값으로 본다
  const CHEERS = Object.freeze([
    { kind: 'clap', emoji: '👏', label: '박수' },
    { kind: 'fire', emoji: '🎉', label: '폭죽' },
    { kind: 'cheer', emoji: '📣', label: '응원' },
  ]);

  function num(v, fallback) {
    return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  }

  function fmtM(d) {
    return num(d, 0).toFixed(1) + 'm';
  }

  function outText(round) {
    return round === 2 ? '2R 탈락' : '1R 탈락';
  }

  // ── 순수 함수 ────────────────────────────────────────────────

  function sceneOf(sync, t, running) {
    switch (sync.phase) {
      case 'LOBBY': return 'lobby';
      case 'COUNTDOWN':
      case 'PLAYING': {
        if (!running) {
          const me = sync.me || {};
          return me.alive === false || me.watch ? 'cheer' : 'wait';
        }
        return sync.phase === 'COUNTDOWN' && t < num(sync.startAt, Infinity) ? 'countdown' : 'playing';
      }
      case 'ROUND_RESULT': return 'result';
      case 'FINISHED': return 'finished';
      default: return 'loading';
    }
  }

  // 지금 판에 내가 뛰는가: 경기 단계이고 순위판에 내 순위가 있으면 뛴다.
  function isRunning(sync) {
    return !!sync && PLAY_PHASES.includes(sync.phase) && !!sync.me && sync.me.rank != null;
  }

  function actionOf(runner) {
    if (!runner || runner.game !== 'obstacle') return null;
    const mode = Shared.actionMode(runner);
    if (mode === 'mud') {
      const p = Shared.mudProgress(runner);
      return { mode, text: '탈출! ' + p.k + '/' + p.need, k: p.k, need: p.need };
    }
    return { mode, text: mode === 'jump' ? '점프!' : mode === 'ready' ? '예약 ✓' : '점프' };
  }

  // 내 캐릭터 상태 표시(render.js의 status).
  function statusOf(runner) {
    if (!runner) return null;
    const t = runner.t;
    if (runner.mud) return 'mud';
    if (t < runner.fallUntil) return 'fall';
    if (t < runner.splashUntil) return 'splash';
    if (t < runner.jumpUntil) return 'jump';
    if (t < runner.boostUntil) return 'boost';
    return null;
  }

  // 컷오프 칩. 같은 순위판 안의 서버 값끼리만 비교한다(내 로컬 예측 거리는 쓰지 않는다).
  // 본 게임 1R·2R: 생존권이면 "안전 +x m"(x = 내 서버 거리 − 첫 탈락자 거리 cutoff.outD),
  //   탈락권이면 "위험 −y m"(y = 마지막 생존자 거리 cutoff.d − 내 서버 거리).
  // 결승: TOP 5 안이면 "TOP 5", 아니면 "TOP 5까지 x m"(x = 5위 거리 − 내 서버 거리). 연습은 칩이 없다.
  function chipOf(sync) {
    const me = sync.me || {};
    const myRank = me.rank;
    if (sync.mode !== 'main' || myRank == null) return null;
    const myD = num(me.d, 0);
    const m1 = (v) => Math.max(0, v).toFixed(1);
    if (sync.round === 'final') {
      if (myRank <= 5) return { kind: 'top5', text: 'TOP 5', diff: null };
      const fifth = (sync.top5 || []).find((r) => r.rank === 5);
      if (!fifth || typeof fifth.d !== 'number') return null;
      const v = Math.max(0, fifth.d - myD);
      return { kind: 'chase', text: 'TOP 5까지 ' + m1(v) + ' m', diff: -v };
    }
    const cut = sync.cutoff;
    if (!cut || cut.rank == null || typeof cut.d !== 'number') return null;
    if (myRank <= cut.rank) {
      if (typeof cut.outD !== 'number') return { kind: 'safe', text: '안전', diff: null }; // 탈락권에 아무도 없다
      const v = Math.max(0, myD - cut.outD);
      return { kind: 'safe', text: '안전 +' + m1(v) + ' m', diff: v };
    }
    const v = Math.max(0, cut.d - myD);
    return { kind: 'danger', text: '위험 ' + MINUS + m1(v) + ' m', diff: -v };
  }

  // 휴대폰 레인 자리 수: 나를 가운데에 두고 위아래로 최대 2칸(near는 앞 2명·나·뒤 2명).
  // 뛰는 사람이 적으면 줄인다(혼자면 1칸, 2명이면 3칸).
  function slotCount(runners) {
    const k = Math.min(2, Math.max(0, Math.floor(num(runners, 5)) - 1));
    return 1 + 2 * k;
  }

  // 휴대폰의 주변 선수(near) 추적기. 시각은 모두 서버 시계(ms)다.
  // - 레인 자리: 나는 가운데 고정. 다른 사람은 near에 처음 들어온 자리를 빠질 때까지 유지하고, 빠지면 비운다.
  //   새로 들어온 사람은 나보다 앞(순위가 높음)이면 위쪽, 뒤면 아래쪽 빈자리 중 가운데에 가까운 곳에 둔다.
  // - 거리: 순위판 계산 시각 at의 값 두 개로 추정 속력(0~NEAR_V_MAX m/s)을 구하고, at 이후 흐른 시간
  //   (최대 NEAR_AHEAD_MS, 판이 끝난 뒤로는 늘리지 않음)만큼 늘린 값을 목표로 한다. 새 값을 받으면
  //   그때 그리던 위치에서 목표까지 실제 수신 간격 동안 이어 그린다. 그린 위치는 뒤로 가지 않는다.
  const NEAR_V_MAX = 12.5;
  const NEAR_AHEAD_MS = 1500;

  function createNearTrack(myId) {
    const people = new Map(); // id → {name, rank, d0, at0, d1, at1, from, recvAt, span}
    let slots = [];
    let lastRecv = null;
    let endAt = Infinity;
    let meId = myId;

    function target(p, t) {
      const v = p.at0 != null && p.at1 > p.at0 ? Math.max(0, Math.min(NEAR_V_MAX, ((p.d1 - p.d0) / (p.at1 - p.at0)) * 1000)) : 0;
      const ahead = Math.max(0, Math.min(NEAR_AHEAD_MS, Math.min(t, endAt) - p.at1));
      return { d: p.d1 + (v * ahead) / 1000, v };
    }

    function shown(p, t) {
      const goal = target(p, t);
      const k = p.span > 0 ? Math.max(0, Math.min(1, (t - p.recvAt) / p.span)) : 1;
      const d = Math.max(p.from, p.from + (goal.d - p.from) * k);
      return { d, v: t < endAt ? goal.v : 0 };
    }

    // sync 응답 하나를 받는다. t = 받은 순간의 서버 시각.
    function accept(sync, t) {
      if (!sync) return;
      const me = sync.me || {};
      if (me.id != null) meId = me.id;
      endAt = num(sync.endAt, Infinity);
      const at = num(sync.at, num(sync.now, t));
      const near = sync.near || [];
      const n = slotCount(sync.alive);
      if (slots.length !== n) {
        const old = slots.filter((id) => id != null && id !== meId);
        slots = new Array(n).fill(null);
        slots[(n - 1) >> 1] = meId;
        for (const id of old) {
          const free = slots.indexOf(null);
          if (free >= 0) slots[free] = id;
        }
      }
      const mid = (n - 1) >> 1;
      slots[mid] = meId;
      const ids = new Set(near.map((r) => r.id));
      for (let i = 0; i < slots.length; i += 1) {
        if (i !== mid && slots[i] != null && !ids.has(slots[i])) slots[i] = null;
      }
      const span = lastRecv == null ? 0 : Math.max(0, t - lastRecv);
      lastRecv = t;
      const myRank = num(me.rank, Infinity);
      const next = new Map();
      for (const r of near) {
        if (r.id === meId) continue;
        const d = num(r.d, 0);
        const p = people.get(r.id);
        let q;
        if (!p) {
          q = { d0: d, at0: null, d1: d, at1: at, from: d, recvAt: t, span: 0 };
        } else if (at > p.at1) {
          q = { d0: p.d1, at0: p.at1, d1: Math.max(d, p.d1), at1: at, from: shown(p, t).d, recvAt: t, span };
        } else {
          q = p; // 같은(또는 더 이른) 순위판이면 값을 바꾸지 않는다
        }
        q.name = r.name;
        q.rank = r.rank;
        next.set(r.id, q);
        if (!slots.includes(r.id)) {
          const ahead = num(r.rank, Infinity) < myRank;
          const order = [];
          for (let s = 1; s <= mid; s += 1) order.push(ahead ? mid - s : mid + s);
          for (let s = 1; s <= mid; s += 1) order.push(ahead ? mid + s : mid - s);
          const free = order.find((i) => i >= 0 && i < slots.length && slots[i] == null);
          if (free != null) slots[free] = r.id;
        }
      }
      people.clear();
      for (const [id, q] of next) people.set(id, q);
    }

    // 지금(서버 시각 t) 그릴 다른 사람의 거리·속력. 모르는 사람이면 null.
    function position(id, t) {
      const p = people.get(id);
      return p ? shown(p, t) : null;
    }

    // 자리 순서대로 [{slot, id|null}]. id가 null이면 빈 자리.
    function layout() {
      return slots.map((id, slot) => ({ slot, id }));
    }

    function info(id) {
      const p = people.get(id);
      return p ? { name: p.name, rank: p.rank } : null;
    }

    return { accept, position, layout, info };
  }

  function top5Of(list) {
    return (list || [])
      .filter((r) => r.rank != null)
      .slice()
      .sort((a, b) => num(a.rank, 0) - num(b.rank, 0))
      .slice(0, 5)
      .map((r) => ({ id: r.id, rank: r.rank, name: r.name, d: num(r.d, 0) }));
  }

  // TOP 5 목록 한 줄의 클래스. 내 줄은 'me'(금색 바탕 --accent에 진한 글자).
  function top5RowClass(row, myId) {
    return 'p-top5-row' + (row && myId != null && row.id === myId ? ' me' : '');
  }

  // 결과 화면(라운드 결과·최종 결과)의 큰 글자 위에 그릴 내 캐릭터. 겉모습은 경기 때와 같이 id로 정한다
  // (seed: id, 유니폼 색 Render.colorOf(id)). 생존·TOP 5·연습 순위는 달리는 자세, 탈락·결승 6위 밖·관전은 서 있는 자세.
  const RUN_KINDS = ['safe', 'top5', 'practice'];
  function resultFigure(id, kind) {
    if (id == null) return null;
    const run = RUN_KINDS.includes(kind);
    return { id, seed: id, color: Render.colorOf(id), pose: run ? 'run' : 'stand' };
  }

  // 결과 캐릭터를 캔버스(w×h, CSS px)에 그린다. Kid = common/kid.js(KidRunner).
  function drawResultFigure(ctx, Kid, fig, w, h) {
    ctx.clearRect(0, 0, w, h);
    if (!fig || !Kid) return null;
    const run = fig.pose === 'run';
    // 달리는 자세는 한 걸음 중간(d = 보폭의 1/4)으로 멈춰 그린다.
    return Kid.drawRunner(ctx, w / 2, h * 0.96, h * 0.86, {
      seed: fig.seed, color: fig.color, moving: run, fast: run, d: run ? 0.45 : 0, now: 0,
    });
  }

  // 동기화 응답(sync), 로컬 상태(local = {runner, session}), 서버 시각으로 지금 그릴 것을 정한다.
  function model(sync, local, serverNow) {
    const lo = local || {};
    if (!sync || !sync.phase) {
      return { scene: lo.session ? 'loading' : 'join', poll: C.POLL.player.idle, top5: [], chip: null, action: null, cheerMode: false };
    }
    const t = num(serverNow, num(sync.now, 0));
    const me = sync.me || {};
    const running = isRunning(sync);
    const scene = sceneOf(sync, t, running);
    const runner = running && lo.runner ? lo.runner : null;
    const game = sync.game === 'obstacle' ? 'obstacle' : 'tap';
    const myD = runner ? Math.max(runner.d, 0) : num(me.d, 0);
    const m = {
      scene,
      code: sync.code || (lo.session && lo.session.room) || '',
      phase: sync.phase,
      mode: sync.mode || null,
      round: sync.round == null ? null : sync.round,
      runId: sync.runId,
      seed: sync.seed,
      game,
      gameName: GAMES[game].name,
      howTo: GAMES[game].how,
      howTips: GAMES[game].tips.slice(),
      label: sync.roundLabel || '',
      name: me.name || (lo.session && lo.session.name) || '',
      myId: me.id,
      running,
      total: num(sync.total, 0),
      remainingMs: 0,
      remainingSec: 0,
      lastFive: false,
      fever: false,
      count: null,
      inputOpen: false,
      rankText: '',
      distText: '',
      chip: null,
      laneText: '', // COUNTDOWN "전광판 N번 레인", 경기 중 "레인 N"(서버 me.lane)
      action: null,
      padHint: '', // 조작판 안내 글(연타 판 글, 장애물 출발 전 안내)
      roomText: '', // 대기실 "방 1234"
      lobbySub: '',
      cheerMode: scene === 'cheer',
      cheerSub: '',
      cheerHint: scene === 'cheer' ? TEXT.cheerHint : '',
      top5: top5Of(sync.top5),
      resultTitle: '',
      resultText: '',
      resultSub: '',
      resultKind: '',
      nextText: '',
      figure: null, // 결과 화면의 내 캐릭터(resultFigure)
      poll: C.POLL.player.idle,
    };

    if (PLAY_PHASES.includes(sync.phase)) {
      m.poll = C.POLL.player.play;
      const started = t >= num(sync.startAt, Infinity);
      if (!started) {
        const left = num(sync.startAt, t) - t;
        m.count = Shared.countLabel(left);
        m.remainingMs = C.ROUND_MS;
      } else {
        m.count = Shared.startLabel(sync.startAt, t); // 출발 뒤 GO_MS 동안 '출발!'(입력은 열려 있다), 그 뒤 null
        m.remainingMs = Math.max(0, num(sync.endAt, t) - t);
      }
      m.remainingSec = Math.ceil(m.remainingMs / 1000);
      m.lastFive = started && m.remainingMs > 0 && m.remainingMs <= C.SPURT_MS;
      m.fever = m.lastFive && sync.game !== 'obstacle'; // 무작정 달리기의 막판 1.3배를 '피버 타임'으로 알린다
      if (running) {
        m.inputOpen = started && t < num(sync.endAt, -Infinity) && !!runner;
        // 출발 전(카운트다운)에는 순위·거리·칩이 뜻이 없어(모두 0m) 숨기고 "전광판 N번 레인"만 보인다.
        if (scene !== 'countdown') {
          m.rankText = me.rank + '위 / ' + num(sync.alive, m.total) + '명';
          m.distText = Math.floor(myD) + 'm';
          m.chip = chipOf(sync);
        }
        const lane = num(me.lane, 0);
        if (lane >= 1) m.laneText = scene === 'countdown' ? '전광판 ' + lane + '번 레인' : '레인 ' + lane;
        m.action = actionOf(runner);
        if (game === 'obstacle') m.padHint = scene === 'countdown' ? TEXT.stepWait : '';
        else m.padHint = scene === 'countdown' ? TEXT.tapWait : m.fever ? TEXT.feverHint : TEXT.tapHint;
      }
      if (scene === 'cheer') {
        m.cheerSub = me.watch ? TEXT.watching : me.outRound != null ? outText(me.outRound) : '탈락';
      }
    }

    if (scene === 'result') {
      m.poll = C.POLL.player.result;
      const res = sync.result || { rows: [] };
      const mine = (res.rows || []).find((r) => r.id === me.id);
      m.resultTitle = (res.label || sync.roundLabel || '') + ' 결과';
      if (!mine) {
        m.resultKind = 'watch';
        m.resultText = me.alive === false ? '응원 감사합니다' : '관전 중';
      } else if (sync.mode === 'main') {
        m.resultKind = mine.out ? 'out' : 'safe';
        m.resultText = mine.out ? '탈락…' : '생존!';
        m.resultSub = mine.rank + '위 · ' + fmtM(mine.d);
      } else {
        m.resultKind = 'practice';
        m.resultText = mine.rank + '위';
        m.resultSub = fmtM(mine.d);
      }
      m.top5 = top5Of(res.rows);
      m.figure = resultFigure(me.id, m.resultKind);
      if (sync.mode !== 'main') m.nextText = TEXT.nextLobby;
      else m.nextText = m.resultKind === 'out' ? TEXT.nextCheer : TEXT.nextRound;
    }

    if (scene === 'finished') {
      m.poll = C.POLL.player.done; // 시상은 진행자가 리셋할 때까지 그대로라 드물게 확인한다
      const res = sync.result || { rows: [] };
      const mine = (res.rows || []).find((r) => r.id === me.id);
      m.resultTitle = '최종 결과';
      if (mine) {
        m.resultKind = mine.rank <= 5 ? 'top5' : 'final';
        m.resultText = '최종 ' + mine.rank + '위';
        m.resultSub = fmtM(mine.d);
      } else if (me.alive === false) {
        m.resultKind = 'out';
        m.resultText = outText(me.outRound);
      } else {
        m.resultKind = 'watch';
        m.resultText = '관전';
      }
      m.top5 = top5Of(res.rows);
      m.figure = resultFigure(me.id, m.resultKind);
      m.nextText = TEXT.nextReset;
    }

    if (scene === 'lobby') {
      m.roomText = m.code ? '방 ' + m.code : '';
      m.lobbySub = TEXT.lobbySub;
    }
    return m;
  }

  // 방에서 빠졌을 때(표지 있는 404) 참가 폼에 띄울 글. 서버 이유 값(error.reason)으로 나눈다.
  // not-member: 진행자가 내보냄(다시 참가할 수 있다), room-gone·그 밖: 방이 끝남(만료·없음).
  function goneText(reason) {
    return reason === 'not-member' ? TEXT.kicked : TEXT.roomGone;
  }

  // 포인터 이벤트가 일어난 시각(이 기기의 Date.now 기준 ms).
  // e.timeStamp는 performance.now 기준이라 Date.now() - (performance.now() - e.timeStamp)로 바꾼다.
  // 값이 없거나 이상하면(미래, EVENT_AGE_MAX보다 오래됨) 지금 시각. clock = {now, perf}는 테스트용.
  function eventTime(e, clock) {
    const c = clock || {};
    const wallNow = typeof c.now === 'function' ? c.now() : Date.now();
    const perfNow = typeof c.perf === 'function'
      ? c.perf()
      : typeof performance !== 'undefined' && performance && typeof performance.now === 'function' ? performance.now() : NaN;
    const ts = e && e.timeStamp;
    if (typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0 || !Number.isFinite(perfNow)) return wallNow;
    const age = perfNow - ts;
    if (age < 0 || age > EVENT_AGE_MAX) return wallNow;
    return wallNow - age;
  }

  // 받아들여진 입력인지(버튼 눌림·물결을 보일지). events는 물리 input의 결과이고,
  // 입력이 닫혀 물리로 넘기지 않았으면 null이다. 빈 배열(진흙 속 발 버튼, 30ms 떨림 등)은 무시된 입력이다.
  function showsPress(events) {
    return Array.isArray(events) && events.length > 0;
  }

  // 출발 진동을 낼지. 뛰는 사람이 출발 시각 뒤 '출발!'(GO_MS)을 보는 첫 프레임에 판마다 한 번 true.
  // key.startBuzz에 판 표지를 적는다. 출발 뒤 GO_MS가 지나 들어온 화면은 진동하지 않는다.
  function startBuzz(m, key) {
    const run = m.code + ':' + m.runId;
    if (!m.running || m.scene !== 'playing' || m.count !== Shared.GO_LABEL || key.startBuzz === run) return false;
    key.startBuzz = run;
    return true;
  }

  // 포인터 입력 문. down(event, kind)은 받아들였으면 true를 돌려준다.
  // 손가락 수와 상관없이 모든 pointerdown을 받는다(두 엄지가 겹쳐도 버리지 않는다). 30ms 규칙은 물리 모듈이 처리한다.
  function createInputGate(onInput) {
    const gate = {
      enabled: true,
      accepted: 0,
      dropped: 0,
      setEnabled(on) {
        gate.enabled = !!on;
      },
      down(event, kind) {
        const e = event || {};
        if (typeof e.preventDefault === 'function' && e.cancelable !== false) e.preventDefault();
        const k = kind || 'tap';
        if (!gate.enabled) {
          gate.dropped += 1;
          return false;
        }
        gate.accepted += 1;
        if (typeof onInput === 'function') onInput(k, e);
        return true;
      },
    };
    return gate;
  }

  function wait(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  // 참가 nonce: 영숫자 20자. random()은 [0, 1) 난수(기본: crypto.getRandomValues, 없으면 Math.random).
  function makeNonce(random) {
    let rnd = random;
    if (typeof rnd !== 'function') {
      const cr = typeof crypto !== 'undefined' && crypto && typeof crypto.getRandomValues === 'function' ? crypto : null;
      rnd = cr ? () => cr.getRandomValues(new Uint32Array(1))[0] / 4294967296 : Math.random;
    }
    let out = '';
    for (let i = 0; i < 20; i += 1) out += NONCE_ABC[Math.floor(rnd() * NONCE_ABC.length) % NONCE_ABC.length];
    return out;
  }

  // 요청 한 번의 시간 제한(ms): 경기 중(COUNTDOWN·PLAYING) 2.5초, 그 밖 5초.
  function timeoutFor(phase) {
    return PLAY_PHASES.includes(phase) ? TIMEOUT_PLAY_MS : TIMEOUT_MS;
  }

  // 일반 동기화와 판 끝 마지막 거리 보내기(sendFinal)의 순서. 마지막 거리를 보내는 동안에는
  // 일반 동기화를 보류한다(옛 거리를 실은 요청이 끼어들지 않게, 요청이 겹치지 않게).
  // regular(fn): 보낼 수 있으면 fn을 실행해 {held: false, value}, 보류면 fn을 부르지 않고 {held: true}.
  // final(fn): 일반 동기화가 진행 중이어도 바로 보낸다. 끝날 때까지 canPoll()은 false다.
  function createSyncLane() {
    let finals = 0;
    let busy = false;
    const lane = {
      canPoll: () => finals === 0 && !busy,
      finalBusy: () => finals > 0,
      async regular(fn) {
        if (!lane.canPoll()) return { held: true };
        busy = true;
        try {
          return { held: false, value: await fn() };
        } finally {
          busy = false;
        }
      },
      async final(fn) {
        finals += 1;
        try {
          return await fn();
        } finally {
          finals -= 1;
        }
      },
    };
    return lane;
  }

  // 화면 꺼짐 방지를 잡을 단계인지. 로비·시상에서는 놓는다(로비에서 화면을 켜 두게 하면 요청이 많아진다).
  function wantsWakeLock(phase) {
    return WAKE_PHASES.includes(phase);
  }

  // Wake Lock 관리. o = {navigator, hidden: () => boolean}. update(want)로 잡거나 놓고,
  // 탭이 다시 보이면 update(want)를 다시 불러 다시 요청한다(숨으면 브라우저가 놓는다). 지원하지 않거나 거절되면 넘어간다.
  function createWakeLock(o) {
    const opts = o || {};
    let sentinel = null;
    let want = false;
    let asking = false;
    const isHidden = () => (typeof opts.hidden === 'function' ? !!opts.hidden() : false);

    function release() {
      const s = sentinel;
      sentinel = null;
      if (s && !s.released) {
        try {
          const p = s.release();
          if (p && typeof p.catch === 'function') p.catch(() => {});
        } catch (error) {
          // 이미 풀린 잠금
        }
      }
    }

    async function update(next) {
      want = !!next;
      if (!want) {
        release();
        return false;
      }
      if (isHidden() || asking) return false;
      if (sentinel && !sentinel.released) return true;
      const nav = opts.navigator;
      const wl = nav && nav.wakeLock;
      if (!wl || typeof wl.request !== 'function') return false;
      asking = true;
      try {
        const s = await wl.request('screen');
        if (!want) {
          sentinel = s;
          release();
          return false;
        }
        sentinel = s;
        return true;
      } catch (error) {
        sentinel = null;
        return false;
      } finally {
        asking = false;
      }
    }

    return { update, release, held: () => !!sentinel && !sentinel.released };
  }

  // 세로 안내 막을 덮을지: 가로(폭 > 높이)일 때만. 높이가 작은 세로 화면(320×450 등)은 덮지 않는다.
  // 입력칸에 글을 쓰는 중(typing)에는 화면 키보드가 높이를 줄이므로 덮지 않는다.
  function needsPortrait(width, height, typing) {
    if (typing) return false;
    const wd = num(width, 0);
    const ht = num(height, 0);
    if (wd <= 0 || ht <= 0) return false;
    return wd > ht;
  }

  // 판 끝 마지막 거리 전송의 sync 옵션. 서버가 받는 마감(endAt + GRACE_MS)보다 100ms 앞을 이 기기 시각으로 바꾼
  // deadline까지, 한 번에 TIMEOUT_FINAL_MS로 끊고 최대 FINAL_TRIES번 보낸다.
  // endAt·serverNowMs는 서버 시각, localNowMs는 이 기기 시각(Date.now)이다.
  function finalOptions(endAt, serverNowMs, localNowMs) {
    return {
      deadline: localNowMs + (num(endAt, 0) + C.GRACE_MS - serverNowMs) - 100,
      timeoutMs: TIMEOUT_FINAL_MS,
      tries: FINAL_TRIES,
    };
  }

  // 참가 폼 화면 값(순수). f = {code, name, busy, error, qr}. qr은 주소(?room=)로 채워진 방 코드다.
  // QR로 들어와 방 코드가 그대로면 닉네임만 넣으라고 안내하고 닉네임 칸에 포커스를 준다.
  function joinView(f) {
    const o = f || {};
    const code = String(o.code || '');
    const fromQr = !!o.qr && code === String(o.qr);
    return {
      sub: fromQr ? '방 ' + code + ' · 닉네임만 넣으세요' : TEXT.joinSub,
      btnText: o.busy ? TEXT.joining : TEXT.joinBtn,
      disabled: !!o.busy,
      focus: fromQr && !o.name ? 'name' : null,
      error: o.error || '',
    };
  }

  // 참가 폼 상태. 입력값(방 코드·닉네임)을 여기 보관해 화면을 다시 그려도 지워지지 않는다.
  // o = {join(code, name) → Promise, onChange?()}. submit()은 검사 → 잠금 → 요청 → 결과를 돌려준다
  // ({code, name, result}, 검사·요청이 실패하면 null). 실패하면 입력값은 그대로 두고 오류 글만 바꾼다.
  // 요청 중의 submit은 무시한다.
  function createJoinForm(o) {
    const opts = o || {};
    const f = { code: '', name: '', busy: false, error: '', qr: '' };
    const changed = () => {
      if (typeof opts.onChange === 'function') opts.onChange();
    };
    return {
      state: () => Object.assign({}, f),
      view: () => joinView(f),
      setCode(v) {
        f.code = String(v == null ? '' : v);
      },
      setName(v) {
        f.name = String(v == null ? '' : v);
      },
      // 주소로 받은 방 코드(QR). 방 코드 칸도 채운다.
      setQr(code) {
        f.qr = String(code || '');
        if (f.qr) f.code = f.qr;
      },
      setError(text) {
        f.error = String(text || '');
      },
      async submit() {
        if (f.busy) return null;
        const c = f.code.trim();
        const n = f.name.trim();
        if (!/^\d{4}$/.test(c)) {
          f.error = '방 코드는 숫자 4자리입니다';
          changed();
          return null;
        }
        if (!n) {
          f.error = '닉네임을 넣어 주세요';
          changed();
          return null;
        }
        f.busy = true;
        f.error = '';
        changed();
        try {
          const result = await opts.join(c, n);
          f.busy = false;
          return { code: c, name: n, result };
        } catch (error) {
          f.busy = false;
          f.error = (error && error.message) || TEXT.net;
          changed();
          return null;
        }
      },
    };
  }

  // 경기 중 뒤로 가기 막기. history.pushState로 한 번 막을 자리를 넣고, popstate가 오면 그 한 번만 막은 것으로 본다
  // (한 번 더 누르면 나갈 수 있다). update(playing): 경기 중이고 아직 막을 자리가 없으면 넣는다.
  // onPop(playing): 막을 자리를 썼다. 경기 중이면 띄울 문구, 아니면 null.
  // key(판 표지)를 주면 같은 판에서는 한 번만 막는다(두 번째 뒤로 가기는 나간다).
  function createBackGuard(history) {
    let armed = false;
    let used = null;
    return {
      update(playing, key) {
        if (!playing || armed || !history || typeof history.pushState !== 'function') return false;
        if (key != null && used === String(key)) return false; // 이 판에서 이미 한 번 막았다
        try {
          history.pushState({ gameGuard: true }, '');
          armed = true;
          return true;
        } catch (error) {
          return false;
        }
      },
      onPop(playing, key) {
        if (!armed) return null;
        armed = false;
        used = key != null ? String(key) : null;
        return playing ? TEXT.noLeave : null;
      },
      armed: () => armed,
    };
  }

  // 휴대폰 캔버스 카메라: 화면 폭과 상관없이 휴대폰 시야(16m), 나를 40% 지점에 둔다.
  function phoneCamera(rows, myId) {
    return Render.camera((rows || []).filter((r) => r && !r.empty), Render.R.VIEW_PHONE, myId);
  }

  // 동기화기: 요청 본문 묶기, seq 증가, 서버 시계 차이 추정, 응원 수 모으기, 마지막 거리 재시도.
  // opts = {fetch, now, wait?}. now는 이 기기의 ms 시계(Date.now)다.
  function createSyncer(opts) {
    const o = opts || {};
    const fetchFn = o.fetch;
    const now = o.now || (() => Date.now());
    const sleep = o.wait || wait;
    const samples = [];
    const pending = { clap: 0, fire: 0, cheer: 0 };
    let offset = 0;
    let seq = 0;

    function clockOffset() {
      let best = null;
      for (const s of samples) if (!best || s.rtt < best.rtt) best = s;
      return best ? best.offset : 0;
    }

    // timeoutMs(기본 TIMEOUT_MS) 안에 응답 본문까지 받지 못하면 AbortController로 요청을 끊고
    // 연결 실패(상태 0, "연결이 불안정합니다")로 본다. fetch가 signal을 무시해도 시간이 되면 실패로 끝낸다.
    async function post(path, body, po) {
      const ms = Math.max(1, num(po && po.timeoutMs, TIMEOUT_MS));
      const ctl = typeof AbortController === 'function' ? new AbortController() : null;
      let timer = null;
      const timeout = new Promise((resolve, reject) => {
        timer = setTimeout(() => {
          if (ctl) ctl.abort();
          const err = new Error(TEXT.net);
          err.status = 0;
          err.timeout = true;
          reject(err);
        }, ms);
      });
      const t0 = now();
      let res;
      let data = null;
      let t1;
      try {
        try {
          res = await Promise.race([
            fetchFn(path, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(body || {}),
              cache: 'no-store',
              signal: ctl ? ctl.signal : undefined,
            }),
            timeout,
          ]);
        } catch (error) {
          if (error && error.timeout) throw error;
          const err = new Error(TEXT.net);
          err.status = 0;
          throw err;
        }
        t1 = now();
        try {
          data = await Promise.race([res.json(), timeout]);
        } catch (error) {
          if (error && error.timeout) throw error;
          data = null;
        }
      } finally {
        clearTimeout(timer);
        timeout.catch(() => {});
      }
      if (data && typeof data.now === 'number') {
        samples.push({ offset: data.now - (t0 + t1) / 2, rtt: t1 - t0 });
        while (samples.length > SAMPLES) samples.shift();
        offset = clockOffset();
      }
      if (!res.ok) {
        const err = new Error((data && data.error) || '연결이 불안정합니다');
        err.status = res.status;
        if (data && typeof data.reason === 'string') err.reason = data.reason;
        throw err;
      }
      return data;
    }

    // session = {room, token}, run = {runId, d, reachedAt} | null
    function build(session, run) {
      const body = { code: session.room, token: session.token };
      if (run && typeof run.d === 'number') {
        seq = Math.max(seq + 1, Math.floor(now())); // 다시 열어도 서버의 이전 seq보다 커지게 시각을 쓴다
        body.runId = run.runId;
        body.d = Math.round(Math.max(0, run.d) * 100) / 100;
        body.reachedAt = Math.max(0, Math.round(num(run.reachedAt, 0)));
        body.seq = seq;
      }
      const cheer = {};
      let any = false;
      for (const k of CHEER_KINDS) {
        const n = Math.min(CHEER_MAX, pending[k]);
        if (n > 0) {
          cheer[k] = n;
          any = true;
        }
      }
      if (any) body.cheer = cheer;
      return body;
    }

    // so = {deadline, timeoutMs, tries}: 연결 실패(상태 0·5xx·시간 초과)면 RETRY_MS 뒤 다시 보낸다(deadline(이 기기 시각)
    // 전까지, tries가 있으면 그 횟수까지). timeoutMs는 요청 한 번의 시간 제한(timeoutFor(단계) 또는 TIMEOUT_FINAL_MS)이고,
    // deadline이 있으면 남은 시간보다 오래 기다리지 않는다.
    async function sync(session, run, so) {
      const body = build(session, run);
      const deadline = so && typeof so.deadline === 'number' ? so.deadline : null;
      const tries = so && typeof so.tries === 'number' && so.tries >= 1 ? Math.floor(so.tries) : Infinity;
      const base = Math.max(1, num(so && so.timeoutMs, TIMEOUT_MS));
      for (let attempt = 1; ; attempt += 1) {
        const po = { timeoutMs: deadline == null ? base : Math.min(base, Math.max(1, deadline - now())) };
        try {
          const data = await post('/api/game/sync', body, po);
          if (body.cheer) for (const k of CHEER_KINDS) pending[k] = Math.max(0, pending[k] - (body.cheer[k] || 0));
          return data;
        } catch (error) {
          // 표지 없는 404(플랫폼·JSON 아닌 응답)는 연결 오류처럼 다시 보낸다.
          const retryable = !error.status || error.status >= 500 || (error.status === 404 && !isGone(error));
          if (!retryable || deadline == null || attempt >= tries || now() + RETRY_MS >= deadline) throw error;
          await sleep(RETRY_MS);
        }
      }
    }

    // 참가: 버튼을 누를 때 만든 nonce를 이 참가 시도의 재시도마다 같은 값으로 보낸다.
    // 연결 실패(상태 0·5xx·표지 없는 404)면 RETRY_MS 뒤 다시 보낸다(최대 JOIN_TRIES번). 서버는 같은 nonce면
    // 같은 참가자를 돌려주므로, 앞 요청이 처리됐는데 응답만 잃어도 참가자가 둘이 되지 않는다.
    async function join(code, name, nonce) {
      const body = { code, name, nonce };
      for (let attempt = 1; ; attempt += 1) {
        try {
          return await post('/api/game/join', body);
        } catch (error) {
          const retryable = !error.status || error.status >= 500 || (error.status === 404 && !isGone(error));
          if (!retryable || attempt >= JOIN_TRIES) throw error;
          await sleep(RETRY_MS);
        }
      }
    }

    return {
      post,
      build,
      sync,
      join,
      addCheer(kind, n) {
        if (!CHEER_KINDS.includes(kind)) return false;
        const before = pending[kind];
        pending[kind] = Math.min(CHEER_PENDING_MAX, before + Math.max(1, Math.floor(num(n, 1))));
        return pending[kind] > before; // 상한에 막혔으면 false
      },
      pendingCheer: () => Object.assign({}, pending),
      serverNow: () => now() + offset,
      offset: () => offset,
      samples: () => samples.slice(),
      seq: () => seq,
    };
  }

  // 저장된 참가 정보 {room, token, id, name}.
  function loadSession(storage) {
    try {
      const v = JSON.parse((storage && storage.getItem(STORE_KEY)) || 'null');
      if (v && /^\d{4}$/.test(String(v.room)) && v.token) {
        return { room: String(v.room), token: String(v.token), id: v.id == null ? '' : String(v.id), name: v.name == null ? '' : String(v.name) };
      }
    } catch (error) {
      // 깨진 값은 없는 것으로 본다.
    }
    return null;
  }

  function saveSession(storage, session) {
    try {
      if (session) storage.setItem(STORE_KEY, JSON.stringify(session));
      else storage.removeItem(STORE_KEY);
    } catch (error) {
      // 저장이 막힌 브라우저에서는 이 탭에서만 기억한다.
    }
  }

  // 서버가 방이 없거나(room-gone) 토큰을 모른다(not-member)고 표시한 404인지.
  // 표지가 없는 404(플랫폼 404·JSON 아닌 응답)는 연결 오류로 보고 저장 값을 지우지 않는다.
  function isGone(error) {
    return !!error && error.status === 404 && (error.reason === 'room-gone' || error.reason === 'not-member');
  }

  // 다시 열었을 때: 저장 값이 있으면 바로 sync한다. 표지 있는 404면 저장 값을 지운다.
  // room(주소의 ?room=)이 저장된 방과 다르면 새 방에 들어오려는 것으로 보고 복구하지 않는다.
  // 결과: {status: 'none' | 'ok' | 'gone' | 'error', session, data, error}
  async function restoreSession(o) {
    const session = loadSession(o.storage);
    if (!session) return { status: 'none', session: null };
    if (o.room && o.room !== session.room) return { status: 'none', session: null };
    try {
      const data = await o.syncer.sync(session, null);
      return { status: 'ok', session, data };
    } catch (error) {
      if (isGone(error)) {
        saveSession(o.storage, null);
        return { status: 'gone', session: null, error };
      }
      return { status: 'error', session, error };
    }
  }

  // 판 중간에 다시 열었을 때 순위판의 내 거리부터 이어 달린다. 이미 지난 장애물은 건너뛴다.
  function resumeRunner(runner, d) {
    const start = Math.max(0, num(d, 0));
    if (start <= 0) return runner;
    runner.d = start;
    while (runner.course[runner.obsIdx]) {
      const ob = runner.course[runner.obsIdx];
      if (ob.at < start || (ob.type !== 'mud' && ob.at <= start)) runner.obsIdx += 1;
      else break;
    }
    return runner;
  }

  const api = {
    STORE_KEY,
    GAMES,
    CHEERS,
    FEEDBACK,
    TEXT,
    CHEER_PENDING_MAX,
    TIMEOUT_PLAY_MS,
    TIMEOUT_MS,
    TIMEOUT_FINAL_MS,
    FINAL_TRIES,
    RETRY_MS,
    timeoutFor,
    finalOptions,
    joinView,
    createJoinForm,
    createSyncLane,
    wantsWakeLock,
    createWakeLock,
    needsPortrait,
    createBackGuard,
    phoneCamera,
    top5RowClass,
    resultFigure,
    drawResultFigure,
    model,
    eventTime,
    showsPress,
    startBuzz,
    createInputGate,
    createSyncer,
    makeNonce,
    loadSession,
    saveSession,
    restoreSession,
    isGone,
    goneText,
    resumeRunner,
    chipOf,
    slotCount,
    createNearTrack,
    NEAR_V_MAX,
    NEAR_AHEAD_MS,
    actionOf,
    statusOf,
    debugState: () => null,
    debug: () => null,
  };

  if (win && win.document) start(win, api);
  return api;

  // ── 브라우저 화면 ────────────────────────────────────────────

  function start(w, out) {
    const doc = w.document;
    const app = doc.getElementById('app');
    const warning = doc.getElementById('net-warning');
    const rotate = doc.getElementById('rotate'); // 세로 안내 막(문구는 TEXT.portrait)
    const storage = (() => {
      try {
        return w.localStorage;
      } catch (error) {
        return null;
      }
    })();
    const syncer = createSyncer({ fetch: (u, init) => w.fetch(u, init), now: () => Date.now() });

    const st = {
      session: null,
      data: null,
      runner: null,
      runKey: '',
      finalSent: '',
      timer: null,
      lane: createSyncLane(), // 일반 동기화·마지막 거리 보내기 순서
      wake: createWakeLock({ navigator: w.navigator, hidden: () => doc.hidden }),
      wakeWant: null,
      guard: createBackGuard(w.history),
      portrait: null, // 세로 안내 막을 덮었는지
      form: null, // 참가 폼 상태(createJoinForm): 방 코드·닉네임·요청 중·오류
      sceneKey: '',
      refs: {},
      model: null,
      feedback: null, // {text, kind, until(performance ms)}
      near: createNearTrack(null), // 주변 선수 거리·레인 자리(판마다 새로)
      startBuzz: '',
      debug: null, // {now}
    };

    const gate = createInputGate(onInput);
    // 버튼을 누를 때마다 새 nonce. 이 참가의 자동 재시도는 같은 값을 보낸다.
    st.form = createJoinForm({ join: (code, name) => syncer.join(code, name, makeNonce()), onChange: () => render(true) });

    function el(tag, className, text) {
      const node = doc.createElement(tag);
      if (className) node.className = className;
      if (text != null) node.textContent = String(text);
      return node;
    }

    function serverNow() {
      if (st.debug && typeof st.debug.now === 'number') return st.debug.now;
      return syncer.serverNow();
    }

    function vibrate(ms) {
      try {
        if (w.navigator && typeof w.navigator.vibrate === 'function') w.navigator.vibrate(ms);
      } catch (error) {
        // 진동이 없는 기기
      }
    }

    function showWarning(text) {
      warning.textContent = text || TEXT.net;
      warning.hidden = false;
    }

    function hideWarning() {
      warning.hidden = true;
    }

    // ── 로컬 물리 ──

    function runPayload() {
      const d = st.data;
      if (!st.runner || !isRunning(d) || serverNow() < num(d.startAt, Infinity)) return null;
      return { runId: d.runId, d: st.runner.d, reachedAt: st.runner.reachedAt };
    }

    function tNow() {
      const d = st.data;
      const t = serverNow();
      return Math.max(0, Math.min(t, num(d.endAt, t)) - num(d.startAt, t));
    }

    function advance() {
      const r = st.runner;
      const d = st.data;
      if (!r || !isRunning(d) || serverNow() < num(d.startAt, Infinity)) return;
      const tMs = tNow();
      if (tMs <= r.t) return;
      const events = Shared.step(r, (tMs - r.t) / 1000, { tMs, remainingMs: C.ROUND_MS - tMs });
      feedback(events);
    }

    // 입력이 닫혀 있으면 null, 아니면 물리 input의 결과(이벤트 배열)를 돌려준다.
    function onInput(kind, e) {
      const m = st.model;
      if (!m || !m.inputOpen || !st.runner) return null;
      advance();
      // 손가락이 닿은 시각: 프레임·처리 지연만큼 지금보다 앞선다.
      const age = Math.max(0, Date.now() - eventTime(e));
      const events = Shared.input(st.runner, kind, Math.max(0, tNow() - age));
      feedback(events);
      if (!showsPress(events)) return events;
      if (kind === 'tap') ripple(e);
      else press(kind);
      return events;
    }

    function feedback(events) {
      for (const name of events || []) {
        const f = FEEDBACK[name];
        if (!f) continue;
        st.feedback = { text: f.text, kind: f.kind + (f.small ? ' small' : ''), until: w.performance.now() + 900 };
        if (f.vibrate) vibrate(f.vibrate);
        if (name === 'tangle') {
          // 조작판은 흔들지 않는다(누르던 엄지가 빗나가지 않게). 위쪽 HUD와 캐릭터 쪽만 흔든다.
          for (const node of [st.refs.head, st.refs.track]) {
            if (!node) continue;
            node.classList.remove('shake');
            void node.offsetWidth;
            node.classList.add('shake');
          }
        }
      }
    }

    function ripple(e) {
      const pad = st.refs.pad;
      if (!pad) return;
      const rect = pad.getBoundingClientRect();
      const dot = el('span', 'ripple');
      dot.style.left = (num(e && e.clientX, rect.left + rect.width / 2) - rect.left) + 'px';
      dot.style.top = (num(e && e.clientY, rect.top + rect.height / 2) - rect.top) + 'px';
      pad.append(dot);
      setTimeout(() => dot.remove(), 500);
      pad.classList.remove('flash');
      void pad.offsetWidth;
      pad.classList.add('flash');
    }

    function press(kind) {
      const btn = st.refs.btn && st.refs.btn[kind];
      if (!btn) return;
      btn.classList.remove('pressed');
      void btn.offsetWidth;
      btn.classList.add('pressed');
    }

    // ── 동기화 ──

    function accept(data) {
      st.data = data;
      if (st.session && data.me && data.me.id && !st.session.id) st.session.id = data.me.id;
      const key = (st.session ? st.session.room : '') + ':' + data.runId;
      if (isRunning(data)) {
        if (st.runKey !== key || !st.runner) {
          st.runKey = key;
          st.runner = resumeRunner(Shared.createRunner(data.game, { seed: data.seed }), data.me.d);
          st.near = createNearTrack(data.me.id);
          st.feedback = null;
        }
      } else if (!PLAY_PHASES.includes(data.phase)) {
        st.runner = null;
        st.runKey = '';
      }
      // 앞뒤 사람: 받은 순위판(at)으로 거리를 이어 그리고, 레인 자리를 유지한다.
      if (isRunning(data)) st.near.accept(data, serverNow());
    }

    function schedule(ms) {
      clearTimeout(st.timer);
      st.timer = setTimeout(poll, ms);
    }

    // reason: 서버 404의 이유 값('not-member' 내보냄 | 'room-gone' 방 끝남). 글은 goneText가 정한다.
    function gone(reason) {
      saveSession(storage, null);
      if (st.session) st.form.setCode(st.session.room);
      st.session = null;
      st.data = null;
      st.runner = null;
      st.runKey = '';
      st.form.setError(goneText(reason));
      hideWarning();
      clearTimeout(st.timer);
      render(true);
    }

    // 일반 동기화. 마지막 거리 보내기(sendFinal)나 앞 요청이 진행 중이면 보류하고 잠시 뒤 다시 본다.
    // 요청은 단계별 시간 제한(timeoutFor) 안에 끝나지 않으면 실패로 보고 "연결이 불안정합니다"를 띄운다.
    async function poll() {
      clearTimeout(st.timer);
      if (!st.session || doc.hidden || st.debug) return;
      if (!st.lane.canPoll()) {
        schedule(100);
        return;
      }
      let next = C.POLL.player.idle;
      const timeoutMs = timeoutFor(st.data && st.data.phase);
      try {
        const r = await st.lane.regular(() => syncer.sync(st.session, runPayload(), { timeoutMs }));
        if (r.held) {
          schedule(100);
          return;
        }
        if (!st.session) return;
        accept(r.value);
        hideWarning();
        next = model(r.value, local(), serverNow()).poll;
      } catch (error) {
        if (isGone(error)) {
          gone(error.reason);
          return;
        }
        showWarning(TEXT.net);
        next = st.data ? model(st.data, local(), serverNow()).poll : C.POLL.player.idle;
      }
      schedule(next);
    }

    // 판이 끝나면(endAt) 마지막 거리를 바로 보내고, 한 번에 TIMEOUT_FINAL_MS로 끊어 GRACE_MS 안에서 최대 3번 보낸다.
    // 보내는 동안 일반 동기화는 보류된다(st.lane).
    async function sendFinal() {
      const d = st.data;
      const payload = st.runner ? { runId: d.runId, d: st.runner.d, reachedAt: st.runner.reachedAt } : null;
      if (!payload) return;
      const so = finalOptions(d.endAt, serverNow(), Date.now());
      try {
        const data = await st.lane.final(() => syncer.sync(st.session, payload, so));
        if (st.session) accept(data);
        hideWarning();
      } catch (error) {
        if (isGone(error)) gone(error.reason);
        else showWarning(TEXT.net);
      }
    }

    // 참가 버튼: 요청 중에는 버튼을 잠그고 "참가하는 중…"(st.form이 다시 그린다). 실패해도 입력값은 남는다.
    async function join() {
      const r = await st.form.submit();
      if (!r) return;
      st.session = { room: r.code, token: r.result.token, id: r.result.id, name: r.result.name };
      saveSession(storage, st.session);
      st.data = null;
      render(true);
      poll();
    }

    function local() {
      return { runner: st.runner, session: st.session };
    }

    // ── 그리기 ──

    function hud(m) {
      const box = el('header', 'p-hud');
      const row1 = el('div', 'p-hud-row');
      st.refs.label = el('span', 'p-label', m.label);
      st.refs.timer = el('span', 'p-timer', '');
      row1.append(st.refs.label, st.refs.timer);
      box.append(row1);
      return box;
    }

    // 참가 폼. 입력값은 st.form에 보관해 다시 그려도(오류·요청 중) 지워지지 않는다.
    function buildJoin() {
      const f = st.form.state();
      const v = st.form.view();
      const box = el('section', 'p-join');
      box.append(el('h1', 'p-title', '달리기 게임'));
      box.append(el('p', 'p-sub p-join-sub', v.sub));
      const form = el('form', 'p-form');
      const field = (id, label, input) => {
        input.id = id;
        const lab = el('label', 'p-label-text', label);
        lab.htmlFor = id;
        const wrap = el('div', 'p-field');
        wrap.append(lab, input);
        return wrap;
      };
      const code = el('input', 'p-input p-code');
      code.inputMode = 'numeric';
      code.maxLength = 4;
      code.placeholder = '숫자 4자리';
      code.autocomplete = 'off';
      code.enterKeyHint = 'next';
      code.value = f.code;
      code.addEventListener('input', () => st.form.setCode(code.value));
      const name = el('input', 'p-input p-name-input');
      name.maxLength = C.NAME_MAX;
      name.placeholder = '예: 홍길동';
      name.autocomplete = 'nickname';
      name.enterKeyHint = 'go';
      name.setAttribute('enterkeyhint', 'go');
      name.value = f.name;
      name.addEventListener('input', () => st.form.setName(name.value));
      const btn = el('button', 'big-btn primary p-join-btn', v.btnText);
      btn.type = 'submit';
      btn.disabled = v.disabled;
      if (v.disabled) btn.setAttribute('aria-busy', 'true');
      code.disabled = v.disabled;
      name.disabled = v.disabled;
      form.append(field('p-code', '방 코드', code), field('p-name', '닉네임 (' + C.NAME_MAX + '자까지)', name), btn);
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        st.form.setCode(code.value);
        st.form.setName(name.value);
        join();
      });
      box.append(form);
      if (v.error) {
        const err = el('p', 'p-error', v.error);
        err.setAttribute('role', 'alert');
        box.append(err);
      }
      st.refs.focus = v.focus === 'name' ? name : null;
      return box;
    }

    function buildLobby(m) {
      const box = el('section', 'p-lobby');
      box.append(el('p', 'p-done', '입장 완료!'));
      if (m.roomText) box.append(el('p', 'p-room', m.roomText));
      box.append(el('p', 'p-sub', m.lobbySub));
      box.append(el('p', 'p-name', m.name));
      const card = el('div', 'p-card');
      card.append(el('h2', 'p-game', m.gameName));
      if (m.howTips && m.howTips.length) {
        const list = el('ul', 'p-how-list');
        for (const tip of m.howTips) list.append(el('li', 'p-how-item', tip));
        card.append(list);
      } else {
        card.append(el('p', 'p-how', m.howTo));
      }
      box.append(card);
      st.refs.count = el('p', 'p-count', '');
      box.append(st.refs.count);
      return box;
    }

    function buildPad(m) {
      const pad = el('div', 'game-pad p-pad ' + (m.game === 'obstacle' ? 'obstacle' : 'tap'));
      st.refs.pad = pad;
      if (m.game === 'obstacle') {
        st.refs.btn = {};
        const make = (kind, cls, text) => {
          const b = el('button', 'p-btn ' + cls, text);
          b.type = 'button';
          b.addEventListener('pointerdown', (e) => gate.down(e, kind));
          st.refs.btn[kind] = b;
          return b;
        };
        // 두 버튼의 운동화 이모지가 같은 방향이라 왼발 쪽만 좌우로 뒤집는다(styles.css .p-foot.flip, scaleX(-1)).
        const foot = (kind, cls, label, flip) => {
          const b = make(kind, cls, null);
          b.append(el('span', 'p-foot' + (flip ? ' flip' : ''), '👟'), ' ' + label);
          b.setAttribute('aria-label', label);
          return b;
        };
        pad.append(make('action', 'p-action', '점프'), foot('left', 'p-left', '왼발', true), foot('right', 'p-right', '오른발', false));
      } else {
        st.refs.hint = el('p', 'p-pad-hint', m.padHint || TEXT.tapHint);
        pad.append(st.refs.hint);
        pad.addEventListener('pointerdown', (e) => gate.down(e, 'tap'));
      }
      return pad;
    }

    function buildPlay(m) {
      const box = el('section', 'p-play');
      const head = hud(m);
      st.refs.head = head;
      // 둘째 줄: 레인·순위·거리(줄바꿈 없음). 칩은 본 게임에서 셋째 줄에 고정해 둔다
      // (칩 글 길이·순위 자릿수에 따라 HUD 줄 수가 바뀌지 않게. 칩이 없는 순간에도 줄 높이는 남긴다).
      const row2 = el('div', 'p-hud-row p-hud-stats');
      st.refs.rank = el('span', 'p-rank', '');
      st.refs.dist = el('span', 'p-dist', '');
      st.refs.chip = el('span', 'p-chip', '');
      st.refs.lane = el('span', 'p-lane', '');
      row2.append(st.refs.lane, st.refs.rank, st.refs.dist);
      head.append(row2);
      if (m.mode === 'main') {
        const row3 = el('div', 'p-hud-row p-hud-chip');
        row3.append(st.refs.chip);
        head.append(row3);
      }
      const track = el('div', 'p-track');
      st.refs.track = track;
      st.refs.canvas = el('canvas', 'p-canvas');
      st.refs.overlay = el('div', 'p-countdown');
      st.refs.toast = el('div', 'p-toast');
      track.append(st.refs.canvas, st.refs.overlay, st.refs.toast);
      box.append(head, track, buildPad(m));
      return box;
    }

    function top5List() {
      st.refs.top5 = el('ol', 'p-top5');
      return st.refs.top5;
    }

    function buildCheer(m) {
      const box = el('section', 'p-cheer');
      box.append(hud(m));
      box.append(el('h1', 'p-title', '응원 모드'));
      st.refs.cheerSub = el('p', 'p-sub', m.cheerSub);
      box.append(st.refs.cheerSub);
      box.append(el('p', 'p-cheer-hint', m.cheerHint));
      box.append(el('h2', 'p-top5-title', '실시간 TOP 5'), top5List());
      const pad = el('div', 'game-pad p-cheer-pad');
      st.refs.pad = pad;
      st.refs.btn = {};
      for (const c of CHEERS) {
        const b = el('button', 'p-btn p-cheer-btn', '');
        b.type = 'button';
        b.append(el('span', 'p-cheer-emoji', c.emoji), el('span', 'p-cheer-label', c.label));
        b.addEventListener('pointerdown', (e) => {
          e.preventDefault();
          press(c.kind);
          if (syncer.addCheer(c.kind)) float(c.emoji, e); // 종류별 대기 20개가 차면 더 모으지 않는다
        });
        st.refs.btn[c.kind] = b;
        pad.append(b);
      }
      box.append(pad);
      return box;
    }

    function float(emoji, e) {
      const pad = st.refs.pad;
      if (!pad) return;
      const rect = pad.getBoundingClientRect();
      const f = el('span', 'p-float', emoji);
      f.style.left = (num(e && e.clientX, rect.left + rect.width / 2) - rect.left) + 'px';
      f.style.top = (num(e && e.clientY, rect.top + rect.height / 2) - rect.top) + 'px';
      pad.append(f);
      setTimeout(() => f.remove(), 900);
    }

    function buildWait(m) {
      const box = el('section', 'p-wait');
      box.append(hud(m));
      box.append(el('h1', 'p-title', TEXT.waitTitle));
      box.append(el('p', 'p-sub', TEXT.waitSub));
      box.append(el('h2', 'p-top5-title', '실시간 TOP 5'), top5List());
      return box;
    }

    function buildResult(m) {
      const box = el('section', 'p-result ' + m.resultKind);
      box.append(el('h1', 'p-result-title', m.resultTitle));
      // 큰 글자 위에 내 캐릭터(약 120px). 그리기는 fillFigure가 캔버스 크기가 정해진 뒤에 한다.
      st.refs.figure = null;
      if (m.figure) {
        const fig = el('canvas', 'p-figure pose-' + m.figure.pose);
        fig.setAttribute('aria-hidden', 'true');
        st.refs.figure = { node: fig, fig: m.figure, drawn: '' };
        box.append(fig);
      }
      box.append(el('p', 'p-big ' + m.resultKind, m.resultText));
      if (m.resultSub) box.append(el('p', 'p-result-sub', m.resultSub));
      if (m.scene === 'finished') box.append(el('h2', 'p-top5-title', 'TOP 5'), top5List());
      if (m.nextText) box.append(el('p', 'p-next', m.nextText));
      return box;
    }

    function fillTop5(m) {
      const list = st.refs.top5;
      if (!list) return;
      const key = m.top5.map((r) => r.id + ':' + r.d.toFixed(1)).join('|');
      if (list.dataset.key === key) return;
      list.dataset.key = key;
      list.replaceChildren(...m.top5.map((r) => {
        const li = el('li', top5RowClass(r, m.myId));
        li.append(el('span', 'p-top5-rank', r.rank), el('span', 'p-top5-name', r.name), el('span', 'p-top5-d', fmtM(r.d)));
        return li;
      }));
      if (!m.top5.length) list.append(el('li', 'p-top5-empty', '아직 기록이 없습니다'));
    }

    function fillHud(m) {
      if (st.refs.label) st.refs.label.textContent = m.label;
      if (st.refs.timer) {
        st.refs.timer.textContent = m.remainingSec + '초';
        st.refs.timer.classList.toggle('urgent', m.lastFive);
      }
    }

    function fillPlay(m) {
      fillHud(m);
      // 출발 전에는 순위·거리·칩을 숨긴다(줄 높이는 CSS min-height가 지킨다).
      st.refs.rank.hidden = !m.rankText;
      st.refs.rank.textContent = m.rankText;
      st.refs.dist.hidden = !m.distText;
      st.refs.dist.textContent = m.distText;
      st.refs.lane.hidden = !m.laneText;
      st.refs.lane.textContent = m.laneText;
      const chip = st.refs.chip;
      chip.hidden = !m.chip;
      chip.textContent = m.chip ? m.chip.text : '';
      chip.className = 'p-chip' + (m.chip ? ' ' + m.chip.kind : '');
      const ov = st.refs.overlay;
      const ended = m.scene === 'playing' && m.remainingMs <= 0;
      ov.hidden = !ended && m.count == null;
      ov.textContent = ended ? '끝!' : m.count == null ? '' : String(m.count);
      ov.classList.toggle('go', !ended && m.count === Shared.GO_LABEL);
      const t = w.performance.now();
      const fb = st.feedback && st.feedback.until > t ? st.feedback : null;
      st.refs.toast.hidden = !fb;
      st.refs.toast.textContent = fb ? fb.text : '';
      st.refs.toast.className = 'p-toast' + (fb ? ' ' + fb.kind : '');
      st.refs.pad.classList.toggle('locked', !m.inputOpen);
      st.refs.pad.classList.toggle('fever', !!m.fever && m.inputOpen);
      if (st.refs.hint) st.refs.hint.textContent = m.padHint || TEXT.tapHint;
      const run = m.code + ':' + m.runId;
      if (m.fever && m.inputOpen && st.feverBuzz !== run) {
        st.feverBuzz = run;
        vibrate([60, 40, 60]);
      }
      gate.setEnabled(m.inputOpen);
      if (m.action && st.refs.btn && st.refs.btn.action) {
        const a = st.refs.btn.action;
        // 출발 전에는 위 버튼 자리에 "출발하면 번갈아 누르세요"를 보인다.
        a.textContent = m.padHint || m.action.text;
        a.classList.toggle('wait', !!m.padHint);
        a.classList.toggle('jump', !m.padHint && m.action.mode === 'jump');
        a.classList.toggle('ready', !m.padHint && m.action.mode === 'ready');
        a.classList.toggle('mud', !m.padHint && m.action.mode === 'mud');
      }
      if (st.refs.btn) {
        // 진흙 속이거나 출발 전이면 발 버튼을 흐리게 둔다.
        const dim = (m.action && m.action.mode === 'mud') || m.scene === 'countdown';
        for (const k of ['left', 'right']) if (st.refs.btn[k]) st.refs.btn[k].classList.toggle('blocked', !!dim);
      }
      drawCanvas(m);
    }

    function drawCanvas(m) {
      const canvas = st.refs.canvas;
      const d = st.data;
      if (!canvas || !d) return;
      const dpr = Math.min(2, w.devicePixelRatio || 1);
      const cw = Math.max(1, canvas.clientWidth);
      const ch = Math.max(1, canvas.clientHeight);
      if (canvas.width !== Math.round(cw * dpr) || canvas.height !== Math.round(ch * dpr)) {
        canvas.width = Math.round(cw * dpr);
        canvas.height = Math.round(ch * dpr);
      }
      const ctx = canvas.getContext('2d');
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const t = w.performance.now();
      const ended = m.scene !== 'playing' || m.remainingMs <= 0;
      const me = d.me || {};
      const r = st.runner;
      // 레인 자리: 나는 가운데, 다른 사람은 처음 들어온 자리. 빈 자리는 레인만 그린다.
      const sNow = serverNow();
      const slots = st.near.layout();
      const list = (slots.length ? slots : [{ slot: 0, id: me.id }]).map(({ slot, id }) => {
        if (id != null && id === me.id) {
          return {
            id, name: me.name, rank: me.rank, lane: slot, laneNo: num(me.lane, 0) || null,
            d: r ? r.d : num(me.d, 0), v: r && !ended ? r.v : 0, status: statusOf(r),
          };
        }
        const p = id != null ? st.near.position(id, sNow) : null;
        if (!p) return { id: 'slot:' + slot, lane: slot, laneNo: null, d: 0, empty: true };
        const who = st.near.info(id);
        return { id, name: who.name, rank: who.rank, lane: slot, laneNo: null, d: p.d, v: ended ? 0 : p.v };
      });
      const cutoff = m.chip && m.chip.kind !== 'top5' && d.cutoff ? { rank: d.cutoff.rank, d: d.cutoff.d } : null;
      Render.drawTrack(ctx, {
        width: cw,
        height: ch,
        cam: phoneCamera(list, me.id), // 폭이 넓어도(가로·태블릿) 휴대폰 시야 16m
        rows: list,
        game: m.game,
        seed: m.seed,
        cutoff,
        focusId: me.id,
        now: t,
        board: false,
      });
    }

    // 결과 화면의 내 캐릭터 캔버스: 크기가 정해지거나 바뀔 때만 다시 그린다(픽셀 배율 최대 2).
    function fillFigure() {
      const f = st.refs.figure;
      if (!f) return;
      const cw = Math.round(f.node.clientWidth);
      const ch = Math.round(f.node.clientHeight);
      const size = cw + 'x' + ch;
      if (cw < 1 || ch < 1 || f.drawn === size) return;
      const k = Math.max(1, Math.min(2, w.devicePixelRatio || 1));
      f.node.width = Math.round(cw * k);
      f.node.height = Math.round(ch * k);
      const ctx = f.node.getContext('2d');
      ctx.setTransform(k, 0, 0, k, 0, 0);
      drawResultFigure(ctx, w.KidRunner, f.fig, cw, ch);
      f.drawn = size;
    }

    function sceneKeyOf(m) {
      if (m.scene === 'join') return 'join'; // 폼 상태가 바뀌면 st.form이 render(true)로 다시 그린다
      const play = m.scene === 'countdown' || m.scene === 'playing' ? 'play' : m.scene;
      return [play, m.code, m.runId, m.game, m.scene === 'result' || m.scene === 'finished' ? m.resultText + m.resultTitle : ''].join(':');
    }

    function render(force) {
      if (!st.debug) advance();
      const m = model(st.data, local(), serverNow());
      st.model = m;
      const key = m.scene === 'loading' ? 'loading' : sceneKeyOf(m);
      if (force || key !== st.sceneKey) {
        st.sceneKey = key;
        st.refs = {};
        let node;
        if (m.scene === 'join') node = buildJoin();
        else if (m.scene === 'loading') node = el('p', 'p-hint', '연결하는 중입니다');
        else if (m.scene === 'lobby') node = buildLobby(m);
        else if (m.scene === 'countdown' || m.scene === 'playing') node = buildPlay(m);
        else if (m.scene === 'cheer') node = buildCheer(m);
        else if (m.scene === 'wait') node = buildWait(m);
        else node = buildResult(m);
        app.replaceChildren(node);
        app.dataset.scene = m.scene;
        // 위쪽 HUD가 있는 화면(경기·응원·대기)에서는 끊김 알림을 아래 조작 버튼이 아니라 HUD 안에 띄운다(styles.css).
        if (doc.body) doc.body.classList.toggle('p-has-hud', HUD_SCENES.includes(m.scene));
        if (doc.body) doc.body.classList.toggle('game-live', LIVE_SCENES.includes(m.scene));
        gate.setEnabled(false);
        if (st.refs.focus) {
          try {
            st.refs.focus.focus({ preventScroll: true });
          } catch (error) {
            // 포커스를 못 주는 브라우저
          }
        }
      }
      if (m.scene === 'lobby' && st.refs.count) st.refs.count.textContent = '참가 ' + m.total + '명';
      if (m.scene === 'countdown' || m.scene === 'playing') fillPlay(m);
      if (m.scene === 'cheer') {
        fillHud(m);
        st.refs.cheerSub.textContent = m.cheerSub;
      }
      if (m.scene === 'wait') fillHud(m);
      fillTop5(m);
      fillFigure();
      // 출발 진동(출발 시각 뒤 '출발!'이 보이는 첫 프레임에 한 번), 판 끝 마지막 거리
      const run = m.code + ':' + m.runId;
      if (startBuzz(m, st)) vibrate(80);
      device(m);
      if (!st.debug && m.running && st.runner && m.scene === 'playing' && m.remainingMs <= 0 && st.finalSent !== run) {
        st.finalSent = run;
        sendFinal();
      }
    }

    // 화면 꺼짐 방지·뒤로 가기 막기·세로 안내 막. 값이 바뀔 때만 손댄다.
    function playingNow(m) {
      return !!m && m.running && (m.scene === 'countdown' || m.scene === 'playing');
    }

    function device(m) {
      const want = !!st.data && wantsWakeLock(st.data.phase);
      if (want !== st.wakeWant) {
        st.wakeWant = want;
        st.wake.update(want);
      }
      if (!st.debug) st.guard.update(playingNow(m), m.code + ':' + m.runId);
      checkPortrait();
    }

    function checkPortrait() {
      const box = rotate;
      if (!box) return;
      const active = doc.activeElement;
      const typing = !!active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA');
      const on = needsPortrait(w.innerWidth, w.innerHeight, typing);
      if (on === st.portrait) return;
      st.portrait = on;
      if (!box.textContent) box.textContent = TEXT.portrait;
      box.hidden = !on;
    }

    function frame() {
      try {
        render(false);
      } catch (error) {
        console.error('[game player]', error);
      }
      w.requestAnimationFrame(frame);
    }

    // 캡처 점검용: 화면 상태를 직접 만든다. 동기화는 멈춘다.
    // state = {sync?, now?, action?: 'jump'|'mud', mudK?, runner?: {...}, feedback?: 'tangle'|'fall'|'splash'|'jumpOk'|'clear'|'mudIn'|'tooEarly',
    //          net?: true(끊김 알림을 띄운다)}
    out.debugState = function (state) {
      const s = state || {};
      clearTimeout(st.timer);
      st.debug = { now: null };
      if (s.sync) {
        st.session = st.session || { room: String(s.sync.code || '0000'), token: 'debug', id: s.sync.me && s.sync.me.id, name: s.sync.me && s.sync.me.name };
        st.runKey = '';
        st.runner = null;
        accept(s.sync);
      }
      const d = st.data;
      st.debug.now = typeof s.now === 'number' ? s.now : d ? num(d.now, Date.now()) : Date.now();
      if (d && isRunning(d)) {
        if (!st.runner) st.runner = resumeRunner(Shared.createRunner(d.game, { seed: d.seed }), d.me.d);
        const r = st.runner;
        r.t = Math.max(0, st.debug.now - num(d.startAt, st.debug.now));
        if (s.action === 'jump' || s.action === 'mud') {
          const idx = r.course.findIndex((ob) => (s.action === 'mud' ? ob.type === 'mud' : ob.type !== 'mud'));
          if (idx >= 0) {
            const ob = r.course[idx];
            r.obsIdx = idx;
            r.d = s.action === 'mud' ? ob.at : ob.at - 5;
            r.mud = s.action === 'mud' ? { k: num(s.mudK, 2), lastMs: -1e9 } : null;
          }
        }
        if (s.runner) Object.assign(r, s.runner);
      }
      if (s.feedback) feedback([s.feedback]);
      if (st.feedback) st.feedback.until = Infinity;
      render(true);
      if (s.net) showWarning(TEXT.net); // 끊김 알림(동기화가 멈춰 있어 지워지지 않는다)
      return st.model;
    };

    out.debug = function () {
      return st.model;
    };

    // ── 시작 ──

    const block = (e) => e.preventDefault();
    doc.addEventListener('contextmenu', block);
    doc.addEventListener('dblclick', block);
    doc.addEventListener('gesturestart', block);
    doc.addEventListener('visibilitychange', () => {
      if (doc.hidden) return;
      if (st.wakeWant) st.wake.update(true); // 숨으면 브라우저가 놓으므로 다시 요청한다
      poll();
    });
    // 경기 중 뒤로 가기: 넣어 둔 자리 하나를 쓰고 안내를 띄운다(한 번만 막는다).
    w.addEventListener('popstate', () => {
      const m = st.model;
      const msg = st.guard.onPop(playingNow(m), m ? m.code + ':' + m.runId : null);
      if (msg) st.feedback = { text: msg, kind: 'leave', until: w.performance.now() + 1500 };
    });
    for (const name of ['resize', 'orientationchange']) w.addEventListener(name, checkPortrait);
    doc.addEventListener('focusin', checkPortrait);
    doc.addEventListener('focusout', () => setTimeout(checkPortrait, 300)); // 키보드가 닫힌 뒤 다시 본다
    checkPortrait();

    let room = '';
    try {
      room = new w.URL(w.location.href).searchParams.get('room') || '';
    } catch (error) {
      room = '';
    }
    const qr = /^\d{4}$/.test(room) ? room : '';
    st.form.setQr(qr); // QR(?room=)로 들어오면 방 코드를 채우고 닉네임만 넣게 안내한다
    const saved = loadSession(storage);
    if (saved && (!qr || qr === saved.room)) {
      st.session = saved;
      restoreSession({ storage, syncer, room: qr }).then((r) => {
        if (st.debug) return;
        if (r.status === 'ok') {
          accept(r.data);
          hideWarning();
          schedule(model(r.data, local(), serverNow()).poll);
        } else if (r.status === 'gone') {
          gone(r.error && r.error.reason);
        } else {
          showWarning('연결이 불안정합니다');
          schedule(C.POLL.player.idle);
        }
      });
    }
    w.requestAnimationFrame(frame);
  }
});
