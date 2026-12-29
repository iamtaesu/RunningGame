// 달리기 게임 공용 규칙: 상수 · 순위 · 컷오프 · 라운드 진행표 · 이름 규칙 · 서버 검증용 최대 거리.
// 물리(무작정 달리기·장애물 달리기)와 장애물 순서도 여기 있다.
// 브라우저(window.GameShared)와 Node(require — api/_game/core.js, 테스트)가 같은 파일을 쓴다.
// Math.random을 쓰지 않는다. 이름은 문자열로만 다룬다.
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.GameShared = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const C = Object.freeze({
    ROUND_MS: 20000,
    COUNTDOWN_MS: 6000, // 준비 3초(READY_MS) + 3·2·1(각 1초). 출발 시각(startAt)에 '출발!'
    READY_MS: 3000, // 카운트다운 앞 '준비' 대기. 휴대폰마다 늦게 받는 차이를 흡수한다
    GO_MS: 800, // 출발 뒤 '출발!'을 보여 주는 시간
    RESULT_MS: 7000,
    PRACTICE_RESULT_MS: 6000,
    HOLD_MS: 10000, // 진행자 '+10초': 라운드 결과 화면(resultUntil)을 한 번에 늘리는 시간
    HOLD_MAX_MS: 60000, // 한 결과 화면에서 '+10초'로 늘릴 수 있는 합계
    GRACE_MS: 2000, // 판 끝(endAt) 뒤 마지막 거리를 받는 유예. 휴대폰은 600ms씩 끊어 이 안에서 최대 3번 보낸다
    END_NOTICE_MS: 1500, // 진행자 강제 종료: endAt = min(endAt, 지금 + 이 값). 휴대폰이 끝 시각을 미리 알고 같이 멈춘다
    SPURT_MS: 5000,
    MIN_TAP_MS: 30,
    MAX_PLAYERS: 50,
    NAME_MAX: 12,
    ROOM_TTL_S: 21600,
    SPEED_LIMIT: 12.5,
    POLL: Object.freeze({
      player: Object.freeze({ play: 500, result: 1000, idle: 3000, done: 10000 }), // done: FINISHED(시상)
      screen: Object.freeze({ play: 500, result: 500, idle: 2000 }),
    }),
  });

  function num(v, fallback) {
    return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  }

  function round2(v) {
    return Math.round(num(v, 0) * 100) / 100;
  }

  // rows = [{id, d, reachedAt, joinedAt, ...}] → 새 배열(각 행 복사 + rank). 원본은 바꾸지 않는다.
  // d(소수 둘째 자리 반올림) 큰 순 → reachedAt 작은 순 → joinedAt 작은 순. 공동 순위 없음.
  function rankRows(rows) {
    const list = (rows || []).map((r, i) => ({ row: r, i }));
    list.sort((a, b) => {
      const dd = round2(b.row.d) - round2(a.row.d);
      if (dd) return dd;
      const ra = num(a.row.reachedAt, Infinity);
      const rb = num(b.row.reachedAt, Infinity);
      if (ra !== rb) return ra < rb ? -1 : 1;
      const ja = num(a.row.joinedAt, Infinity);
      const jb = num(b.row.joinedAt, Infinity);
      if (ja !== jb) return ja < jb ? -1 : 1;
      return a.i - b.i;
    });
    return list.map((x, k) => Object.assign({}, x.row, { rank: k + 1 }));
  }

  function cutCount(alive) {
    const n = Math.max(0, Math.floor(num(alive, 0)));
    return n <= 5 ? 0 : Math.floor(n / 3);
  }

  // 살아남는 마지막 순위.
  function safeRank(alive) {
    const n = Math.max(0, Math.floor(num(alive, 0)));
    return n - cutCount(n);
  }

  // 라운드 진행표. 본 게임 시작은 nextRound(0, 생존자 수). 결과는 1 | 2 | 'final', 결승 뒤에는 null.
  function nextRound(prevRound, aliveAfter) {
    if (prevRound === 'final') return null;
    if (prevRound === 2) return 'final';
    if (num(aliveAfter, 0) <= 5) return 'final';
    if (prevRound === 1) return 2;
    return 1;
  }

  function roundLabel(mode, round) {
    if (mode === 'practice') return '연습';
    if (round === 'final') return '결승';
    if (round === 1) return '1라운드';
    if (round === 2) return '2라운드';
    return '';
  }

  function nameError(message) {
    const err = new Error(message);
    err.status = 400;
    return err;
  }

  // 앞뒤 공백을 지우고 안쪽 연속 공백은 하나로 줄인다. 1~NAME_MAX자(코드 포인트 기준)가 아니면 오류(status 400).
  // existing(이름 배열)에 같은 이름이 있으면 뒤에 2, 3…을 붙인다.
  function cleanName(text, existing) {
    const name = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
    const len = Array.from(name).length;
    if (len < 1) throw nameError('닉네임을 입력해 주세요.');
    if (len > C.NAME_MAX) throw nameError('닉네임은 ' + C.NAME_MAX + '자까지 쓸 수 있습니다.');
    const taken = new Set(existing || []);
    if (!taken.has(name)) return name;
    let k = 2;
    while (taken.has(name + k)) k += 1;
    return name + k;
  }

  // 판 시작부터 elapsedMs 동안 낼 수 있는 최대 거리(m). 서버 검증용.
  function maxDistance(elapsedMs) {
    return (C.SPEED_LIMIT * Math.max(0, num(elapsedMs, 0))) / 1000 + 2;
  }

  // 카운트다운 표시: 출발까지 남은 ms → '준비'(3000 초과) | 3 | 2 | 1(1000 이하).
  // 숫자는 출발 시각(남은 0ms)에 끝나고, 그때부터 GO_MS 동안은 startLabel이 '출발!'을 준다.
  function countLabel(leftMs) {
    const left = num(leftMs, 0);
    if (left > C.COUNTDOWN_MS - C.READY_MS) return '준비';
    return left > 2000 ? 3 : left > 1000 ? 2 : 1;
  }

  const GO_LABEL = '출발!';

  // 화면 모델용: 출발 전에는 countLabel, 출발 뒤 GO_MS 동안 '출발!', 그 뒤(또는 startAt 없음)는 null.
  function startLabel(startAt, t) {
    if (startAt == null || !Number.isFinite(Number(startAt))) return null;
    const left = Number(startAt) - num(t, 0);
    if (left > 0) return countLabel(left);
    return -left < C.GO_MS ? GO_LABEL : null;
  }

  // ── 물리(결정적) ────────────────────────────────────────────
  // 상태 {d, v, target, ...}. step마다 target은 지수 감쇠, v는 target을 따라가고, d += v*dt.
  // 유효 입력 한 번마다 target += GAIN(= CAP*DECAY/13 → 초당 13번이면 최고 속도).
  // 시간(ms)은 모두 "그 판 시작부터"의 값이다. input의 tMs와 step의 opts.tMs가 같은 시계를 쓴다.

  const P = Object.freeze({
    DECAY: 3,
    FOLLOW: 6,
    SUB_DT: 1 / 60, // step은 dt를 이 크기 이하로 나눠 계산한다(다른 dt에서도 결과가 거의 같게).
    MAX_DT: 1, // 한 번의 step으로 처리하는 최대 시간(탭이 숨겨졌다 돌아온 경우).
    TAP_CAP: 10,
    TAP_SPURT_CAP: 11.5,
    SPURT_GAIN: 1.3,
    OBS_CAP: 9,
    SIMUL_MS: 40, // 다른 발이 앞 걸음 뒤 이 시간 안에 오면 두 발을 한 걸음으로 친다(속도를 더하지 않고 마지막 발을 비운다)
    JUMP_BUFFER_M: 7, // 버튼이 켜지기 전 이 거리 안에서 누른 ACTION은 담아 두었다가 JUMP_VIEW_M에서 예약으로 바꾼다
    JUMP_VIEW_M: 5, // 점프 버튼이 켜지는 거리(최고 속도에서 약 0.55초 전). 켜진 동안 ACTION을 한 번 누르면 그 장애물 점프가 예약된다
    JUMP_MIN_M: 0.4, // 퍼펙트 구간(부스터): JUMP_MIN_M ~ JUMP_MAX_M에서 처음 눌렀을 때
    JUMP_MAX_M: 2.0,
    JUMP_AUTO_M: 0.9, // 예약한 점프는 이 거리에서 저절로 뛴다(그림용)
    JUMP_MS: 450,
    LATE_MS: 250, // 장애물을 지난 직후 이 시간 안에 누른 점프도 통과로 친다(버튼이 켜진 걸 보고 누른 손가락의 지연)
    BOOST_MS: 500,
    BOOST_CAP: 12,
    BOOST_DV: 3,
    FALL_MS: 600, // 허들 점프를 안 했을 때: 0.6초 동안 절반 속도
    FALL_CAP: 4.5,
    SPLASH_MS: 1000,
    SPLASH_CAP: 3,
    MUD_NEED: 4,
    MUD_TAP_MS: 60,
    MUD_OUT_V: 3,
    MUD_LEN: 5,
    MUD_WADE_V: 4, // 진흙을 헤치고 나가는 속도(m/s). 한 번 누를 때마다 MUD_LEN/MUD_NEED만큼 나아간다
    COURSE_FIRST: 20,
    COURSE_GAP_MIN: 15,
    COURSE_GAP_MAX: 25,
    COURSE_END: 300,
  });
  const NEVER = -1e9;
  const OBSTACLE_TYPES = ['hurdle', 'puddle', 'mud'];

  // 32비트 시드 난수(mulberry32). 0 이상 1 미만.
  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function seedNumber(seed) {
    if (typeof seed === 'number' && Number.isFinite(seed)) return Math.floor(seed) >>> 0;
    const s = String(seed == null ? '' : seed);
    let h = 2166136261;
    for (let i = 0; i < s.length; i += 1) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
    return h >>> 0;
  }

  // 장애물 순서 → [{type, at, len}]. 첫 장애물 20m, 간격 15~25m, 300m까지. 앞 세 개는 세 종류가 한 번씩.
  function course(seed) {
    const rnd = mulberry32(seedNumber(seed));
    const first = OBSTACLE_TYPES.slice();
    for (let i = first.length - 1; i > 0; i -= 1) {
      const j = Math.floor(rnd() * (i + 1));
      const tmp = first[i];
      first[i] = first[j];
      first[j] = tmp;
    }
    const list = [];
    let at = P.COURSE_FIRST;
    while (at <= P.COURSE_END) {
      const type = list.length < 3 ? first[list.length] : OBSTACLE_TYPES[Math.floor(rnd() * 3)];
      list.push({ type, at: Math.round(at * 100) / 100, len: type === 'mud' ? P.MUD_LEN : 0 });
      at += P.COURSE_GAP_MIN + rnd() * (P.COURSE_GAP_MAX - P.COURSE_GAP_MIN);
    }
    return list;
  }

  function createRunner(game, opts) {
    const g = game === 'obstacle' ? 'obstacle' : 'tap';
    const seed = opts && opts.seed != null ? opts.seed : 0;
    return {
      game: g,
      seed,
      d: 0,
      v: 0,
      target: 0,
      t: 0,
      reachedAt: 0,
      remainingMs: null,
      taps: 0,
      lastTapMs: NEVER,
      lastFoot: null, // 마지막으로 인정된 발(null이면 다음 발은 어느 쪽이든 걸음)
      lastStepMs: NEVER, // 마지막으로 속도를 더한 걸음 시각(SIMUL_MS 판정)
      footPressMs: { left: NEVER, right: NEVER }, // 버튼별 마지막 누름(같은 버튼 30ms 떨림 판정)
      jumpUntil: NEVER,
      jumpFor: -1, // 점프를 예약한 장애물 번호(obsIdx)
      jumpBuf: -1, // 버튼이 켜지기 전에 눌러 담아 둔 장애물 번호. JUMP_VIEW_M에 닿으면 예약(jumpFor)으로 바뀐다
      miss: null, // 방금 점프 없이 지난 장애물 {type, t}. LATE_MS 안에 누르면 통과로 되돌린다
      jumpPerfect: false,
      boostUntil: NEVER,
      splashUntil: NEVER,
      fallUntil: NEVER,
      mud: null, // {k, lastMs, at, end, to}: 누를 때마다 to가 1/MUD_NEED씩 늘고 d가 그쪽으로 헤쳐 나간다
      course: g === 'obstacle' ? course(seed) : [],
      obsIdx: 0,
    };
  }

  function inSpurt(state) {
    return state.game === 'tap' && state.remainingMs != null && state.remainingMs <= C.SPURT_MS;
  }

  function capAt(state, t) {
    if (state.game === 'tap') return inSpurt(state) ? P.TAP_SPURT_CAP : P.TAP_CAP;
    if (state.mud) return 0;
    if (t < state.fallUntil) return P.FALL_CAP;
    if (t < state.splashUntil) return P.SPLASH_CAP;
    if (t < state.boostUntil) return P.BOOST_CAP;
    return P.OBS_CAP;
  }

  function gainOf(state) {
    if (state.game === 'tap') return ((P.TAP_CAP * P.DECAY) / 13) * (inSpurt(state) ? P.SPURT_GAIN : 1);
    return (P.OBS_CAP * P.DECAY) / 13;
  }

  function clampSpeed(state, t) {
    const cap = capAt(state, t);
    if (state.v > cap) state.v = cap;
    if (state.target > cap) state.target = cap;
  }

  function setD(state, d, t) {
    if (d > state.d) {
      state.d = d;
      state.reachedAt = Math.round(t);
    }
  }

  // 다음에 넘어야 할 장애물(없으면 null). dist = 지금 위치에서 장애물까지(m).
  function nextObstacle(state) {
    const ob = state.course && state.course[state.obsIdx];
    if (!ob) return null;
    return { type: ob.type, at: ob.at, len: ob.len, dist: ob.at - state.d };
  }

  function actionMode(state) {
    if (state.game !== 'obstacle') return 'idle';
    if (state.mud) return 'mud';
    const ob = nextObstacle(state);
    if (ob && ob.type !== 'mud' && ob.dist >= 0 && ob.dist <= P.JUMP_VIEW_M) return state.jumpFor === state.obsIdx ? 'ready' : 'jump';
    return 'idle';
  }

  function mudProgress(state) {
    return { k: state.mud ? state.mud.k : 0, need: P.MUD_NEED };
  }

  // 입력 종류: tap | left | right | action. 돌려주는 값은 피드백 이벤트 이름 배열.
  // 빈 배열은 무시된 입력이다(화면은 눌림 표시를 하지 않아도 된다). tangle·tooEarly는 무시됐지만 알려 줄 입력이다.
  function input(state, kind, tMs) {
    const t = num(tMs, state.t);
    if (state.game === 'tap') {
      if (kind !== 'tap') return [];
      if (t - state.lastTapMs < C.MIN_TAP_MS) return [];
      state.lastTapMs = t;
      state.taps += 1;
      state.target += gainOf(state);
      clampSpeed(state, t);
      return ['tap'];
    }

    if (kind === 'left' || kind === 'right') {
      // 진흙 속 발 입력은 무시한다(아무것도 바꾸지 않는다).
      if (state.mud) return [];
      // 30ms 규칙은 같은 버튼의 떨림에만 쓴다. 두 엄지로 거의 동시에 누른 왼발·오른발은 둘 다 받는다.
      if (t - state.footPressMs[kind] < C.MIN_TAP_MS) return [];
      state.footPressMs[kind] = t;
      // 같은 발 연속: 그 입력만 무시하고 알려 준다. 목표 속도·마지막 발은 그대로라 벌칙도 막힘도 없고,
      // 한 발만 누르는 사람은 계속 나아가지 않는다.
      if (state.lastFoot === kind) return ['tangle'];
      // 앞 걸음 바로 뒤(SIMUL_MS 안)에 온 다른 발: 두 발을 한 걸음으로 친다. 속도는 더하지 않고 마지막 발을 비워
      // 다음 발이 어느 쪽이든 걸음이 되게 한다(두 엄지 순서가 뒤바뀌어도 꼬임이 이어지지 않는다).
      if (state.lastFoot && t - state.lastStepMs < P.SIMUL_MS) {
        state.lastFoot = null;
        return ['step'];
      }
      state.lastStepMs = t;
      state.lastFoot = kind;
      state.taps += 1;
      state.target += gainOf(state);
      clampSpeed(state, t);
      return ['step'];
    }

    if (kind !== 'action') return [];

    // 점프·진흙 탈출을 누르러 엄지를 뗐다: 마지막 발을 비워 돌아온 발이 꼬임이 되지 않게 한다.
    state.lastFoot = null;

    if (state.mud) {
      if (t - state.mud.lastMs < P.MUD_TAP_MS) return [];
      state.mud.lastMs = t;
      if (state.mud.k >= P.MUD_NEED) return [];
      state.mud.k += 1;
      // 순간이동하지 않고 step에서 to까지 MUD_WADE_V로 헤쳐 나간다. 끝에 닿으면 step이 mudOut을 낸다.
      state.mud.to = state.mud.at + ((state.mud.end - state.mud.at) * state.mud.k) / P.MUD_NEED;
      return ['mudTap'];
    }

    // 점프: 버튼이 켜진 동안(JUMP_VIEW_M 안) 한 번 누르면 그 장애물을 넘는다. 장애물마다 처음 누른 한 번만 센다.
    // 퍼펙트 구간에서 처음 눌렀으면 바로 뛰고 넘을 때 부스터, 그 밖이면 예약해 두었다가 JUMP_AUTO_M에서 저절로 뛴다.
    if (state.miss && t - state.miss.t <= P.LATE_MS) {
      // 버튼이 켜져 있을 때 눌렀지만 손가락이 닿기 전에 장애물을 지났다: 벌칙을 지우고 통과로 친다.
      state.fallUntil = NEVER;
      state.splashUntil = NEVER;
      state.v = Math.max(state.v, state.miss.v);
      state.target = Math.max(state.target, state.miss.target);
      state.miss = null;
      state.jumpUntil = t + P.JUMP_MS;
      return ['clear'];
    }
    const ob = nextObstacle(state);
    if (!ob || ob.type === 'mud' || ob.dist < 0) return [];
    if (state.jumpFor === state.obsIdx) return [];
    if (ob.dist > P.JUMP_VIEW_M) {
      // 버튼이 켜지기 전: JUMP_BUFFER_M 안이면 담아 두었다가 켜지는 순간 예약(퍼펙트 아님), 더 멀면 '아직'만 알린다(벌칙 없음).
      if (ob.dist > P.JUMP_BUFFER_M) return ['tooEarly'];
      if (state.jumpBuf === state.obsIdx) return [];
      state.jumpBuf = state.obsIdx;
      return ['jumpBuffered'];
    }
    state.jumpFor = state.obsIdx;
    state.jumpPerfect = ob.dist >= P.JUMP_MIN_M && ob.dist <= P.JUMP_MAX_M;
    if (state.jumpPerfect || ob.dist <= P.JUMP_AUTO_M) state.jumpUntil = t + P.JUMP_MS;
    return [state.jumpPerfect ? 'jumpOk' : 'jumpReady'];
  }

  // 담아 둔 점프를 JUMP_VIEW_M에서 예약으로 바꾸고, 예약한 점프가 JUMP_AUTO_M에 오면 저절로 뛰는 모습을 보인다(통과 판정은 jumpFor로 한다).
  function autoJump(state, t, events) {
    if (state.jumpBuf === state.obsIdx && state.jumpFor !== state.obsIdx) {
      // 미리 눌러 담아 둔 점프: 버튼이 켜지는 거리(JUMP_VIEW_M)에 닿으면 예약으로 바꾼다. 퍼펙트는 아니다.
      const near = nextObstacle(state);
      if (near && near.dist <= P.JUMP_VIEW_M) {
        state.jumpFor = state.obsIdx;
        state.jumpPerfect = false;
        events.push('jumpReady');
      }
    }
    if (state.jumpFor !== state.obsIdx || t < state.jumpUntil) return;
    const ob = nextObstacle(state);
    if (ob && ob.type !== 'mud' && ob.dist >= 0 && ob.dist <= P.JUMP_AUTO_M) state.jumpUntil = t + P.JUMP_MS;
  }

  // 장애물 위치를 지났는지 확인하고 결과를 적용한다.
  function resolveObstacles(state, t, events) {
    for (;;) {
      const ob = state.course[state.obsIdx];
      if (!ob || state.mud || state.d < ob.at) return;
      if (ob.type === 'mud') {
        state.d = ob.at;
        state.v = 0;
        state.target = 0;
        state.mud = { k: 0, lastMs: NEVER, at: ob.at, end: ob.at + ob.len, to: ob.at };
        events.push('mudIn');
        return;
      }
      const jumping = state.jumpFor === state.obsIdx;
      const perfect = jumping && state.jumpPerfect;
      state.obsIdx += 1;
      state.jumpPerfect = false;
      if (perfect) {
        state.boostUntil = t + P.BOOST_MS;
        state.v += P.BOOST_DV;
        clampSpeed(state, t);
        events.push('boost');
      } else if (jumping) {
        events.push('clear');
      } else if (ob.type === 'hurdle') {
        state.miss = { type: ob.type, t, v: state.v, target: state.target };
        state.fallUntil = t + P.FALL_MS;
        clampSpeed(state, t);
        events.push('fall');
      } else {
        state.miss = { type: ob.type, t, v: state.v, target: state.target };
        state.splashUntil = t + P.SPLASH_MS;
        clampSpeed(state, t);
        events.push('splash');
      }
    }
  }

  // 진흙 속: 누른 만큼(to) 천천히 헤쳐 나가고, 네 번 다 누르고 끝에 닿으면 빠져나온다.
  function wade(state, t, h, events) {
    const m = state.mud;
    state.target = 0;
    if (state.d < m.to - 1e-9) {
      state.v = P.MUD_WADE_V;
      setD(state, Math.min(m.to, state.d + P.MUD_WADE_V * h), t);
    } else {
      state.v = 0;
    }
    if (m.k >= P.MUD_NEED && state.d >= m.end - 1e-9) {
      state.mud = null;
      state.obsIdx += 1;
      state.v = P.MUD_OUT_V;
      state.target = P.MUD_OUT_V;
      events.push('mudOut');
    }
  }

  // opts: {tMs(이 step이 끝난 시각, 판 시작부터 ms), remainingMs(남은 시간)}.
  function step(state, dtSec, opts) {
    const events = [];
    const o = opts || {};
    const dt = Math.min(P.MAX_DT, Math.max(0, num(dtSec, 0)));
    const tEnd = num(o.tMs, state.t + dt * 1000);
    if (o.remainingMs != null) state.remainingMs = num(o.remainingMs, null);
    let t = tEnd - dt * 1000;
    const n = Math.max(1, Math.ceil(dt / P.SUB_DT - 1e-9));
    const h = dt / n;
    for (let i = 0; i < n && dt > 0; i += 1) {
      t += h * 1000;
      if (state.mud) {
        wade(state, t, h, events);
        continue;
      }
      state.target *= Math.exp(-P.DECAY * h);
      state.v += (state.target - state.v) * Math.min(1, P.FOLLOW * h);
      clampSpeed(state, t);
      if (state.v < 1e-6) state.v = 0;
      if (state.target < 1e-6) state.target = 0;
      setD(state, state.d + state.v * h, t);
      if (state.game === 'obstacle') {
        autoJump(state, t, events);
        resolveObstacles(state, t, events);
      }
    }
    state.t = tEnd;
    return events;
  }

  return {
    C,
    rankRows,
    cutCount,
    safeRank,
    nextRound,
    roundLabel,
    cleanName,
    maxDistance,
    countLabel,
    startLabel,
    GO_LABEL,
    P,
    mulberry32,
    course,
    createRunner,
    input,
    step,
    actionMode,
    mudProgress,
    nextObstacle,
  };
});
