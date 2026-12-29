// 달리기 게임 전광판(노트북·빔 프로젝터).
// 순위판(GET /api/game/room)을 주기적으로 읽어 장면을 그린다. 방을 만든 기기는 진행자 조작을 본다.
// 테스트할 수 있게 순수 함수(model·soundCues·cheerBursts·cheerEffects·boardBuffer 등)를 나누고, 브라우저에서만 화면을 띄운다.
// 경기 중 선수 거리는 boardBuffer로 1초 늦게 보간해 그린다.
// 서버에서 받은 글(닉네임 등)은 textContent와 캔버스 fillText로만 넣는다.
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./shared.js'), require('./render.js'), require('./sound.js'), null);
  } else {
    root.GameScreen = factory(root.GameShared, root.GameRender, root.GameSound, root);
  }
})(typeof self !== 'undefined' ? self : this, function (Shared, Render, Sound, win) {
  'use strict';

  const C = Shared.C;
  const CHEER_PER_SEC = 30; // 응원 이모지 초당 상한
  const CHEER_KINDS = ['clap', 'fire', 'cheer'];
  const FINISH_LABEL = 'FINISH'; // endAt부터 결과 화면 전까지 경기 화면에 띄운다
  const HOME_SUB = '전광판 화면입니다. 방을 만들면 이 기기가 진행자가 됩니다';
  const LIVE_SCENES = ['countdown', 'playing']; // 남색 경기 화면(body.game-live). 그 밖은 크림
  const FINISH_SOUND_MS = C.GO_MS; // 끝난 뒤 이 시간 안에 본 화면만 호루라기를 낸다(출발 총소리와 같은 방식)
  // desc: 로비 게임 소개, how: 카운트다운 중 TOP 5 자리에 보이는 게임 방법 한 줄.
  const GAMES = Object.freeze({
    tap: {
      name: '무작정 달리기',
      desc: '화면을 빠르게 연타해서 달립니다. 마지막 5초는 피버 타임(1.3배)!',
      how: '화면을 빠르게 연타하면 달립니다',
    },
    obstacle: {
      name: '장애물 달리기',
      desc: '왼발·오른발을 번갈아 누르고, 점프 버튼이 켜지면 한 번! 진흙은 연타로 탈출!',
      how: '왼발·오른발을 번갈아 누르고, 점프가 켜지면 한 번 누릅니다',
    },
  });

  // ── 전광판 표시 ──
  // 카운트다운 중(출발 전)에는 "실시간 TOP 5" 자리에 순위(모두 0.0m) 대신 이번 판 안내를 보인다.
  // 1R·2R: "참가 N명 · 컷오프 N위" + 게임 방법, 결승: "TOP 5를 가립니다", 연습: "연습 한 판" + 게임 방법.
  const TOP5_TITLE = '실시간 TOP 5';
  const GUIDE_TITLE = '출발 준비';

  function countdownGuide(board, game) {
    const how = (GAMES[game] || GAMES.tap).how;
    if (board.mode === 'practice') return ['연습 한 판', how];
    if (board.round === 'final') return ['TOP 5를 가립니다'];
    const n = Array.isArray(board.rows) ? board.rows.length : num(board.alive, 0);
    const cut = board.safeRank == null ? '' : ' · 컷오프 ' + board.safeRank + '위';
    return ['참가 ' + n + '명' + cut, how];
  }

  // 로비 이름 칩 글자 크기: 20명 이하 3.4vh, 35명 이하 2.8vh, 그 이상 2.5vh(50명이 1366×768에 들어가게).
  function chipSize(count) {
    const n = Math.max(0, num(count, 0));
    if (n <= 20) return '3.4vh';
    if (n <= 35) return '2.8vh';
    return '2.5vh';
  }

  // 라운드 결과 '+10초'(서버 hold). 한 결과 화면에서 합쳐 C.HOLD_MAX_MS까지 누를 수 있다.
  const HOLD_LABEL = '+10초';

  function holdText(board, sec) {
    return (board.mode === 'main' ? '다음 라운드까지 ' : '대기실까지 ') + sec + '초';
  }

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

  // ── 진행자 조작 안전 ──
  // 브라우저 confirm 창은 빔 프로젝터에 그대로 보이므로 쓰지 않는다. 대신 같은 버튼을 0.4~3초 사이에 한 번 더 누르게 한다.
  const NAME_FIT_MIN = 0.4; // 결과 이름을 한 줄에 넣으려고 줄이는 가장 작은 배율(그래도 넘치면 …)
  const CONFIRM_MS = 3000;
  const CONFIRM_MIN_MS = 400; // 처음 누른 뒤 이 시간 안의 누름(더블클릭·트랙패드 두 번 탭)은 무시한다
  const CONFIRM_TEXT = Object.freeze({
    start: '한 번 더 누르기',
    end: '한 번 더 누르기',
    reset: '한 번 더 누르기',
    again: '한 번 더 누르기',
    create: '한 번 더 누르기',
    kick: '내보내기?',
  });

  // 두 번 누르기 확인. state = 직전 누름 {key, at} 또는 null, key = 누른 버튼, now = 누른 시각(ms).
  // → {state, fire}. 같은 key를 CONFIRM_MIN_MS~CONFIRM_MS 사이에 다시 누르면 fire(실행)하고 state를 비운다.
  // CONFIRM_MIN_MS 안의 같은 key 누름은 무시하고 대기 상태(처음 누른 시각 그대로)를 유지한다.
  // 처음 누름·다른 버튼·시간이 지난 누름은 대기 상태 {key, at: now}로 처음부터 시작한다.
  function confirmStep(state, key, now) {
    const t = num(now, 0);
    if (state && state.key === key) {
      const dt = t - num(state.at, Infinity);
      if (dt >= 0 && dt < CONFIRM_MIN_MS) return { state, fire: false };
      if (dt >= CONFIRM_MIN_MS && dt <= CONFIRM_MS) return { state: null, fire: true };
    }
    return { state: { key, at: t }, fire: false };
  }

  // 지금 확인을 기다리는 버튼 key(없거나 시간이 지났으면 null).
  function pendingKey(state, now) {
    if (!state) return null;
    const dt = num(now, 0) - num(state.at, -Infinity);
    return dt >= 0 && dt <= CONFIRM_MS ? state.key : null;
  }

  function buttonKey(b) {
    return b.action === 'kick' ? 'kick:' + b.id : b.action + (b.game ? ':' + b.game : '');
  }

  // 글이 칸보다 길면 글씨를 줄여 한 줄에 넣는다(칸에는 줄바꿈하지 않는 스타일을 함께 준다). min은 가장 작은 배율이다.
  // 한 줄에 들어가면 true. 화면 배치를 못 재는 환경(가짜 DOM)에서는 아무것도 하지 않는다.
  function fitLine(node, min) {
    const style = node && node.style;
    const view = node && node.ownerDocument && node.ownerDocument.defaultView;
    if (!style || !view || typeof node.scrollWidth !== 'number') return true;
    style.fontSize = '';
    const room = node.clientWidth;
    if (room < 1 || node.scrollWidth <= room) return true;
    const base = parseFloat(view.getComputedStyle(node).fontSize);
    let k = 1;
    while (node.scrollWidth > room && k > min) {
      // 폭은 정수로 반올림돼 읽히므로 2% 여유를 둔다(1px 안쪽으로 넘쳐 '…'가 남지 않게).
      k = Math.max(min, Math.min(k - 0.01, (0.98 * k * room) / node.scrollWidth));
      style.fontSize = (base * k).toFixed(2) + 'px';
    }
    return node.scrollWidth <= room;
  }

  // 두 번 누르기 버튼의 글을 바꾼다. 확인 대기(waiting) 동안에는 버튼의 크기를 그대로 묶어 두 번째 누를 자리가
  // 움직이지 않게 하고, 확인 글이 길면 글씨를 줄인다. 대기가 끝나면 묶은 것을 푼다.
  // mark는 버튼의 모양(클래스)을 바꾸는 함수다. 크기를 묶은 뒤, 글씨를 맞추기 전에 부른다.
  const HOLD_STYLES = ['boxSizing', 'flex', 'width', 'height', 'minWidth', 'paddingInline', 'whiteSpace', 'fontSize'];
  function labelButton(button, text, waiting, mark) {
    const style = button.style;
    if (waiting && style && !button.held && typeof button.getBoundingClientRect === 'function') {
      const box = button.getBoundingClientRect();
      if (box.width > 0 && box.height > 0) {
        button.held = true;
        Object.assign(style, {
          boxSizing: 'border-box', flex: '0 0 auto', width: box.width + 'px', height: box.height + 'px',
          minWidth: '0', paddingInline: '4px', whiteSpace: 'nowrap',
        });
      }
    }
    if (!waiting && button.held) {
      button.held = false;
      for (const name of HOLD_STYLES) style[name] = '';
    }
    mark();
    if (button.textContent === text) return;
    button.textContent = text;
    if (button.held) fitLine(button, 0.5);
  }

  // 진행자 저장값 game:host:v1 → {방 코드: 진행자 토큰}. 이전 형식 {code, hostToken}도 옮겨 읽는다.
  const HOST_KEEP = 3; // 방 몇 개까지 기억할지

  function readHosts(raw) {
    const out = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    if ('code' in raw || 'hostToken' in raw) {
      const code = String(raw.code == null ? '' : raw.code);
      if (/^\d{4}$/.test(code) && typeof raw.hostToken === 'string' && raw.hostToken) out[code] = raw.hostToken;
      return out;
    }
    for (const code of Object.keys(raw)) {
      if (/^\d{4}$/.test(code) && typeof raw[code] === 'string' && raw[code]) out[code] = raw[code];
    }
    return out;
  }

  // 방 하나를 더하거나(token) 지운다(token 없음). 4자리 숫자 키는 JS 객체에서 숫자 순으로 정렬되어
  // 넣은 순서를 알 수 없으므로, HOST_KEEP개를 넘으면 방금 넣은 방이 아닌 것부터 지운다.
  function withHost(hosts, code, token) {
    const out = readHosts(hosts);
    const c = String(code);
    delete out[c];
    if (token) out[c] = String(token);
    for (const k of Object.keys(out)) {
      if (Object.keys(out).length <= HOST_KEEP) break;
      if (k !== c) delete out[k];
    }
    return out;
  }

  // 저장된 진행자 방 코드 목록.
  function hostCodes(hosts) {
    return Object.keys(readHosts(hosts));
  }

  function createConfirmText(code) {
    return '진행 중인 방 ' + code + '가 있습니다. 새로 만들려면 한 번 더 누르세요';
  }

  // 진행자 버튼 목록. enabled가 false면 회색으로 두고 누를 수 없다. confirm이 있으면 두 번 눌러야 실행한다.
  // COUNTDOWN에는 '라운드 강제 종료'가 없다(서버도 409로 거절한다).
  // 남은 시간이 0이 된 뒤(FINISH, 결과 대기)에도 없다. 서버가 endAt을 늘리지 않아 눌러도 아무 일이 없다.
  function hostButtons(board, scene, t) {
    const total = num(board.total, 0);
    if (scene === 'lobby') {
      const list = Object.keys(GAMES).map((g) => ({
        action: 'game', game: g, label: GAMES[g].name, enabled: true, selected: board.game === g,
      }));
      list.push({ action: 'practice', label: '연습 시작', enabled: total >= 1 });
      list.push({ action: 'start', label: '본 게임 시작', enabled: total >= 2, confirm: CONFIRM_TEXT.start });
      return list;
    }
    const reset = { action: 'reset', label: '리셋', enabled: true, confirm: CONFIRM_TEXT.reset };
    if (scene === 'countdown') return [reset];
    if (scene === 'playing') {
      if (typeof board.endAt === 'number' && typeof t === 'number' && t >= board.endAt) return [reset];
      return [{ action: 'end', label: '라운드 강제 종료', enabled: true, confirm: CONFIRM_TEXT.end }, reset];
    }
    if (scene === 'result') {
      // '+10초'는 확인 없이 한 번에 실행한다(되돌릴 수 없는 동작이 아니다). 다 쓰면 회색.
      const hold = { action: 'hold', label: HOLD_LABEL, enabled: num(board.heldMs, 0) < C.HOLD_MAX_MS };
      return [hold, reset];
    }
    if (scene === 'finished') {
      return [{ action: 'reset', label: '다시 하기', enabled: true, confirm: CONFIRM_TEXT.again }];
    }
    return [];
  }

  function sceneOf(board, t) {
    switch (board.phase) {
      case 'LOBBY': return 'lobby';
      case 'COUNTDOWN': return t >= num(board.startAt, Infinity) ? 'playing' : 'countdown';
      case 'PLAYING': return 'playing';
      case 'ROUND_RESULT': return 'result';
      case 'FINISHED': return 'finished';
      default: return 'loading';
    }
  }

  // 결승 기록 표: 결승 순위 → 2R 탈락 → 1R 탈락 → 관전.
  function finalRecords(board) {
    const rows = (board.result && board.result.rows) || [];
    const seen = new Set();
    const records = rows.slice().sort((a, b) => num(a.rank, 0) - num(b.rank, 0)).map((r) => {
      seen.add(r.id);
      return { id: r.id, rank: r.rank, name: r.name, text: fmtM(r.d) };
    });
    const players = board.players || [];
    for (const round of [2, 1]) {
      for (const p of players) {
        if (seen.has(p.id) || p.alive !== false || p.outRound !== round) continue;
        seen.add(p.id);
        records.push({ id: p.id, rank: null, name: p.name, text: outText(round) });
      }
    }
    for (const p of players) {
      if (seen.has(p.id)) continue;
      records.push({ id: p.id, rank: null, name: p.name, text: p.alive === false ? '탈락' : '관전' });
    }
    return records;
  }

  // 순위판과 서버 시각으로 지금 그릴 것을 정한다.
  function model(board, serverNow, isHost) {
    if (!board || !board.phase) return { scene: 'home', buttons: [], top5: [], poll: C.POLL.screen.idle };
    const t = num(serverNow, num(board.now, 0));
    const scene = sceneOf(board, t);
    const main = board.mode === 'main';
    const players = board.players || [];
    const rows = board.rows || [];
    const out = players.filter((p) => p.alive === false).length;
    const m = {
      scene,
      code: board.code,
      phase: board.phase,
      mode: board.mode || null,
      round: board.round == null ? null : board.round,
      runId: board.runId,
      seed: board.seed,
      game: board.game || 'tap',
      gameName: (GAMES[board.game] || GAMES.tap).name,
      gameDesc: (GAMES[board.game] || GAMES.tap).desc,
      label: board.roundLabel || '',
      total: num(board.total, players.length),
      alive: num(board.alive, players.length - out),
      out,
      showSurvival: main && board.round !== 'final' && (scene === 'countdown' || scene === 'playing'),
      cutoffRank: board.safeRank == null ? null : board.safeRank,
      remainingMs: 0,
      remainingSec: 0,
      lastFive: false,
      fever: false,
      settling: false,
      count: null,
      top5: [],
      panelTitle: TOP5_TITLE,
      guide: null, // 카운트다운 중 TOP 5 자리의 안내 줄들(출발하면 null → TOP 5)
      holdText: '',
      chipSize: chipSize(players.length),
      names: [],
      kick: [],
      resultTitle: '',
      resultRows: [],
      nextText: '',
      podium: [],
      records: [],
      isHost: !!isHost,
      buttons: isHost ? hostButtons(board, scene, t) : [],
      poll: C.POLL.screen.idle,
    };

    if (scene === 'lobby') {
      m.names = players.map((p) => p.name);
      // 진행자만 참가자 이름을 눌러 내보낼 수 있다(두 번 누르기 확인 뒤 kick). 보기 전용에는 없다.
      m.kick = isHost
        ? players.filter((p) => p && p.id != null).map((p) => ({ action: 'kick', id: p.id, name: p.name, label: p.name, enabled: true, confirm: CONFIRM_TEXT.kick }))
        : [];
    }
    if (scene === 'countdown' || scene === 'playing') {
      m.poll = C.POLL.screen.play;
      m.top5 = rows.slice(0, 5).map((r) => ({ id: r.id, rank: r.rank, name: r.name, d: num(r.d, 0) }));
      if (scene === 'countdown') {
        m.top5 = [];
        m.panelTitle = GUIDE_TITLE;
        m.guide = countdownGuide(board, m.game);
        const left = num(board.startAt, t) - t;
        m.count = Shared.countLabel(left);
        m.remainingMs = C.ROUND_MS;
      } else {
        m.count = Shared.startLabel(board.startAt, t); // 출발 뒤 GO_MS 동안 '출발!', 그 뒤 null
        m.remainingMs = Math.max(0, num(board.endAt, t) - t);
        if (typeof board.endAt === 'number' && t >= board.endAt) {
          m.count = FINISH_LABEL; // 판 끝: 결과 화면이 뜰 때까지
          m.finishFresh = t - board.endAt < FINISH_SOUND_MS;
          m.settling = settling(board, t); // 결과가 3초 넘게 확정되지 않음: FINISH 아래 "결과를 정리하는 중입니다"
        }
      }
      m.remainingSec = Math.ceil(m.remainingMs / 1000);
      m.lastFive = scene === 'playing' && m.remainingMs > 0 && m.remainingMs <= C.SPURT_MS;
      m.fever = m.lastFive && board.game !== 'obstacle'; // 무작정 달리기의 막판 1.3배를 '피버 타임'으로 알린다
    }
    if (scene === 'result') {
      m.poll = C.POLL.screen.result;
      const res = board.result || { rows: [] };
      m.resultTitle = (res.label || board.roundLabel || '') + ' 결과';
      m.resultRows = (res.rows || []).map((r) => ({
        id: r.id, rank: r.rank, name: r.name, d: num(r.d, 0), out: !!r.out, text: r.out ? '탈락' : fmtM(r.d),
      }));
      const sec = Math.max(0, Math.ceil((num(board.resultUntil, t) - t) / 1000));
      m.remainingSec = sec;
      m.holdText = holdText(board, sec);
      if (main) {
        const next = Shared.nextRound(board.round, m.alive);
        m.nextText = '다음: ' + Shared.roundLabel('main', next) + ' · ' + sec + '초 뒤 시작';
      } else {
        m.nextText = '연습 결과 · 곧 대기실로';
      }
    }
    if (scene === 'finished') {
      m.records = finalRecords(board);
      m.podium = m.records.filter((r) => r.rank != null && r.rank <= 5);
    }
    return m;
  }

  // ── 시상 연출 ──
  // 1~3위 단에 그 사람의 꼬마 선수를 그린다. 겉모습은 경기 때(render.js drawTrack)와 같이 id로 정한다
  // (seed: id, 유니폼 색 Render.colorOf(id)). 3위 → 2위 → 1위 순으로 CELEBRATE_STEP_MS 간격으로 나타나고,
  // 1위 머리 위에 왕관을 그린다. 색종이는 CONFETTI_MS 동안 뿌린다.
  // 움직임 줄이기(prefers-reduced-motion)면 순차 등장과 색종이 없이 한 번에 보인다.
  const CELEBRATE_STEP_MS = 600;
  const CONFETTI_MS = 2600;
  const STAND_ORDER = [2, 1, 3]; // 화면 왼쪽부터(가운데가 1위)
  const RECORD_ROWS_MIN = 6; // 전체 기록 열마다 최소 줄 수
  const RECORD_COLS_MAX = 5; // 50명이 1366×768에서 넘치지 않게 최대 5열(열마다 10줄)

  function figureLook(id) {
    return { seed: id, color: Render.colorOf(id) };
  }

  // podium: model의 m.podium(1~5위 기록). 돌려주는 값:
  // {stands: [{rank, id, name, text, seed, color, crown, delayMs}](화면 순서 2·1·3), rest: 4·5위, order: 등장 순위, stepMs, confettiMs, doneMs}
  function celebrate(podium, reduced) {
    const list = podium || [];
    const top = list.filter((r) => r.rank >= 1 && r.rank <= 3);
    const order = top.map((r) => r.rank).sort((a, b) => b - a); // 3 → 2 → 1(있는 단만)
    const stepMs = reduced ? 0 : CELEBRATE_STEP_MS;
    const stands = STAND_ORDER.map((rank) => {
      const r = top.find((x) => x.rank === rank);
      const i = order.indexOf(rank);
      const base = { rank, id: null, name: '', text: '', seed: null, color: null, crown: false, delayMs: 0, empty: true };
      if (!r) return base;
      return Object.assign(base, figureLook(r.id), {
        id: r.id, name: r.name, text: r.text, crown: rank === 1, delayMs: i * stepMs, empty: false,
      });
    });
    const last = order.length ? (order.length - 1) * stepMs : 0;
    const confettiMs = reduced || !order.length ? 0 : CONFETTI_MS;
    return {
      stands,
      rest: list.filter((r) => r.rank > 3),
      order,
      stepMs,
      confettiMs,
      doneMs: Math.max(last, confettiMs),
    };
  }

  // elapsed(ms, 시상 화면을 처음 본 뒤)에 보이는 단의 순위 목록.
  function shownStands(c, elapsed) {
    return c.stands.filter((s) => !s.empty && elapsed >= s.delayMs).map((s) => s.rank);
  }

  // 전체 기록 표의 줄 수(열은 RECORD_COLS_MAX 이하). 50명이면 5열 10줄.
  function recordRows(count) {
    const n = Math.max(0, count | 0);
    return Math.max(RECORD_ROWS_MIN, Math.ceil(n / RECORD_COLS_MAX));
  }

  // 단 위 캔버스(w×h)에 꼬마 선수(서 있는 자세)와 1위 왕관을 그린다. Kid = common/kid.js(KidRunner).
  function drawStandFigure(ctx, Kid, stand, w, h) {
    ctx.clearRect(0, 0, w, h);
    if (!stand || stand.empty || !Kid) return null;
    const s = h * 0.74; // 키(px). 세 단 모두 같은 크기로, 1위 왕관 자리를 위에 남긴다
    const J = Kid.drawRunner(ctx, w / 2, h * 0.97, s, { seed: stand.seed, color: stand.color, moving: false, now: 0 });
    if (stand.crown) drawCrown(ctx, J.head.x, Kid.headTop(J), s * 0.3);
    return J;
  }

  // 왕관(캔버스 도형): 아래 가운데가 (cx, baseY), 폭 size.
  function drawCrown(ctx, cx, baseY, size) {
    const w = size;
    const h = size * 0.62;
    const x = cx - w / 2;
    const y = baseY - h - size * 0.06;
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(x, y + h);
    ctx.lineTo(x, y + h * 0.3);
    ctx.lineTo(x + w * 0.25, y + h * 0.62);
    ctx.lineTo(x + w * 0.5, y);
    ctx.lineTo(x + w * 0.75, y + h * 0.62);
    ctx.lineTo(x + w, y + h * 0.3);
    ctx.lineTo(x + w, y + h);
    ctx.closePath();
    ctx.fillStyle = '#ffce4a';
    ctx.strokeStyle = '#3b2a22';
    ctx.lineWidth = Math.max(1.5, size * 0.06);
    ctx.lineJoin = 'round';
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#e74c3c';
    ctx.beginPath();
    ctx.arc(cx, y + h * 0.68, size * 0.07, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // 색종이 조각(같은 seed면 같다). 위에서 흩날리며 떨어진다.
  const CONFETTI_COLORS = ['#ffce4a', '#8adbb8', '#ff8a7a', '#7fb3ff', '#c39bff', '#ffffff'];
  function confettiPieces(count, seed) {
    let x = (Number(seed) >>> 0) || 1;
    const rnd = () => {
      x ^= x << 13; x ^= x >>> 17; x ^= x << 5; x >>>= 0;
      return x / 4294967296;
    };
    const out = [];
    for (let i = 0; i < count; i += 1) {
      out.push({
        x: rnd(), // 가로 위치(화면 폭 비율)
        delay: rnd() * 0.35, // 출발 늦춤(전체 시간 비율)
        speed: 0.75 + rnd() * 0.6, // 떨어지는 빠르기(화면 높이 비율/전체 시간)
        sway: 0.01 + rnd() * 0.03,
        spin: (rnd() - 0.5) * 14,
        size: 0.6 + rnd() * 0.8,
        color: CONFETTI_COLORS[i % CONFETTI_COLORS.length],
      });
    }
    return out;
  }

  // 색종이를 elapsed 시점으로 그린다. 끝났으면 false.
  function drawConfetti(ctx, pieces, elapsed, durMs, w, h) {
    ctx.clearRect(0, 0, w, h);
    if (!(durMs > 0) || elapsed >= durMs) return false;
    const k = elapsed / durMs;
    const unit = Math.max(6, h * 0.012);
    const fade = k > 0.8 ? (1 - k) / 0.2 : 1;
    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, fade));
    for (const p of pieces) {
      const t = k - p.delay;
      if (t <= 0) continue;
      const y = -unit * 2 + t * p.speed * h * 1.2;
      if (y > h + unit) continue;
      const x = p.x * w + Math.sin(t * 9 + p.x * 20) * p.sway * w;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(t * p.spin);
      ctx.fillStyle = p.color;
      ctx.fillRect(-unit * p.size / 2, -unit * p.size / 4, unit * p.size, unit * p.size / 2);
      ctx.restore();
    }
    ctx.restore();
    return true;
  }

  // 이번 프레임에 낼 소리 목록 [{sound, n?}]. sound: say·gun·finish·fever·tick·fanfare. key(프레임 사이에 유지하는 객체)를 고쳐 같은 소리를 한 번만 낸다.
  // 목소리 "쓰리·투·원"은 숫자가 바뀌는 순간, 총소리는 출발 시각 뒤 '출발!'(GO_MS)이 보이는 첫 프레임에 한 번.
  // 출발 뒤 GO_MS가 지나서야 들어온 화면(새로고침 등)은 총소리를 내지 않는다.
  function soundCues(m, key) {
    const out = [];
    const run = m.code + ':' + m.runId;
    if (m.scene === 'countdown' && typeof m.count === 'number') {
      const k = run + ':' + m.count;
      if (key.count !== k) {
        key.count = k;
        out.push({ sound: 'say', n: m.count });
      }
    }
    if (m.scene === 'playing' && m.count === Shared.GO_LABEL && key.gun !== run) {
      key.gun = run;
      out.push({ sound: 'gun' });
    }
    // 호루라기: endAt 뒤 'FINISH'가 보이는 첫 프레임에 판마다 한 번. 끝난 뒤 늦게 들어온 화면은 내지 않는다.
    if (m.scene === 'playing' && m.count === FINISH_LABEL && key.finish !== run) {
      key.finish = run;
      if (m.finishFresh) out.push({ sound: 'finish' });
    }
    if (m.fever && key.fever !== run) {
      key.fever = run;
      out.push({ sound: 'fever' });
    }
    if (m.lastFive) {
      const k = run + ':' + m.remainingSec;
      if (key.tick !== k) {
        key.tick = k;
        out.push({ sound: 'tick' });
      }
    }
    if (m.scene === 'result' || m.scene === 'finished') {
      const k = run + ':' + m.scene;
      if (key.fan !== k) {
        if (key.fan) out.push({ sound: 'fanfare' });
        key.fan = k;
      }
    } else if (!key.fan) {
      key.fan = 'seen';
    }
    return out;
  }

  // 응원 누적 수가 늘어난 만큼 새로 띄울 이모지 수. 처음 받은 값(prev 없음)은 띄우지 않는다.
  // 상한은 초당 30개이고 dtMs(지난 호출과의 간격, 기본 1초)에 비례해 나눈다. 넘치면 종류별 비율대로 줄인다.
  function cheerBursts(prevCheer, cheer, dtMs) {
    const outv = { clap: 0, fire: 0, cheer: 0, total: 0 };
    if (!prevCheer || !cheer) return outv;
    const span = Math.max(0, Math.min(1000, num(dtMs, 1000)));
    const cap = Math.max(1, Math.round((CHEER_PER_SEC * span) / 1000));
    let sum = 0;
    const diff = {};
    for (const k of CHEER_KINDS) {
      diff[k] = Math.max(0, Math.floor(num(Number(cheer[k]), 0) - num(Number(prevCheer[k]), 0)));
      sum += diff[k];
    }
    if (!sum) return outv;
    const scale = sum > cap ? cap / sum : 1;
    for (const k of CHEER_KINDS) {
      outv[k] = Math.floor(diff[k] * scale);
      outv.total += outv[k];
    }
    // 내림으로 남은 자리는 많이 보낸 종류부터 채운다.
    const order = CHEER_KINDS.slice().sort((a, b) => diff[b] - diff[a]);
    for (let i = 0; outv.total < Math.min(sum, cap) && i < order.length * 2; i += 1) {
      const k = order[i % order.length];
      if (outv[k] < diff[k]) {
        outv[k] += 1;
        outv.total += 1;
      }
    }
    return outv;
  }

  // 보간 버퍼: 순위판을 서버 계산 시각 board.at 순으로 최대 3개 쌓고, BUFFER_DELAY_MS(1초) 늦은 시점을 그린다.
  // - push(board): at이 가장 최근 것보다 이르거나 같으면(응답 순서 역전·같은 캐시) 버리고 false. 방·판(runId)이 바뀌면 비운다.
  // - sample(t): t(서버 시각 ms) − 1초 시점의 사람별 거리를 앞뒤 두 순위판 사이에서 보간한다(버퍼 밖이면 끝 값).
  //   속력 v는 버퍼 첫 순위판~마지막 순위판 구간의 평균이다(순위판이 하나뿐이면 붙이지 않는다).
  //   사람마다 이전에 그린 거리보다 뒤로 가지 않는다. 행의 다른 값(이름·순위·레인)은 가장 최근 순위판을 따른다.
  // 남은 시간이 0이 되어도 결과 화면 전까지 같은 방식으로 이어 그려, 판 끝에 순간이동하지 않는다.
  const BUFFER_DELAY_MS = 1000;
  const BUFFER_MAX = 3;

  function boardBuffer(opts) {
    const o = opts || {};
    const delay = num(o.delayMs, BUFFER_DELAY_MS);
    const max = Math.max(2, num(o.max, BUFFER_MAX));
    let list = [];
    let key = null;
    let shown = new Map();

    function clear() {
      list = [];
      key = null;
      shown = new Map();
    }

    function push(board) {
      if (!board || !Array.isArray(board.rows)) return false;
      const at = num(board.at, num(board.now, NaN));
      if (!Number.isFinite(at)) return false;
      const k = String(board.code) + ':' + String(board.runId);
      if (k !== key) {
        clear();
        key = k;
      }
      const last = list[list.length - 1];
      if (last && at <= last.at) return false;
      const d = new Map();
      for (const r of board.rows) d.set(r.id, num(r.d, 0));
      list.push({ at, rows: board.rows, d });
      while (list.length > max) list.shift();
      return true;
    }

    function pointAt(id, target) {
      let prev = null;
      for (const snap of list) {
        if (!snap.d.has(id)) continue;
        const cur = { at: snap.at, d: snap.d.get(id) };
        if (target <= cur.at) {
          if (!prev) return cur.d;
          const k = (target - prev.at) / (cur.at - prev.at);
          return prev.d + (cur.d - prev.d) * k;
        }
        prev = cur;
      }
      return prev ? prev.d : 0;
    }

    function sample(t) {
      if (!list.length) return [];
      const target = num(t, 0) - delay;
      const first = list[0];
      const last = list[list.length - 1];
      const span = (last.at - first.at) / 1000;
      return last.rows.map((r) => {
        let d = pointAt(r.id, target);
        const before = shown.get(r.id);
        if (before != null && before > d) d = before;
        shown.set(r.id, d);
        const row = Object.assign({}, r, { d });
        if (span > 0 && first.d.has(r.id)) row.v = Math.max(0, (last.d.get(r.id) - first.d.get(r.id)) / span);
        return row;
      });
    }

    return {
      push,
      sample,
      clear,
      size: () => list.length,
      ats: () => list.map((s) => s.at),
    };
  }

  // 응원 이모지 목록에 bursts({clap, fire, cheer} 수)만큼 더한다. fx = {list, times, seq} → 새 fx(+ added).
  // 가로 위치 x(0~1)는 띄울 때 정해 끝까지 쓴다. 그리기의 흔들림이 배열 순번을 쓰므로, 목록은 모두 만료됐을 때만 비운다.
  const EFFECT_LIMIT = 600;

  function effectX(seq) {
    const f = (seq * 0.6180339887) % 1;
    return 0.06 + 0.88 * f;
  }

  function cheerEffects(fx, bursts, t) {
    const keep = Render.R.EFFECT_MS + 2000;
    const src = fx || {};
    const times = (src.times || []).filter((x) => t - x < 1000);
    let list = (src.list || []).slice();
    if (list.every((e) => t - e.at >= keep)) list = [];
    let seq = num(src.seq, 0);
    let left = Math.max(0, CHEER_PER_SEC - times.length);
    let added = 0;
    for (const kind of CHEER_KINDS) {
      const n = num(bursts && bursts[kind], 0);
      for (let k = 0; k < n && left > 0; k += 1, left -= 1, added += 1) {
        const at = t + added * 60;
        seq += 1;
        list.push({ kind, at, x: effectX(seq) });
        times.push(at);
      }
    }
    if (list.length > EFFECT_LIMIT) list = list.slice(list.length - EFFECT_LIMIT);
    return { list, times, seq, added };
  }

  // 서버 시계 차이: 최근 표본 [{offset, rtt}] 중 왕복이 가장 짧은 값.
  function clockOffset(samples) {
    let best = null;
    for (const s of samples || []) if (!best || s.rtt < best.rtt) best = s;
    return best ? best.offset : 0;
  }

  // 자동 갱신 멈춤: 로비·시상에서 순위판 내용이 IDLE_PAUSE_MS 동안 같으면 폴링을 멈춘다(켜 둔 전광판의 예산 보호).
  const IDLE_PAUSE_MS = 15 * 60 * 1000;
  const IDLE_PHASES = ['LOBBY', 'FINISHED'];

  // 멈춤 판단에 쓰는 순위판 내용: 단계, 참가자 수, runId, 이름 목록. 로비·시상이 아니면 null.
  function idleSignature(board) {
    if (!board || !IDLE_PHASES.includes(board.phase)) return null;
    const players = board.players || [];
    return JSON.stringify([board.phase, players.length, board.runId == null ? null : board.runId, players.map((p) => p.name)]);
  }

  // prev = 이전 판단 {sig, since} 또는 null, nowMs = 받은 시각(ms).
  // → {sig, since, paused}. 내용이 바뀌거나 로비·시상이 아니면 처음부터 다시 잰다.
  function idlePause(prev, board, nowMs) {
    const sig = idleSignature(board);
    if (sig == null) return { sig: null, since: nowMs, paused: false };
    if (!prev || prev.sig !== sig) return { sig, since: nowMs, paused: false };
    return { sig, since: prev.since, paused: nowMs - prev.since >= IDLE_PAUSE_MS };
  }

  // ── 요청 시간 제한과 연결 경고 ──
  // 요청 하나가 걸려도 폴링과 진행자 버튼이 멈추지 않게, 모든 요청을 단계별 시간 안에 끊는다.
  const PLAY_PHASES = ['COUNTDOWN', 'PLAYING'];
  const TIMEOUT_PLAY_MS = 3000; // 경기 중(COUNTDOWN·PLAYING) 요청 시간 제한
  const TIMEOUT_MS = 8000; // 그 밖(로비·결과·시상·방 만들기) 요청 시간 제한
  const LINK_WARN_PLAY_MS = 3000; // 마지막 성공 응답 뒤 이만큼 지나면 경고(경기 중)
  const LINK_WARN_MS = 10000; // 그 밖
  const LINK_WARN_TEXT = '연결이 불안정합니다. 다시 연결하는 중…';

  function timeoutFor(phase) {
    return PLAY_PHASES.includes(phase) ? TIMEOUT_PLAY_MS : TIMEOUT_MS;
  }

  // 연결 경고를 띄울지: 마지막으로 성공한 응답 시각 lastOkAt(ms)에서 now까지가 단계별 기준 이상이면 true.
  function linkWarn(lastOkAt, now, phase) {
    if (typeof lastOkAt !== 'number' || !Number.isFinite(lastOkAt)) return false;
    const limit = PLAY_PHASES.includes(phase) ? LINK_WARN_PLAY_MS : LINK_WARN_MS;
    return num(now, 0) - lastOkAt >= limit;
  }

  // 서버 연결. o = {fetch, now?, setTimeout?, clearTimeout?, start?(처음 성공 시각으로 볼 값)}.
  // call(method, path, body, timeoutMs): 응답 본문까지 timeoutMs 안에 받지 못하면 AbortController로 끊고
  // err.timeout = true인 오류로 실패한다. 서버가 답한 응답(상태 < 500)은 "성공한 응답"으로 lastOk를 갱신한다
  // (409 같은 거절도 연결은 살아 있다). 응답의 now로 서버 시계 차이(offset)를 잰다.
  function createLink(o) {
    const opts = o || {};
    const fetchFn = opts.fetch;
    const now = opts.now || Date.now;
    const setT = opts.setTimeout || setTimeout;
    const clearT = opts.clearTimeout || clearTimeout;
    const samples = [];
    let offset = 0;
    let lastOk = num(opts.start, now());

    async function call(method, path, body, timeoutMs) {
      const ms = Math.max(1, num(timeoutMs, TIMEOUT_MS));
      const ctl = typeof AbortController === 'function' ? new AbortController() : null;
      let timer = null;
      const timeout = new Promise((resolve, reject) => {
        timer = setT(() => {
          const err = new Error('연결이 불안정합니다');
          err.timeout = true;
          reject(err); // 먼저 실패로 정한 뒤 요청을 끊는다(끊김 오류보다 시간 초과가 먼저 보이게)
          if (ctl) ctl.abort();
        }, ms);
      });
      timeout.catch(() => {});
      try {
        const t0 = now();
        let res;
        try {
          res = await Promise.race([
            fetchFn(path, {
              method,
              headers: body ? { 'Content-Type': 'application/json' } : undefined,
              body: body ? JSON.stringify(body) : undefined,
              cache: 'no-store',
              signal: ctl ? ctl.signal : undefined,
            }),
            timeout,
          ]);
        } catch (error) {
          if (error && error.timeout) throw error;
          if (ctl && ctl.signal.aborted) {
            const err = new Error('연결이 불안정합니다');
            err.timeout = true;
            throw err;
          }
          throw error;
        }
        const t1 = now();
        let data = null;
        try {
          data = await Promise.race([res.json(), timeout]);
        } catch (error) {
          if (error && error.timeout) throw error;
          data = null;
        }
        if (data && typeof data.now === 'number') {
          samples.push({ offset: data.now - (t0 + t1) / 2, rtt: t1 - t0 });
          if (samples.length > 5) samples.shift();
          offset = clockOffset(samples);
        }
        if (num(res.status, 0) > 0 && res.status < 500) lastOk = now();
        if (!res.ok) {
          const err = new Error((data && data.error) || '연결이 불안정합니다');
          err.status = res.status;
          if (data && typeof data.reason === 'string') err.reason = data.reason;
          throw err;
        }
        return data;
      } finally {
        clearT(timer);
      }
    }

    return {
      call,
      offset: () => offset,
      lastOk: () => lastOk,
      markOk: (t) => { lastOk = num(t, now()); }, // 방을 열거나 다시 연결할 때 경고 기준을 지금부터 다시 잰다
    };
  }

  // 순위판 폴링 고리. o = {load(): Promise, ok(data) → 다음 간격 ms|null, fail(err) → 다음 간격 ms|null,
  // skip?() → true면 이번 차례를 건너뜀, setTimeout?, clearTimeout?}.
  // load가 실패(시간 초과 포함)해도 fail이 돌려준 간격으로 다음 차례를 예약한다. null이면 멈춘다.
  function createPoller(o) {
    const setT = o.setTimeout || setTimeout;
    const clearT = o.clearTimeout || clearTimeout;
    let timer = null;

    function cancel() {
      if (timer !== null) clearT(timer);
      timer = null;
    }

    function schedule(ms) {
      cancel();
      timer = setT(tick, Math.max(0, num(ms, 0)));
    }

    async function tick() {
      cancel();
      if (o.skip && o.skip()) return;
      let next = null;
      try {
        const data = await o.load();
        next = o.ok(data);
      } catch (error) {
        next = o.fail(error);
      }
      if (next != null) schedule(next);
    }

    return { tick, schedule, cancel, pending: () => timer !== null };
  }

  // ── 결과 정리 중 ──
  // 남은 시간이 0이 된 뒤 SETTLE_NOTE_MS가 지나도 결과가 확정되지 않으면(아직 PLAYING) FINISH 아래에 안내한다.
  // 결과 확정 잠금이 걸려 서버가 잠깐 멈춘 때다(진행자 동작도 409). 리셋하면 결과를 잃으므로 기다리게 한다.
  const SETTLE_NOTE_MS = 3000;
  const SETTLE_TEXT = '결과를 정리하는 중입니다. 잠시 기다려 주세요(리셋하지 마세요)';
  const SETTLE_ERROR_PREFIX = '결과를 정리하는 중입니다';

  function settling(board, t) {
    if (!board || board.phase !== 'PLAYING' || typeof board.endAt !== 'number') return false;
    return num(t, 0) - board.endAt >= SETTLE_NOTE_MS;
  }

  // 진행자 동작 오류를 진행자 버튼 옆에 보일 글로 바꾼다. 결과 정리 중 409는 SETTLE_TEXT로 통일한다.
  function hostErrorText(err) {
    if (!err) return '';
    if (err.status === 409 && String(err.message || '').startsWith(SETTLE_ERROR_PREFIX)) return SETTLE_TEXT;
    return err.status ? String(err.message || '') : '';
  }

  const api = {
    GAMES, TOP5_TITLE, GUIDE_TITLE, HOLD_LABEL, countdownGuide, chipSize, holdText, CHEER_PER_SEC, IDLE_PAUSE_MS, BUFFER_DELAY_MS, FINISH_LABEL, CONFIRM_MS, CONFIRM_MIN_MS, CONFIRM_TEXT,
    TIMEOUT_PLAY_MS, TIMEOUT_MS, LINK_WARN_PLAY_MS, LINK_WARN_MS, LINK_WARN_TEXT, SETTLE_NOTE_MS, SETTLE_TEXT,
    confirmStep, pendingKey, buttonKey, fitLine, labelButton, readHosts, withHost, hostCodes, createConfirmText,
    model, soundCues, cheerBursts, boardBuffer, cheerEffects, clockOffset, hostButtons, idleSignature, idlePause,
    timeoutFor, linkWarn, createLink, createPoller, settling, hostErrorText,
    CELEBRATE_STEP_MS, CONFETTI_MS, STAND_ORDER, RECORD_COLS_MAX, figureLook, celebrate, shownStands, recordRows,
    drawStandFigure, drawCrown, confettiPieces, drawConfetti, debug: () => null };

  if (win && win.document) start(win, api);
  return api;

  // ── 브라우저 화면 ────────────────────────────────────────────

  function start(w, out) {
    const doc = w.document;
    const HOST_KEY = 'game:host:v1';
    const QR_SIZE = 560;
    const QR_QUIET = 4;

    const app = doc.getElementById('app');
    const warning = doc.getElementById('net-warning');
    const soundHint = doc.getElementById('sound-hint');

    const st = {
      code: '',
      hostToken: '',
      board: null,
      buffer: boardBuffer(), // 경기 중 순위판 보간 버퍼(1초 늦게 그린다)
      busy: false,
      hostNote: '', // 진행자 동작이 거절된 이유(진행자 버튼 옆에 보인다)
      error: '',
      prevCheer: null,
      cheerAt: 0,
      fx: { list: [], times: [], seq: 0 }, // 응원 이모지(cheerEffects)
      sceneKey: '',
      refs: {},
      model: null,
      soundKey: { count: '', gun: '', finish: '', tick: '', fan: '' },
      idle: null, // 자동 갱신 멈춤 판단(idlePause)
      paused: false,
      confirm: null, // 두 번 누르기 확인 대기 {key, at}(confirmStep)
      confirmBtns: [], // 확인 문구로 바꿔 보일 버튼 [{node, key, label, confirm}]
      wake: null, // 화면 꺼짐 방지(WakeLockSentinel)
      cele: null, // 시상 연출 {key(방:판), start(performance ms), pieces(색종이)}
    };

    function el(tag, className, text) {
      const node = doc.createElement(tag);
      if (className) node.className = className;
      if (text != null) node.textContent = String(text);
      return node;
    }

    // 매 프레임 채우는 글자·숨김·클래스는 값이 바뀔 때만 쓴다(같은 값을 다시 써서 레이아웃을 흔들지 않게).
    function setText(node, text) {
      const s = String(text);
      if (node.textContent !== s) node.textContent = s;
    }

    function setHidden(node, on) {
      if (node.hidden !== !!on) node.hidden = !!on;
    }

    function setClass(node, name, on) {
      if (node.classList.contains(name) !== !!on) node.classList.toggle(name, !!on);
    }

    function readJson(key) {
      try {
        return JSON.parse(w.localStorage.getItem(key) || 'null');
      } catch (error) {
        return null;
      }
    }

    function writeJson(key, value) {
      try {
        if (value == null) w.localStorage.removeItem(key);
        else w.localStorage.setItem(key, JSON.stringify(value));
      } catch (error) {
        // 저장이 막힌 브라우저에서는 이 탭에서만 기억한다.
      }
    }

    // 모든 요청(순위판 읽기·진행자 동작·방 만들기)은 link.call로 보내 단계별 시간 안에 끊는다(경기 중 3초, 그 밖 8초).
    const link = createLink({ fetch: (url, init) => w.fetch(url, init), now: () => Date.now() });

    function serverNow() {
      return Date.now() + link.offset();
    }

    function phaseNow() {
      return st.board && String(st.board.code) === String(st.code) ? st.board.phase : null;
    }

    function call(method, path, body, timeoutMs) {
      return link.call(method, path, body, timeoutMs == null ? timeoutFor(phaseNow()) : timeoutMs);
    }

    // 연결 경고: 마지막 성공 응답 뒤 경기 중 3초, 그 밖 10초가 지나면 띄우고, 다시 성공하면 지운다(매 프레임 판단).
    function updateWarning() {
      const on = !!st.code && !st.paused && !doc.hidden && linkWarn(link.lastOk(), Date.now(), phaseNow());
      if (on && warning.textContent !== LINK_WARN_TEXT) warning.textContent = LINK_WARN_TEXT;
      if (warning.hidden !== !on) warning.hidden = !on;
    }

    // ── 자동 갱신 멈춤 막 ──
    // 막의 꾸밈(크림 바탕, 탭을 가로채지 않음)은 styles.css .pause-veil에 둔다.
    let pauseVeil = null;

    function showPaused() {
      if (!pauseVeil) {
        pauseVeil = el('div', 'pause-veil');
        pauseVeil.setAttribute('role', 'dialog');
        const title = el('p', 'pause-title', '자동 갱신을 멈췄습니다');
        const sub = el('p', 'pause-sub', '15분 동안 바뀐 것이 없어 저장소 사용을 줄이려고 멈췄습니다');
        const btn = el('button', 'pause-resume', '다시 연결');
        btn.type = 'button';
        btn.addEventListener('click', resumePolling);
        pauseVeil.append(title, sub, btn);
        doc.body.appendChild(pauseVeil);
      }
      pauseVeil.hidden = false;
      pauseVeil.style.display = 'flex';
    }

    function hidePaused() {
      if (!pauseVeil) return;
      pauseVeil.hidden = true;
      pauseVeil.style.display = 'none';
    }

    // 멈춤 판단을 처음부터 다시 잰다(다시 연결·진행자 버튼·방 바꾸기).
    function clearPause() {
      st.idle = null;
      st.paused = false;
      hidePaused();
    }

    function resumePolling() {
      clearPause();
      link.markOk();
      poll();
    }

    // ── 방 고르기 ──

    function setRoomInUrl(code) {
      try {
        const url = new w.URL(w.location.href);
        if (code) url.searchParams.set('room', code);
        else url.searchParams.delete('room');
        w.history.replaceState(null, '', url.pathname + url.search);
      } catch (error) {
        // 주소를 못 바꿔도 화면은 동작한다.
      }
    }

    // 진행자 저장값 {방 코드: 토큰}. 이전 형식 {code, hostToken}은 읽을 때 새 형식으로 옮겨 쓴다.
    function loadHosts() {
      const raw = readJson(HOST_KEY);
      const hosts = readHosts(raw);
      if (raw && typeof raw === 'object' && ('code' in raw || 'hostToken' in raw)) writeJson(HOST_KEY, Object.keys(hosts).length ? hosts : null);
      return hosts;
    }

    function saveHost(code, token) {
      const hosts = withHost(loadHosts(), code, token);
      writeJson(HOST_KEY, Object.keys(hosts).length ? hosts : null);
    }

    function openRoom(code) {
      st.code = code;
      st.hostToken = loadHosts()[code] || '';
      st.board = null;
      st.buffer.clear();
      st.prevCheer = null;
      st.confirm = null;
      st.hostNote = '';
      clearPause();
      link.markOk(); // 새 방의 연결 경고는 지금부터 잰다
      setRoomInUrl(code);
      holdWake();
      poll();
    }

    // ── 화면 꺼짐 방지 ──
    // 방을 보여 주는 동안 Wake Lock을 잡는다. 탭이 숨으면 브라우저가 놓으므로 다시 보일 때 다시 요청한다.
    // 지원하지 않거나 거절되면 그냥 넘어간다.
    async function holdWake() {
      if (!st.code || doc.hidden) return;
      const nav = w.navigator;
      const wl = nav && nav.wakeLock;
      if (!wl || typeof wl.request !== 'function') return;
      if (st.wake && !st.wake.released) return;
      try {
        const sentinel = await wl.request('screen');
        if (!st.code) {
          sentinel.release().catch(() => {});
          return;
        }
        st.wake = sentinel;
      } catch (error) {
        st.wake = null;
      }
    }

    function releaseWake() {
      const sentinel = st.wake;
      st.wake = null;
      if (sentinel && !sentinel.released) {
        try {
          const p = sentinel.release();
          if (p && p.catch) p.catch(() => {});
        } catch (error) {
          // 무시
        }
      }
    }

    // 두 번 누르기: 처음 누르면 버튼 글이 확인 문구로 바뀌고, 0.4~3초 사이에 다시 누르면 run을 실행한다
    // (0.4초 안의 누름은 더블클릭으로 보고 무시한다).
    function ask(key, run) {
      const step = confirmStep(st.confirm, key, Date.now());
      st.confirm = step.state;
      refreshConfirm();
      if (step.fire) run();
    }

    // 확인 대기 중인 버튼만 확인 문구로 바꿔 보인다(3초가 지나면 원래 글로).
    function refreshConfirm() {
      const key = pendingKey(st.confirm, Date.now());
      if (!key) st.confirm = null;
      for (const item of st.confirmBtns) {
        const on = item.key === key;
        labelButton(item.node, on ? item.confirm : item.label, on, () => setClass(item.node, 'confirming', on));
      }
      if (st.refs.homeSub) setText(st.refs.homeSub, key === 'create' ? createConfirmText(st.openRoom) : HOME_SUB);
    }

    function confirmable(node, key, label, confirm) {
      st.confirmBtns.push({ node, key, label, confirm });
      return node;
    }

    // 저장된 진행자 방이 아직 열려 있는지 묻는다(true: 열림·모름, false: 서버가 없다고 함).
    async function roomAlive(code) {
      try {
        await call('GET', '/api/game/room?code=' + encodeURIComponent(code));
        return true;
      } catch (error) {
        if (error.status === 404 && error.reason) {
          saveHost(code, null);
          return false;
        }
        return true;
      }
    }

    // '방 만들기': 저장된 진행자 방이 아직 열려 있으면 안내 줄에 "진행 중인 방 1234가 있습니다"를 알리고 한 번 더 누르게 한다.
    async function pressCreate() {
      if (st.busy) return;
      if (pendingKey(st.confirm, Date.now()) === 'create') {
        ask('create', createRoom);
        return;
      }
      const codes = hostCodes(loadHosts());
      if (codes.length) {
        st.busy = true;
        let open = null;
        try {
          for (const code of codes) {
            if (await roomAlive(code)) {
              open = code;
              break;
            }
          }
        } finally {
          st.busy = false;
        }
        if (open) {
          st.openRoom = open; // 첫 화면 안내 줄에 진행 중인 방을 알린다(refreshConfirm)
          ask('create', createRoom);
          return;
        }
      }
      createRoom();
    }

    async function createRoom() {
      if (st.busy) return;
      st.busy = true;
      st.error = '';
      try {
        const r = await call('POST', '/api/game/room', { action: 'create' }, TIMEOUT_MS);
        saveHost(r.code, r.hostToken);
        openRoom(r.code);
      } catch (error) {
        st.error = error.message;
        render(true);
      } finally {
        st.busy = false;
      }
    }

    // ── 동기화 ──

    // 요청이 걸려도 시간 제한(경기 중 3초)에 끊고 다음 갱신을 평소 간격으로 예약한다(createPoller).
    const poller = createPoller({
      skip: () => !st.code || doc.hidden || st.paused,
      load: () => {
        const q = '/api/game/room?code=' + encodeURIComponent(st.code) + (st.hostToken ? '&host=' + encodeURIComponent(st.hostToken) : '');
        return call('GET', q);
      },
      ok: (board) => {
        if (!st.code) return null;
        if (!board || String(board.code) !== String(st.code)) return C.POLL.screen.idle; // 방을 바꾸는 사이 온 옛 방 응답
        accept(board);
        updateWarning();
        st.idle = idlePause(st.idle, board, Date.now());
        if (st.idle.paused) {
          // 로비·시상이 15분 동안 그대로면 멈춘다. '다시 연결'이나 진행자 버튼으로 다시 돈다.
          st.paused = true;
          showPaused();
          return null;
        }
        return model(board, serverNow(), board.isHost).poll;
      },
      fail: (error) => {
        if (!st.code) return null;
        // 서버가 방이 없다고 표시한 404에서만 진행자 정보를 지운다. 표지 없는 404는 연결 오류처럼 다시 시도한다.
        if (error && error.status === 404 && error.reason) {
          saveHost(st.code, null);
          st.code = '';
          st.hostToken = '';
          st.board = null;
          releaseWake();
          st.error = '방을 찾을 수 없습니다. 방 코드를 확인하거나 새로 만들어 주세요';
          setRoomInUrl('');
          updateWarning();
          render(true);
          return null;
        }
        // 시간 초과·끊김: 다음 갱신을 평소처럼 예약한다. 경고는 마지막 성공 응답 뒤 시간으로 updateWarning이 정한다.
        return st.board ? model(st.board, serverNow(), st.board.isHost).poll : C.POLL.screen.idle;
      },
    });

    function schedule(ms) {
      poller.schedule(ms);
    }

    function poll() {
      return poller.tick();
    }

    function accept(board) {
      // 응답 순서가 뒤바뀌어 더 이른 순위판(at)이 늦게 오면 버린다(POST·GET이 겹칠 때).
      if (st.board && st.board.code === board.code && num(board.at, 0) < num(st.board.at, 0)) return;
      if (board.phase === 'COUNTDOWN' || board.phase === 'PLAYING') st.buffer.push(board);
      else st.buffer.clear();
      // 단계·판이 바뀌면 예약된 음성(지난 카운트다운·피버 안내)을 취소한다.
      if (st.board && (st.board.phase !== board.phase || st.board.runId !== board.runId)) Sound.cancel();
      st.board = board;
      if (!board.isHost && st.hostToken) {
        // 저장된 진행자 표가 이 방과 맞지 않으면 보기 전용으로 둔다.
        st.hostToken = '';
      }
      // 응원 이모지
      const bursts = cheerBursts(st.prevCheer, board.cheer, st.cheerAt ? Date.now() - st.cheerAt : 1000);
      st.prevCheer = board.cheer || {};
      st.cheerAt = Date.now();
      spawn(bursts);
    }

    function spawn(bursts) {
      st.fx = cheerEffects(st.fx, bursts, w.performance.now());
      if (st.fx.added) Sound.pop();
    }

    // 진행자 버튼 누름: confirm이 있는 버튼(리셋·강제 종료·본 게임 시작·다시 하기·내보내기)은 두 번 눌러야 실행한다.
    function pressHost(button) {
      if (!button.enabled || st.busy) return;
      if (!button.confirm) {
        st.confirm = null;
        refreshConfirm();
        hostAction(button);
        return;
      }
      ask(buttonKey(button), () => hostAction(button));
    }

    async function hostAction(button) {
      if (!button.enabled || st.busy) return;
      clearPause(); // 진행자 버튼은 멈춘 자동 갱신도 다시 시작한다
      if (button.action === 'reset' || button.action === 'end') Sound.cancel(); // 예약된 음성 취소
      st.busy = true;
      try {
        const body = { code: st.code, hostToken: st.hostToken, action: button.action };
        if (button.game) body.game = button.game;
        if (button.action === 'kick') body.id = button.id;
        const board = await call('POST', '/api/game/room', body);
        st.hostNote = '';
        accept(board);
        updateWarning();
        render(true);
        schedule(model(board, serverNow(), true).poll);
      } catch (error) {
        // 서버의 거절(409 결과 정리 중 등)은 진행자 버튼 옆에 보인다. 끊김·시간 초과는 연결 경고가 맡는다.
        st.hostNote = hostErrorText(error);
        if (st.refs.hostNote) fillHostNote();
      } finally {
        st.busy = false;
      }
    }

    // ── 그리기 ──

    function joinUrl(code) {
      return w.location.origin + '/game/?room=' + code;
    }

    function drawQr(url) {
      const canvas = el('canvas', 'qr');
      canvas.setAttribute('role', 'img');
      canvas.setAttribute('aria-label', '참가 QR');
      try {
        const qr = w.qrcode(0, 'M');
        qr.addData(url);
        qr.make();
        const count = qr.getModuleCount();
        const cell = Math.max(1, Math.floor(QR_SIZE / (count + QR_QUIET * 2)));
        const size = cell * (count + QR_QUIET * 2);
        canvas.width = size;
        canvas.height = size;
        const c = canvas.getContext('2d');
        c.fillStyle = '#ffffff';
        c.fillRect(0, 0, size, size);
        c.fillStyle = '#000000';
        for (let row = 0; row < count; row += 1) {
          for (let col = 0; col < count; col += 1) {
            if (qr.isDark(row, col)) c.fillRect((col + QR_QUIET) * cell, (row + QR_QUIET) * cell, cell, cell);
          }
        }
      } catch (error) {
        canvas.hidden = true; // QR을 못 그려도 주소 글자는 보인다.
      }
      return canvas;
    }

    function hostBtn(b) {
      const cls = 'host-btn' + (b.selected ? ' selected' : '') + (b.action === 'start' ? ' primary' : '') + (b.action === 'hold' ? ' hold' : '');
      const btn = el('button', cls, b.label);
      btn.type = 'button';
      btn.disabled = !b.enabled;
      btn.dataset.action = b.action;
      if (b.game) btn.dataset.game = b.game;
      btn.addEventListener('click', () => pressHost(b));
      if (b.confirm) confirmable(btn, buttonKey(b), b.label, b.confirm);
      return btn;
    }

    function hostBar(m, className) {
      const bar = el('div', 'host-bar ' + (className || ''));
      if (m.scene === 'lobby') {
        // 로비: 종목 선택 2개를 "종목" 묶음으로, 시작 버튼(연습·본 게임)은 간격을 두고 따로.
        const pick = el('div', 'game-pick');
        pick.setAttribute('role', 'group');
        pick.setAttribute('aria-label', '종목');
        pick.append(el('span', 'game-pick-label', '종목'));
        const starts = el('div', 'start-row');
        for (const b of m.buttons) {
          const btn = hostBtn(b);
          if (b.action === 'game') {
            btn.setAttribute('aria-pressed', b.selected ? 'true' : 'false');
            if (b.selected) btn.append(el('span', 'picked', '✓ 선택됨'));
            pick.append(btn);
          } else {
            starts.append(btn);
          }
        }
        bar.append(pick, starts);
      } else {
        for (const b of m.buttons) bar.append(hostBtn(b));
      }
      // 진행자 동작이 거절된 이유(예: "결과를 정리하는 중입니다. 잠시 기다려 주세요(리셋하지 마세요)")
      st.refs.hostNote = el('p', 'host-note', st.hostNote);
      st.refs.hostNote.setAttribute('role', 'alert');
      st.refs.hostNote.hidden = !st.hostNote;
      bar.append(st.refs.hostNote);
      return bar;
    }

    function buildHome() {
      const box = el('section', 'home');
      box.append(el('h1', 'home-title', '달리기 게임'));
      st.refs.homeSub = el('p', 'home-sub', HOME_SUB);
      box.append(st.refs.homeSub);
      const create = el('button', 'big-btn primary', '방 만들기');
      create.type = 'button';
      create.addEventListener('click', pressCreate);
      const codes = hostCodes(loadHosts());
      confirmable(create, 'create', '방 만들기', CONFIRM_TEXT.create);
      box.append(create);
      if (codes.length) {
        const row = el('div', 'home-again');
        for (const code of codes) {
          const again = el('button', 'big-btn', '내 방 ' + code + ' 다시 열기');
          again.type = 'button';
          again.addEventListener('click', () => openRoom(code));
          row.append(again);
        }
        box.append(row);
      }
      const form = el('form', 'home-view');
      const input = el('input', 'code-input');
      input.inputMode = 'numeric';
      input.maxLength = 4;
      input.placeholder = '방 코드 4자리';
      input.setAttribute('aria-label', '방 코드');
      const view = el('button', 'big-btn', '방 코드로 보기');
      view.type = 'submit';
      form.append(input, view);
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        const code = input.value.trim();
        if (!/^\d{4}$/.test(code)) {
          st.error = '방 코드는 숫자 4자리입니다';
          render(true);
          return;
        }
        st.error = '';
        openRoom(code);
      });
      box.append(form);
      if (st.error) box.append(el('p', 'home-error', st.error));
      return box;
    }

    function buildLobby(m) {
      const box = el('section', 'lobby');
      const left = el('div', 'lobby-join');
      const url = joinUrl(m.code);
      left.append(el('p', 'lobby-guide', 'QR을 찍고 들어오세요'));
      left.append(drawQr(url));
      left.append(el('p', 'room-code', m.code));
      left.append(el('p', 'join-url', url));
      const right = el('div', 'lobby-info');
      right.append(el('h1', 'screen-title', '달리기 게임'));
      const game = el('div', 'game-card');
      game.append(el('h2', 'game-name', m.gameName), el('p', 'game-desc', m.gameDesc));
      right.append(game);
      st.refs.count = el('p', 'lobby-count', '');
      st.refs.names = el('ul', 'name-list');
      right.append(st.refs.count, st.refs.names);
      if (m.isHost) right.append(hostBar(m, 'lobby-host'));
      box.append(left, right);
      return box;
    }

    function fillLobby(m) {
      setText(st.refs.count, '참가 ' + m.total + '명 / ' + C.MAX_PLAYERS);
      const names = st.refs.names;
      // 이름 칩 크기는 인원에 따라(chipSize). 칩마다가 아니라 목록에 변수로 건다.
      if (names.style.getPropertyValue('--chip-size') !== m.chipSize) names.style.setProperty('--chip-size', m.chipSize);
      // 진행자는 이름을 눌러 내보낼 수 있다(버튼). 보기 전용은 글만 보인다.
      const key = m.kick.length ? 'host\n' + m.kick.map((k) => k.id + '\t' + k.name).join('\n') : m.names.join('\n');
      if (names.dataset.key === key) return;
      names.dataset.key = key;
      st.confirmBtns = st.confirmBtns.filter((x) => !x.kick);
      if (m.kick.length) {
        names.replaceChildren(...m.kick.map((k) => {
          const li = el('li', 'name-item');
          const btn = el('button', 'name-chip kickable', k.label);
          btn.type = 'button';
          btn.title = k.name + ' 내보내기';
          btn.addEventListener('click', () => pressHost(k));
          confirmable(btn, buttonKey(k), k.label, k.confirm);
          st.confirmBtns[st.confirmBtns.length - 1].kick = true;
          li.append(btn);
          return li;
        }));
        refreshConfirm();
      } else {
        names.replaceChildren(...m.names.map((n) => el('li', 'name-chip', n)));
      }
      if (!m.names.length) names.append(el('li', 'name-empty', '아직 아무도 없습니다'));
    }

    function buildRace(m) {
      const box = el('section', 'race');
      const top = el('header', 'race-top');
      st.refs.label = el('p', 'race-label', m.label);
      st.refs.timer = el('p', 'race-timer', '');
      st.refs.survival = el('p', 'race-survival', '');
      top.append(st.refs.label, st.refs.survival, st.refs.timer);
      const mid = el('div', 'race-mid');
      const wrap = el('div', 'track-wrap');
      st.refs.canvas = el('canvas', 'track');
      st.refs.overlay = el('div', 'count-overlay');
      st.refs.fever = el('div', 'fever-banner', '🔥 피버 타임! 누를수록 1.3배 🔥');
      st.refs.fever.hidden = true;
      st.refs.settle = el('p', 'finish-note', SETTLE_TEXT);
      st.refs.settle.setAttribute('role', 'status');
      st.refs.settle.hidden = true;
      wrap.append(st.refs.canvas, st.refs.fever, st.refs.overlay, st.refs.settle);
      const panel = el('aside', 'top5');
      st.refs.panelTitle = el('h2', 'top5-title', m.panelTitle);
      st.refs.top5 = el('ol', 'top5-list');
      // 카운트다운 중 안내(참가·컷오프·게임 방법). 출발하면 숨기고 TOP 5를 보인다.
      st.refs.guide = el('div', 'top5-guide');
      st.refs.guide.hidden = true;
      panel.append(st.refs.panelTitle, st.refs.guide, st.refs.top5);
      mid.append(wrap, panel);
      box.append(top, mid);
      if (m.isHost) box.append(hostBar(m, 'race-host'));
      return box;
    }

    function fillRace(m) {
      setText(st.refs.label, m.label);
      setText(st.refs.timer, m.remainingSec + '초');
      setClass(st.refs.timer, 'urgent', m.lastFive);
      setHidden(st.refs.fever, !m.fever);
      setHidden(st.refs.survival, !m.showSurvival);
      setText(st.refs.survival, m.showSurvival
        ? '생존 ' + m.alive + '명 / 탈락 ' + m.out + '명' + (m.cutoffRank ? ' · 컷오프 ' + m.cutoffRank + '위' : '')
        : '');
      const ov = st.refs.overlay;
      setHidden(ov, m.count == null);
      setText(ov, m.count == null ? '' : String(m.count));
      setClass(ov, 'go', m.count === Shared.GO_LABEL);
      setClass(ov, 'finish', m.count === FINISH_LABEL);
      setHidden(st.refs.settle, !m.settling);
      setText(st.refs.panelTitle, m.panelTitle);
      const guideKey = m.guide ? m.guide.join('\n') : '';
      if (st.refs.guide.dataset.key !== guideKey) {
        st.refs.guide.dataset.key = guideKey;
        st.refs.guide.replaceChildren(...(m.guide || []).map((line, i) => {
          if (i) return el('p', 'guide-how', line);
          // "참가 N명 · 컷오프 N위"는 조각 안에서 줄이 끊기지 않게 한다(좁은 패널에서 "컷오프 / 34위" 방지).
          const p = el('p', 'guide-main');
          line.split(' · ').forEach((part, k) => {
            if (k) p.append(' · ');
            p.append(el('span', 'nowrap', part));
          });
          return p;
        }));
      }
      setHidden(st.refs.guide, !m.guide);
      setHidden(st.refs.top5, !!m.guide);
      const key = m.top5.map((r) => r.id + ':' + r.d.toFixed(1)).join('|');
      if (st.refs.top5.dataset.key !== key) {
        st.refs.top5.dataset.key = key;
        st.refs.top5.replaceChildren(...m.top5.map((r) => {
          const li = el('li', 'top5-row');
          li.append(el('span', 'top5-rank', r.rank), el('span', 'top5-name', r.name), el('span', 'top5-d', fmtM(r.d)));
          return li;
        }));
      }
    }

    function buildResult(m) {
      const box = el('section', 'result');
      box.append(el('h1', 'result-title', m.resultTitle));
      const list = el('ol', 'result-list' + (m.resultRows.length > 20 ? ' dense' : ''));
      for (const r of m.resultRows) {
        const li = el('li', 'result-row ' + (r.out ? 'out' : 'safe'));
        li.append(el('span', 'result-rank', r.rank), el('span', 'result-name', r.name), el('span', 'result-d', r.out ? fmtM(r.d) + ' · 탈락' : r.text));
        list.append(li);
      }
      box.append(list);
      st.refs.next = el('p', 'result-next', m.nextText);
      box.append(st.refs.next);
      if (m.isHost) {
        const bar = hostBar(m, 'result-host');
        // '+10초' 옆에 다음 단계까지 남은 초를 보인다(누르면 늘어난다).
        st.refs.hold = el('p', 'hold-left', m.holdText);
        st.refs.hold.setAttribute('aria-live', 'polite');
        bar.insertBefore(st.refs.hold, bar.firstChild);
        box.append(bar);
      }
      return box;
    }

    function buildFinished(m) {
      const box = el('section', 'finished');
      box.append(el('h1', 'result-title', '최종 TOP 5'));
      const reduced = reducedMotion();
      const c = celebrate(m.podium, reduced);
      // 같은 판의 시상은 장면을 다시 만들어도(순위판 버전 변경 등) 연출을 처음부터 다시 하지 않는다.
      const runKey = m.code + ':' + m.runId;
      if (!st.cele || st.cele.key !== runKey) st.cele = { key: runKey, start: w.performance.now(), pieces: confettiPieces(90, m.seed) };
      st.refs.cele = c;
      st.refs.stands = [];
      const podium = el('div', 'podium' + (reduced ? ' still' : ''));
      const stands = el('div', 'stands');
      for (const s of c.stands) {
        const node = el('div', 'stand stand-' + s.rank + (s.empty ? ' empty' : ''));
        const fig = el('canvas', 'stand-fig');
        fig.setAttribute('aria-hidden', 'true');
        node.append(fig, el('p', 'stand-name', s.name), el('p', 'stand-d', s.text), el('p', 'stand-block', s.rank + '위'));
        stands.append(node);
        st.refs.stands.push({ node, fig, stand: s, drawn: '' });
      }
      // 4·5위는 단 아래에 크게
      const rest = el('ol', 'podium-rest');
      for (const r of c.rest) {
        const li = el('li', 'podium-row');
        li.append(el('span', 'result-rank', r.rank + '위'), el('span', 'result-name', r.name), el('span', 'result-d', r.text));
        rest.append(li);
      }
      podium.append(stands, rest);
      // 전체 기록: 시상대 아래 빈 공간. 열은 5개 이하, 줄 수는 인원에 맞춘다(recordRows).
      const table = el('ol', 'record-list');
      table.style.setProperty('--rec-rows', String(recordRows(m.records.length)));
      for (const r of m.records) {
        const li = el('li', 'record-row' + (r.rank == null ? ' out' : ''));
        li.append(el('span', 'result-rank', r.rank == null ? '–' : r.rank), el('span', 'result-name', r.name), el('span', 'result-d', r.text));
        table.append(li);
      }
      // 색종이 캔버스(누름을 가로채지 않는다). 다 뿌리면 숨긴다.
      st.refs.confetti = el('canvas', 'confetti');
      st.refs.confetti.setAttribute('aria-hidden', 'true');
      st.refs.confetti.hidden = !(c.confettiMs > 0);
      box.append(podium, table, st.refs.confetti);
      if (m.isHost) box.append(hostBar(m, 'result-host'));
      return box;
    }

    function reducedMotion() {
      try {
        return !!(w.matchMedia && w.matchMedia('(prefers-reduced-motion: reduce)').matches);
      } catch (error) {
        return false;
      }
    }

    // 픽셀 배율(최대 2)에 맞춰 캔버스 크기를 맞춘다. 돌려주는 값: {ctx, w, h}(CSS px 기준) 또는 null.
    function fitCanvas(canvas, maxScale) {
      const cw = Math.round(canvas.clientWidth);
      const ch = Math.round(canvas.clientHeight);
      if (cw < 1 || ch < 1) return null;
      const k = Math.max(1, Math.min(maxScale, w.devicePixelRatio || 1));
      const pw = Math.round(cw * k);
      const ph = Math.round(ch * k);
      if (canvas.width !== pw || canvas.height !== ph) {
        canvas.width = pw;
        canvas.height = ph;
      }
      const ctx = canvas.getContext('2d');
      ctx.setTransform(k, 0, 0, k, 0, 0);
      return { ctx, w: cw, h: ch };
    }

    // 시상 연출: 단을 차례로 보이고, 단 캔버스에 캐릭터를 그리고, 색종이를 뿌린다.
    function fillFinished(m) {
      const c = st.refs.cele;
      if (!c || !st.cele) return;
      const elapsed = w.performance.now() - st.cele.start;
      const shown = shownStands(c, elapsed);
      for (const item of st.refs.stands) {
        setClass(item.node, 'shown', item.stand.empty || shown.includes(item.stand.rank));
        const size = item.fig.clientWidth + 'x' + item.fig.clientHeight;
        if (item.drawn !== size) {
          const fit = fitCanvas(item.fig, 2);
          if (fit) {
            drawStandFigure(fit.ctx, w.KidRunner, item.stand, fit.w, fit.h);
            item.drawn = size;
          }
        }
      }
      const cv = st.refs.confetti;
      if (cv && !cv.hidden) {
        const fit = fitCanvas(cv, 1);
        if (fit && !drawConfetti(fit.ctx, st.cele.pieces, elapsed, c.confettiMs, fit.w, fit.h)) cv.hidden = true;
      }
      m.celebrateDone = elapsed >= c.doneMs && (!cv || cv.hidden);
    }

    function sceneKeyOf(m) {
      if (m.scene === 'home') return 'home:' + st.error;
      // 장면 뼈대를 다시 만들 때: 장면·판·진행자 여부·버튼 사용 가능 여부가 바뀔 때
      const btn = m.buttons.map((b) => b.action + (b.game || '') + (b.enabled ? 1 : 0) + (b.selected ? 1 : 0)).join(',');
      const race = m.scene === 'countdown' || m.scene === 'playing' ? 'race' : m.scene;
      return [race, m.code, m.runId, m.game, m.isHost, btn, m.scene === 'result' || m.scene === 'finished' ? st.board.version : ''].join(':');
    }

    function render(force) {
      const m = st.code && st.board ? model(st.board, serverNow(), st.board.isHost) : (st.code ? { scene: 'loading', buttons: [] } : model(null));
      st.model = m;
      const key = m.scene === 'loading' ? 'loading' : sceneKeyOf(m);
      if (force || key !== st.sceneKey) {
        // 장면을 다시 만들면 확인 대기도 처음부터(다른 장면의 같은 버튼이 한 번에 실행되지 않게).
        if (key !== st.sceneKey) {
          st.confirm = null;
          if (st.sceneKey) st.hostNote = ''; // 장면이 바뀌면(결과 확정 등) 거절 이유도 지운다
        }
        st.sceneKey = key;
        st.refs = {};
        st.confirmBtns = [];
        let node;
        if (m.scene === 'home') node = buildHome();
        else if (m.scene === 'loading') node = el('p', 'screen-hint', '연결하는 중입니다');
        else if (m.scene === 'lobby') node = buildLobby(m);
        else if (m.scene === 'countdown' || m.scene === 'playing') node = buildRace(m);
        else if (m.scene === 'result') node = buildResult(m);
        else node = buildFinished(m);
        app.replaceChildren(node);
        app.dataset.scene = m.scene;
        fitNames();
        // 경기 장면(카운트다운·경기 중·FINISH)만 남색, 그 밖은 크림 바탕(styles.css body.game-live)
        if (doc.body) doc.body.classList.toggle('game-live', LIVE_SCENES.includes(m.scene));
      }
      if (m.scene === 'lobby') fillLobby(m);
      if (m.scene === 'countdown' || m.scene === 'playing') {
        fillRace(m);
        drawCanvas(m);
      }
      if (m.scene === 'finished') fillFinished(m);
      if (m.scene === 'result' && st.refs.next) setText(st.refs.next, m.nextText);
      if (m.scene === 'result' && st.refs.hold) setText(st.refs.hold, m.holdText);
      if (st.confirmBtns.length) refreshConfirm();
      if (st.refs.hostNote) fillHostNote();
      updateWarning();
      sounds(m);
    }

    // 라운드 결과·시상의 이름은 한 줄이다. 칸보다 긴 이름은 그 이름만 글씨를 줄인다.
    function fitNames() {
      if (typeof app.querySelectorAll !== 'function') return;
      for (const name of app.querySelectorAll('.result-name, .stand-name')) fitLine(name, NAME_FIT_MIN);
    }

    function fillHostNote() {
      setText(st.refs.hostNote, st.hostNote);
      setHidden(st.refs.hostNote, !st.hostNote);
    }

    function drawCanvas(m) {
      const canvas = st.refs.canvas;
      if (!canvas) return;
      // 픽셀 배율은 1로 둔다(devicePixelRatio 무시). 글자는 DOM이라 흐려지지 않고, 큰 화면에서 그리기 비용이 1/4이다.
      const cw = Math.max(1, Math.round(canvas.clientWidth));
      const ch = Math.max(1, Math.round(canvas.clientHeight));
      if (canvas.width !== cw || canvas.height !== ch) {
        canvas.width = cw;
        canvas.height = ch;
      }
      const ctx = canvas.getContext('2d');
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      const t = w.performance.now();
      // 보간 버퍼에서 1초 늦은 거리를 그린다. 남은 시간이 0이 된 뒤에도 결과 화면 전까지 그대로 이어 간다.
      const sampled = st.buffer.sample(serverNow());
      const rows = sampled.length ? sampled : (st.board.rows || []);
      const cutoff = m.showSurvival && m.scene === 'playing' && m.cutoffRank
        ? { rank: m.cutoffRank, d: Render.cutoffMeters(rows, m.cutoffRank) }
        : null;
      // cam을 넘기지 않으므로 drawTrack이 cutoff.d를 카메라에 넘긴다(1R·2R PLAYING: 컷오프부터 1위까지 담기).
      Render.drawTrack(ctx, {
        width: cw,
        height: ch,
        rows,
        game: m.game,
        seed: m.seed,
        cutoff: cutoff && cutoff.d != null ? cutoff : null,
        effects: st.fx.list,
        now: t,
        board: true,
      });
    }

    function sounds(m) {
      for (const cue of soundCues(m, st.soundKey)) {
        if (cue.sound === 'say') Sound.say(cue.n);
        else Sound[cue.sound]();
      }
    }

    function frame() {
      try {
        render(false);
      } catch (error) {
        console.error('[game screen]', error);
      }
      w.requestAnimationFrame(frame);
    }

    // 소리는 항상 사용한다. 브라우저가 입력을 요구할 때만 안내한다.
    function showSoundHint() {
      soundHint.hidden = Sound.isUnlocked();
    }

    function unlockSound() {
      Sound.unlock();
      showSoundHint();
    }

    Sound.preloadVoices();
    Sound.prepare(showSoundHint);
    showSoundHint();
    doc.addEventListener('pointerdown', unlockSound);
    doc.addEventListener('pointerup', unlockSound);
    doc.addEventListener('click', unlockSound);
    doc.addEventListener('keydown', unlockSound);
    doc.addEventListener('visibilitychange', () => {
      if (doc.hidden) return;
      holdWake(); // 탭이 숨으면 Wake Lock이 풀리므로 다시 요청한다
      link.markOk(); // 숨어 있던 동안은 경고 기준에 넣지 않는다
      poll();
    });
    w.addEventListener('resize', fitNames);
    out.debug = function () {
      return st.model;
    };

    let room = '';
    try {
      room = new w.URL(w.location.href).searchParams.get('room') || '';
    } catch (error) {
      room = '';
    }
    if (/^\d{4}$/.test(room)) openRoom(room);
    w.requestAnimationFrame(frame);
  }
});
