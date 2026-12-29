// 달리기 추첨 캔버스 그리기: 트랙·캐릭터·바나나 껍질·드론 카메라·코스 약도 띠.
// 브라우저(window.RaceRender)와 Node 테스트(require)가 같은 파일을 쓴다.
// 이름표 배치(layoutTags)와 반칙 연출(흐리게·빨간/노란 고리·큰 이름표·말풍선·작은 창 "현장 연결"·꽈당/슝/역전)도 그린다.
// 두 사람을 잇는 선·화살표·점선과 화면 위 자막 띠는 그리지 않는다. 큰 사건은 말풍선(layoutBubble)으로 알린다.
// 트랙 바깥은 관중석 대신 운동회 풍경(나무·꽃밭·천막·만국기 줄, 홈 직선 옆 응원 천막)으로 채운다.
// 순수 함수: droneCamera, baseSpan, colorFor, worldToScreen, layoutTags, tagFont, layoutBubble, stableBubble(말풍선 안정 — 주인공 따라가기),
//   bubbleTail, bubbleParts, runnerPose(관절 자세), strideRate, sceneryLayout(풍경 배치),
//   judgeLook(심판 자세·감시 빛·?/! 마크), judgeSpot(심판 고정 자리), runnerPoint(잔디 지름길 중이면 경로 위 자리). 무작위는 쓰지 않는다(같은 입력이면 같은 그림).
// 좌표: 월드는 m(course.js와 같음, y 아래로 커짐). 화면은 CSS 픽셀. 드론 느낌으로 세로를 TILT배 눌러 그린다.
// 말풍선 문장은 sound.js의 speechLine(음성과 같은 문장)을 쓴다. render.js가 먼저 실리므로 그릴 때 찾는다.
// 사람 몸은 공유 캐릭터 '꼬마 선수'(common/kid.js, 브라우저 전역 KidRunner)로 그린다. runnerPose의 관절 방향을
// KidRunner.fromJoints로 B 비율 관절로 바꿔 KidRunner.draw로 그리고, 바나나·카드·부스터 불꽃·심판 줄무늬는 그 위에 덧그린다.
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = factory(() => require('./sound.js'), require('../common/kid.js'));
  else root.RaceRender = factory(() => root.RaceSound || null, root.KidRunner);
})(typeof self !== 'undefined' ? self : this, function (getSound, Kid) {
  'use strict';

  const TILT = 0.8; // 세로 눌림(기울기 비율)
  const BODY = 1.8; // 캐릭터 키(m)
  const SPAN_MIN = 28; // 기본 보이는 범위 하한(m)
  const SPAN_MAX = 80; // 기본 보이는 범위 상한(m). 넓힐 때도 기본 범위가 이보다 작으면 이 값을 넘지 않는다
  const WIDEN = 1.25; // 앞쪽 절반이 안 들어올 때 넓히는 최대 배율
  const PACK = 0.6; // 선두 무리: 선두에서 보이는 범위 × 이 값 안의 사람
  const LEAD_PULL = 0.12; // 화면 중심을 진행 방향 앞쪽으로 당기는 양(보이는 범위 대비)
  const LEAD_GROUP = 5; // 선두 그룹: 달리는 사람 중 1~5위(결승 앞 선두 포커스, sim.js와 같은 기준)
  const FOLLOW_RATE = 3; // 따라가는 빠르기(1/초, 지수 감쇠)
  const MAX_PAN = 120; // 카메라 이동 최대 속력(m/초) — 한 프레임에 급히 뛰지 않게
  const MAX_ZOOM = 40; // 보이는 범위 변화 최대 속력(m/초)
  const WOBBLE = 0.12; // 드론 흔들림 크기(m)
  const FINISH_LOCK = 40; // 선두가 결승선 이 거리 안이면 결승선 고정
  const FINISH_AT = 0.75; // 결승선을 둘 화면 가로 위치
  const SPOT_ZOOM = 0.8; // 화면 안 스포트라이트 때 보이는 범위 배율
  const DT_MAX = 0.1; // 한 번에 진행하는 시간 상한(초)
  const STRIP_MIN = 70; // 코스 약도 띠 높이(px)
  const STRIP_MAX = 90;
  const DIM_ALPHA = 0.3; // 스포트라이트 중 나머지 사람 투명도
  const FOUL_RED = '#ff2d2d'; // 반칙한 사람 고리
  const VICTIM_YELLOW = '#ffd400'; // 당한 사람 고리
  const EFFECT_TIME = 0.9; // 꽈당·슝·역전 표시 시간(경기 초)
  const INSET_W = 0.28; // 작은 창 폭(캔버스 폭 비율)
  const INSET_TIME = 3.2; // 작은 창 보여 주는 시간(화면 초)
  const BUBBLE_TAIL_TIME = 0.5; // 말풍선: 사건 강조가 끝난 뒤 더 보이며 흐려지는 시간(경기 초)
  const BUBBLE_STEP = 0.015; // 말풍선 안정: 주인공 이동 말고 한 프레임(1/60초)에 더 움직이는 최대 거리(화면 높이 비율)
  const BUBBLE_REPICK = 0.4; // 말풍선 안정: 화면 밖·이름표 겹침이 이 시간(화면 초)을 넘게 이어지면 자리를 다시 고른다
  // 스포트라이트가 없는 큰 사건(역전·1등)이나 스포트라이트가 걸리지 않은 경우의 강조 시간(경기 초)
  const BUBBLE_BASE = { pull: 2.2, trip: 2.2, bananaSlip: 2.8, shortcut: 2, overtake: 2, finish: 2.5 };
  const BUBBLE_FONT_MIN = 20;
  const BUBBLE_FONT_MAX = 34;
  const VAR_SPAN = 7; // VAR 다시 보기 보이는 범위(m, 진행 방향)
  const VAR_BODY_ROOM = 2.4; // 다시 보기: 화면 높이 안에 키의 이 배수가 들어오게(좁은 화면에서 사람이 잘리지 않게)
  const VAR_LINE_AT = 0.62; // 다시 보기: 결승선을 둘 화면 가로 위치
  const VAR_BADGE_TEXT = 'VAR 판독 중';
  const VAR_BLINK = 0.18; // 배지 단계 테두리 깜빡임 반주기(화면 초)
  const VAR_RED = '#ff2d55'; // VAR 배지 테두리·결승선 세로선·1등 가슴 표시

  const SHORTS = '#2b2d42';
  const BANANA = '#ffd83a';
  const BANANA_EDGE = '#4a3500'; // 바나나·껍질 어두운 테두리
  const PEEL_YELLOW = '#f2c618';
  const BANANA_LEN = 0.35; // 손에 든 바나나 길이(m, 다 남았을 때 — 키의 약 1/5)
  const BANANA_MIN_PX = 6; // 손에 든 바나나 화면 최소 길이(px)
  const PEEL_W = 0.7; // 바닥 껍질 폭(m)
  const PEEL_MIN_PX = 16; // 바닥 껍질 화면 최소 폭(px)
  const THROW_TIME = 0.45; // 다 먹은 껍질을 휙 던지는 동작·포물선 시간(경기 초)
  const CLOSE_SPAN = 0.4; // 바나나 클로즈업 보이는 범위(기본 범위 대비)
  const CLOSE_MIN = 10; // 바나나 클로즈업 보이는 범위 하한(m)
  const CLOSE_RATE = 9; // 클로즈업으로 날아갈 때·돌아올 때 따라가는 빠르기(1/초)
  const CLOSE_PAN = 200; // 그때 이동 최대 속력(m/초)
  const CLOSE_ZOOM = 150; // 그때 보이는 범위 변화 최대 속력(m/초)
  const SLIP_FALL = 0.5; // 미끄러져 벌러덩 눕기까지(경기 초)
  const PEEL_FLY = 1.2; // 밟힌 껍질이 빙글 돌며 튀어 오르는 시간(경기 초)
  // 지름길 장면: 드론이 지름길 사람과 심판을 함께 담는다(기본 범위의 약 0.5배, 많아야 0.6배).
  // 다만 그 범위로는 두 사람을 함께 담을 수 없을 때(인원이 적어 기본 범위가 좁고, 사람이 경로 끝에 있을 때)는
  // 함께 담는 데 필요한 만큼만 넓힌다(사용자 요구 "그 사람과 심판을 함께" 우선).
  const SHORT_SPAN = 0.5;
  const SHORT_MAX = 0.6;
  // 지름길 클로즈업이 끝난 뒤(성공해 나옴·다시 트랙에 오름) 드론이 그 자리에 더 머무는 시간(경기 초).
  // 결과 말풍선("몰래 지름길 성공!")이 그 사람과 함께 보이게 한다(나오자마자 드론이 떠나 말풍선 주인이 화면 밖).
  const SHORTCUT_HOLD = 1.0;
  // 심판: 코너2 잔디 지름길 경로(course.shortcut) 가운데쯤의 고정 자리에 서 있다(지름길 쓰는 사람을 따라 옮기지 않음).
  const JUDGE_SCALE = 1.4; // 선수 키 대비 심판 키
  const JUDGE_MIN_PX = 26; // 심판 화면 키 하한(px) — 가장 높은 드론(50명)에서도 24px 이상
  const JUDGE_FALLBACK_P = 250; // 지름길 경로가 없는 코스일 때 심판 자리(진행 거리)
  const JUDGE_IN = 2.5; // 그때 안쪽 레인 선에서 잔디 안으로 들어간 거리(m)
  const CONE_SPREAD = (50 * Math.PI) / 180; // 감시 범위 빛이 벌어진 각도
  const CONE_REACH = 0.6; // 감시 빛 반지름(지름길 길이 대비)
  const CONE_RADIUS = 19.4; // 경로 길이를 모를 때 감시 빛 반지름(m, 기본 코스 경로 32.4m × 0.6)
  const CONE_MARGIN = 0.12; // 성공: 그 사람과 빛 가장자리 사이 여유(라디안)
  const CONE_FLASH = 0.7; // 걸린 순간 빨간 번쩍 시간(경기 초)
  // 감시 빛 색: 평소 노란 반투명(0.15~0.25), 걸린 순간 빨간빛.
  // 감시 빛 투명도는 설계 0.15~0.25 중 아래쪽(0.2는 클로즈업에서 트랙 위로 넓게 덮여 트랙이 주황빛으로 튐).
  const CONE_COLORS = Object.freeze({ watch: 'rgba(255, 226, 80, 0.16)', caught: 'rgba(255, 48, 36, 0.36)' });
  const CATCH_U = 0.5; // 걸리는 자리(경로 진행 비율 — sim.js SHORTCUT_CATCH와 같음). 걸리기 직전에 홱 돌아보려고 미리 안다
  const SHORTCUT_JOIN = 0.45; // 바깥 레인에서 들어선 사람이 경로에 다 오르는 자리(경로 진행 비율, CATCH_U보다 앞)
  const BACK_RUN_SPEED = 8; // 걸려서 경로를 거꾸로 달려 돌아갈 때 팔다리 동작 빠르기(m/초 기준)
  const SORRY_TEXT = '미안합니다!!'; // 걸린 사람 말풍선(sound.js SORRY_LINE이 없을 때)
  const LOOK_MAX = 1.1; // 두리번거리는 고개·몸 각도 한계(라디안, 트랙을 보는 방향 기준 좌우)
  const LOOK_SWEEP = [1.5, 2.5]; // 한쪽 끝에서 다른 쪽 끝까지 도는 시간(초)
  const LOOK_PAUSE = 0.35; // 가끔 멈칫하는 시간(초)
  const LOOK_SNAP = 0.18; // 걸렸을 때 홱 돌아보는 시간(초)
  const LOOK_BACK = 0.4; // 성공한 사람이 지나간 뒤 돌아보는 시간(초)
  const LOOK_PUZZLE = 1.4; // 돌아본 뒤 갸웃하는 시간(초)
  const LOOK_HOLD = 0.6; // 걸린 뒤 호루라기·카드를 더 들고 있는 시간(초)
  const LOOK_RELEASE = 0.6; // 다시 두리번거리기로 돌아가는 시간(초)

  function isNumber(value) {
    return typeof value === 'number' && Number.isFinite(value);
  }

  function clamp(value, min, max) {
    return value < min ? min : value > max ? max : value;
  }

  // 인원에 따른 기본 보이는 범위(진행 방향 길이, m). 인원이 많을수록 높이 나는 것처럼 넓다.
  function baseSpan(n) {
    const count = isNumber(n) && n > 0 ? n : 0;
    return clamp(24 + 1.1 * count, SPAN_MIN, SPAN_MAX);
  }

  // 셔츠 색. 같은 index는 같은 색, 인접 index는 색상이 황금각(약 137.5°)만큼 벌어지고 밝기도 다르다.
  function colorFor(index) {
    const i = isNumber(index) ? Math.abs(Math.floor(index)) : 0;
    const hue = Math.round((i * 137.508) % 360) % 360;
    const light = [50, 40, 60][i % 3];
    return 'hsl(' + hue + ', 72%, ' + light + '%)';
  }

  // 월드 좌표(m) → 화면 좌표(px). 화면은 회전하지 않고(북쪽 위) 세로를 TILT배 눌러 그린다.
  function worldToScreen(camera, x, y, viewW, viewH) {
    const s = camera.scale;
    return {
      x: viewW / 2 + (x - camera.x) * s,
      y: viewH / 2 + (y - camera.y) * s * TILT,
    };
  }

  function inView(camera, pt, viewW, viewH, margin) {
    const m = margin || 0;
    const sp = worldToScreen(camera, pt.x, pt.y, viewW, viewH);
    return sp.x >= -m && sp.x <= viewW + m && sp.y >= -m && sp.y <= viewH + m;
  }

  // 바나나 클로즈업 보이는 범위(m): 기본 범위의 0.4배, 최소 10m.
  function closeupSpan(n) {
    return Math.max(CLOSE_MIN, CLOSE_SPAN * baseSpan(n));
  }

  // bananaSlip 스포트라이트면 클로즈업 목표 {x, y, span, mode: 'closeup'}, 아니면 null.
  // 넘어진 사람(과 그 자리의 껍질)을 화면 가운데에 두고, 버린 사람이 범위 안이면 조금 당겨 함께 담는다.
  function closeupTarget(sp, runners, course, base, viewW, viewH) {
    if (!sp || sp.type !== 'bananaSlip' || sp.target == null) return null;
    const victim = runners.find((r) => r.id === sp.target);
    if (!victim) return null;
    const span = Math.max(CLOSE_MIN, CLOSE_SPAN * base);
    const v = runnerPoint(course, victim);
    // 발 밑보다 조금 위(몸 가운데)를 화면 가운데로.
    let x = v.x;
    let y = v.y - BODY * 0.3 / TILT;
    const owner = sp.actor != null && sp.actor !== sp.target ? runners.find((r) => r.id === sp.actor) : null;
    if (owner) {
      const a = runnerPoint(course, owner);
      const halfW = span / 2;
      const halfH = (span * viewH) / viewW / TILT / 2;
      const dx = a.x - v.x;
      const dy = a.y - v.y;
      // 넘어진 사람을 가운데에서 범위의 15% 넘게 옮기지 않고도 버린 사람이 화면 안(여백 두고)에 들어오면 담는다.
      const sx = clamp(dx / 2, -0.15 * span, 0.15 * span);
      const sy = clamp(dy / 2, -0.15 * span, 0.15 * span);
      if (Math.abs(dx - sx) <= halfW * 0.8 && Math.abs(dy - sy) <= halfH * 0.7) {
        x += sx;
        y += sy;
      }
    }
    return { x, y, span, mode: 'closeup' };
  }

  // ── 지름길 심판 ────────────────────────────────────────────

  function smooth01(k) {
    const v = clamp(k, 0, 1);
    return v * v * (3 - 2 * v);
  }

  // 각도를 -π~π로.
  function wrapAngle(a) {
    let v = (a + Math.PI) % (Math.PI * 2);
    if (v < 0) v += Math.PI * 2;
    return v - Math.PI;
  }

  // 결정적인 0~1 값(시드 없는 고정 무늬).
  function hash01(k) {
    const v = Math.sin(k * 12.9898 + 78.233) * 43758.5453;
    return v - Math.floor(v);
  }

  // 코너2 잔디 지름길 경로(course.shortcut — course.js shortcutPath와 같은 값). 없으면 null.
  function grassPath(course) {
    const s = course && course.shortcut;
    return s && s.in && s.out && isNumber(s.in.x) && isNumber(s.out.x) ? s : null;
  }

  // 홈 직선(코스 마지막 구간) 시작 진행 거리. 구간을 모르면 결승 100m 전.
  function homeStart(course) {
    const len = isNumber(course.length) ? course.length : 400;
    const seg = typeof course.segmentAt === 'function' ? course.segmentAt(Math.max(0, len - 1e-6)) : null;
    return seg && isNumber(seg.from) ? seg.from : len - 100;
  }

  // 사람의 그릴 자리 {x, y, heading}(순수 함수). 잔디 지름길 중이면(runner.shortcut.u) 경로 in→out 직선 위 점,
  // 걸려서 돌아가는 중(phase 'back')이면 거꾸로 향한다. 아니면 트랙 위(course.pointAt).
  function runnerPoint(course, r) {
    const sc = r && r.shortcut;
    const path = sc && isNumber(sc.u) ? grassPath(course) : null;
    if (!path) return course.pointAt(r.p, r.lat);
    const u = clamp(sc.u, 0, 1);
    const h = Math.atan2(path.out.y - path.in.y, path.out.x - path.in.x);
    // 바깥 레인에서 들어서면 순간이동하지 않게, 있던 레인에서 경로까지 비스듬히 달려 들어간다(걸리는 자리 전에 경로에 오른다).
    let dx = 0;
    let dy = 0;
    if (sc.phase === 'cross' && u < SHORTCUT_JOIN && isNumber(sc.fromP) && isNumber(sc.fromLat)) {
      const from = course.pointAt(sc.fromP, sc.fromLat);
      const k = u / SHORTCUT_JOIN;
      const left = 1 - k * k * (3 - 2 * k);
      dx = (from.x - path.in.x) * left;
      dy = (from.y - path.in.y) * left;
    }
    return {
      x: path.in.x + (path.out.x - path.in.x) * u + dx,
      y: path.in.y + (path.out.y - path.in.y) * u + dy,
      heading: sc.phase === 'back' ? h + Math.PI : h,
    };
  }

  // 그리기용 속력: 걸려서 경로를 거꾸로 달려 돌아가는 동안 경기의 진행 속력은 0이지만 달리는 동작을 보인다.
  function drawSpeed(r) {
    if (r && r.shortcut && r.shortcut.phase === 'back') return BACK_RUN_SPEED;
    return r ? r.speed : 0;
  }

  // 지름길 경로가 없는 코스: 코너2 잔디 위 자리(진행 거리 p) → {x, y, base}.
  function judgeAt(course, p) {
    const q = course.pointAt(p, 0);
    // 진행 방향의 왼쪽(시계 반대로 돌므로 안쪽 잔디)
    const nx = Math.sin(q.heading);
    const ny = -Math.cos(q.heading);
    return { x: q.x + nx * JUDGE_IN, y: q.y + ny * JUDGE_IN, base: Math.atan2(-ny, -nx) };
  }

  // 심판 고정 자리 {x, y, base, p, reach}(순수 함수). 경로 가운데쯤(course.shortcut.judge)에 경기 내내 서 있다.
  // base는 경로(트랙 쪽)를 바라보는 방향(월드 라디안), reach는 감시 빛 반지름(m, 경로 길이의 0.6배).
  // shot·time은 예전 호출 모양을 위해 받지만 쓰지 않는다(지름길 쓰는 사람을 따라 옮기지 않음).
  function judgeSpot(course) {
    const path = grassPath(course);
    if (path && path.judge && isNumber(path.judge.x)) {
      const mx = (path.in.x + path.out.x) / 2;
      const my = (path.in.y + path.out.y) / 2;
      const len = isNumber(path.length) ? path.length : Math.hypot(path.out.x - path.in.x, path.out.y - path.in.y);
      return {
        x: path.judge.x,
        y: path.judge.y,
        base: Math.atan2(my - path.judge.y, mx - path.judge.x),
        p: isNumber(path.in.p) && isNumber(path.out.p) ? (path.in.p + path.out.p) / 2 : JUDGE_FALLBACK_P,
        reach: CONE_REACH * len,
      };
    }
    return Object.assign(judgeAt(course, JUDGE_FALLBACK_P), { p: JUDGE_FALLBACK_P, reach: CONE_RADIUS });
  }

  // 심판에서 본 (x, y) 쪽 각도(base 기준, -π~π).
  function judgeDir(jd, x, y) {
    return wrapAngle(Math.atan2(y - jd.y, x - jd.x) - jd.base);
  }

  // 평소 두리번거리기: 왼쪽 끝 ↔ 오른쪽 끝을 1.5~2.5초에 한 번씩 천천히 돌고, 가끔 가운데쯤에서 멈칫한다.
  function wanderLook(time) {
    let t = isNumber(time) && time > 0 ? time : 0;
    let k = 0;
    for (;;) {
      const dur = LOOK_SWEEP[0] + (LOOK_SWEEP[1] - LOOK_SWEEP[0]) * hash01(k);
      const pause = hash01(k + 101) < 0.35;
      const total = dur + (pause ? LOOK_PAUSE : 0);
      if (t < total || k > 100000) {
        const from = k % 2 ? LOOK_MAX : -LOOK_MAX;
        const to = -from;
        let e;
        if (!pause) e = smooth01(t / dur);
        else {
          const mid = 0.35 + 0.3 * hash01(k + 202); // 멈칫하는 자리(0~1)
          const d1 = dur * mid;
          if (t < d1) e = mid * smooth01(t / d1);
          else if (t < d1 + LOOK_PAUSE) e = mid;
          else e = mid + (1 - mid) * smooth01((t - d1 - LOOK_PAUSE) / (dur - d1));
        }
        return from + (to - from) * e;
      }
      t -= total;
      k += 1;
    }
  }

  // 심판 자세(순수 함수). time: 경기 초. reach: 감시 빛 반지름(m, 없으면 기본 코스 값).
  // shortcut: {start(들어섬), until(끝 — 나옴/다시 오름), result('caught'|'success'), dir, at, enter} 또는 null.
  //   dir: 심판에서 지금 그 사람 쪽 각도(경로를 바라보는 방향 0 기준, 라디안). enter: 들어가는 점 쪽 각도(성공에서 씀, 없으면 dir).
  //   at: 걸린 순간(걸림에서만, 없으면 start, 아직 모르면 Infinity).
  // → {angle(같은 기준, 왼쪽 -/오른쪽 +), whistle, card, tilt(갸웃 0~1), cone {angle, spread, radius}, mark('?'|'!'|null),
  //    binoculars(쌍안경을 눈에 댐), flash(걸린 순간 빨간 번쩍 1→0)}. 감시 빛(cone)은 고개 방향을 따라 잔디 위를 좌우로 쓴다.
  // 지름길 없음: 쌍안경으로 두리번, 마크 없음.
  // 걸림: 들어서면 "?" → 걸리기 직전 홱 돌아보고(LOOK_SNAP) 걸린 순간부터 빛이 그 사람을 비춤("!", 빨간 번쩍, 쌍안경을 내리고 호루라기·노란 카드).
  // 성공: "?"인 채로 그 사람이 지나가는 동안(start~until) 빛은 늘 그 사람 옆(앞이나 뒤)을 비춘다 — 한 발씩 놓친다.
  //       지나간 뒤 돌아보고 갸웃하며 "?"가 사라진다.
  function judgeLook(time, shortcut, reach) {
    const t = isNumber(time) ? time : 0;
    const wander = wanderLook(t);
    const radius = isNumber(reach) && reach > 0 ? reach : CONE_RADIUS;
    const out = { angle: wander, whistle: false, card: false, tilt: 0, cone: null, mark: null, binoculars: true, flash: 0 };
    const done = () => {
      out.cone = { angle: out.angle, spread: CONE_SPREAD, radius };
      return out;
    };
    const s = shortcut;
    if (!s || !isNumber(s.start) || t < s.start) return done();
    const until = isNumber(s.until) ? s.until : s.start + 2;
    const dir = isNumber(s.dir) ? clamp(s.dir, -Math.PI, Math.PI) : 0;
    if (s.result === 'caught') {
      const at = s.at === undefined || s.at === null || Number.isNaN(s.at) ? s.start : Math.max(s.start, s.at);
      if (t < at - LOOK_SNAP) {
        out.mark = '?';
        return done();
      }
      const end = Math.max(until, at) + LOOK_HOLD;
      if (t > end + LOOK_RELEASE) return done();
      if (t < at) out.angle = wander + (dir - wander) * smooth01((t - (at - LOOK_SNAP)) / LOOK_SNAP);
      else if (t <= end) out.angle = dir;
      else out.angle = dir + (wander - dir) * smooth01((t - end) / LOOK_RELEASE);
      out.mark = t < at ? '?' : t <= end ? '!' : null;
      out.whistle = t >= at && t <= end;
      out.card = t >= at + 0.3 && t <= end;
      out.binoculars = !(t >= at && t <= end);
      out.flash = t >= at && t < at + CONE_FLASH ? 1 - (t - at) / CONE_FLASH : 0;
      return done();
    }
    if (s.result !== 'success') return done();
    // 빛을 그 사람 어느 쪽에 둘지: 들어선 순간 고개가 있던 쪽(들어가는 점 기준). 그쪽으로 밀어 그 사람이 빛 밖에 있게 한다.
    const need = CONE_SPREAD / 2 + CONE_MARGIN;
    const enter = isNumber(s.enter) ? s.enter : dir;
    const w0 = wanderLook(s.start);
    const side = w0 > enter ? 1 : w0 < enter ? -1 : enter <= 0 ? 1 : -1;
    const push = (w) => (side > 0 ? Math.max(w, dir + need) : Math.min(w, dir - need));
    if (t <= until) {
      out.angle = push(wander);
      out.mark = '?';
      return done();
    }
    const after = t - until;
    const end = LOOK_BACK + LOOK_PUZZLE;
    if (after > end + LOOK_RELEASE) return done();
    if (after <= end) {
      const from = push(wanderLook(until));
      out.angle = from + (dir - from) * smooth01(after / LOOK_BACK);
      if (after > LOOK_BACK) out.tilt = Math.min(1, 2 * Math.sin((Math.PI * (after - LOOK_BACK)) / LOOK_PUZZLE));
      out.mark = '?';
      out.binoculars = false;
    } else {
      out.angle = dir + (wander - dir) * smooth01((after - end) / LOOK_RELEASE);
    }
    return done();
  }

  // shortcut 스포트라이트일 때 심판 자리 {x, y, base, p, reach}(카메라가 담는 자리와 같음), 아니면 null(순수 함수).
  // 심판은 고정 자리라 지름길 쓰는 사람·시각과 상관없이 같다.
  function shortcutJudge(sp, runners, course) {
    if (!sp || sp.type !== 'shortcut' || sp.actor == null || !Array.isArray(runners)) return null;
    const runner = runners.find((r) => r && r.id === sp.actor);
    if (!runner) return null;
    return judgeSpot(course);
  }

  // 지름길 스포트라이트에서 지금 담을 사람(순수 함수): 잔디 위의 사람 중 걸릴(걸린) 사람 먼저, 없으면 먼저 들어선 사람,
  // 그 사람이 이미 트랙으로 돌아갔으면 겹쳐 들어서 아직 잔디 위인 사람. 아무도 잔디 위가 아니면 null. 심판도 이 사람을 본다.
  function shortcutFocus(sp, runners) {
    if (!sp || sp.type !== 'shortcut' || sp.actor == null || !Array.isArray(runners)) return null;
    const cands = [{ actor: sp.actor, result: sp.result }].concat(Array.isArray(sp.others) ? sp.others : []);
    let pick = null;
    let pickResult = null;
    for (const c of cands) {
      const r = runners.find((x) => x && x.id === c.actor);
      if (!r || !r.shortcut) continue;
      const result = r.shortcut.result === 'caught' || r.shortcut.result === 'success' ? r.shortcut.result : c.result;
      if (!pick || (result === 'caught' && pickResult !== 'caught')) {
        pick = r;
        pickResult = result;
      }
    }
    return pick;
  }

  // shortcut 스포트라이트면 지름길 목표 {x, y, span, mode: 'shortcut', judge}, 아니면 null.
  // 그 사람(몸 전체)과 심판(몸·머리 위 표시까지)을 함께 담는 가장 작은 범위(기본의 0.5배 이상, 0.6배 이하, 최소 10m).
  // 그 범위로 함께 담을 수 없으면 필요한 만큼만 넓힌다. 겹쳐 들어선 사람(others)이 아직 잔디 위면 함께 담는다(범위는 늘리지 않음).
  function shortcutTarget(sp, runners, course, base, viewW, viewH) {
    if (!sp || sp.type !== 'shortcut' || sp.actor == null) return null;
    const main = runners.find((r) => r.id === sp.actor);
    if (!main) return null;
    const others = Array.isArray(sp.others) ? sp.others : [];
    const runner = shortcutFocus(sp, runners) || main;
    const judge = judgeSpot(course);
    const q = runnerPoint(course, runner);
    const boxOf = (list) => {
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const b of list) {
        minX = Math.min(minX, b.x - b.side);
        maxX = Math.max(maxX, b.x + b.side);
        minY = Math.min(minY, b.y - b.up);
        maxY = Math.max(maxY, b.y + b.down);
      }
      return { minX, maxX, minY, maxY, need: Math.max(maxX - minX, ((maxY - minY) * viewW * TILT) / viewH) };
    };
    // 사람: 머리(키 / TILT) 위 조금, 심판: 키 1.4배와 머리 위 눈·?/! 표시까지.
    const must = [
      // 잔디 위 사람은 빠르게 움직이므로(따라가기가 약 0.1초 늦음) 위아래 여유를 더 둔다.
      { x: q.x, y: q.y, side: 1.6, up: BODY / TILT + 1.6, down: 1.6 },
      { x: judge.x, y: judge.y, side: 1.6, up: (BODY * JUDGE_SCALE + 1.4) / TILT, down: 0.6 },
    ];
    let box = boxOf(must);
    const lo = Math.max(CLOSE_MIN, SHORT_SPAN * base);
    const hi = Math.max(CLOSE_MIN, SHORT_MAX * base);
    if (others.length) {
      const extra = must.slice();
      for (const o of [{ actor: sp.actor }].concat(others)) {
        const r = runners.find((x) => x.id === o.actor);
        if (!r || !r.shortcut || r === runner) continue;
        const pt = runnerPoint(course, r);
        extra.push({ x: pt.x, y: pt.y, side: 1.2, up: BODY / TILT + 0.6, down: 0.6 });
      }
      const all = boxOf(extra);
      if (all.need * 1.08 <= Math.max(hi, box.need * 1.08)) box = all;
    }
    // 0.5~0.6배 안에서 함께 담을 수 있으면 그만큼, 아니면 함께 담는 데 필요한 만큼(더 넓히지 않음).
    const span = Math.max(lo, box.need * 1.08);
    return { x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2, span, mode: 'shortcut', judge };
  }

  // 카메라가 가려는 곳 {x, y, span, mode}.
  function cameraTarget(o, runners, course, base, viewW, viewH) {
    const len = isNumber(course.length) ? course.length : 400;
    const ahead = (pt, amount) => ({
      x: pt.x + Math.cos(pt.heading) * amount,
      y: pt.y + Math.sin(pt.heading) * amount,
    });

    if (!runners.length) {
      const pt = course.pointAt(0, 0.5);
      return { x: pt.x, y: pt.y, span: base, mode: 'pack' };
    }

    // 바나나 껍질 넘어짐: 드론이 넘어진 사람에게 날아가 클로즈업(화면 밖이어도, 따라가기·결승선 고정보다 먼저).
    // 스포트라이트가 끝나면 원래(따라가기·결승선·선두 무리)로 돌아간다.
    const close = closeupTarget(o.spotlight, runners, course, base, viewW, viewH);
    if (close) return close;
    // 잔디 지름길: 같은 방식으로 드론이 그 사람에게 가서 심판과 함께 담고, 잔디를 가로지르는 동안 따라간다.
    const shortcut = shortcutTarget(o.spotlight, runners, course, base, viewW, viewH);
    if (shortcut) return shortcut;

    // 순위판에서 고른 사람 따라가기.
    if (o.follow != null) {
      const f = runners.find((r) => r.id === o.follow);
      if (f) {
        const c = ahead(runnerPoint(course, f), base * LEAD_PULL);
        return { x: c.x, y: c.y, span: base, mode: 'follow' };
      }
    }

    // 선두가 결승선 40m 안: 결승선을 화면 가로 3/4에 두고 멈춘다(마지막 사람까지).
    let lead = -Infinity;
    for (const r of runners) if (isNumber(r.p) && r.p > lead) lead = r.p;
    // 결승선 앞 40m가 화면에 들어오도록 범위를 넓힌다(기본 범위가 더 넓으면 그대로).
    if (lead >= len - FINISH_LOCK) {
      const f = course.pointAt(len, 0.5);
      const span = Math.max(base, (FINISH_LOCK + 4) / FINISH_AT);
      const shift = (FINISH_AT - 0.5) * span;
      return {
        x: f.x - Math.cos(f.heading) * shift,
        y: f.y - Math.sin(f.heading) * shift,
        span,
        mode: 'finish',
      };
    }

    // 화면 안 스포트라이트: 두 사람 가운데로 다가가며 확대.
    const sp = o.spotlight;
    const cur = o.current;
    if (sp && cur && isNumber(cur.scale)) {
      const ids = [sp.actor, sp.target].filter((id) => id != null);
      const who = ids.map((id) => runners.find((r) => r.id === id)).filter(Boolean);
      if (who.length) {
        const pts = who.map((r) => runnerPoint(course, r));
        if (pts.every((pt) => inView(cur, pt, viewW, viewH, 0))) {
          let x = 0;
          let y = 0;
          for (const pt of pts) {
            x += pt.x / pts.length;
            y += pt.y / pts.length;
          }
          return { x, y, span: base * SPOT_ZOOM, mode: 'spotlight' };
        }
      }
    }

    // 선두 무리 따라가기.
    let active = runners.filter((r) => !r.finished);
    if (!active.length) active = runners.slice();
    active.sort((a, b) => b.p - a.p || a.id - b.id);
    const leadP = active[0].p;
    // 결승 앞 선두 포커스: 선두가 홈 직선에 들어선 뒤에는 선두 그룹(1~5위)만 담는다.
    const home = leadP >= homeStart(course);
    const pool = home ? active.slice(0, LEAD_GROUP) : active;
    const group = pool.filter((r) => r.p >= leadP - PACK * base);
    let gx = 0;
    let gy = 0;
    for (const r of group) {
      const pt = runnerPoint(course, r);
      gx += pt.x / group.length;
      gy += pt.y / group.length;
    }
    // 무리 평균과 선두의 가운데(선두가 화면 밖으로 빠지지 않게).
    const leadPt = runnerPoint(course, active[0]);
    gx = (gx + leadPt.x) / 2;
    gy = (gy + leadPt.y) / 2;
    const lp = course.pointAt(leadP, 0.5);
    const fx = Math.cos(lp.heading) * base * LEAD_PULL;
    const fy = Math.sin(lp.heading) * base * LEAD_PULL;

    // 앞쪽 절반(홈 직선 뒤에는 선두 그룹)이 기본 범위에 다 들어오는지.
    const front = home ? pool : active.slice(0, Math.ceil(active.length / 2));
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const r of front) {
      const pt = runnerPoint(course, r);
      minX = Math.min(minX, pt.x);
      maxX = Math.max(maxX, pt.x);
      minY = Math.min(minY, pt.y);
      maxY = Math.max(maxY, pt.y);
    }
    const need = Math.max(maxX - minX + 4, ((maxY - minY + 3) * viewW * TILT) / viewH);
    if (need <= base) return { x: gx + fx, y: gy + fy, span: base, mode: 'pack' };
    const span = Math.min(need, base * WIDEN, Math.max(base, SPAN_MAX));
    return { x: gx + fx, y: gy + fy, span, mode: 'pack' };
  }

  // 드론 카메라(순수 함수). current는 지난 프레임의 결과(없으면 바로 목표 자리).
  // → {x, y, scale, heading, span, bx, by, t, wobble, mode}. scale은 px/m, heading은 언제나 0(북쪽 위).
  function droneCamera(options) {
    const o = options || {};
    const course = o.course;
    if (!course || typeof course.pointAt !== 'function') throw new Error('course가 필요합니다');
    const runners = Array.isArray(o.runners) ? o.runners.filter((r) => r && isNumber(r.p)) : [];
    const n = isNumber(o.n) ? o.n : runners.length;
    const viewW = isNumber(o.viewW) && o.viewW > 0 ? o.viewW : 1;
    const viewH = isNumber(o.viewH) && o.viewH > 0 ? o.viewH : 1;
    const dt = clamp(isNumber(o.dt) ? o.dt : 0, 0, DT_MAX);
    const cur = o.current && isNumber(o.current.bx) && isNumber(o.current.span) ? o.current : null;
    const base = baseSpan(n);
    const target = cameraTarget({ follow: o.follow, spotlight: o.spotlight, current: cur, time: o.time }, runners, course, base, viewW, viewH);
    const wobbleTarget = target.mode === 'finish' ? 0 : 1;

    let bx;
    let by;
    let span;
    let t;
    let wobble;
    // 클로즈업으로 날아갈 때와 끝나고 선두 무리로 돌아올 때(도착할 때까지)는 빠르게(약 0.5초), 그래도 프레임마다 이어지게.
    let fast = target.mode === 'closeup' || target.mode === 'shortcut';
    if (!cur) {
      bx = target.x;
      by = target.y;
      span = target.span;
      t = 0;
      wobble = wobbleTarget;
      fast = false;
    } else {
      if (!fast && cur.fast) {
        // 무리가 달리는 동안 빠른 따라가기의 뒤처짐(약 1m)보다 넉넉한 거리에서 보통 빠르기로 넘어간다.
        const far = Math.hypot(target.x - cur.bx, target.y - cur.by) > 1.5 || Math.abs(target.span - cur.span) > 1;
        fast = far;
      }
      const a = 1 - Math.exp(-(fast ? CLOSE_RATE : FOLLOW_RATE) * dt);
      let dx = (target.x - cur.bx) * a;
      let dy = (target.y - cur.by) * a;
      const d = Math.hypot(dx, dy);
      const lim = (fast ? CLOSE_PAN : MAX_PAN) * dt;
      if (d > lim) {
        dx *= lim / d;
        dy *= lim / d;
      }
      bx = cur.bx + dx;
      by = cur.by + dy;
      const zlim = (fast ? CLOSE_ZOOM : MAX_ZOOM) * dt;
      span = cur.span + clamp((target.span - cur.span) * a, -zlim, zlim);
      t = (isNumber(cur.t) ? cur.t : 0) + dt;
      const w = isNumber(cur.wobble) ? cur.wobble : wobbleTarget;
      wobble = w + clamp(wobbleTarget - w, -dt, dt);
    }
    const wx = WOBBLE * wobble * (Math.sin(t * 0.9) + 0.5 * Math.sin(t * 2.3 + 1));
    const wy = WOBBLE * wobble * (Math.sin(t * 0.7 + 2) + 0.5 * Math.sin(t * 1.9));
    return {
      x: bx + wx,
      y: by + wy,
      scale: viewW / span,
      heading: 0,
      span,
      bx,
      by,
      t,
      wobble,
      mode: target.mode,
      fast,
    };
  }

  // 코스 약도 띠 높이(px).
  function stripHeight(height) {
    return clamp(Math.round(height * 0.08), STRIP_MIN, STRIP_MAX);
  }

  // 코스 약도 구간 이름 글자(px): 캔버스 폭에 비례(폭/80). 12px 아래로 줄이지 않고 띠 높이의 24%를 넘지 않는다.
  function stripFont(width, height) {
    return Math.round(clamp(width / 80, 12, Math.max(12, height * 0.24)));
  }

  // ── 이름표 배치 ────────────────────────────────────────────

  const TAG_LEVELS = 3; // 위로 쌓기 최대 단수
  const TAG_GAP = 3; // 이름표 사이 여백(px)
  const TAG_ALL_NAMES = 14; // 이 인원 이하이면 모두 이름
  const TAG_BIG = 1.3; // 스포트라이트 이름표 글자 배율
  const TAG_DIM_ALPHA = 0.35; // 화면 안 스포트라이트 중 나머지 이름표 불투명도
  const TAG_FONT_PER_W = 30; // 이름표 글자 상한 = 화면 폭 / 이 값(좁은 화면에서만 걸린다)
  const TAG_MIN_FONT = 11; // 좁은 화면에서 줄여도 이 아래로는 줄이지 않는다

  // 인원에 따른 이름표 글자 크기(px). 2명 22px → 50명 14px.
  function tagFont(n) {
    const count = isNumber(n) && n > 0 ? n : 2;
    return clamp(Math.round(22 - ((count - 2) * 8) / 48), 14, 22);
  }

  // 글자 폭 추정(측정 함수가 없을 때). 한글 등 넓은 글자는 글자 크기만큼, 나머지는 0.6배.
  function estimateWidth(text, font) {
    let w = 0;
    for (const ch of String(text)) w += ch.codePointAt(0) >= 0x2e80 ? font : font * 0.6;
    return w;
  }

  function overlaps(a, b, gap) {
    return a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;
  }

  // 이름표 배치(순수 함수). items: [{id, x, y(머리 꼭대기 화면 좌표), depth?(발 화면 y, 클수록 카메라에 가까움),
  //   name, bib, color}]. opts: {spot: [id], leaders: [id], count(경기 인원), viewW, measure(text, fontPx),
  //   avoid: [{x, y, w, h}](이름표가 들어가지 않을 사각형 — 떠 있는 말풍선)}.
  // → [{id, kind('name'|'bib'|'none'), text, x, y, w, h, font, level, dx, line, ax, ay, color, big, order}]
  //   (입력 순서와 같은 길이·순서). 이름표끼리(none 제외) 겹치지 않는다. 같은 입력이면 같은 배치.
  // 우선순위: 스포트라이트 두 사람 → 선두 3명 → 카메라에 가까운 순. 머리 위 기본 자리에서 겹치면 위로 쌓고(최대 3단)
  // 옆으로 비킨다. 자리가 없으면 등번호 칩. 14명 이하와 스포트라이트는 언제나 이름이다.
  function layoutTags(items, opts) {
    const o = opts || {};
    const list = Array.isArray(items) ? items.filter((it) => it && isNumber(it.x) && isNumber(it.y)) : [];
    const spot = Array.isArray(o.spot) ? o.spot.filter((id) => id != null) : [];
    const leaders = Array.isArray(o.leaders) ? o.leaders.filter((id) => id != null) : [];
    const count = isNumber(o.count) && o.count > 0 ? o.count : list.length;
    const allNames = list.length <= TAG_ALL_NAMES;
    const font = isNumber(o.font) ? o.font : tagFont(count);
    const measure = typeof o.measure === 'function' ? o.measure : estimateWidth;
    const viewW = isNumber(o.viewW) && o.viewW > 0 ? o.viewW : null;
    // 이름표가 피할 사각형(떠 있는 말풍선 자리 — 말풍선이 자리를 지키고 이름표가 비킨다).
    const blocked = (Array.isArray(o.avoid) ? o.avoid : []).filter(
      (r) => r && isNumber(r.x) && isNumber(r.y) && isNumber(r.w) && isNumber(r.h),
    );

    const rankOf = (it) => {
      const s = spot.indexOf(it.id);
      if (s >= 0) return s;
      const l = leaders.indexOf(it.id);
      if (l >= 0 && l < 3) return 10 + l;
      return 100;
    };
    const sorted = list
      .map((it, i) => ({ it, i, rank: rankOf(it), depth: isNumber(it.depth) ? it.depth : it.y }))
      .sort((a, b) => a.rank - b.rank || b.depth - a.depth || a.it.id - b.it.id || a.i - b.i);

    const placed = [];
    const out = new Array(list.length);

    // 머리 위 자리 후보: 옆으로 비키는 정도(|dx|)가 작은 것부터, 같은 dx에서는 아래 단부터.
    function tryPlace(ax, ay, w, h, maxStep) {
      for (let step = 0; step <= maxStep; step++) {
        const signs = step === 0 ? [0] : [-1, 1];
        for (let level = 0; level < TAG_LEVELS; level++) {
          for (const sign of signs) {
            const dx = sign * step * 0.5 * (w + TAG_GAP);
            let x = ax - w / 2 + dx;
            if (viewW != null && w < viewW) x = clamp(x, 0, viewW - w);
            const y = ay - 4 - h - level * (h + TAG_GAP);
            const rect = { x, y, w, h };
            if (placed.every((p) => !overlaps(rect, p, TAG_GAP)) && blocked.every((p) => !overlaps(rect, p, 0))) {
              return { x, y, level, dx: x - (ax - w / 2) };
            }
          }
        }
      }
      return null;
    }

    sorted.forEach((entry, order) => {
      const it = entry.it;
      const isSpot = entry.rank < 10;
      const mustName = isSpot || allNames;
      const f = isSpot ? Math.round(font * TAG_BIG) : font;
      const name = String(it.name == null ? '' : it.name);
      const nh = Math.round(f * 1.45);
      const nw = Math.ceil(measure(name, f) + f * 0.9);
      let kind = 'name';
      let w = nw;
      let h = nh;
      let usedFont = f;
      let text = name;
      let spotAt = tryPlace(it.x, it.y, nw, nh, mustName ? 6 : 2);
      if (!spotAt && mustName) {
        for (let step = 8; !spotAt && step <= 400; step *= 2) spotAt = tryPlace(it.x, it.y, nw, nh, step);
      }
      if (!spotAt) {
        kind = 'bib';
        usedFont = Math.max(10, Math.round(font * 0.8));
        text = String(it.bib == null ? '' : it.bib);
        h = Math.round(usedFont * 1.35);
        w = Math.ceil(Math.max(h, measure(text, usedFont) + usedFont * 0.7));
        spotAt = tryPlace(it.x, it.y, w, h, 4);
      }
      const tag = {
        id: it.id,
        kind: spotAt ? kind : 'none',
        text,
        x: spotAt ? spotAt.x : it.x - w / 2,
        y: spotAt ? spotAt.y : it.y - 4 - h,
        w,
        h,
        font: usedFont,
        level: spotAt ? spotAt.level : 0,
        dx: spotAt ? spotAt.dx : 0,
        line: !!spotAt && (spotAt.level > 0 || Math.abs(spotAt.dx) > 0.5),
        ax: it.x,
        ay: it.y,
        color: it.color,
        big: isSpot,
        order,
      };
      if (spotAt) placed.push(tag);
      out[entry.i] = tag;
    });
    return out;
  }

  // ── 말풍선 ────────────────────────────────────────────────

  // ── 작은 창 "현장 연결" 자리 ─────────────────────────────────

  const INSET_NARROW = 900; // 드론 화면 폭이 이보다 좁으면(휴대폰·세로 태블릿) 작은 창을 크게
  const INSET_MIN_FONT = 12; // 좁은 화면 작은 창 안 글자 최소 크기(px)

  // 작은 창 자리와 크기(순수 함수). W·H: 드론 화면 폭·높이. → {x, y, w, h, narrow}.
  // 폭 900px 이상이면 지금 그대로(왼쪽 위, 폭 = 캔버스 폭 × 0.28). 좁으면 위쪽 가운데에 양옆 8px만 남긴 폭,
  // 높이는 화면 높이의 약 45%(최소 180px, 화면 밖으로는 나가지 않음).
  function insetRect(W, H) {
    const vw = isNumber(W) && W > 0 ? W : 1;
    const vh = isNumber(H) && H > 0 ? H : 1;
    if (vw >= INSET_NARROW) {
      const w = Math.max(120, Math.round(vw * INSET_W));
      return { x: 10, y: 10, w, h: Math.round(w * 0.62), narrow: false };
    }
    const m = 8;
    const w = Math.max(1, Math.round(vw - 2 * m));
    const h = Math.max(1, Math.min(Math.max(180, Math.round(vh * 0.45)), Math.round(vh - 2 * m)));
    return { x: Math.round((vw - w) / 2), y: m, w, h, narrow: true };
  }

  // 말풍선 글자 크기(px). 화면 폭에 맞춰 20~34px.
  function bubbleFont(viewW) {
    return clamp(Math.round((isNumber(viewW) ? viewW : 0) / 48), BUBBLE_FONT_MIN, BUBBLE_FONT_MAX);
  }

  // 문장을 조각 [{text, color|null, name}]으로 나눈다. people: [{name, color}] — 문장 안의 이름은 그 사람 셔츠 색.
  // 긴 이름부터 찾는다(한 이름이 다른 이름을 품어도 바르게).
  function bubbleParts(text, people) {
    const s = String(text == null ? '' : text);
    const list = (Array.isArray(people) ? people : [])
      .filter((p) => p && p.name != null && String(p.name).length > 0)
      .map((p) => ({ name: String(p.name), color: p.color }))
      .sort((a, b) => b.name.length - a.name.length);
    const parts = [];
    let plain = '';
    let i = 0;
    while (i < s.length) {
      const hit = list.find((p) => s.startsWith(p.name, i));
      if (hit) {
        if (plain) parts.push({ text: plain, color: null, name: false });
        plain = '';
        parts.push({ text: hit.name, color: hit.color, name: true });
        i += hit.name.length;
      } else {
        plain += s[i];
        i++;
      }
    }
    if (plain) parts.push({ text: plain, color: null, name: false });
    return parts;
  }

  // 조각을 maxW 폭 안에서 줄로 나눈다(띄어쓰기에서, 한 낱말이 너무 길면 글자 단위로).
  // → [[{text, color, name, w}]] 줄 목록. measure(text) → 폭.
  function wrapParts(parts, maxW, measure) {
    const words = [];
    for (const p of parts) {
      const pieces = p.text.split(/(?<= )/);
      for (const piece of pieces) if (piece) words.push({ text: piece, color: p.color, name: p.name });
    }
    const lines = [];
    let line = [];
    let lineW = 0;
    const push = (word) => {
      const w = measure(word.text);
      if (line.length && lineW + w > maxW) {
        lines.push(line);
        line = [];
        lineW = 0;
      }
      if (!line.length && w > maxW && Array.from(word.text).length > 1) {
        // 한 낱말이 한 줄보다 길면 글자 단위로 자른다.
        let chunk = '';
        for (const ch of Array.from(word.text)) {
          if (chunk && measure(chunk + ch) > maxW) {
            lines.push([{ text: chunk, color: word.color, name: word.name, w: measure(chunk) }]);
            chunk = '';
          }
          chunk += ch;
        }
        line = [{ text: chunk, color: word.color, name: word.name, w: measure(chunk) }];
        lineW = line[0].w;
        return;
      }
      line.push({ text: word.text, color: word.color, name: word.name, w });
      lineW += w;
    };
    for (const word of words) push(word);
    if (line.length) lines.push(line);
    // 줄 끝 띄어쓰기는 폭에서 뺀다.
    for (const ln of lines) {
      const end = ln[ln.length - 1];
      if (end && / $/.test(end.text)) {
        end.text = end.text.replace(/ +$/, '');
        end.w = measure(end.text);
      }
    }
    // 한 줄 안에서 같은 색 조각은 하나로 합친다(글자를 한 번에 그린다).
    return lines
      .map((ln) => {
        const merged = [];
        for (const p of ln) {
          const prev = merged[merged.length - 1];
          if (prev && prev.color === p.color && prev.name === p.name && !p.name) {
            prev.text += p.text;
            prev.w = measure(prev.text);
          } else merged.push(Object.assign({}, p));
        }
        return merged.filter((p) => p.text);
      })
      .filter((ln) => ln.length);
  }

  function overlapArea(a, b) {
    const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
    const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
    return w > 0 && h > 0 ? w * h : 0;
  }

  // 말풍선 자리 잡기(순수 함수).
  // opts: {w, h(말풍선 크기), anchors: [{x, y}](사건 사람들의 머리·이름표 꼭대기 — 그 위에 둔다),
  //   tail: {x, y}|null(꼬리 끝이 향할 곳: 당한 사람, 없으면 주인공), avoid: [{x, y, w, h}](이름표·다른 말풍선·몸),
  //   viewW, viewH, top(이 위로는 두지 않음, 기본 0), margin(기본 8), gap(사각형 사이 여백, 기본 4)}
  // → {x, y, w, h, ok(아무것과도 겹치지 않음), tail: {x1, y1, x2, y2, tx, ty}|null}
  //   x1·y1·x2·y2는 꼬리 밑변(말풍선 가장자리), tx·ty는 꼬리 끝. 화면 밖으로 나가지 않는다. 같은 입력이면 같은 자리.
  function layoutBubble(opts) {
    const o = opts || {};
    const viewW = isNumber(o.viewW) && o.viewW > 0 ? o.viewW : 1;
    const viewH = isNumber(o.viewH) && o.viewH > 0 ? o.viewH : 1;
    const top = isNumber(o.top) ? o.top : 0;
    const margin = isNumber(o.margin) ? o.margin : 8;
    const gap = isNumber(o.gap) ? o.gap : 4;
    const w = Math.max(1, isNumber(o.w) ? o.w : 1);
    const h = Math.max(1, isNumber(o.h) ? o.h : 1);
    const anchors = (Array.isArray(o.anchors) ? o.anchors : []).filter((a) => a && isNumber(a.x) && isNumber(a.y));
    const avoid = (Array.isArray(o.avoid) ? o.avoid : []).filter(
      (r) => r && isNumber(r.x) && isNumber(r.y) && isNumber(r.w) && isNumber(r.h),
    );
    const tailTo = o.tail && isNumber(o.tail.x) && isNumber(o.tail.y) ? o.tail : null;
    const tailLen = clamp(h * 0.45, 12, 36);

    // 들어갈 수 있는 범위
    const minX = margin;
    const maxX = Math.max(minX, viewW - margin - w);
    const minY = top + margin;
    const maxY = Math.max(minY, viewH - margin - h);
    const fitX = (x) => (w > viewW - 2 * margin ? (viewW - w) / 2 : clamp(x, minX, maxX));
    const fitY = (y) => (h > viewH - top - 2 * margin ? top + (viewH - top - h) / 2 : clamp(y, minY, maxY));

    // 바라는 자리: 사람들 가운데 위(꼬리 길이만큼 띄움). 사람이 없으면 화면 위 가운데.
    let ax = viewW / 2;
    let ay = minY + h + tailLen;
    if (anchors.length) {
      ax = anchors.reduce((s, a) => s + a.x, 0) / anchors.length;
      ay = Math.min(...anchors.map((a) => a.y));
    }
    const px = ax - w / 2;
    const py = ay - tailLen - h;

    const step = Math.max(6, Math.round(h / 4));
    const cands = [];
    const xs = new Set();
    const ys = new Set();
    for (let x = minX; x <= maxX + 1e-9; x += step) xs.add(Math.round(x * 100) / 100);
    xs.add(Math.round(fitX(px) * 100) / 100);
    xs.add(Math.round(maxX * 100) / 100);
    for (let y = minY; y <= maxY + 1e-9; y += step) ys.add(Math.round(y * 100) / 100);
    ys.add(Math.round(fitY(py) * 100) / 100);
    ys.add(Math.round(maxY * 100) / 100);
    for (const x of xs) {
      for (const y of ys) {
        const fx = fitX(x);
        const fy = fitY(y);
        // 사람들보다 아래(몸을 덮는 쪽)는 위가 다 막혔을 때만 쓴다.
        const below = anchors.length && fy + h > ay - 2 ? 100000 : 0;
        const cost = Math.hypot(fx - px, (fy - py) * 1.5) + below;
        cands.push({ x: fx, y: fy, cost });
      }
    }
    cands.sort((a, b) => a.cost - b.cost || a.y - b.y || a.x - b.x);

    let best = null;
    let bestArea = Infinity;
    for (const c of cands) {
      const rect = { x: c.x - gap, y: c.y - gap, w: w + 2 * gap, h: h + 2 * gap };
      let area = 0;
      for (const r of avoid) {
        area += overlapArea(rect, r);
        if (area > bestArea) break;
      }
      if (area === 0) {
        best = c;
        bestArea = 0;
        break;
      }
      if (area < bestArea) {
        best = c;
        bestArea = area;
      }
    }
    if (!best) best = { x: fitX(px), y: fitY(py) };
    const out = { x: best.x, y: best.y, w, h, ok: bestArea === 0 || !avoid.length, tail: null };
    out.tail = bubbleTail(out, tailTo);
    return out;
  }

  // 꼬리: 말풍선 가장자리(당한 사람과 가까운 쪽)에서 그 사람을 향해 짧게.
  // box: {x, y, w, h}, tailTo: {x, y}|null → {x1, y1, x2, y2, bx, by, tx, ty}|null
  function bubbleTail(box, tailTo) {
    if (!tailTo || !isNumber(tailTo.x) || !isNumber(tailTo.y)) return null;
    const { x, y, w, h } = box;
    const tailLen = clamp(h * 0.45, 12, 36);
    const tx = tailTo.x;
    const ty = tailTo.y;
    const inside = tx > x && tx < x + w && ty > y && ty < y + h;
    if (inside) return null;
    const r = Math.min(h / 2, 12);
    const half = clamp(h * 0.18, 5, 12);
    const lo = x + r + half;
    const hi = x + w - r - half;
    const bx = lo <= hi ? clamp(tx, lo, hi) : x + w / 2;
    const by = ty >= y + h / 2 ? y + h : y;
    const d = Math.hypot(tx - bx, ty - by);
    if (d <= 2) return null;
    const len = Math.min(tailLen, Math.max(0, d - 2));
    const ux = (tx - bx) / d;
    const uy = (ty - by) / d;
    return { x1: bx - half, y1: by, x2: bx + half, y2: by, bx, by, tx: bx + ux * len, ty: by + uy * len };
  }

  // 말풍선과 주인공 머리 사이에 남길 틈(px) — 이보다 붙으면 꼬리를 그릴 자리가 모자란다.
  function bubbleGap(h) {
    return clamp(h * 0.45, 12, 36) * 1.5;
  }

  // 말풍선 안정(순수 함수): 말풍선 자리를 사건마다 한 번 고르고 주인공을 부드럽게 따라간다.
  // prev: 지난 프레임의 결과(처음이면 null).
  // layout: {key(말풍선 사건 — 바뀌면 새로 고름), anchor: {x, y}(주인공 머리 화면 위치), w, h, viewW, viewH,
  //   top(기본 0), margin(기본 8), avoid: [{x, y, w, h}](이름표·글자 — 겹침 판정), tail: {x, y}|null(꼬리 끝이 향할 곳),
  //   pick: {x, y}|() => {x, y}(새로 고를 때의 자리, 보통 layoutBubble 결과),
  //   repick(참이면 이번에 다시 고름, 'first'면 주인공이 처음 보여 고르는 것이라 다시 고른 횟수에 넣지 않음)}
  // dt: 지난 프레임에서 흐른 화면 시간(초).
  // → {key, x, y, w, h, ax, ay(이번 주인공 위치), ox, oy(기억한 오프셋), bad(화면 밖·겹침이 이어진 시간), picks(다시 고른 횟수),
  //    ok(겹치지 않음), tail}
  // 처음 고른 자리를 주인공 위치에서 떨어진 거리(오프셋)로 기억하고, 다음 프레임부터는 주인공이 움직인 만큼 함께 옮긴 뒤
  // 목표(주인공 + 오프셋) 쪽으로 한 프레임에 화면 높이의 1.5%까지만 다가간다. 목표가 화면 밖으로 크게 나가거나
  // 이름표·글자와 겹치는 상태가 0.4초 넘게 이어질 때만 pick으로 다시 고르고, 새 자리로도 같은 빠르기로 옮겨 간다.
  function stableBubble(prev, layout, dt) {
    const L = layout || {};
    const viewW = isNumber(L.viewW) && L.viewW > 0 ? L.viewW : 1;
    const viewH = isNumber(L.viewH) && L.viewH > 0 ? L.viewH : 1;
    const top = isNumber(L.top) ? L.top : 0;
    const margin = isNumber(L.margin) ? L.margin : 8;
    const w = Math.max(1, isNumber(L.w) ? L.w : 1);
    const h = Math.max(1, isNumber(L.h) ? L.h : 1);
    const step = isNumber(dt) && dt > 0 ? dt : 0;
    const maxMove = BUBBLE_STEP * viewH * Math.min(1, step * 60);
    const anchor = L.anchor && isNumber(L.anchor.x) && isNumber(L.anchor.y) ? L.anchor : { x: viewW / 2, y: top };
    const minX = margin;
    const maxX = Math.max(minX, viewW - margin - w);
    const minY = top + margin;
    const maxY = Math.max(minY, viewH - margin - h);
    const fitX = (x) => (w > viewW - 2 * margin ? (viewW - w) / 2 : clamp(x, minX, maxX));
    const fitY = (y) => (h > viewH - top - 2 * margin ? top + (viewH - top - h) / 2 : clamp(y, minY, maxY));
    const avoid = (Array.isArray(L.avoid) ? L.avoid : []).filter(
      (r) => r && isNumber(r.x) && isNumber(r.y) && isNumber(r.w) && isNumber(r.h),
    );
    const hits = (x, y) => avoid.some((r) => overlapArea({ x, y, w, h }, r) > 0);
    let picked = null;
    const pickAt = () => {
      if (picked) return picked;
      const p = typeof L.pick === 'function' ? L.pick() : L.pick;
      picked = p && isNumber(p.x) && isNumber(p.y)
        ? { x: fitX(p.x), y: fitY(p.y) }
        : { x: fitX(anchor.x - w / 2), y: fitY(anchor.y - h - clamp(h * 0.45, 12, 36)) };
      return picked;
    };
    const key = L.key == null ? null : L.key;
    const fresh = !prev || prev.key !== key || !isNumber(prev.x) || !isNumber(prev.y);
    let x;
    let y;
    let ox;
    let oy;
    let bad = 0;
    let picks = 0;
    if (fresh) {
      const p = pickAt();
      x = p.x;
      y = p.y;
      ox = x - anchor.x;
      oy = y - anchor.y;
    } else {
      picks = isNumber(prev.picks) ? prev.picks : 0;
      ox = prev.ox;
      oy = prev.oy;
      // 화면 가장자리에 밀린 목표가 주인공 머리에 바짝 붙게 되면(곧 머리를 덮어 꼬리를 그릴 틈이 없어지면)
      // 기다리지 않고 다시 고른다. 새 자리도 붙어 있으면 그대로 둔다(매 프레임 다시 고르지 않게).
      // 다시 고를 때 비우는 틈(bubbleGap)보다 작게 잡아, 경계에서 다시 고르기를 되풀이하지 않게 한다.
      const gapNeed = bubbleGap(h) * 0.6;
      // 머리(꼬리가 향하는 곳, 없으면 주인공 위치)와의 틈
      const head = L.tail && isNumber(L.tail.x) && isNumber(L.tail.y) ? L.tail : anchor;
      const crowded = (gx0, gy0) => head.x > gx0 - gapNeed && head.x < gx0 + w + gapNeed
        && head.y > gy0 - gapNeed && head.y < gy0 + h + gapNeed;
      const tx0 = anchor.x + ox;
      const ty0 = anchor.y + oy;
      const pushed = Math.abs(fitX(tx0) - tx0) > 0.5 || Math.abs(fitY(ty0) - ty0) > 0.5;
      let repick = !!L.repick;
      if (!repick && pushed && crowded(fitX(tx0), fitY(ty0))) {
        const p = pickAt();
        if (!crowded(p.x, p.y)) repick = true;
      }
      if (repick) {
        const p = pickAt();
        ox = p.x - anchor.x;
        oy = p.y - anchor.y;
        if (L.repick !== 'first') picks++;
      }
      // 주인공이 움직인 만큼 함께 옮기고, 목표 쪽으로는 조금씩만.
      const ax0 = isNumber(prev.ax) ? prev.ax : anchor.x;
      const ay0 = isNumber(prev.ay) ? prev.ay : anchor.y;
      const bx = prev.x + (anchor.x - ax0);
      const by = prev.y + (anchor.y - ay0);
      const tx = anchor.x + ox;
      const ty = anchor.y + oy;
      const gx = fitX(tx);
      const gy = fitY(ty);
      let dx = gx - bx;
      let dy = gy - by;
      const d = Math.hypot(dx, dy);
      if (d > maxMove) {
        dx = d > 0 ? (dx * maxMove) / d : 0;
        dy = d > 0 ? (dy * maxMove) / d : 0;
      }
      x = fitX(bx + dx);
      y = fitY(by + dy);
      // 목표가 화면 밖으로 말풍선 반 넘게 밀려났거나 이름표·글자와 겹치면 나쁜 상태.
      const off = Math.abs(gx - tx) > w / 2 || Math.abs(gy - ty) > h / 2;
      bad = off || hits(x, y) ? (isNumber(prev.bad) ? prev.bad : 0) + step : 0;
      // 다시 고를 때: 지금 그린 자리가 괜찮으면(목표만 화면 밖으로 밀렸을 때) 그 자리를 새 오프셋으로 삼아 움직이지 않는다
      // (자리가 바뀌지 않으므로 다시 고른 횟수에 넣지 않는다). 아니면 pick. 새 자리가 주인공 머리에 붙으면
      // (가장자리라 더 나은 자리가 없으면) 지금 자리를 지킨다.
      const here = !crowded(x, y) && !hits(x, y) ? { x, y } : null;
      const next = !repick && bad > BUBBLE_REPICK ? here || (!crowded(pickAt().x, pickAt().y) ? pickAt() : null) : null;
      if (next) {
        ox = next.x - anchor.x;
        oy = next.y - anchor.y;
        if (next !== here) picks++;
        bad = 0;
      }
    }
    const out = { key, x, y, w, h, ax: anchor.x, ay: anchor.y, ox, oy, bad, picks, ok: !hits(x, y), tail: null };
    out.tail = bubbleTail(out, L.tail);
    return out;
  }

  // ── 캐릭터 ────────────────────────────────────────────────

  function line(ctx, x1, y1, x2, y2) {
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
  }

  function dot(ctx, x, y, r) {
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  // ── 바나나 크기(화면 px) ──
  // 남은 양(1→0) → 손에 든 바나나 단계 3·2·1(다 먹으면 0). 먹을수록 3단계로 짧아진다.
  function bananaStage(left) {
    if (!isNumber(left) || left <= 0) return 0;
    return left > 2 / 3 ? 3 : left > 1 / 3 ? 2 : 1;
  }

  // 손에 든 바나나 길이(px). 다 남았을 때 약 0.35m(키의 약 1/5), 단계마다 짧아지되 화면에서 언제나 6px 이상
  // (가장 높은 드론에서도 단계 차이가 보이게 최소 길이도 단계마다 다르다: 6·8·10px).
  function bananaLength(u, stage) {
    const s = clamp(isNumber(stage) ? Math.round(stage) : 3, 1, 3);
    const scale = isNumber(u) && u > 0 ? u : 0;
    return Math.max(BANANA_MIN_PX + 2 * (s - 1), BANANA_LEN * scale * (0.45 + (0.55 * s) / 3));
  }

  // 바닥 껍질 폭(px). 약 0.7m, 화면에서 최소 16px.
  function peelWidth(u) {
    const scale = isNumber(u) && u > 0 ? u : 0;
    return Math.max(PEEL_MIN_PX, PEEL_W * scale);
  }

  // 손에 든 바나나(남은 양 3단계). hx, hy: 손 위치. 손에 쥔 끝에서 위로 휘어 올라간다.
  function drawBanana(ctx, hx, hy, u, stage, dir) {
    // 멀리서도(50명 높은 카메라) 보이게 크게, 노란 셔츠 위에서도 보이게 어두운 테두리를 두른다.
    const L = bananaLength(u, stage);
    const sweep = 1.25;
    const rad = L / sweep; // 호 길이 = L
    const bw = Math.max(3, 0.15 * u, L * 0.28);
    // 손(호의 시작점)에서 앞쪽 위로 휘어진다. 원 중심은 손의 앞쪽 아래.
    const a0 = dir > 0 ? Math.PI * 1.02 : -Math.PI * 0.02 - sweep;
    const cx = hx - Math.cos(dir > 0 ? a0 : a0 + sweep) * rad;
    const cy = hy - Math.sin(dir > 0 ? a0 : a0 + sweep) * rad;
    ctx.lineCap = 'round';
    ctx.strokeStyle = BANANA_EDGE;
    ctx.lineWidth = bw + 3;
    ctx.beginPath();
    ctx.arc(cx, cy, rad, a0, a0 + sweep);
    ctx.stroke();
    ctx.strokeStyle = BANANA;
    ctx.lineWidth = bw;
    ctx.beginPath();
    ctx.arc(cx, cy, rad, a0, a0 + sweep);
    ctx.stroke();
    // 끝(꼭지)
    const ea = dir > 0 ? a0 + sweep : a0;
    ctx.fillStyle = '#6b4b12';
    dot(ctx, cx + Math.cos(ea) * rad, cy + Math.sin(ea) * rad, Math.max(1.2, bw * 0.3));
    // 손 밑에 벗겨진 껍질 갈래
    ctx.strokeStyle = BANANA_EDGE;
    ctx.lineWidth = Math.max(1.5, 0.06 * u);
    const pl = Math.max(4, 0.16 * u);
    line(ctx, hx, hy, hx - pl * 0.6, hy + pl);
    line(ctx, hx, hy, hx + pl * 0.6, hy + pl);
  }

  // ── 캐릭터 자세(관절) ────────────────────────────────────
  // 자세 좌표는 몸 단위(m, 키 1.8 기준): x = 달리는 방향 앞, y = 위, 원점 = 발 밑 땅.
  // 마디 길이는 모든 사람·자세에서 같다(정강이·허벅지·몸통·위팔·아래팔).
  const SEG = { ankle: 0.06, shin: 0.45, thigh: 0.45, torso: 0.5, neck: 0.08, upper: 0.3, fore: 0.28, headR: 0.13 };
  const RATE_MIN = 1.4; // 달리기 한 주기 빠르기(초당 주기 수) 하한
  const RATE_MAX = 2.2;
  const SKINS = [['#f1c27d', '#c99a5b'], ['#e0ac69', '#b5854a'], ['#ffdbac', '#d6b088'], ['#c68642', '#9a6430']];
  const HAIRS = ['#3b2a20', '#1d1d1d', '#7a4a21', '#c9a227', '#5a3825'];
  const SHORTS_SET = [SHORTS, '#1d3557', '#3d405b', '#22333b'];
  const SHOES = ['#f4f4f4', '#ff4d6d', '#4cc9f0', '#2b2b2b', '#ffb703'];
  const JUDGE_SHIRT = '#f5f5f5'; // 심판복 바탕(검은 줄무늬를 덧그림)

  // 사람 번호로 정한 겉모습(머리 모양 4가지·머리색·피부·반바지·운동화). 무작위 없이 번호를 섞어 고른다.
  // 그림은 이제 공유 캐릭터의 겉모습(KidRunner.look(id))을 쓴다. 이 함수는 내보내는 모양을 지키려고 남겨 둔다.
  function figureLook(id) {
    const n = isNumber(id) ? Math.abs(Math.floor(id)) : 0;
    let h = (n + 1) * 2654435761;
    h = (h ^ (h >>> 15)) >>> 0;
    h = Math.imul(h, 2246822519) >>> 0;
    h = (h ^ (h >>> 13)) >>> 0;
    return {
      hairStyle: h % 4,
      hair: HAIRS[(h >>> 3) % HAIRS.length],
      skin: SKINS[(h >>> 7) % SKINS.length],
      shorts: SHORTS_SET[(h >>> 11) % SHORTS_SET.length],
      shoes: SHOES[(h >>> 15) % SHOES.length],
    };
  }

  // 달리기 한 주기 빠르기(초당 주기 수). 속력에 따라 조금 빨라지되 1.4~2.2 안.
  function strideRate(speed) {
    const v = isNumber(speed) && speed > 0 ? speed : 0;
    return clamp(1.35 + 0.055 * v, RATE_MIN, RATE_MAX);
  }

  // 사람마다 다른 주기 시작점(라디안) — 모두가 같은 발로 뛰지 않게.
  function strideOffset(id) {
    const n = isNumber(id) ? id : 0;
    const f = (n * 0.6180339887) % 1;
    return (f < 0 ? f + 1 : f) * Math.PI * 2;
  }

  // from에서 각도 a(아래 수직에서 앞으로 잰 라디안) 방향으로 len만큼 간 점.
  function limbTo(from, a, len) {
    return { x: from.x + Math.sin(a) * len, y: from.y - Math.cos(a) * len };
  }

  // 두 마디(길이 a, b)로 root에서 target에 손/발을 뻗는다. 닿지 않으면 그 방향으로 최대한.
  // bend: -1이면 가운데 관절이 뻗는 방향의 아래쪽(팔꿈치), 1이면 위쪽.
  function reachTo(root, target, a, b, bend) {
    const dx = target.x - root.x;
    const dy = target.y - root.y;
    const d0 = Math.hypot(dx, dy);
    const ux = d0 > 1e-9 ? dx / d0 : 0;
    const uy = d0 > 1e-9 ? dy / d0 : -1;
    const d = clamp(d0, Math.abs(a - b) + 1e-3, a + b - 1e-3);
    const along = (a * a - b * b + d * d) / (2 * d);
    const h = Math.sqrt(Math.max(0, a * a - along * along));
    return {
      mid: { x: root.x + ux * along - bend * uy * h, y: root.y + uy * along + bend * ux * h },
      end: { x: root.x + ux * d, y: root.y + uy * d },
    };
  }

  function lerpPt(p, q, k) {
    return { x: p.x + (q.x - p.x) * k, y: p.y + (q.y - p.y) * k };
  }

  // 사람 하나의 관절 자세. runner: {id, state, speed, finished, banana}, time: 경기 시각(초).
  // opts: {phase(라디안, 주면 그대로 씀 — 그리기는 사람마다 누적해 넘긴다), fallKind('front'|'back')}
  // → {kind('run'|'stand'|'fall'|'win'), state, phase, lean, headR, head, neck, shoulder, hip,
  //    near: {elbow, hand, knee, foot}, far: {…}, bananaHand(바나나 든 손 또는 null), toMouth(0~1), fallKind}
  // near는 카메라 쪽 팔다리, far는 반대쪽. 바나나는 near 손에 든다.
  function runnerPose(runner, time, opts) {
    const r = runner || {};
    const o = opts || {};
    const t = isNumber(time) ? time : 0;
    const id = isNumber(r.id) ? r.id : 0;
    const state = r.finished && r.state !== 'fall' ? 'finished' : r.state || 'run';
    const speed = isNumber(r.speed) ? Math.max(0, r.speed) : 0;
    const phase = isNumber(o.phase) ? o.phase : strideOffset(id) + Math.PI * 2 * strideRate(speed) * t;
    const eating = !!(r.banana && isNumber(r.banana.left) && r.banana.left > 0) && state !== 'fall';

    let kind = 'run';
    if (state === 'fall') kind = 'fall';
    else if (state === 'finished') kind = 'win';
    else if (state === 'stunned' || !['run', 'boost', 'pulled', 'pulling'].includes(state)) kind = 'stand';

    const pose = {
      kind, state, phase, lean: 0, headR: SEG.headR,
      head: null, neck: null, shoulder: null, hip: null,
      near: null, far: null, bananaHand: null, toMouth: 0, fallKind: null,
    };

    if (kind === 'fall') {
      // 바나나 껍질: 발이 앞으로 쭉 미끄러지며 몸이 뒤로 넘어가 벌러덩(slipT: 밟은 뒤 경기 초).
      if (isNumber(o.slipT) && o.slipT >= 0) return slipPose(pose, r, t, Object.assign({}, o, { fallKind: 'back' }), id, o.slipT);
      return fallPose(pose, r, t, o, id);
    }

    // 몸통 기울기(위 수직에서 앞으로 잰 라디안)와 팔다리 각도(아래 수직에서 앞으로)
    // 속력이 0에 가까우면(출발 전) 동작이 거의 없는 선 자세가 된다.
    const k = kind === 'run' ? clamp(speed / 4, 0, 1) : 0;
    let lean = 0.04;
    let amp = 0.5;
    let armAmp = 0.55;
    if (state === 'boost') {
      lean = 0.32;
      amp = 0.62;
      armAmp = 0.7;
    } else if (state === 'pulled') {
      lean = -0.26;
      amp = 0.3;
    } else if (state === 'pulling') {
      lean = 0.2;
    } else if (kind === 'run') lean = 0.12;
    // 잔디 지름길을 가로지르는 중: 살금살금 — 몸을 숙이고 무릎을 굽힌 채 작은 걸음, 두 팔은 앞으로 모은다.
    const sneak = kind === 'run' && !!(r.shortcut && r.shortcut.phase === 'cross');
    if (sneak) {
      lean = 0.55;
      amp = 0.3;
      armAmp = 0.18;
    }
    lean = kind === 'run' ? 0.04 + (lean - 0.04) * Math.max(k, state === 'pulled' || sneak ? 1 : 0) : lean;
    pose.lean = lean;
    pose.sneak = sneak;

    const sides = {};
    for (const side of ['near', 'far']) {
      const ph = phase + (side === 'far' ? Math.PI : 0);
      let thighA;
      let shinA;
      let upperA;
      let foreA;
      if (kind === 'run') {
        thighA = lean * 0.4 + amp * k * Math.sin(ph);
        const swing = Math.max(0, Math.cos(ph + 0.3));
        const bend = 0.12 + (0.1 + 1.3 * Math.pow(swing, 1.5)) * k;
        shinA = thighA - bend;
        upperA = -armAmp * k * Math.sin(ph) + lean * 0.3;
        foreA = upperA + 0.25 + 1.15 * k + 0.2 * k * Math.sin(ph);
        if (sneak) {
          // 무릎을 더 굽혀 낮게, 팔은 가슴 앞으로 모아 쥔다
          thighA = 0.55 + amp * k * Math.sin(ph);
          shinA = thighA - 1.1 - 0.25 * Math.max(0, Math.cos(ph + 0.3));
          upperA = 0.55 + armAmp * Math.sin(ph);
          foreA = upperA + 1.5;
        }
        if (state === 'pulled') {
          // 잡혀서 뒤로 젖혀지며 두 팔을 허우적
          upperA = -1.5 + 0.35 * Math.sin(t * 7 + (side === 'far' ? 1.3 : 0));
          foreA = upperA + 0.5;
        }
      } else if (kind === 'win') {
        // 두 팔을 머리 위로, 제자리에서 살짝 콩콩
        thighA = side === 'near' ? 0.08 : -0.06;
        shinA = thighA - 0.05;
        upperA = side === 'near' ? Math.PI - 0.32 : Math.PI + 0.28;
        foreA = upperA + (side === 'near' ? -0.15 : 0.15) + 0.12 * Math.sin(t * 8 + (side === 'far' ? 1 : 0));
      } else {
        // 멈춰 섬(심판에게 걸림, 출발 전): 숨 쉬듯 조금만
        const breath = 0.04 * Math.sin(t * 2.2 + id);
        thighA = side === 'near' ? 0.05 : -0.05;
        shinA = thighA - 0.03;
        upperA = (side === 'near' ? 0.1 : -0.08) + breath;
        foreA = upperA + 0.2;
      }
      sides[side] = { thighA, shinA, upperA, foreA };
    }

    // 다리: 엉덩이에서 아래로. 가장 낮은 발이 땅(발목 높이)에 닿게 엉덩이 높이를 정한다.
    const hip0 = { x: 0, y: 0 };
    let minFoot = Infinity;
    for (const side of ['near', 'far']) {
      const s = sides[side];
      s.knee = limbTo(hip0, s.thighA, SEG.thigh);
      s.foot = limbTo(s.knee, s.shinA, SEG.shin);
      minFoot = Math.min(minFoot, s.foot.y);
    }
    let lift = SEG.ankle - minFoot;
    if (kind === 'win') lift += 0.07 * Math.max(0, Math.sin(t * 8));
    const hip = { x: kind === 'run' ? -0.05 * k : 0, y: lift };
    const shoulder = { x: hip.x + Math.sin(lean) * SEG.torso, y: hip.y + Math.cos(lean) * SEG.torso };
    const neck = { x: shoulder.x + Math.sin(lean) * SEG.neck, y: shoulder.y + Math.cos(lean) * SEG.neck };
    const head = { x: neck.x + Math.sin(lean) * SEG.headR, y: neck.y + Math.cos(lean) * SEG.headR };
    pose.hip = hip;
    pose.shoulder = shoulder;
    pose.neck = neck;
    pose.head = head;

    for (const side of ['near', 'far']) {
      const s = sides[side];
      const knee = { x: s.knee.x + hip.x, y: s.knee.y + hip.y };
      const foot = { x: s.foot.x + hip.x, y: s.foot.y + hip.y };
      let elbow = limbTo(shoulder, s.upperA, SEG.upper);
      let hand = limbTo(elbow, s.foreA, SEG.fore);
      if (side === 'near' && state === 'pulling') {
        // 한 팔을 앞으로 쭉 뻗어 앞사람 옷을 잡는다
        const ik = reachTo(shoulder, { x: shoulder.x + 0.7, y: shoulder.y - 0.06 + 0.03 * Math.sin(t * 9) }, SEG.upper, SEG.fore, -1);
        elbow = ik.mid;
        hand = ik.end;
      } else if (side === 'near' && isNumber(o.throwK) && o.throwK > 0 && o.throwK < 1) {
        // 다 먹은 껍질을 어깨 너머 뒤로 휙: 손이 앞 아래에서 머리 위를 지나 뒤로 넘어간다
        const a = 0.6 + o.throwK * 3.3; // 아래 수직에서 앞으로 잰 각도: 앞 아래 → 머리 위 → 뒤 위
        const reach = limbTo(shoulder, a, 0.5);
        const ik = reachTo(shoulder, reach, SEG.upper, SEG.fore, -1);
        elbow = ik.mid;
        hand = ik.end;
      } else if (side === 'near' && eating) {
        // 바나나: 2.5~3초마다 손을 입으로 가져가 한 입
        const period = 2.5 + 0.5 * ((id * 0.37) % 1);
        const u = (((t + id * 0.73) % period) + period) % period / period;
        const toMouth = u < 0.24 ? Math.sin((Math.PI * u) / 0.24) : 0;
        const hold = { x: shoulder.x + 0.28, y: shoulder.y - 0.32 };
        const mouth = { x: head.x + 0.13, y: head.y - 0.07 };
        const base = kind === 'win' ? hand : lerpPt(hand, hold, 0.5);
        const ik = reachTo(shoulder, lerpPt(base, mouth, toMouth), SEG.upper, SEG.fore, -1);
        elbow = ik.mid;
        hand = ik.end;
        pose.toMouth = toMouth;
      }
      pose[side] = { elbow, hand, knee, foot };
    }
    if (eating) pose.bananaHand = { x: pose.near.hand.x, y: pose.near.hand.y };
    return pose;
  }

  // 넘어짐: 엎어짐(front, 머리가 앞) 또는 뒤로 벌러덩(back, 다리가 하늘로). 몸이 거의 땅과 나란하다.
  function fallPose(pose, r, t, o, id) {
    const kindOf = o.fallKind === 'front' || o.fallKind === 'back' ? o.fallKind : id % 2 ? 'front' : 'back';
    pose.fallKind = kindOf;
    const kick = Math.sin(t * 9 + id);
    const f = kindOf === 'front' ? 1 : -1; // 머리가 놓인 쪽
    const lean = f * (Math.PI / 2 - 0.08);
    pose.lean = lean;
    const hip = { x: -f * 0.15, y: 0.16 };
    const shoulder = { x: hip.x + Math.sin(lean) * SEG.torso, y: hip.y + Math.cos(lean) * SEG.torso };
    const neck = { x: shoulder.x + Math.sin(lean) * SEG.neck, y: shoulder.y + Math.cos(lean) * SEG.neck };
    const head = { x: neck.x + Math.sin(lean) * SEG.headR, y: neck.y + Math.cos(lean) * SEG.headR };
    Object.assign(pose, { hip, shoulder, neck, head });
    for (const side of ['near', 'far']) {
      const sgn = side === 'near' ? 1 : -1;
      let thighA;
      let shinA;
      let upperA;
      let foreA;
      if (kindOf === 'front') {
        // 다리는 뒤로 뻗고 무릎을 굽혀 발이 살짝 들림(버둥버둥), 팔은 앞으로 뻗음
        thighA = -Math.PI / 2 + 0.1 + 0.06 * sgn;
        shinA = thighA - 0.45 - 0.2 * Math.max(0, kick * sgn);
        upperA = Math.PI / 2 + 0.12 + 0.1 * sgn;
        foreA = upperA - 0.1;
      } else {
        // 다리가 앞으로 들려 하늘을 향함, 팔은 양옆으로 벌러덩
        thighA = Math.PI / 2 + 0.55 + 0.08 * sgn + 0.12 * kick * sgn;
        shinA = thighA - 0.5;
        upperA = -Math.PI / 2 - 0.35 - 0.15 * sgn;
        foreA = upperA - 0.2;
      }
      const knee = limbTo(hip, thighA, SEG.thigh);
      const foot = limbTo(knee, shinA, SEG.shin);
      const elbow = limbTo(shoulder, upperA, SEG.upper);
      const hand = limbTo(elbow, foreA, SEG.fore);
      pose[side] = { elbow, hand, knee, foot };
    }
    return pose;
  }

  // 바나나 껍질 미끄러짐: 벌러덩 누운 자세(back)를 엉덩이 둘레로 세워 두었다가 SLIP_FALL초 동안 뒤로 넘긴다.
  // 막 밟았을 때는 몸이 서 있고 두 발이 앞으로 쭉 미끄러진 모양, 끝나면 다리가 하늘로 향한 벌러덩.
  function slipPose(pose, r, t, o, id, slipT) {
    fallPose(pose, r, t, o, id);
    // 바나나 꽈당은 두 다리를 더 높이(하늘로) 쭉 뻗고 버둥버둥
    for (const side of ['near', 'far']) {
      const sgn = side === 'near' ? 1 : -1;
      const thighA = Math.PI / 2 + 0.9 + 0.1 * sgn + 0.12 * Math.sin(t * 10 + id + sgn);
      const knee = limbTo(pose.hip, thighA, SEG.thigh);
      pose[side] = Object.assign({}, pose[side], { knee, foot: limbTo(knee, thighA - 0.18, SEG.shin) });
    }
    const k = clamp(slipT / SLIP_FALL, 0, 1);
    pose.slip = k;
    if (k >= 1) return pose;
    const e = k * k; // 처음엔 천천히, 끝에 털썩
    const th = -(1 - e) * (Math.PI / 2 - 0.08); // 시계 방향(앞으로 세우기)
    const c = Math.cos(th);
    const s = Math.sin(th);
    const hip = pose.hip;
    const rot = (p) => ({ x: hip.x + (p.x - hip.x) * c - (p.y - hip.y) * s, y: hip.y + (p.x - hip.x) * s + (p.y - hip.y) * c });
    const keys = ['head', 'neck', 'shoulder'];
    for (const key of keys) pose[key] = rot(pose[key]);
    for (const side of ['near', 'far']) {
      const sd = pose[side];
      pose[side] = { elbow: rot(sd.elbow), hand: rot(sd.hand), knee: rot(sd.knee), foot: rot(sd.foot) };
    }
    // 가장 낮은 점이 땅(발목 높이)에 닿게 올린다. 몸이 서는 만큼 발이 앞으로 미끄러져 나간다.
    let minY = Infinity;
    for (const p of [pose.hip, pose.head, pose.shoulder, pose.near.foot, pose.far.foot, pose.near.hand, pose.far.hand]) minY = Math.min(minY, p.y);
    const dy = SEG.ankle - minY;
    const dx = 0.35 * (1 - e);
    const move = (p) => ({ x: p.x + dx, y: p.y + dy });
    for (const key of ['hip', 'head', 'neck', 'shoulder']) pose[key] = move(pose[key]);
    for (const side of ['near', 'far']) {
      const sd = pose[side];
      pose[side] = { elbow: move(sd.elbow), hand: move(sd.hand), knee: move(sd.knee), foot: move(sd.foot) };
    }
    pose.lean = pose.lean - th;
    return pose;
  }

  // 발 밑에서 머리 꼭대기까지 높이(m) — 공유 캐릭터 B 비율(큰 머리·머리카락 포함, KidRunner.headTop).
  // kind 'stand'는 선 자세(말풍선의 '선 키' 기준), 'fall'은 넘어진 자세. 그린 관절이 없을 때 쓴다.
  const RISE = {};
  function headRise(kind) {
    const k = kind === 'fall' ? 'fall' : 'stand';
    if (!(k in RISE)) {
      const pose = runnerPose({ id: 0, state: k === 'fall' ? 'fall' : 'stunned', speed: 0 }, 0);
      RISE[k] = -Kid.headTop(Kid.fromJoints(pose, BODY * 100, 1, 0, 0)) / 100; // u = 100px/m로 재어 m로
    }
    return RISE[k];
  }

  // 결과 판 위쪽 당첨 표시: 1위 캐릭터(경기와 같은 겉모습·유니폼 색·등번호, 도착 자세)를 작은 캔버스에 그린다.
  // canvas는 width/height(픽셀)와 getContext('2d')를 가진 캔버스, r은 {id, bib}. 그렸으면 true.
  function drawWinner(canvas, r) {
    const ctx = canvas && typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
    if (!ctx || !r || !isNumber(r.id)) return false;
    const w = Math.max(1, canvas.width || 0);
    const h = Math.max(1, canvas.height || 0);
    if (typeof ctx.setTransform === 'function') ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (typeof ctx.clearRect === 'function') ctx.clearRect(0, 0, w, h);
    // 선 키(머리 꼭대기까지)가 캔버스 높이의 약 86%가 되게, 폭도 넘지 않게.
    const u = Math.min((h * 0.86) / headRise('stand'), (w * 0.9) / (BODY * 0.9));
    drawFigure(ctx, w / 2, h * 0.96, u, { shirt: colorFor(r.id), bib: r.bib, showBib: true, dir: 1, pose: 'win', id: r.id, seed: r.id, time: 0 });
    return true;
  }

  // 사람 하나. (x, y)는 발 밑 땅 위치(px), u는 px/m.
  // o: {shirt(유니폼 색), bib, showBib, dir, pose(runnerPose 결과 또는 'run'|'stand'|'fall'|'win'),
  //     id(겉모습 KidRunner.look(id)), look(KidRunner.look 결과, 주면 그대로), boost, card, banana(단계 0~3), stripes, time, seed}
  // 몸은 공유 캐릭터(KidRunner)로 그린다: runnerPose 관절의 방향만 따르고 길이·머리 크기는 B 비율, 키는 BODY * u(px).
  // → 그린 B 관절 J(화면 좌표, KidRunner.fromJoints 결과). 머리·손·가슴 위 덧그림은 J를 기준으로 한다.
  function drawFigure(ctx, x, y, u, o) {
    const dir = o.dir >= 0 ? 1 : -1;
    const t = o.time || 0;
    const seed = o.seed || 0;
    let pose = o.pose;
    if (!pose || typeof pose !== 'object') {
      const st = pose === 'fall' ? 'fall' : pose === 'win' ? 'finished' : pose === 'run' ? 'run' : 'stunned';
      pose = runnerPose({ id: Math.round(seed), state: st, speed: st === 'run' ? 8 : 0 }, t);
    }
    const id = o.id != null ? o.id : Math.round(seed);
    const look = o.look && typeof o.look.belly === 'number' ? o.look : Kid.look(id);
    const s = BODY * u;
    const small = s < 40;
    const fallen = pose.kind === 'fall';
    const boost = !!(o.boost && !fallen);
    const color = o.stripes ? JUDGE_SHIRT : o.shirt;
    const J = Kid.fromJoints(pose, s, dir, x, y);
    // 상태 효과: 넘어지면 X 눈·머리 위 별(바나나 미끄러짐은 벌러덩 누운 뒤에), 부스터는 공유 모듈의 속도선·불꽃 꼬리.
    const status = fallen ? (pose.slip < 1 ? null : 'fall') : boost ? 'boost' : null;
    Kid.draw(ctx, J, s, {
      color,
      look,
      bib: o.bib,
      showBib: !!(o.showBib && !fallen),
      status,
      now: t * 1000,
      moving: pose.kind === 'run',
    });

    const head = J.head;
    const hr = J.L.headR;

    // 심판복: 흰 셔츠(둥근 몸통) 위 검은 줄무늬. 몸통 타원 안으로만, 반바지가 보이게 위쪽에만 그린다.
    if (o.stripes) {
      const H = J.hip;
      const S = J.sh;
      const tl = Math.hypot(S.x - H.x, S.y - H.y) || 1;
      const du = { x: (S.x - H.x) / tl, y: (S.y - H.y) / tl };
      const f = { x: -du.y, y: du.x };
      const c = { x: (H.x + S.x) / 2, y: (H.y + S.y) / 2 };
      const ry = (Kid.P.torso / 0.17) * 0.13 * s;
      const rx = (Kid.P.torso / 0.17) * 0.125 * s * look.belly;
      ctx.save();
      ctx.beginPath();
      ctx.ellipse(c.x, c.y, rx, ry, Math.atan2(f.y, f.x), 0, Math.PI * 2);
      ctx.clip();
      ctx.strokeStyle = '#222';
      ctx.lineWidth = Math.max(1, 0.06 * u);
      for (const k of [-0.1, 0.3, 0.7]) {
        const m = { x: c.x + du.x * ry * k, y: c.y + du.y * ry * k };
        line(ctx, m.x - f.x * rx, m.y - f.y * rx, m.x + f.x * rx, m.y + f.y * rx);
      }
      ctx.restore();
    }

    // 손에 든 바나나: 새 몸의 가까운 손(runnerPose의 bananaHand는 near 손)
    if (pose.bananaHand && o.banana) {
      const h = J.near.hand;
      drawBanana(ctx, h.x, h.y, u, o.banana, dir);
      // 한 입 먹는 순간 작게 "냠"(큰 머리 앞쪽 위)
      if (pose.toMouth > 0.75 && !small) {
        const fs = Math.max(11, Math.round(0.3 * u));
        const alpha0 = ctx.globalAlpha;
        ctx.globalAlpha = alpha0 * clamp((pose.toMouth - 0.75) * 4, 0, 1);
        ctx.font = 'bold ' + fs + 'px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.lineWidth = Math.max(2, fs / 5);
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.6)';
        const nx = head.x + dir * (hr + 0.2 * u);
        const ny = head.y - hr * 0.7;
        ctx.strokeText('냠', nx, ny);
        ctx.fillStyle = '#fff6c2';
        ctx.fillText('냠', nx, ny);
        ctx.globalAlpha = alpha0;
      }
    }

    // 부스터 신발 불꽃(새 몸의 발목 뒤로)
    if (boost) {
      const flick = 0.75 + 0.25 * Math.sin(t * 30 + seed);
      for (const sd of [J.far, J.near]) {
        const f = sd.ankle;
        ctx.fillStyle = '#ff7b00';
        ctx.beginPath();
        ctx.moveTo(f.x, f.y - 0.07 * u);
        ctx.lineTo(f.x - dir * 0.42 * flick * u, f.y);
        ctx.lineTo(f.x, f.y + 0.05 * u);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = '#ffe14d';
        dot(ctx, f.x - dir * 0.08 * u, f.y, Math.max(1, 0.05 * u));
      }
    }

    // 심판에게 걸림: 머리 꼭대기 위 노란 카드
    if (o.card) {
      const cw = 0.24 * u;
      const ch = 0.32 * u;
      const cx = head.x + 0.1 * u;
      const cy = Kid.headTop(J) - 0.3 * u - ch / 2;
      ctx.fillStyle = '#ffd000';
      ctx.fillRect(cx - cw / 2, cy - ch / 2, cw, ch);
      ctx.strokeStyle = '#3a2f00';
      ctx.lineWidth = Math.max(1, 0.03 * u);
      ctx.strokeRect(cx - cw / 2, cy - ch / 2, cw, ch);
    }
    return J;
  }

  // 바닥의 바나나 껍질(갈래 4개, 폭 약 0.7m·화면 최소 16px, 어두운 테두리와 그림자).
  // lift(px): 땅에서 떠 있는 높이(던지거나 튀어 오를 때) — 그림자는 땅에 남는다.
  function drawPeel(ctx, x, y, u, rot, sparkle, lift) {
    const r = peelWidth(u) / 2;
    const up = isNumber(lift) && lift > 0 ? lift : 0;
    // 그림자
    ctx.fillStyle = 'rgba(0, 0, 0, ' + (up > 0 ? 0.18 : 0.3) + ')';
    ctx.beginPath();
    ctx.ellipse(x + r * 0.12, y + r * 0.18, r * 1.05, r * 0.5 * TILT, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.save();
    ctx.translate(x, y - up);
    ctx.rotate(rot);
    ctx.scale(1, TILT);
    ctx.lineCap = 'round';
    const lw = Math.max(3, 0.13 * u);
    const prong = (k) => {
      const a = (k * Math.PI) / 2 + 0.4;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.quadraticCurveTo(Math.cos(a) * r * 0.7 - Math.sin(a) * r * 0.25, Math.sin(a) * r * 0.7 + Math.cos(a) * r * 0.25, Math.cos(a) * r, Math.sin(a) * r);
      ctx.stroke();
    };
    // 어두운 테두리 → 노란 갈래
    ctx.strokeStyle = BANANA_EDGE;
    ctx.lineWidth = lw + 3;
    for (let k = 0; k < 4; k++) prong(k);
    ctx.strokeStyle = PEEL_YELLOW;
    ctx.lineWidth = lw;
    for (let k = 0; k < 4; k++) prong(k);
    ctx.fillStyle = '#6b4b12';
    dot(ctx, 0, 0, Math.max(2, 0.07 * u));
    ctx.restore();
    y -= up;
    if (sparkle > 0) {
      ctx.strokeStyle = 'rgba(255, 255, 255, ' + sparkle.toFixed(3) + ')';
      ctx.lineWidth = 1.5;
      const s = r * 1.4;
      line(ctx, x - s, y - r, x + s, y - r);
      line(ctx, x, y - r - s, x, y - r + s);
    }
  }

  // ── 트랙 ────────────────────────────────────────────────

  // 경기장 모양(직선 + 반원) 경로. r은 반원 반지름.
  function stadiumPath(ctx, half, r) {
    ctx.beginPath();
    ctx.moveTo(-half, -r);
    ctx.lineTo(half, -r);
    ctx.arc(half, 0, r, -Math.PI / 2, Math.PI / 2);
    ctx.lineTo(-half, r);
    ctx.arc(-half, 0, r, Math.PI / 2, Math.PI * 1.5);
    ctx.closePath();
  }

  // ── 운동회 풍경(트랙 바깥) ──────────────────────────────
  // 관중석 대신 나무·꽃밭·줄무늬 천막·만국기 줄, 홈 직선 옆 응원 천막.
  // 배치는 시드 없이 코스만으로 정한다(같은 코스면 같은 배치). 색은 트랙·캐릭터보다 튀지 않게 채도·명도를 낮춘다.

  const SCENERY_GAP = 2.2; // 트랙 바깥 선에서 나무·천막·꽃밭까지 최소 거리(m). 트랙 둘레 바닥(1.6m)도 피한다
  const SCENERY = Object.freeze({
    ground: '#5d7052', // 트랙 바깥 땅(안쪽 잔디보다 어둡고 흐림)
    treeShadow: 'rgba(0, 0, 0, 0.18)',
    tree: '#4f6a48',
    treeLight: '#5f7b57',
    bed: '#6e6652',
    flowers: ['#b98c97', '#c8b27c', '#a291b3', '#c4a0a0'],
    tents: [['#9a6a66', '#d8d0c4'], ['#6a7f96', '#d8d0c4'], ['#7d8a63', '#d8d0c4']],
    cheerTent: ['#b5845a', '#e2d6c2'],
    banner: '#e9e1cf',
    bannerEdge: '#9c5b4b',
    bannerText: '#8f3b2b',
    pole: '#8a8478',
    rope: 'rgba(235, 230, 220, 0.55)',
    flags: ['#b46a6a', '#c9b46e', '#6f8fb0', '#7fa07a', '#c2c0b8', '#a07fb0'],
    skin: '#d8b48c',
    shirts: ['#b0605a', '#5f7fa6', '#c2a24f', '#6f9a6a', '#9a6fa6', '#c27f4f', '#5f9a9a', '#a6a05f'],
    pompom: '#cdb866',
  });

  // 0 이상 1 미만의 고정 값(무작위가 아니라 번호로 정함).
  function hash01(k) {
    const s = Math.sin(k * 12.9898 + 78.233) * 43758.5453;
    return s - Math.floor(s);
  }

  // 경기장 가운데 선분(x -half~half, y 0)에서 점·원·사각형까지의 거리. 트랙 바깥 선 바깥이면 R+W보다 크다.
  function centerDist(half, x, y) {
    return Math.hypot(Math.max(0, Math.abs(x) - half), y);
  }
  function rectDist(half, r) {
    const dx = Math.max(0, Math.abs(r.x) - r.w / 2 - half);
    const dy = Math.max(0, Math.abs(r.y) - r.h / 2);
    return Math.hypot(dx, dy);
  }

  // 코스 → 풍경 배치 {edge, trees, flowers, tents, flags, cheer}. 단위 m, 좌표는 course.js와 같다.
  //   trees: [{x, y, r}] 위에서 본 둥근 나무, flowers: [{x, y, r, dots: [{x, y, c}]}] 꽃밭,
  //   tents: [{x, y, w, h, colors}] 줄무늬 지붕 천막, flags: [{x1, y1, x2, y2, colors}] 만국기 줄(직선 위를 가로지름),
  //   cheer: {x, y, w, h, colors, side, banner: {x, y, w, h, text}, people: [{x, y, shirt, item, phase}]} 응원 천막.
  function sceneryLayout(course) {
    const R = course.radius;
    const TW = course.width;
    const half = (course.straight || 100) / 2;
    const edge = R + TW; // 바깥 레인 선
    const b = course.bounds || { minX: -half - edge - 14, maxX: half + edge + 14, minY: -edge - 14, maxY: edge + 14 };
    const rects = []; // 겹침 검사용 사각형
    const circles = []; // 겹침 검사용 원
    const inBounds = (x, y, rx, ry) => x - rx >= b.minX && x + rx <= b.maxX && y - ry >= b.minY && y + ry <= b.maxY;
    const hitsRect = (x, y, r, q) => {
      const dx = Math.max(0, Math.abs(x - q.x) - q.w / 2);
      const dy = Math.max(0, Math.abs(y - q.y) - q.h / 2);
      return Math.hypot(dx, dy) < r + 0.4;
    };
    const circleFits = (x, y, r) => inBounds(x, y, r, r)
      && centerDist(half, x, y) - r >= edge + SCENERY_GAP
      && !rects.some((q) => hitsRect(x, y, r, q))
      && !circles.some((q) => Math.hypot(x - q.x, y - q.y) < r + q.r + 0.4);

    const out = { edge, trees: [], flowers: [], tents: [], flags: [], cheer: null };

    // 응원 천막: 응원 장치(cheer) 구간 가운데 바깥쪽. 앞줄에 응원하는 사람 7명과 천막 앞의 "응원" 현수막.
    const cheerSeg = course.segments.find((s) => s.feature === 'cheer' && s.zone);
    if (cheerSeg) {
      const z = cheerSeg.zone;
      const a = course.pointAt(z.from, 1);
      const c = course.pointAt(z.to, 1);
      const m = course.pointAt((z.from + z.to) / 2, 1);
      const side = m.y >= 0 ? 1 : -1;
      const w = Math.min(Math.abs(c.x - a.x) * 0.42, 26);
      const h = 5.5;
      const front = edge + 4.8; // 천막 앞쪽 가장자리(트랙 쪽)
      const cheer = {
        x: m.x, y: side * (front + h / 2), w, h, side, colors: SCENERY.cheerTent,
        banner: { x: m.x, y: side * front, w: Math.min(8, w * 0.4), h: 1.5, text: '응원' },
        people: [],
      };
      const count = 7;
      for (let i = 0; i < count; i++) {
        cheer.people.push({
          x: m.x + (i - (count - 1) / 2) * ((w * 0.85) / (count - 1)),
          y: side * (edge + 3.4),
          shirt: SCENERY.shirts[i % SCENERY.shirts.length],
          item: i % 2 ? 'pompom' : 'flag',
          phase: i * 1.7,
        });
      }
      out.cheer = cheer;
      // 겹침 검사에는 사람 줄까지 넣는다
      const near = edge + 2.6;
      const far = front + h;
      rects.push({ x: m.x, y: (side * (near + far)) / 2, w: w + 1, h: far - near });
    }

    // 줄무늬 천막: 백 직선 바깥 3개, 홈 직선 바깥(응원 천막 양옆) 2개.
    const tentSpots = [[-1, -30], [-1, 0], [-1, 30], [1, -40], [1, 34]];
    tentSpots.forEach(([side, x], i) => {
      const t = { x, y: side * (edge + 5 + 2.5), w: 9, h: 5, colors: SCENERY.tents[i % SCENERY.tents.length] };
      if (!inBounds(t.x, t.y, t.w / 2, t.h / 2) || rectDist(half, t) < edge + SCENERY_GAP) return;
      if (rects.some((q) => Math.abs(q.x - t.x) < (q.w + t.w) / 2 + 0.4 && Math.abs(q.y - t.y) < (q.h + t.h) / 2 + 0.4)) return;
      rects.push(t);
      out.tents.push(t);
    });

    // 만국기 줄: 홈 직선·백 직선 위를 가로질러(안쪽 잔디 기둥 → 바깥 기둥) 건다.
    const flagSpots = [[1, -44], [1, 26], [-1, -16], [-1, 16]];
    for (const [side, x] of flagSpots) {
      const y1 = side * (R - 2.5);
      const y2 = side * (edge + 2.6);
      const n = Math.floor(Math.abs(y2 - y1) / 1.15);
      const colors = [];
      for (let k = 0; k < n; k++) colors.push(SCENERY.flags[(k + Math.round(x)) % SCENERY.flags.length]);
      out.flags.push({ x1: x, y1, x2: x, y2, colors });
      circles.push({ x, y: y2, r: 0.6 }); // 바깥 기둥 자리
    }

    // 꽃밭: 트랙 가까운 줄(바깥 선 + 4m 안팎)에 띄엄띄엄.
    let fi = 0;
    const flowerAt = (x, y, r) => {
      if (!circleFits(x, y, r)) return;
      const dots = [];
      const k = 5 + Math.floor(hash01(fi * 3.1 + 7) * 4);
      for (let j = 0; j < k; j++) {
        const a = hash01(fi * 11 + j * 1.3) * Math.PI * 2;
        const d = Math.sqrt(hash01(fi * 5 + j * 2.7 + 1)) * r * 0.75;
        dots.push({ x: x + Math.cos(a) * d, y: y + Math.sin(a) * d * 0.7, c: SCENERY.flowers[(fi + j) % SCENERY.flowers.length] });
      }
      out.flowers.push({ x, y, r, dots });
      circles.push({ x, y, r });
      fi++;
    };
    for (const side of [-1, 1]) {
      for (let x = -half + 3; x <= half - 3; x += 9) {
        if (hash01(x * 0.37 + side) < 0.35) continue;
        flowerAt(x + (hash01(x + 3) - 0.5) * 2, side * (edge + 4.2), 1.6);
      }
    }
    for (const sx of [-1, 1]) {
      for (let deg = -70; deg <= 70; deg += 28) {
        const a = (deg * Math.PI) / 180;
        const rad = edge + 4.3;
        flowerAt(sx * (half + rad * Math.cos(a)), rad * Math.sin(a), 1.5);
      }
    }

    // 나무: 남은 자리를 격자(번호로 조금씩 어긋남)로 채운다.
    let ti = 0;
    const step = 6.4;
    for (let gy = b.minY + 3; gy <= b.maxY - 3; gy += step) {
      for (let gx = b.minX + 3; gx <= b.maxX - 3; gx += step) {
        const k = ti++;
        const x = gx + (hash01(k * 1.7 + 0.3) - 0.5) * 2.6;
        const y = gy + (hash01(k * 2.9 + 1.1) - 0.5) * 2.6;
        const r = 1.4 + hash01(k * 4.3 + 2.2) * 0.9;
        if (hash01(k * 0.61 + 5) < 0.2) continue; // 띄엄띄엄
        if (!circleFits(x, y, r)) continue;
        out.trees.push({ x, y, r });
        circles.push({ x, y, r });
      }
    }
    return out;
  }

  function createRenderer(canvas, options) {
    const opts = options || {};
    if (!canvas) throw new Error('캔버스가 없습니다');
    const ctx = opts.context || (canvas.getContext && canvas.getContext('2d'));
    if (!ctx) throw new Error('2D 그리기를 쓸 수 없습니다');
    const course = opts.course;
    if (!course || typeof course.pointAt !== 'function') throw new Error('course가 필요합니다');

    const len = course.length;
    const R = course.radius;
    const TW = course.width;
    const half = (course.straight || 100) / 2;
    const lanes = course.lanes || 8;
    const bounds = course.bounds || { minX: -half - R - TW - 14, minY: -R - TW - 14, width: 2 * (half + R + TW + 14), height: 2 * (R + TW + 14) };
    const scenery = sceneryLayout(course); // 운동회 풍경(한 번만 만든다)

    let dpr = 1;
    let width = isNumber(canvas.width) && canvas.width > 0 ? canvas.width : 300;
    let height = isNumber(canvas.height) && canvas.height > 0 ? canvas.height : 150;
    let camera = null;
    let lastRace = null;
    let goneAt = new Map(); // 껍질 id → 밟혀 사라진 경기 시각(날아가는 그림용)
    let last = null;
    let ox = 0; // 화면 좌표 원점 이동(작은 창)
    let oy = 0;
    let clock = 0; // 화면 시간(초, dt 누적) — 작은 창 3.2초
    let seenSpot = null; // 마지막으로 본 스포트라이트 객체
    let inset = null; // 작은 창 {spot, until}
    let bubble = null; // 지금 말풍선 {key, type, text, ids, actor, target, t, until, views: {main, inset}(자리 상태)}
    let frameDt = 0; // 이번 프레임 화면 시간(초) — 말풍선 따라가기
    let prevState = new Map(); // 사람 id → 지난 프레임 상태(꽈당·슝 시작 찾기)
    let leaderId = null;
    let lastOvertakeAt = -Infinity;
    let effects = []; // [{kind, id, t}] 경기 시각 기준
    let strides = new Map(); // 사람 id → 달리기 동작 위상(라디안, 경기 시간에 따라 누적)
    let strideAt = null; // 위상을 마지막으로 누적한 경기 시각
    let slips = new Map(); // 바나나 껍질로 넘어진 사람 id → 밟은 경기 시각(넘어져 있는 동안)
    let judgeShot = null; // 마지막 지름길 {start, until, result, p, endP, actor, src}
    let shortcutHold = null; // 마지막으로 본 지름길 스포트라이트 {spot, at(경기 시각)} — 끝난 뒤 SHORTCUT_HOLD 동안 드론이 머문다
    let judgeNow = null; // 이번 프레임 심판 상태(judgeState)
    let judgeDrawn = null; // 이번 프레임 큰 화면에 그린 심판 {x, y, h, top, mark, binoculars}

    // 사람마다 지금 속력의 주기 빠르기로 위상을 누적한다(속력이 바뀌어도 동작이 튀지 않게).
    function advanceStrides(race, time) {
      const runners = race && Array.isArray(race.runners) ? race.runners : [];
      const dt = strideAt == null ? 0 : clamp(time - strideAt, 0, 0.25);
      strideAt = time;
      for (const r of runners) {
        if (!r || !isNumber(r.id)) continue;
        const prev = strides.has(r.id) ? strides.get(r.id) : strideOffset(r.id);
        strides.set(r.id, (prev + Math.PI * 2 * strideRate(drawSpeed(r)) * dt) % (Math.PI * 2000));
      }
    }

    // 캔버스 크기를 화면 크기(CSS 픽셀 × 기기 배율)에 맞춘다. 화면 크기가 없으면(Node) 지금 크기를 쓴다.
    function resize() {
      const ratio = isNumber(opts.pixelRatio)
        ? opts.pixelRatio
        : typeof window !== 'undefined' && isNumber(window.devicePixelRatio)
          ? window.devicePixelRatio
          : 1;
      dpr = clamp(ratio, 1, 3);
      const cw = canvas.clientWidth;
      const ch = canvas.clientHeight;
      if (isNumber(cw) && cw > 0 && isNumber(ch) && ch > 0) {
        width = cw;
        height = ch;
        const pw = Math.round(cw * dpr);
        const ph = Math.round(ch * dpr);
        if (canvas.width !== pw) canvas.width = pw;
        if (canvas.height !== ph) canvas.height = ph;
      } else {
        dpr = 1;
        width = canvas.width > 0 ? canvas.width : width;
        height = canvas.height > 0 ? canvas.height : height;
      }
      return { width, height, pixelRatio: dpr };
    }

    // 월드(m) 좌표로 그리도록 변환을 건다.
    function worldTransform(cam, viewW, viewH) {
      const s = cam.scale;
      ctx.setTransform(
        dpr * s, 0, 0, dpr * s * TILT,
        dpr * (ox + viewW / 2 - cam.x * s), dpr * (oy + viewH / 2 - cam.y * s * TILT),
      );
    }

    // 화면(px) 좌표. 작은 창을 그릴 때는 (ox, oy)만큼 옮긴다.
    function screenTransform() {
      ctx.setTransform(dpr, 0, 0, dpr, dpr * ox, dpr * oy);
    }

    function label(text, x, y, size) {
      ctx.font = 'bold ' + size + 'px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineWidth = Math.max(2, size / 4);
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.6)';
      ctx.strokeText(text, x, y);
      ctx.fillStyle = '#ffffff';
      ctx.fillText(text, x, y);
    }

    // 월드 좌표(x, y)의 반지름 r짜리 물건이 화면(작은 창이면 그 창)에 걸치는지.
    function seenFn(cam, viewW, viewH) {
      const s = cam.scale;
      const hw = viewW / 2 / s;
      const hh = viewH / 2 / (s * TILT);
      return (x, y, r) => Math.abs(x - cam.x) <= hw + r && Math.abs(y - cam.y) <= hh + r;
    }

    // 땅 위 풍경: 나무 그림자·수관, 꽃밭, 줄무늬 천막, 응원 천막과 응원하는 사람(월드 좌표로 그림).
    function drawSceneryGround(cam, viewW, viewH, time) {
      const seen = seenFn(cam, viewW, viewH);

      // 꽃밭(흙 바탕 + 꽃 점, 색별로 묶어 그림)
      const flowers = scenery.flowers.filter((f) => seen(f.x, f.y, f.r));
      if (flowers.length) {
        ctx.fillStyle = SCENERY.bed;
        ctx.beginPath();
        for (const f of flowers) {
          ctx.moveTo(f.x + f.r, f.y);
          ctx.ellipse(f.x, f.y, f.r, f.r * 0.7, 0, 0, Math.PI * 2);
        }
        ctx.fill();
        for (const color of SCENERY.flowers) {
          ctx.fillStyle = color;
          ctx.beginPath();
          for (const f of flowers) {
            for (const d of f.dots) {
              if (d.c !== color) continue;
              ctx.moveTo(d.x + 0.3, d.y);
              ctx.arc(d.x, d.y, 0.3, 0, Math.PI * 2);
            }
          }
          ctx.fill();
        }
      }

      // 천막(그림자 → 줄무늬 지붕 → 테두리·용마루)
      const tents = scenery.tents.slice();
      if (scenery.cheer) tents.push(scenery.cheer);
      for (const t of tents) {
        if (!seen(t.x, t.y, Math.max(t.w, t.h))) continue;
        const x0 = t.x - t.w / 2;
        const y0 = t.y - t.h / 2;
        ctx.fillStyle = SCENERY.treeShadow;
        ctx.fillRect(x0 + 0.5, y0 + 0.6, t.w, t.h);
        const stripes = Math.max(3, Math.round(t.w / 1.5));
        const sw = t.w / stripes;
        for (let k = 0; k < stripes; k++) {
          ctx.fillStyle = t.colors[k % 2];
          ctx.fillRect(x0 + k * sw, y0, sw, t.h);
        }
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.22)';
        ctx.lineWidth = 0.12;
        ctx.strokeRect(x0, y0, t.w, t.h);
        line(ctx, x0, t.y, x0 + t.w, t.y);
      }

      // 나무(그림자 → 수관 → 밝은 쪽)
      const trees = scenery.trees.filter((t) => seen(t.x, t.y, t.r + 1));
      const layers = [
        [SCENERY.treeShadow, 0.5, 0.6, 1],
        [SCENERY.tree, 0, 0, 1],
        [SCENERY.treeLight, -0.3, -0.3, 0.55],
      ];
      for (const [color, dx, dy, k] of layers) {
        if (!trees.length) break;
        ctx.fillStyle = color;
        ctx.beginPath();
        for (const t of trees) {
          const r = t.r * k;
          const cx = t.x + dx * t.r;
          const cy = t.y + dy * t.r;
          ctx.moveTo(cx + r, cy);
          ctx.arc(cx, cy, r, 0, Math.PI * 2);
        }
        ctx.fill();
      }

      // 응원 천막: 현수막 바탕과 응원하는 사람(깃발·응원 술을 흔든다)
      const cheer = scenery.cheer;
      if (cheer && seen(cheer.x, cheer.y, cheer.w)) {
        const bn = cheer.banner;
        ctx.fillStyle = SCENERY.banner;
        ctx.fillRect(bn.x - bn.w / 2, bn.y - bn.h / 2, bn.w, bn.h);
        ctx.strokeStyle = SCENERY.bannerEdge;
        ctx.lineWidth = 0.15;
        ctx.strokeRect(bn.x - bn.w / 2, bn.y - bn.h / 2, bn.w, bn.h);
        for (const p of cheer.people) {
          const jump = Math.abs(Math.sin(time * 4 + p.phase)) * 0.25;
          const wave = Math.sin(time * 5 + p.phase);
          const top = p.y - jump;
          ctx.fillStyle = 'rgba(0, 0, 0, 0.15)';
          ctx.beginPath();
          ctx.ellipse(p.x, p.y + 0.1, 0.45, 0.2, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = p.shirt;
          ctx.fillRect(p.x - 0.28, top - 1.15, 0.56, 0.8);
          ctx.strokeStyle = SCENERY.skin;
          ctx.lineWidth = 0.16;
          ctx.lineCap = 'round';
          const hand = { x: p.x + 0.5, y: top - 1.75 + wave * 0.15 };
          line(ctx, p.x + 0.22, top - 1.05, hand.x, hand.y);
          const other = { x: p.x - 0.5, y: top - 1.6 - wave * 0.15 };
          line(ctx, p.x - 0.22, top - 1.05, other.x, other.y);
          ctx.fillStyle = SCENERY.skin;
          dot(ctx, p.x, top - 1.4, 0.24);
          if (p.item === 'flag') {
            ctx.strokeStyle = SCENERY.pole;
            ctx.lineWidth = 0.08;
            line(ctx, hand.x, hand.y, hand.x, hand.y - 0.9);
            ctx.fillStyle = SCENERY.flags[Math.round(p.phase) % SCENERY.flags.length];
            const fw = 0.6 * (0.6 + 0.4 * Math.cos(time * 6 + p.phase));
            ctx.fillRect(hand.x, hand.y - 0.9, fw, 0.4);
          } else {
            ctx.fillStyle = SCENERY.pompom;
            dot(ctx, hand.x, hand.y, 0.26);
            dot(ctx, other.x, other.y, 0.26);
          }
        }
        ctx.lineCap = 'butt';
      }
    }

    // 만국기 줄: 기둥 두 개 사이에 살짝 처진 줄과 작은 깃발들.
    function drawFlags(cam, viewW, viewH, time) {
      const seen = seenFn(cam, viewW, viewH);
      for (const f of scenery.flags) {
        const mx = (f.x1 + f.x2) / 2;
        const my = (f.y1 + f.y2) / 2;
        if (!seen(mx, my, Math.abs(f.y2 - f.y1) / 2 + Math.abs(f.x2 - f.x1) / 2 + 2)) continue;
        const sag = 1.2; // 줄 처짐(화면 오른쪽으로 살짝)
        const at = (t) => ({
          x: f.x1 + (f.x2 - f.x1) * t + sag * 4 * t * (1 - t),
          y: f.y1 + (f.y2 - f.y1) * t,
        });
        ctx.fillStyle = SCENERY.pole;
        dot(ctx, f.x1, f.y1, 0.3);
        dot(ctx, f.x2, f.y2, 0.3);
        ctx.strokeStyle = SCENERY.rope;
        ctx.lineWidth = 0.08;
        ctx.beginPath();
        ctx.moveTo(f.x1, f.y1);
        ctx.quadraticCurveTo(mx + sag * 2, my, f.x2, f.y2);
        ctx.stroke();
        const n = f.colors.length;
        for (let k = 0; k < n; k++) {
          const t = (k + 0.5) / n;
          const p = at(t);
          const flutter = 0.75 + 0.25 * Math.sin(time * 3 + k * 0.9);
          ctx.fillStyle = f.colors[k];
          ctx.beginPath();
          ctx.moveTo(p.x, p.y - 0.3);
          ctx.lineTo(p.x + 0.7 * flutter, p.y);
          ctx.lineTo(p.x, p.y + 0.3);
          ctx.closePath();
          ctx.fill();
        }
      }
    }

    // 응원 천막 현수막 글자 "응원"(화면 좌표, 또렷하게).
    function drawBannerText(cam, viewW, viewH) {
      const cheer = scenery.cheer;
      if (!cheer) return;
      const bn = cheer.banner;
      const sp = worldToScreen(cam, bn.x, bn.y, viewW, viewH);
      const u = cam.scale;
      if (sp.x < -bn.w * u || sp.x > viewW + bn.w * u || sp.y < -40 || sp.y > viewH + 40) return;
      const size = clamp(Math.round(bn.h * u * TILT * 0.75), 9, 30);
      ctx.font = 'bold ' + size + 'px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = SCENERY.bannerText;
      ctx.fillText(bn.text, sp.x, sp.y);
    }

    function drawTrack(cam, viewW, viewH, time) {
      const px = 1 / cam.scale; // 1px의 월드 길이
      worldTransform(cam, viewW, viewH);

      // 트랙 바깥 땅(운동회 풍경 바탕). 코스 bounds 밖이 화면에 들어와도(출발·결승 장면의 화면 아래쪽) 어두운 빈 띠가 생기지 않게
      // 보이는 범위까지 같은 땅으로 채운다.
      const visW = viewW / cam.scale;
      const visH = viewH / (cam.scale * TILT);
      const gx0 = Math.min(bounds.minX, cam.x - visW / 2 - 1);
      const gy0 = Math.min(bounds.minY, cam.y - visH / 2 - 1);
      const gx1 = Math.max(bounds.minX + bounds.width, cam.x + visW / 2 + 1);
      const gy1 = Math.max(bounds.minY + bounds.height, cam.y + visH / 2 + 1);
      ctx.fillStyle = SCENERY.ground;
      ctx.fillRect(gx0, gy0, gx1 - gx0, gy1 - gy0);
      drawSceneryGround(cam, viewW, viewH, time);

      // 트랙 둘레 바닥, 트랙, 안쪽 잔디
      stadiumPath(ctx, half, R + TW + 1.6);
      ctx.fillStyle = '#cdb99a';
      ctx.fill();
      stadiumPath(ctx, half, R + TW);
      ctx.fillStyle = '#b4513a';
      ctx.fill();
      stadiumPath(ctx, half, R);
      ctx.fillStyle = '#4c9a43';
      ctx.fill();
      ctx.save();
      stadiumPath(ctx, half, R);
      ctx.clip();
      ctx.fillStyle = '#55a54b';
      for (let x = -half - R, k = 0; x < half + R; x += 6, k++) {
        if (k % 2) ctx.fillRect(x, -R, 6, R * 2);
      }
      ctx.restore();

      // 레인 선
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
      ctx.lineWidth = Math.max(0.06, px * 1.2);
      for (let k = 0; k <= lanes; k++) {
        stadiumPath(ctx, half, R + (k * TW) / lanes);
        ctx.stroke();
      }

      // 출발선(흰 줄)
      const s0 = course.pointAt(0, 0);
      const s1 = course.pointAt(0, 1);
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 0.35;
      ctx.beginPath();
      ctx.moveTo(s0.x, s0.y);
      ctx.lineTo(s1.x, s1.y);
      ctx.stroke();

      // 결승선(체크무늬)
      const f0 = course.pointAt(len, 0);
      const f1 = course.pointAt(len, 1);
      const h = f0.heading;
      const acrossSign = (f1.x - f0.x) * -Math.sin(h) + (f1.y - f0.y) * Math.cos(h) >= 0 ? 1 : -1;
      const cell = 0.5;
      ctx.save();
      ctx.translate(f0.x, f0.y);
      ctx.rotate(h);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(-cell, 0, cell * 2, acrossSign * TW);
      ctx.fillStyle = '#111111';
      const cells = Math.round(TW / cell);
      for (let i = 0; i < cells; i++) {
        for (let col = 0; col < 2; col++) {
          if ((i + col) % 2) ctx.fillRect(-cell + col * cell, acrossSign * i * cell, cell, acrossSign * cell);
        }
      }
      ctx.restore();

      // 코너 장치
      for (const seg of course.segments) {
        const z = seg.zone;
        if (!z) continue;
        const mid = (z.from + z.to) / 2;
        if (seg.feature === 'puddle') {
          const pt = course.pointAt(mid, (z.latMin + z.latMax) / 2);
          const rx = (z.to - z.from) / 2 + 0.6;
          const ry = ((z.latMax - z.latMin) * TW) / 2 + 0.3;
          ctx.fillStyle = 'rgba(52, 128, 214, 0.8)';
          ctx.beginPath();
          ctx.ellipse(pt.x, pt.y, rx, ry, pt.heading, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = 'rgba(120, 185, 245, 0.85)';
          ctx.beginPath();
          ctx.ellipse(pt.x, pt.y, rx * 0.55, ry * 0.45, pt.heading, 0, Math.PI * 2);
          ctx.fill();
          // 잔물결
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.7)';
          ctx.lineWidth = 0.12;
          const ripple = (time * 0.6) % 1;
          ctx.beginPath();
          ctx.ellipse(pt.x, pt.y, rx * (0.3 + 0.6 * ripple), ry * (0.3 + 0.6 * ripple), pt.heading, 0, Math.PI * 2);
          ctx.stroke();
        } else if (seg.feature === 'shortcut') {
          // 안쪽 잔디에 밟아 다진 지름길 자국(경로 in→out 직선, 없으면 예전처럼 구간 양끝)
          const path = grassPath(course);
          const a = path ? path.in : course.pointAt(z.from, 0);
          const b = path ? path.out : course.pointAt(z.to, 0);
          ctx.strokeStyle = 'rgba(205, 225, 140, 0.55)';
          ctx.lineWidth = 1.4;
          ctx.setLineDash([1.2, 0.8]);
          line(ctx, a.x, a.y, b.x, b.y);
          ctx.setLineDash([]);
          // 감시 범위 빛(바닥에 깔리는 반투명 부채꼴 — 사람보다 먼저 그린다)
          drawCone(judgeNow || judgeState(null, null, time));
        }
      }

      // 만국기 줄(트랙 위를 가로지름 — 사람보다 먼저 그려 사람을 가리지 않는다)
      drawFlags(cam, viewW, viewH, time);

      // 화면 좌표로 그리는 장치 그림(심판)과 이름
      screenTransform();
      const u = cam.scale;
      drawBannerText(cam, viewW, viewH);
      for (const seg of course.segments) {
        const z = seg.zone;
        if (!z) continue;
        const mid = (z.from + z.to) / 2;
        let at = null;
        let text = '';
        if (seg.feature === 'puddle') {
          at = course.pointAt(mid, z.latMax + 0.25);
          text = '물웅덩이';
        } else if (seg.feature === 'shortcut') {
          const a = course.pointAt(z.from, 0);
          const b = course.pointAt(z.to, 0);
          const ref = { x: (a.x + b.x) / 2 + (a.x + b.x > 0 ? -1 : 1) * 1.5, y: (a.y + b.y) / 2 };
          const jd = judgeNow || judgeState(null, null, time);
          drawNoEntrySign(cam, viewW, viewH);
          drawJudge(cam, viewW, viewH, jd, time);
          at = { x: ref.x, y: ref.y + 1.2 };
          text = '잔디 지름길';
        }
        if (!at) continue;
        const sp = worldToScreen(cam, at.x, at.y, viewW, viewH);
        if (sp.x < -80 || sp.x > viewW + 80 || sp.y < -20 || sp.y > viewH + 20) continue;
        label(text, sp.x, sp.y, clamp(Math.round(u * 0.45), 12, 18));
      }
    }

    // 심판 상태 {x, y, base, reach, look}. 자리는 고정(judgeSpot). 지름길 스포트라이트의 사람(겹쳐 들어선 사람이 있으면
    // 걸릴 사람 먼저)을 기억해 두었다가(judgeShot) 끝난 뒤에도 갸웃하기·호루라기 내리기를 이어 간다.
    // 걸리는 순간(at)은 경로 진행 비율 u가 시간에 따라 고르게 늘어나므로 미리 알 수 있다(걸리기 직전에 홱 돌아본다).
    // race가 없으면 평소 두리번거리기만.
    function judgeState(race, spot, time) {
      const runners = race && Array.isArray(race.runners) ? race.runners : [];
      const home = judgeSpot(course);
      const path = grassPath(course);
      const byId = (id) => runners.find((x) => x && x.id === id);
      if (spot && spot.type === 'shortcut' && spot.actor != null) {
        const focus = shortcutFocus(spot, runners);
        let pick = null;
        if (focus) {
          const c = focus.id === spot.actor ? { result: spot.result } : (spot.others || []).find((o) => o.actor === focus.id) || {};
          const sr = focus.shortcut.result;
          pick = { r: focus, result: sr === 'caught' || sr === 'success' ? sr : c.result === 'caught' ? 'caught' : 'success' };
        }
        if (pick) {
          const sc = pick.r.shortcut;
          if (!judgeShot || judgeShot.actor !== pick.r.id || judgeShot.src !== spot) {
            judgeShot = {
              src: spot, actor: pick.r.id, result: pick.result,
              start: isNumber(sc.start) ? Math.min(sc.start, time) : time,
              until: isNumber(sc.until) ? sc.until : time + 2,
              at: Infinity, dir: 0,
            };
          }
          if (isNumber(sc.until)) judgeShot.until = sc.until;
          if (pick.result === 'caught') {
            if (sc.phase === 'caught' || sc.phase === 'back') judgeShot.at = Math.min(judgeShot.at, time);
            else if (isNumber(sc.u) && sc.u > 0.02 && time > judgeShot.start) {
              judgeShot.at = Math.max(time, judgeShot.start + ((time - judgeShot.start) * CATCH_U) / sc.u);
            }
          }
        }
      }
      const shot = judgeShot && time >= judgeShot.start ? judgeShot : null;
      let look;
      if (shot) {
        const r = byId(shot.actor);
        if (r && r.shortcut) {
          const q = runnerPoint(course, r);
          shot.dir = judgeDir(home, q.x, q.y);
        }
        const enter = path ? judgeDir(home, path.in.x, path.in.y) : shot.dir;
        look = judgeLook(time, { start: shot.start, until: shot.until, result: shot.result, dir: shot.dir, at: shot.at, enter }, home.reach);
      } else {
        look = judgeLook(time, null, home.reach);
      }
      return { x: home.x, y: home.y, base: home.base, reach: home.reach, look };
    }

    // 감시 범위 빛: 심판 발밑에서 고개 방향으로 벌어진 반투명 부채꼴(월드 좌표 — 잔디 위를 좌우로 쓴다).
    // 걸린 순간에는 빨간빛으로 번쩍. 월드 변환이 걸린 상태에서 부른다.
    function drawCone(jd) {
      const c = jd.look.cone;
      if (!c) return;
      const a = jd.base + c.angle;
      ctx.fillStyle = CONE_COLORS.watch;
      ctx.beginPath();
      ctx.moveTo(jd.x, jd.y);
      ctx.arc(jd.x, jd.y, c.radius, a - c.spread / 2, a + c.spread / 2);
      ctx.closePath();
      ctx.fill();
      if (jd.look.flash > 0) {
        const alpha0 = ctx.globalAlpha;
        ctx.globalAlpha = alpha0 * clamp(0.35 + 0.65 * jd.look.flash, 0, 1) * (0.75 + 0.25 * Math.sin(jd.look.flash * 40));
        ctx.fillStyle = CONE_COLORS.caught;
        ctx.beginPath();
        ctx.moveTo(jd.x, jd.y);
        ctx.arc(jd.x, jd.y, c.radius, a - c.spread / 2, a + c.spread / 2);
        ctx.closePath();
        ctx.fill();
        ctx.globalAlpha = alpha0;
      }
    }

    // "잔디 출입 금지" 팻말: 지름길 들어가는 점(in) 곁 잔디에 박힌 말뚝과 흰 판(화면 좌표).
    function drawNoEntrySign(cam, viewW, viewH) {
      const path = grassPath(course);
      if (!path || !path.judge) return;
      const mx = (path.in.x + path.out.x) / 2;
      const my = (path.in.y + path.out.y) / 2;
      const nl = Math.hypot(path.judge.x - mx, path.judge.y - my) || 1;
      const nx = (path.judge.x - mx) / nl; // 잔디 안쪽
      const ny = (path.judge.y - my) / nl;
      const dl = Math.hypot(path.out.x - path.in.x, path.out.y - path.in.y) || 1;
      const ax = (path.out.x - path.in.x) / dl;
      const ay = (path.out.y - path.in.y) / dl;
      const wx = path.in.x + nx * 2.4 + ax * 1.2;
      const wy = path.in.y + ny * 2.4 + ay * 1.2;
      const u = cam.scale;
      const sp = worldToScreen(cam, wx, wy, viewW, viewH);
      if (sp.x < -160 || sp.x > viewW + 160 || sp.y < -60 || sp.y > viewH + 120) return;
      const text = '잔디 출입 금지';
      const size = clamp(Math.round(u * 0.36), 10, 18);
      ctx.font = 'bold ' + size + 'px system-ui, sans-serif';
      const tw = ctx.measureText(text).width;
      const bw = tw + size * 0.9;
      const bh = size * 1.6;
      const post = Math.max(10, 1.1 * u);
      // 말뚝
      ctx.strokeStyle = '#6b4a2b';
      ctx.lineWidth = Math.max(2, 0.1 * u);
      line(ctx, sp.x, sp.y, sp.x, sp.y - post);
      // 판(흰 바탕·빨간 테두리)
      const bx = sp.x - bw / 2;
      const by = sp.y - post - bh;
      ctx.fillStyle = 'rgba(0, 0, 0, 0.2)';
      ctx.fillRect(bx + 2, by + 2, bw, bh);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(bx, by, bw, bh);
      ctx.strokeStyle = '#d62828';
      ctx.lineWidth = Math.max(2, size / 7);
      ctx.strokeRect(bx, by, bw, bh);
      ctx.fillStyle = '#b00020';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, sp.x, by + bh / 2 + 1);
    }

    // 심판 자세: 서 있는 자세에서 두리번거릴 때는 두 손으로 쌍안경을 눈에 대고, 카드를 들 때는 한 손을 높이 든다.
    function judgePose(look, time) {
      const pose = runnerPose({ id: 3, state: 'stunned', speed: 0 }, time);
      const set = (side, target) => {
        const ik = reachTo(pose.shoulder, target, SEG.upper, SEG.fore, -1);
        pose[side] = Object.assign({}, pose[side], { elbow: ik.mid, hand: ik.end });
      };
      if (look.binoculars) {
        set('near', { x: pose.head.x + 0.2, y: pose.head.y - 0.04 });
        set('far', { x: pose.head.x + 0.18, y: pose.head.y - 0.06 });
      } else if (look.card) {
        set('near', { x: pose.shoulder.x + 0.22, y: pose.shoulder.y + 0.5 });
      }
      return pose;
    }

    // 심판: 선수 키의 1.4배(화면 최소 JUDGE_MIN_PX), 줄무늬 심판복·검은 모자·목에 건 호루라기, 쌍안경,
    // 머리 위 눈 표시(보는 쪽을 향함)와 ?/! 마크, 걸리면 호루라기 "삐익!"·노란 카드, 성공 뒤에는 갸웃.
    // → 그린 심판 {x, y(발 밑), h(화면 키), top, mark, binoculars} 또는 null(화면 밖).
    function drawJudge(cam, viewW, viewH, jd, time) {
      const u = cam.scale;
      const ju = Math.max(u * JUDGE_SCALE, JUDGE_MIN_PX / BODY);
      const sp = worldToScreen(cam, jd.x, jd.y, viewW, viewH);
      if (!(sp.x > -3 * ju && sp.x < viewW + 3 * ju && sp.y > -1 * ju && sp.y < viewH + 3.5 * ju)) return null;
      const look = jd.look;
      const a = jd.base + look.angle; // 월드에서 보는 방향
      const lx = Math.cos(a);
      const ly = Math.sin(a) * TILT;
      const dir = lx >= 0 ? 1 : -1;
      const pose = judgePose(look, time);
      ctx.save();
      // 갸웃: 몸 전체를 발 밑 기준으로 살짝 기울인다.
      if (look.tilt > 0) {
        ctx.translate(sp.x, sp.y);
        ctx.rotate(dir * 0.18 * look.tilt);
        ctx.translate(-sp.x, -sp.y);
      }
      // 심판도 꼬마 선수(줄무늬 셔츠). 모자·호루라기·쌍안경은 그린 B 관절(큰 머리) 기준으로 덧그린다.
      const J = drawFigure(ctx, sp.x, sp.y, ju, { pose, dir, stripes: true, time, seed: 3, id: 'judge', card: look.card });
      const hc = J.head;
      const hr = Math.max(1.5, J.L.headR);
      // 모자(검은 둥근 모자와 앞으로 나온 챙)
      ctx.fillStyle = '#1b1b1b';
      ctx.beginPath();
      ctx.arc(hc.x, hc.y - hr * 0.2, hr * 1.02, Math.PI, 0);
      ctx.closePath();
      ctx.fill();
      ctx.fillRect(Math.min(hc.x - hr, hc.x + dir * hr * 1.7), hc.y - hr * 0.32, hr * 2.7, Math.max(1.5, hr * 0.26));
      // 목에 건 호루라기(끈 + 은색 호루라기). 불 때는 입에 문다.
      const nk = J.neck;
      const chest = Kid.chest(J);
      const wh = look.whistle ? { x: hc.x + dir * hr * 0.7, y: hc.y + hr * 0.55 } : { x: chest.x + dir * 0.06 * ju, y: chest.y };
      ctx.strokeStyle = '#d62828';
      ctx.lineWidth = Math.max(1, 0.025 * ju);
      line(ctx, nk.x - dir * hr * 0.4, nk.y, wh.x, wh.y);
      ctx.fillStyle = look.whistle ? '#f4f4f4' : '#c8c8c8';
      dot(ctx, wh.x, wh.y, Math.max(look.whistle ? 2.5 : 1.8, (look.whistle ? 0.08 : 0.055) * ju));
      // 쌍안경(두 개의 검은 통) — 눈앞에
      if (look.binoculars) {
        ctx.fillStyle = '#20232a';
        const bx = hc.x + dir * hr * 0.75;
        const br = Math.max(1.5, hr * 0.28);
        dot(ctx, bx, hc.y - hr * 0.05, br);
        dot(ctx, bx - dir * br * 0.5, hc.y + hr * 0.35, br * 0.9);
        ctx.fillStyle = '#7fb8ff';
        dot(ctx, bx + dir * br * 0.45, hc.y - hr * 0.05, br * 0.4);
      }
      ctx.restore();

      // 머리 위 눈 표시: 흰 아몬드 모양 눈, 눈동자가 보는 쪽(화면 방향)으로.
      const es = clamp(0.32 * ju, 7, 22); // 눈 반폭(px)
      const ex = hc.x;
      const ey = hc.y - hr * 1.3 - es * 0.9;
      ctx.fillStyle = '#ffffff';
      ctx.strokeStyle = '#1d1f26';
      ctx.lineWidth = Math.max(1.5, es / 7);
      ctx.beginPath();
      ctx.moveTo(ex - es, ey);
      ctx.quadraticCurveTo(ex, ey - es * 0.95, ex + es, ey);
      ctx.quadraticCurveTo(ex, ey + es * 0.95, ex - es, ey);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      const ll = Math.hypot(lx, ly) || 1;
      ctx.fillStyle = look.flash > 0 || look.mark === '!' ? '#d62828' : '#1d1f26';
      dot(ctx, ex + (lx / ll) * es * 0.45, ey + (ly / ll) * es * 0.28, Math.max(1.5, es * 0.32));

      // ?/! 마크(눈 표시 위)
      const size = clamp(Math.round(ju * 0.6), 14, 34);
      const my = ey - es * 0.7 - size * 0.6;
      if (look.mark === '!') {
        const pop = clamp(1.35 - look.flash * 0.35 + (look.flash > 0.8 ? (look.flash - 0.8) * 2 : 0), 1, 1.6);
        // 노란 카드(머리 오른쪽 위, drawFigure)를 들고 있으면 "!"를 카드 왼쪽으로 비켜 둘이 겹치지 않게 한다.
        const mx = look.card ? ex - (0.05 * ju + size * 0.35 + 3) : ex;
        popText('!', mx, my, size * pop, FOUL_RED, 1);
      } else if (look.mark === '?') {
        popText('?', ex + dir * Math.sin(time * 3) * 0.06 * ju, my, size, '#ffe14d', look.tilt > 0 ? clamp(1.2 - look.tilt * 0.4, 0.4, 1) : 1);
      }
      if (look.whistle) {
        const wob = Math.sin(time * 30) * 0.05 * ju;
        label('삐익!', sp.x + dir * 1.1 * ju + wob, sp.y - 2.1 * ju, clamp(Math.round(ju * 0.45), 12, 26));
      }
      const info = { x: sp.x, y: sp.y, h: BODY * ju, top: my - size / 2, mark: look.mark, binoculars: look.binoculars };
      if (ox === 0 && oy === 0) judgeDrawn = info;
      return info;
    }

    // 껍질을 다 먹고 던지는 중이면 0~1(던진 뒤 경과/THROW_TIME), 아니면 null.
    function throwOf(race, id, time) {
      const peels = race && Array.isArray(race.peels) ? race.peels : [];
      for (const peel of peels) {
        if (!peel || peel.owner !== id || !isNumber(peel.droppedAt)) continue;
        const k = (time - peel.droppedAt) / THROW_TIME;
        if (k >= 0 && k < 1) return k;
      }
      return null;
    }

    function drawPeels(race, cam, viewW, viewH, time) {
      const peels = race && Array.isArray(race.peels) ? race.peels : [];
      const u = cam.scale;
      for (const peel of peels) {
        if (!peel || !isNumber(peel.p)) continue;
        if (peel.gone && !goneAt.has(peel.id)) goneAt.set(peel.id, { t: time, big: false });
        const pt = course.pointAt(peel.p, peel.lat);
        const sp = worldToScreen(cam, pt.x, pt.y, viewW, viewH);
        if (sp.x < -u * 3 || sp.x > viewW + u * 3 || sp.y < -u * 4 || sp.y > viewH + u * 3) continue;
        const rot = (peel.id || 0) * 1.1;
        if (peel.gone) {
          const g = goneAt.get(peel.id);
          if (g.big) {
            // 바나나 클로즈업: 밟힌 껍질이 빙글 돌며 높이 튀어 올랐다가 떨어진다
            const k = (time - g.t - 0.12) / PEEL_FLY;
            if (k < 0) {
              drawPeel(ctx, sp.x, sp.y, u, rot, 0);
              continue;
            }
            if (k >= 1) continue;
            const dir = Math.cos(pt.heading) >= 0 ? 1 : -1;
            ctx.save();
            ctx.globalAlpha = k > 0.8 ? (1 - k) / 0.2 : 1;
            drawPeel(ctx, sp.x + dir * k * 1.6 * u, sp.y, u, rot + k * 16, 0, Math.sin(k * Math.PI) * 2.4 * u);
            ctx.restore();
            continue;
          }
          const k = (time - g.t) / 0.6;
          if (k < 0 || k >= 1) continue;
          // 튕겨 날아가며 사라진다
          ctx.save();
          ctx.globalAlpha = 1 - k;
          drawPeel(ctx, sp.x + k * 1.2 * u, sp.y, u, rot + k * 8, 0, Math.sin(k * Math.PI) * 1.5 * u);
          ctx.restore();
          continue;
        }
        const age = isNumber(peel.droppedAt) ? time - peel.droppedAt : 99;
        const owner = race.runners[peel.owner];
        if (age >= 0 && age < THROW_TIME && owner && isNumber(owner.p)) {
          // 다 먹은 껍질을 어깨 너머로 휙: 머리 위에서 포물선을 그리며 떨어진다
          const k = age / THROW_TIME;
          const op = runnerPoint(course, owner);
          const os = worldToScreen(cam, op.x, op.y, viewW, viewH);
          const x = os.x + (sp.x - os.x) * k;
          const y = os.y + (sp.y - os.y) * k;
          const lift = ((1 - k) * 1.9 + Math.sin(k * Math.PI) * 0.9) * u;
          drawPeel(ctx, x, y, u, rot - (1 - k) * 9, 0, lift);
          if (u * BODY >= 26) popText('휙', os.x - (Math.cos(pt.heading) >= 0 ? 1 : -1) * 0.7 * u, os.y - 2.05 * u, clamp(0.4 * u, 12, 24), '#fff6c2', 1 - k * 0.6);
          continue;
        }
        const sparkle = age >= 0 && age < 1 ? (0.5 + 0.5 * Math.sin(age * 20)) * (1 - age) : 0;
        drawPeel(ctx, sp.x, sp.y, u, rot, sparkle);
      }
    }

    // 바나나 껍질로 넘어진 사람을 기억한다(벌러덩 연출·꽈당 늦추기·껍질 튀어 오름). 스포트라이트·사건 어느 쪽으로 와도 한 번.
    function trackSlips(race, events, spot, time) {
      const runners = Array.isArray(race.runners) ? race.runners : [];
      const add = (id, start) => {
        const r = runners[id];
        if (!r || r.state !== 'fall' || slips.has(id)) return;
        slips.set(id, start);
        // 그 자리에서 밟힌 껍질(사라진 것 중 가장 가까운 것)은 크게 튀어 오른다
        let best = null;
        for (const peel of race.peels || []) {
          if (!peel || !peel.gone || !isNumber(peel.p)) continue;
          const g = goneAt.get(peel.id);
          if (g && (g.big || time - g.t > 0.3)) continue;
          const d = Math.abs(peel.p - r.p);
          if (!best || d < best.d) best = { peel, d };
        }
        if (best) goneAt.set(best.peel.id, { t: start, big: true });
        // "꽈당!"은 벌러덩 누운 뒤에 크게
        effects = effects.filter((e) => !(e.kind === 'fall' && e.id === id));
        effects.push({ kind: 'fall', id, t: start + SLIP_FALL, dur: 1.6, big: true });
      };
      if (Array.isArray(events)) {
        for (const ev of events) if (ev && ev.type === 'bananaSlip' && ev.target != null) add(ev.target, isNumber(ev.t) ? ev.t : time);
      }
      if (spot && spot.type === 'bananaSlip' && spot.target != null) add(spot.target, isNumber(spot.start) ? spot.start : time);
      for (const [id] of slips) {
        const r = runners[id];
        if (!r || r.state !== 'fall') slips.delete(id);
      }
    }

    // focus(Set)가 있으면 그 사람만 또렷하고 나머지는 흐리게 그린다. 그리는 순서는 언제나 화면 y 순서.
    function drawRunners(race, cam, viewW, viewH, time, spot, focus) {
      const runners = race && Array.isArray(race.runners) ? race.runners : [];
      const u = cam.scale;
      const items = [];
      for (const r of runners) {
        if (!r || !isNumber(r.p)) continue;
        const pt = runnerPoint(course, r);
        const sp = worldToScreen(cam, pt.x, pt.y, viewW, viewH);
        items.push({ r, pt, sp });
      }
      // 화면 y가 작은(먼) 사람부터 그려 가까운 사람이 앞에 보인다.
      items.sort((a, b) => a.sp.y - b.sp.y || a.r.id - b.r.id);
      const margin = u * BODY * 1.5;
      let drawn = 0;
      const order = [];
      const shown = [];
      for (const it of items) {
        const { r, pt, sp } = it;
        if (sp.x < -margin || sp.x > viewW + margin || sp.y < -margin || sp.y > viewH + margin * 1.5) continue;
        const state = r.state;
        const dirX = Math.cos(pt.heading);
        // 팔다리 동작은 진행 거리가 아니라 시간에 맞춘 느린 주기(초당 1.4~2.2번)로, 사람마다 누적한 위상을 쓴다.
        const po = { phase: strides.get(r.id) };
        if (state === 'fall' && slips.has(r.id)) po.slipT = Math.max(0, time - slips.get(r.id));
        const throwK = state !== 'fall' ? throwOf(race, r.id, time) : null;
        if (throwK != null) po.throwK = throwK;
        // 걸려서 경로를 거꾸로 달려 돌아가는 동안은 경기 속력이 0이어도 달리는 자세로.
        const pose = runnerPose(r.shortcut && r.shortcut.phase === 'back' ? Object.assign({}, r, { speed: drawSpeed(r) }) : r, time, po);
        const o = {
          shirt: colorFor(r.id),
          bib: r.bib,
          showBib: u * BODY >= 26,
          dir: Math.abs(dirX) < 1e-6 ? 1 : dirX,
          pose,
          id: r.id,
          look: Kid.look(r.id),
          time,
          seed: r.id * 1.7,
        };
        if (state === 'stunned') o.card = true;
        if (state === 'boost') o.boost = true;
        // 잡아당김은 한 팔을 앞으로 뻗는 자세로만 보인다(상대와 선으로 잇지 않음).
        if (pose.bananaHand && r.banana) {
          o.banana = bananaStage(r.banana.left);
        }
        const dim = focus && !focus.has(r.id);
        if (dim) ctx.globalAlpha = DIM_ALPHA;
        const J = drawFigure(ctx, sp.x, sp.y, u, o);
        if (dim) ctx.globalAlpha = 1;
        drawn++;
        order.push(r.id);
        // J: 그린 B 관절(머리 꼭대기·머리 중심 — 이름표·말풍선 꼬리·"헤헤~"가 쓴다).
        shown.push({ r, sp, pose: pose.kind, J });
      }
      return { drawn, order, shown };
    }

    // ── 이름표·반칙 연출 ──

    function roundRect(x, y, w, h, r) {
      const rr = Math.min(r, w / 2, h / 2);
      ctx.beginPath();
      ctx.moveTo(x + rr, y);
      ctx.lineTo(x + w - rr, y);
      ctx.arcTo(x + w, y, x + w, y + rr, rr);
      ctx.lineTo(x + w, y + h - rr);
      ctx.arcTo(x + w, y + h, x + w - rr, y + h, rr);
      ctx.lineTo(x + rr, y + h);
      ctx.arcTo(x, y + h, x, y + h - rr, rr);
      ctx.lineTo(x, y + rr);
      ctx.arcTo(x, y, x + rr, y, rr);
      ctx.closePath();
    }

    // 머리 꼭대기 화면 y. 그린 B 관절 J가 있으면 공유 모듈의 머리 꼭대기(KidRunner.headTop — 큰 머리와 머리카락까지)를
    // 그대로 쓴다(그 사람의 실제 자세). J 없이 부르면(말풍선의 '선 키' 기준 'run' 등) 같은 B 비율로 잰
    // 선 자세·넘어진 자세의 머리 높이(headRise)를 쓴다.
    function headTop(sp, pose, u, J) {
      if (J && J.head && J.L) return Kid.headTop(J);
      return sp.y - headRise(pose === 'fall' ? 'fall' : 'stand') * u;
    }

    // 머리 중심 화면 x(말풍선 꼬리가 향하는 곳). J가 없으면 발 밑 x.
    function headX(sp, J) {
      return J && J.head && isNumber(J.head.x) ? J.head.x : sp.x;
    }

    // 화면에 보이는 사람의 이름표를 배치해 그린다. → 배치 결과(디버그용).
    // avoid: 이름표가 비킬 사각형(떠 있는 말풍선 자리).
    // fontPx: 이름표 기본 글자 크기를 정해 줄 때(좁은 화면 작은 창). 없으면 화면·인원에 맞춘다.
    function drawTags(shown, race, cam, viewW, viewH, spotIds, onlyIds, avoid, fontPx) {
      const u = cam.scale;
      const runners = race && Array.isArray(race.runners) ? race.runners : [];
      const items = [];
      for (const s of shown) {
        if (onlyIds && !onlyIds.has(s.r.id)) continue;
        if (s.sp.x < 0 || s.sp.x > viewW || s.sp.y < 0 || s.sp.y > viewH + BODY * u) continue;
        items.push({
          id: s.r.id, x: s.sp.x, y: headTop(s.sp, s.pose, u, s.J), depth: s.sp.y,
          name: s.r.name, bib: s.r.bib, color: colorFor(s.r.id),
        });
      }
      const leaders = typeof race.liveOrder === 'function' ? race.liveOrder().slice(0, 3).map((r) => r.id) : [];
      // 좁은 화면(휴대폰)에서는 글자를 줄여 14명 이하가 이름으로 다 들어가게 한다(넓은 화면은 그대로).
      const font = isNumber(fontPx) ? fontPx : onlyIds ? undefined : Math.max(TAG_MIN_FONT, Math.min(tagFont(runners.length), Math.round(viewW / TAG_FONT_PER_W)));
      const tags = layoutTags(items, {
        spot: spotIds,
        leaders,
        count: runners.length,
        font,
        viewW,
        avoid: avoid || [],
        measure: (text, f) => {
          ctx.font = 'bold ' + f + 'px system-ui, sans-serif';
          return ctx.measureText(text).width;
        },
      });
      // 칩 → 이름 → 스포트라이트(크게, 맨 위) 순서로 그린다.
      const drawOrder = tags.filter((t) => t.kind !== 'none').sort((a, b) => (a.big - b.big) || (a.kind === 'bib' ? 0 : 1) - (b.kind === 'bib' ? 0 : 1) || b.order - a.order);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      // 화면 안 스포트라이트 중에는 나머지 이름표를 흐리게 해 두 사람의 몸과 고리가 가려지지 않게 한다.
      const dim = Array.isArray(spotIds) && spotIds.length > 0;
      for (const t of drawOrder) {
        ctx.globalAlpha = dim && !t.big ? TAG_DIM_ALPHA : 1;
        if (t.line) {
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
          ctx.lineWidth = 1;
          line(ctx, t.ax, t.ay, t.x + t.w / 2, t.y + t.h);
        }
        roundRect(t.x, t.y, t.w, t.h, t.kind === 'bib' ? t.h / 2 : 5);
        ctx.fillStyle = t.kind === 'bib' ? t.color : t.big ? '#fffbe0' : 'rgba(255, 255, 255, 0.93)';
        ctx.fill();
        ctx.strokeStyle = t.kind === 'bib' ? '#ffffff' : t.color;
        ctx.lineWidth = t.big ? 3 : t.kind === 'bib' ? 1.5 : 2;
        ctx.stroke();
        ctx.font = 'bold ' + t.font + 'px system-ui, sans-serif';
        ctx.fillStyle = t.kind === 'bib' ? '#ffffff' : '#141414';
        ctx.fillText(t.text, t.x + t.w / 2, t.y + t.h / 2 + 1);
      }
      ctx.globalAlpha = 1;
      return tags;
    }

    function spotPeople(spot) {
      if (!spot) return [];
      return [spot.actor, spot.target].filter((id) => id != null);
    }

    // 스포트라이트 사람마다 고리 색. 반칙한 사람 빨강, 당한 사람 노랑.
    function ringColors(spot) {
      const map = new Map();
      if (!spot) return map;
      switch (spot.type) {
        case 'pull':
        case 'trip':
        case 'bananaSlip':
          if (spot.actor != null) map.set(spot.actor, FOUL_RED);
          if (spot.target != null) map.set(spot.target, VICTIM_YELLOW);
          break;
        case 'shortcut':
          if (spot.actor != null) map.set(spot.actor, FOUL_RED);
          break;
        default:
          if (spot.actor != null) map.set(spot.actor, VICTIM_YELLOW);
      }
      return map;
    }

    function screenOf(race, cam, viewW, viewH, id) {
      const r = race.runners[id];
      if (!r || !isNumber(r.p)) return null;
      const pt = runnerPoint(course, r);
      return worldToScreen(cam, pt.x, pt.y, viewW, viewH);
    }

    // 밟힌 껍질: 버린 사람(actor)의 사라진 껍질 중 넘어진 사람(target)과 가장 가까운 것.
    function slipPeel(race, spot) {
      const peels = Array.isArray(race.peels) ? race.peels : [];
      const victim = race.runners[spot.target];
      let best = null;
      for (const peel of peels) {
        if (!peel || !peel.gone || peel.owner !== spot.actor || !isNumber(peel.p)) continue;
        const d = victim ? Math.abs(peel.p - victim.p) : 0;
        if (!best || d < best.d) best = { peel, d };
      }
      return best ? best.peel : null;
    }

    // 바닥 고리(사람 그리기 전).
    function drawRings(race, cam, viewW, viewH, spot, time) {
      const u = cam.scale;
      const pulse = 1 + 0.08 * Math.sin(time * 12);
      for (const [id, color] of ringColors(spot)) {
        const sp = screenOf(race, cam, viewW, viewH, id);
        if (!sp || !inScreen(sp, viewW, viewH, u)) continue;
        ctx.strokeStyle = color;
        ctx.lineWidth = Math.max(3, 0.09 * u);
        ctx.beginPath();
        ctx.ellipse(sp.x, sp.y, 0.7 * u * pulse, 0.7 * u * TILT * 0.55 * pulse, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.beginPath();
        ctx.ellipse(sp.x, sp.y - 0.95 * u, 0.62 * u, 1.15 * u, 0, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    function inScreen(sp, viewW, viewH, u) {
      const m = u * 0.5;
      return sp.x >= -m && sp.x <= viewW + m && sp.y >= -m && sp.y <= viewH + u * BODY;
    }

    // 사람 위에 그리는 표시: 밟힌 껍질 동그라미. 두 사람을 잇는 선·화살표·점선은 그리지 않는다
    // (누가 했는지는 고리 색과 말풍선 글로 알린다).
    function drawSpotMarks(race, cam, viewW, viewH, spot) {
      const u = cam.scale;
      if (spot.type === 'bananaSlip') {
        const peel = slipPeel(race, spot);
        if (peel) {
          const pt = course.pointAt(peel.p, peel.lat);
          const ps = worldToScreen(cam, pt.x, pt.y, viewW, viewH);
          ctx.strokeStyle = BANANA;
          ctx.lineWidth = Math.max(3, 0.08 * u);
          ctx.beginPath();
          ctx.arc(ps.x, ps.y, Math.max(10, 0.5 * u), 0, Math.PI * 2);
          ctx.stroke();
        }
      }
    }

    // ── 말풍선 ──

    // 큰 사건 → 문장(없으면 null). 음성과 같은 문장을 쓰도록 sound.js의 speechLine을 쓴다.
    function lineFor(event, runners) {
      let fn = typeof opts.lineFor === 'function' ? opts.lineFor : null;
      if (!fn) {
        let S = null;
        try {
          S = getSound();
        } catch (error) {
          S = null;
        }
        fn = S && typeof S.speechLine === 'function' ? S.speechLine : null;
      }
      if (!fn) return null;
      try {
        const text = fn(event, runners);
        return typeof text === 'string' && text ? text : null;
      } catch (error) {
        return null;
      }
    }

    // 걸린 사람 말풍선 문구(sound.js SORRY_LINE, 없으면 같은 글).
    function sorryLine() {
      let S = null;
      try {
        S = getSound();
      } catch (error) {
        S = null;
      }
      return S && typeof S.SORRY_LINE === 'string' && S.SORRY_LINE ? S.SORRY_LINE : SORRY_TEXT;
    }

    // 스포트라이트 → 사건 모양. 지름길은 스포트라이트에 실린 결과를 쓰고, 없으면 이번에 걸렸는지(멈춤 상태)로 안다.
    function spotEvent(race, spot) {
      const ev = { type: spot.type, actor: spot.actor, target: spot.target == null ? null : spot.target, t: spot.start };
      if (spot.type === 'shortcut') {
        const r = race.runners[spot.actor];
        ev.result = spot.result === 'caught' || spot.result === 'success'
          ? spot.result
          : r && r.state === 'stunned' ? 'caught' : 'success';
      }
      return ev;
    }

    function bubbleKey(ev) {
      return ev.type + '|' + (ev.actor == null ? '' : ev.actor) + '|' + (ev.target == null ? '' : ev.target);
    }

    // 큰 사건 하나를 말풍선으로 올린다. 한 번에 하나: 말풍선이 떠 있는 동안 온 역전은 버린다.
    // current: 지금 강조 중인 스포트라이트(없으면 null).
    function offerBubble(race, ev, time, spot, current) {
      // 지름길에서 걸린 순간은 해설 문장 대신 그 사람이 하는 말 "미안합니다!!"(음성 해설은 해설 문장 그대로).
      const sorry = ev.type === 'shortcut' && ev.result === 'caught';
      const text = sorry ? sorryLine() : lineFor(ev, race.runners);
      if (!text) return;
      const key = bubbleKey(ev);
      const live = bubble && time < bubble.until;
      if (live && bubble.key === key && time - bubble.t < 0.25) {
        if (spot) bubble.until = Math.max(bubble.until, spot.until + BUBBLE_TAIL_TIME);
        return; // 같은 사건(사건 목록과 스포트라이트에서 한 번씩 들어옴)
      }
      if (live && ev.type === 'overtake') return;
      // 결승 앞 선두 그룹 밖 사건(quiet)은 말풍선 없이 중계 자막에만.
      if (ev.quiet === true) return;
      // 지금 화면이 강조(클로즈업) 중인 사건의 말풍선은 그 강조가 끝날 때까지 다른 사건으로 바꾸지 않는다
      // (예: 바나나 클로즈업 중 다른 사람이 껍질을 밟으면 화면과 말풍선 이름이 달라짐). 1등만 예외.
      if (live && current && bubble.key === bubbleKey(current) && key !== bubble.key && time < current.until
        && ev.type !== 'finish' && !sorry) return;
      const base = BUBBLE_BASE[ev.type] == null ? 2 : BUBBLE_BASE[ev.type];
      let end = spot && isNumber(spot.until) ? spot.until : time + base;
      if (ev.type === 'shortcut') {
        // 지름길 말풍선은 결과 순간에 뜬다: 걸림이면 그 사람이 경로를 거꾸로 달려 트랙에 다시 오를 때까지 따라가고,
        // 성공이면 나온 뒤 잠시. (스포트라이트는 들어섬부터라 그 끝을 그대로 쓰면 너무 짧을 수 있다)
        const r = race.runners.find((x) => x && x.id === ev.actor);
        end = time + base;
        if (r && r.shortcut && isNumber(r.shortcut.until)) end = Math.max(end, r.shortcut.until);
      }
      const ids = [];
      // 꼬리는 당한 사람(target) 쪽. 바나나는 넘어진 사람(target), 나머지 한 사람 사건은 주인공.
      if (ev.target != null) ids.push(ev.target);
      if (ev.actor != null && ev.actor !== ev.target) ids.push(ev.actor);
      bubble = {
        key, type: ev.type, text, ids,
        actor: ev.actor == null ? null : ev.actor,
        target: ev.target == null ? null : ev.target,
        t: time, until: end + BUBBLE_TAIL_TIME, views: {},
      };
    }

    // 이번 프레임의 사건(view.events)과 새 스포트라이트에서 말풍선을 고른다.
    function trackBubble(race, events, spot, newSpot, time) {
      if (!race) {
        bubble = null;
        return;
      }
      if (Array.isArray(events)) {
        for (const ev of events) if (ev && typeof ev.type === 'string') offerBubble(race, ev, time, spot && bubbleKey(ev) === bubbleKey(spot) ? spot : null, spot);
      }
      // 지름길은 들어설 때가 아니라 결과 사건(걸림·성공해 나옴)이 올 때 말풍선을 띄운다.
      if (newSpot && spot && spot.type !== 'shortcut') offerBubble(race, spotEvent(race, spot), time, spot, spot);
      if (bubble && (time >= bubble.until || time < bubble.t - 1e-9)) bubble = null;
    }

    // 말풍선 주인공(당한 사람, 없으면 한 사람 — bubble.ids의 첫 사람)의 선 키 머리 높이(x, y — 오프셋 기준:
    // 드론이 확대·축소해도 머리를 따라가고, 넘어져도 튀지 않음)와 실제 머리(hx, hy — 꼬리가 향하는 곳).
    // 화면에 안 보이면 null(그동안 말풍선은 제자리에 머문다). → {id, x, y, hx, hy} 또는 null.
    function bubbleAnchor(shown, viewW, viewH, u) {
      if (!bubble || !bubble.ids.length) return null;
      const id = bubble.ids[0];
      const s = (shown || []).find((x) => x.r.id === id);
      if (!s || s.sp.x < 0 || s.sp.x > viewW || s.sp.y > viewH + BODY * u) return null;
      const y = headTop(s.sp, 'run', u);
      // 머리까지 화면에 들어와야 주인공으로 삼는다(머리가 화면 위로 잘린 채 고르면 오프셋이 엉뚱해진다).
      if (y < 0) return null;
      return { id, x: s.sp.x, y, hx: headX(s.sp, s.J), hy: headTop(s.sp, s.pose, u, s.J) };
    }

    // 이번 프레임 말풍선이 들어설 수 있는 사각형(지난 자리 + 주인공 이동, 한 프레임에 더 움직일 수 있는 만큼 넓힘).
    // 이름표·"꽈당!" 글자가 이 사각형을 비켜 말풍선과 겹치지 않는다. view: 'main' | 'inset'. → [사각형] 또는 [].
    function bubbleGuard(view, shown, viewW, viewH, u, top) {
      const st = bubble && bubble.views ? bubble.views[view] : null;
      if (!st || st.key !== bubble.key) return [];
      const a = bubbleAnchor(shown, viewW, viewH, u);
      const same = (a ? a.id : null) === st.anchorId;
      const dx = same && a ? a.x - st.ax : 0;
      const dy = same && a ? a.y - st.ay : 0;
      // stableBubble과 같이 화면 안으로 맞춘 뒤(맞추기는 거리를 늘리지 않으므로) 한 프레임 이동만큼 넓힌다.
      const m = 8;
      const t0 = top || 0;
      const x = st.w > viewW - 2 * m ? (viewW - st.w) / 2 : clamp(st.x + dx, m, Math.max(m, viewW - m - st.w));
      const y = st.h > viewH - t0 - 2 * m ? t0 + (viewH - t0 - st.h) / 2 : clamp(st.y + dy, t0 + m, Math.max(t0 + m, viewH - m - st.h));
      const pad = BUBBLE_STEP * viewH * Math.min(1, frameDt * 60) + 3;
      return [{ x: x - pad, y: y - pad, w: st.w + 2 * pad, h: st.h + 2 * pad }];
    }

    // 말풍선을 자리 잡아 그린다. shown: 그린 사람들, tags: 이름표 배치, avoid: 더 피할 사각형, top: 이 위로는 두지 않음.
    // view: 자리 상태 이름('main' 큰 화면, 'inset' 작은 창). 처음 뜰 때 layoutBubble로 고른 자리를 주인공 기준
    // 오프셋으로 기억해 stableBubble로 부드럽게 따라간다(말풍선 안정).
    // → {x, y, w, h, text, ids, ok, tail, picks, anchor} 또는 null.
    // 지금 말풍선의 글 줄과 크기(글자 F px, 화면 폭 viewW). → {font, lines, padY, lineH, w, h} 또는 null.
    function bubbleSize(race, viewW, F) {
      if (!bubble) return null;
      const font = 'bold ' + F + 'px system-ui, sans-serif';
      ctx.font = font;
      const measure = (text) => ctx.measureText(text).width;
      const people = bubble.ids
        .map((id) => race.runners[id])
        .filter(Boolean)
        .map((r) => ({ name: r.name, color: colorFor(r.id) }));
      const parts = bubbleParts(bubble.text, people);
      const padX = Math.round(F * 0.7);
      const padY = Math.round(F * 0.45);
      const lineH = Math.round(F * 1.25);
      const maxW = Math.max(F * 4, Math.min(viewW - 16 - 2 * padX, Math.max(F * 12, viewW * 0.6)));
      const lines = wrapParts(parts, maxW, measure);
      if (!lines.length) return null;
      const textW = Math.max(...lines.map((ln) => ln.reduce((s, p) => s + p.w, 0)));
      return { font, lines, padY, lineH, w: Math.ceil(textW + 2 * padX), h: lines.length * lineH + 2 * padY };
    }

    function drawBubble(race, cam, viewW, viewH, time, shown, tags, avoid, top, fontPx, view) {
      if (!bubble) return null;
      const u = cam.scale;
      const F = isNumber(fontPx) ? fontPx : bubbleFont(viewW);
      const size = bubbleSize(race, viewW, F);
      if (!size) return null;
      const { font, lines, padY, lineH, w, h } = size;

      // 사건 사람들의 머리(이름표가 있으면 이름표 꼭대기) 위에 둔다. 꼬리는 첫 사람(당한 사람·주인공) 머리 쪽.
      const tagOf = new Map();
      for (const t of tags || []) if (t.kind !== 'none') tagOf.set(t.id, t);
      const anchors = [];
      const blocks = [];
      let tail = null;
      for (const id of bubble.ids) {
        const s = (shown || []).find((x) => x.r.id === id);
        if (!s || s.sp.x < 0 || s.sp.x > viewW || s.sp.y < 0 || s.sp.y > viewH + BODY * u) continue;
        const head = headTop(s.sp, s.pose, u, s.J);
        // 넘어진 사람도 선 키 머리 높이 위로 고른다(일어나면 머리가 말풍선 속으로 들어가지 않게).
        const stand = Math.min(head, headTop(s.sp, 'run', u));
        const tag = tagOf.get(id);
        anchors.push({ x: s.sp.x, y: tag ? Math.min(stand, tag.y) : stand });
        blocks.push({ x: s.sp.x - 0.6 * u, y: stand, w: 1.2 * u, h: Math.max(4, s.sp.y - stand) });
        // 꼬리는 그린 큰 머리(머리 중심 x, 머리 꼭대기)를 향한다.
        if (!tail) tail = { x: headX(s.sp, s.J), y: head };
      }
      const shownTags = (tags || []).filter((t) => t.kind !== 'none');
      const rects = shownTags.concat(blocks, avoid || []);
      const name = view || 'main';
      if (!bubble.views) bubble.views = {};
      let a = bubbleAnchor(shown, viewW, viewH, u);
      const last = bubble.views[name] && bubble.views[name].key === bubble.key ? bubble.views[name] : null;
      // 주인공이 화면 위 가장자리로 (다시) 들어오는 중이면(머리 위에 말풍선 자리가 아직 없으면) 주인공으로 삼기를 미룬다.
      // 한 번 삼은 뒤에는 화면에 보이는 동안 계속 따라간다.
      if (a && last && last.anchorId == null && a.y < (top || 0) + h + bubbleGap(h) + 8) a = null;
      const anchorId = a ? a.id : null;
      // 주인공이 보이면 자리는 주인공 위로 고른다(두 사람 가운데로 고르면 오프셋이 커져 화면 가장자리에서 자주 밀린다).
      // 다른 사람의 몸·이름표는 rects로 피한다.
      const pickAnchors = a && anchors.length > 1 ? anchors.slice(0, 1) : anchors;
      let prev = bubble.views[name] || null;
      let repick = false;
      if (prev && prev.key === bubble.key && prev.anchorId !== anchorId) {
        if (a) {
          // 주인공이 (다시) 화면에 들어오면: 다시 보인 것이고 지금 자리가 머리와 떨어져 있으면 그 자리를 오프셋으로 삼고
          // (자리가 바뀌지 않음), 아니면 지금 자리에서 주인공 기준으로 다시 고르고 부드럽게 옮긴다.
          // 처음 보이는 것이면 처음 고르기와 같다(다시 고른 횟수에 넣지 않음).
          const g = bubbleGap(h);
          const near = a.hx > prev.x - g && a.hx < prev.x + w + g && a.hy > prev.y - g && a.hy < prev.y + h + g;
          if (prev.seen && !near) {
            prev = Object.assign({}, prev, { ax: a.x, ay: a.y, ox: prev.x - a.x, oy: prev.y - a.y });
          } else {
            prev = Object.assign({}, prev, { ax: a.x, ay: a.y });
            repick = prev.seen ? true : 'first';
          }
        } else {
          // 주인공이 화면 밖으로 나가면 그 자리에 머문다.
          const ax = viewW / 2;
          const ay = top || 0;
          prev = Object.assign({}, prev, { ax, ay, ox: prev.x - ax, oy: prev.y - ay });
        }
      }
      const box = stableBubble(prev, {
        key: bubble.key, anchor: a, w, h, viewW, viewH, top: top || 0,
        // 겹침 판정은 이름표·글자(avoid)만 — 사람 몸은 처음 고를 때만 피한다.
        avoid: shownTags.concat(avoid || []),
        tail, repick,
        // 다시 고를 때는 주인공 머리 둘레(꼬리 자리)도 비운다.
        pick: () => layoutBubble({
          w, h, anchors: pickAnchors, tail, viewW, viewH, top: top || 0,
          avoid: prev && a ? rects.concat([{ x: a.hx - bubbleGap(h), y: a.hy - bubbleGap(h), w: 2 * bubbleGap(h), h: bubbleGap(h) }]) : rects,
        }),
      }, frameDt);
      box.anchorId = anchorId;
      box.seen = !!a || !!(prev && prev.key === bubble.key && prev.seen);
      bubble.views[name] = box;

      // 흐려지며 사라진다(끝 0.5초).
      const alpha = clamp((bubble.until - time) / BUBBLE_TAIL_TIME, 0, 1);
      ctx.globalAlpha = alpha;
      ctx.lineJoin = 'round';
      const edge = '#1d1f26';
      const lw = Math.max(2, F / 12);
      const tailPath = () => {
        ctx.beginPath();
        ctx.moveTo(box.tail.x1, box.tail.y1);
        ctx.lineTo(box.tail.tx, box.tail.ty);
        ctx.lineTo(box.tail.x2, box.tail.y2);
      };
      if (box.tail) {
        tailPath();
        ctx.closePath();
        ctx.fillStyle = '#ffffff';
        ctx.fill();
      }
      roundRect(box.x, box.y, w, h, Math.min(h / 2, F * 0.9));
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.strokeStyle = edge;
      ctx.lineWidth = lw;
      ctx.stroke();
      if (box.tail) {
        // 꼬리와 말풍선이 붙은 자리의 테두리를 지우고 꼬리 두 변만 긋는다.
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(box.tail.x1 + lw / 2, box.tail.y1 - lw / 2 - 0.5, box.tail.x2 - box.tail.x1 - lw, lw + 1);
        tailPath();
        ctx.strokeStyle = edge;
        ctx.lineWidth = lw;
        ctx.stroke();
      }
      ctx.font = font;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      lines.forEach((ln, i) => {
        const lineW = ln.reduce((s, p) => s + p.w, 0);
        let x = box.x + (w - lineW) / 2;
        const y = box.y + padY + lineH * (i + 0.5) + 1;
        for (const p of ln) {
          if (p.name) {
            // 이름은 셔츠 색 글자(밝은 색도 읽히게 어두운 테두리).
            ctx.lineWidth = Math.max(2, F / 9);
            ctx.strokeStyle = 'rgba(0, 0, 0, 0.7)';
            ctx.strokeText(p.text, x, y);
            ctx.fillStyle = p.color;
          } else {
            ctx.fillStyle = '#141414';
          }
          ctx.fillText(p.text, x, y);
          x += p.w;
        }
      });
      ctx.globalAlpha = 1;
      return {
        x: box.x, y: box.y, w, h, text: bubble.text, ids: bubble.ids.slice(), ok: box.ok, tail: box.tail, type: bubble.type,
        key: bubble.key, picks: box.picks, bad: box.bad, anchor: a ? { id: a.id, x: a.x, y: a.y, hx: a.hx, hy: a.hy } : null,
      };
    }

    // 바나나 클로즈업 중 껍질 버린 사람 머리 옆 작은 말풍선 "헤헤~". 이름표·큰 말풍선과 겹치지 않는 자리를 고른다.
    // → {x, y, w, h, id, text} 또는 null.
    function drawHehe(race, cam, viewW, viewH, spot, time, shown, tags, bubbleRect) {
      if (spot.actor == null || spot.actor === spot.target) return null;
      const age = isNumber(spot.start) ? time - spot.start : 1;
      if (age < SLIP_FALL * 0.6) return null; // 넘어지는 걸 본 뒤에
      const s = (shown || []).find((x) => x.r.id === spot.actor);
      const u = cam.scale;
      if (!s || s.sp.x < 0 || s.sp.x > viewW || s.sp.y < 0 || s.sp.y > viewH + BODY * u) return null;
      const text = '헤헤~';
      const F = clamp(Math.round(bubbleFont(viewW) * 0.7), 14, 24);
      ctx.font = 'bold ' + F + 'px system-ui, sans-serif';
      const w = Math.ceil(ctx.measureText(text).width + F * 1.1);
      const h = Math.round(F * 1.6);
      const head = headTop(s.sp, s.pose, u, s.J);
      // B 비율은 머리가 커서(반지름 약 0.46m) 머리 옆으로 비켜 두고, 꼬리 끝은 머리 가장자리에 닿게 한다.
      const hx = headX(s.sp, s.J);
      const hr = s.J && s.J.L ? s.J.L.headR * 1.05 : 0.48 * u;
      const midY = s.J && s.J.head ? s.J.head.y : head + hr;
      const avoid = (tags || []).filter((t) => t.kind !== 'none').slice();
      if (bubbleRect) avoid.push(bubbleRect);
      const gap = hr + Math.max(6, 0.2 * u);
      const cands = [
        { x: hx + gap, y: midY - h },
        { x: hx - gap - w, y: midY - h },
        { x: hx + gap, y: midY + 0.3 * u },
        { x: hx - gap - w, y: midY + 0.3 * u },
      ].map((c) => ({ x: clamp(c.x, 2, Math.max(2, viewW - w - 2)), y: clamp(c.y, 2, Math.max(2, viewH - h - 2)), w, h }));
      let box = cands.find((c) => !avoid.some((a) => overlaps(c, a, 2))) || cands[0];
      const alpha = clamp((spot.until - time) / BUBBLE_TAIL_TIME, 0, 1) * clamp((age - SLIP_FALL * 0.6) * 5, 0, 1);
      ctx.globalAlpha = alpha;
      // 꼬리(버린 사람 머리 쪽)
      const left = box.x + w / 2 < hx;
      const tx = left ? box.x + w - F * 0.4 : box.x + F * 0.4;
      const ty = box.y + h / 2 < midY ? box.y + h : box.y;
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.moveTo(tx - F * 0.3, ty);
      ctx.lineTo(hx + (left ? -hr : hr), midY);
      ctx.lineTo(tx + F * 0.3, ty);
      ctx.closePath();
      ctx.fill();
      roundRect(box.x, box.y, w, h, h / 2);
      ctx.fill();
      ctx.strokeStyle = '#d9483b'; // 빨간 고리(FOUL_RED)와 구별되는 테두리
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.fillStyle = '#c4161c';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, box.x + w / 2, box.y + h / 2 + 1);
      ctx.globalAlpha = 1;
      box = { x: box.x, y: box.y, w, h, id: spot.actor, text };
      return box;
    }

    // 상태 변화로 꽈당·슝·역전 표시를 만든다(경기 시각 기준).
    function trackEffects(race, time) {
      const runners = Array.isArray(race.runners) ? race.runners : [];
      for (const r of runners) {
        if (!r) continue;
        const prev = prevState.get(r.id);
        if (prev !== undefined && prev !== r.state) {
          if (r.state === 'fall') effects.push({ kind: 'fall', id: r.id, t: time });
          else if (r.state === 'boost') effects.push({ kind: 'boost', id: r.id, t: time });
        }
        prevState.set(r.id, r.state);
      }
      let lead = null;
      for (const r of runners) if (r && !r.finished && (!lead || r.p > lead.p)) lead = r;
      const anyFinished = runners.some((r) => r && r.finished);
      if (lead && lead.id !== leaderId) {
        if (leaderId != null && time >= 3 && !anyFinished && time - lastOvertakeAt >= 1) {
          effects.push({ kind: 'overtake', id: lead.id, t: time });
          lastOvertakeAt = time;
        }
        leaderId = lead.id;
      }
      // 늦게 시작하는 표시(바나나 꽈당)는 시작 전까지 남겨 둔다.
      effects = effects.filter((e) => e.t - time < 2 && time - e.t < (e.dur || EFFECT_TIME));
    }

    function popText(text, x, y, size, color, alpha) {
      ctx.globalAlpha = alpha;
      ctx.font = 'bold ' + Math.round(size) + 'px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineWidth = Math.max(3, size / 5);
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.75)';
      ctx.strokeText(text, x, y);
      ctx.fillStyle = color;
      ctx.fillText(text, x, y);
      ctx.globalAlpha = 1;
    }

    // "꽈당!"·"역전!" 자리: 기본 자리가 이름표(특히 넘어진 사람의 큰 이름표)를 덮으면
    // 그 사람 이름표 오른쪽·왼쪽·위 순서로 이름표와 겹치지 않는 곳에 둔다. 모두 겹치면 이름표 위.
    // block: 더 피할 사각형(떠 있는 말풍선 자리).
    function textSpot(text, x, y, size, own, tags, viewW, block) {
      const w = estimateWidth(text, size);
      const h = size;
      const hits = (cx, cy) => {
        const box = { x: cx - w / 2, y: cy - h / 2, w, h };
        return (tags || []).some((t) => t.kind !== 'none' && overlaps(box, t, 2)) || (block || []).some((b) => overlaps(box, b, 0));
      };
      if (!hits(x, y)) return { x, y };
      const cands = [];
      if (own) {
        const midY = own.y + own.h / 2;
        cands.push(
          { x: own.x + own.w + 6 + w / 2, y: midY },
          { x: own.x - 6 - w / 2, y: midY },
          { x: own.x + own.w / 2, y: own.y - 4 - h / 2 },
        );
      }
      // 떠 있는 말풍선 자리가 있으면 그 아래·옆과 제자리 아래위 몇 칸도 찾아본다(말풍선이 자리를 지키고 글자가 비킨다).
      const blocks = block || [];
      const offBlock = (c) => !blocks.some((b) => overlaps({ x: c.x - w / 2, y: c.y - h / 2, w, h }, b, 0));
      if (blocks.length) {
        for (const b of blocks) {
          const below = Math.max(y, b.y + b.h + 2 + h / 2);
          for (let k = 0; k < 6; k++) cands.push({ x, y: below + k * (h + 2) });
          for (let k = 0; k < 4; k++) {
            cands.push({ x: b.x - 2 - w / 2, y: y + k * (h + 2) }, { x: b.x + b.w + 2 + w / 2, y: y + k * (h + 2) });
          }
        }
        for (let k = 1; k < 5; k++) cands.push({ x, y: y + k * (h + 2) }, { x, y: y - k * (h + 2) });
      }
      const fits = cands.filter((c) => c.x - w / 2 >= 0 && c.x + w / 2 <= viewW && c.y - h / 2 >= 0);
      for (const c of fits) if (!hits(c.x, c.y)) return c;
      const fallback = own ? { x: own.x + own.w / 2, y: Math.max(h / 2, own.y - 4 - h / 2) } : { x, y };
      if (blocks.length && !offBlock(fallback)) {
        // 다 막히면 말풍선은 꼭 피하고, 이름표는 글자 가운데가 이름표 안에 들지 않을 만큼만 피한다.
        const inTag = (c) => (tags || []).some((t) => t.kind !== 'none' && c.x > t.x && c.x < t.x + t.w && c.y > t.y && c.y < t.y + t.h);
        const c = fits.find((p) => offBlock(p) && !inTag(p)) || fits.find(offBlock);
        if (c) return c;
      }
      return fallback;
    }

    // tags: 이번 프레임 이름표 배치. 이름표 위에 그려 글자가 이름표에 가려지지 않게 하고,
    // "역전!"은 그 사람 이름표보다 위로 올린다.
    // → 그린 "꽈당!"·"역전!" 글자 사각형 배열(말풍선이 이 글자를 덮지 않게 피한다).
    function drawEffects(race, cam, viewW, viewH, time, tags, block) {
      const u = cam.scale;
      const size = clamp(0.55 * u, 14, 34);
      const tagOf = new Map();
      for (const t of tags || []) if (t.kind !== 'none') tagOf.set(t.id, t);
      const words = [];
      const word = (text, p, s, alpha) => {
        if (alpha <= 0.05) return;
        const w = estimateWidth(text, s);
        words.push({ x: p.x - w / 2, y: p.y - s / 2, w, h: s });
      };
      for (const e of effects) {
        const sp = screenOf(race, cam, viewW, viewH, e.id);
        if (!sp || !inScreen(sp, viewW, viewH, u)) continue;
        if (time < e.t) continue; // 아직 시작 전
        const k = (time - e.t) / (e.dur || EFFECT_TIME);
        const alpha = clamp(1.4 * (1 - k), 0, 1);
        if (e.kind === 'fall' && e.big) {
          // 바나나 꽈당: 벌러덩 누운 뒤 먼지와 큰 "꽈당!"(살짝 튀어 커짐)
          ctx.fillStyle = 'rgba(210, 190, 160, ' + (0.7 * (1 - k)).toFixed(3) + ')';
          for (let j = 0; j < 7; j++) {
            const a = Math.PI + (j * Math.PI) / 6;
            dot(ctx, sp.x + Math.cos(a) * (0.4 + 1.2 * k) * u, sp.y + Math.sin(a) * 0.35 * k * u, Math.max(2, (0.14 + 0.22 * k) * u));
          }
          const big = clamp(0.75 * u, 22, 64) * (k < 0.12 ? 0.7 + 2.5 * k : 1);
          const fp = textSpot('꽈당!', sp.x, sp.y - (1.3 + 0.4 * k) * u, big, tagOf.get(e.id), tags, viewW, block);
          popText('꽈당!', fp.x, fp.y, big, '#ff5a36', alpha);
          word('꽈당!', fp, big, alpha);
        } else if (e.kind === 'fall') {
          // 먼지
          ctx.fillStyle = 'rgba(210, 190, 160, ' + (0.6 * (1 - k)).toFixed(3) + ')';
          for (let j = 0; j < 5; j++) {
            const a = Math.PI + (j * Math.PI) / 4;
            dot(ctx, sp.x + Math.cos(a) * (0.3 + k) * u, sp.y + Math.sin(a) * 0.3 * k * u, Math.max(2, (0.12 + 0.2 * k) * u));
          }
          const fp = textSpot('꽈당!', sp.x, sp.y - (1.1 + 0.5 * k) * u, size, tagOf.get(e.id), tags, viewW, block);
          popText('꽈당!', fp.x, fp.y, size, '#ff5a36', alpha);
          word('꽈당!', fp, size, alpha);
        } else if (e.kind === 'boost') {
          const r = race.runners[e.id];
          const pt = runnerPoint(course, r);
          const back = Math.cos(pt.heading) >= 0 ? -1 : 1;
          popText('슝!', sp.x + back * (0.9 + 0.6 * k) * u, sp.y - 1.0 * u, size * 0.9, '#7fdcff', alpha);
        } else if (e.kind === 'overtake') {
          const big = size * 1.15;
          const tag = tagOf.get(e.id);
          let y = sp.y - (2.6 + 0.4 * k) * u;
          let x = sp.x;
          if (tag) {
            y = Math.min(y, tag.y - big * 0.65 - 0.4 * k * u);
            x = tag.x + tag.w / 2;
          }
          const op = textSpot('역전!', x, Math.max(big * 0.6, y), big, tag, tags, viewW, block);
          popText('역전!', op.x, op.y, big, VICTIM_YELLOW, alpha);
          word('역전!', op, big, alpha);
        }
      }
      return words;
    }

    // 작은 창 "현장 연결": 화면 밖 스포트라이트 두 사람을 확대해 보여 준다. → 창 사각형.
    // W·H: 드론 화면 폭·높이(자리와 크기는 insetRect). 좁은 화면에서는 창 안 제목 띠·큰 이름표·말풍선 글자를
    // 창 크기에 맞춰 줄인다(최소 12px). 넓은 화면은 지금 그대로.
    function drawInset(race, spot, W, H, top, time) {
      const box = insetRect(W, H);
      const iw = box.w;
      const ih = box.h;
      const ix = box.x;
      const iy = top + box.y;
      // 글자 배율: 넓은 화면은 1(그대로), 좁은 화면은 1920 화면 작은 창(약 538×334) 대비 창 크기.
      const k = box.narrow ? Math.min(1, iw / 540, ih / 335) : 1;
      const titleFont = box.narrow ? Math.max(INSET_MIN_FONT, Math.round(15 * k)) : 15;
      const tagBase = box.narrow
        ? Math.max(Math.ceil(INSET_MIN_FONT / TAG_BIG), Math.round(tagFont(race.runners.length) * k))
        : undefined;
      const bubbleF = box.narrow ? Math.max(INSET_MIN_FONT, Math.round(BUBBLE_FONT_MIN * k)) : BUBBLE_FONT_MIN;
      const ids = spotPeople(spot);
      const pts = ids.map((id) => race.runners[id]).filter((r) => r && isNumber(r.p)).map((r) => runnerPoint(course, r));
      if (!pts.length) return null;
      let cx = 0;
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const pt of pts) {
        cx += pt.x / pts.length;
        minX = Math.min(minX, pt.x);
        maxX = Math.max(maxX, pt.x);
        minY = Math.min(minY, pt.y);
        maxY = Math.max(maxY, pt.y);
      }
      // 두 사람의 몸과 머리 위 큰 이름표가 제목 띠 아래에 모두 들어오게 축척과 세로 자리를 정한다
      // (코너에서는 두 사람이 위아래로 벌어져 있을 수 있다).
      const th = box.narrow ? Math.max(titleFont + 6, Math.round(24 * k)) : 24;
      const bigTag = Math.round((isNumber(tagBase) ? tagBase : tagFont(race.runners.length)) * TAG_BIG);
      const tagRoom = Math.round(bigTag * 1.45) + 10;
      // 이 창의 두 사람 말풍선이 떠 있으면 이름표 위에 말풍선 자리(한 줄 + 꼬리)를 더 둔다.
      // 좁은 창에서는 말풍선이 여러 줄로 접힐 수 있어 실제 줄 수만큼 둔다.
      const withBubble = !!bubble && bubble.ids.length > 0 && bubble.ids.every((id) => ids.includes(id));
      const bubbleLines = withBubble && box.narrow ? (bubbleSize(race, iw, bubbleF) || { lines: [0] }).lines.length : 1;
      const bubbleRoom = withBubble ? Math.round(bubbleF * (1.25 * bubbleLines + 0.9)) + 22 : 0;
      const headRoom = th + tagRoom + bubbleRoom;
      const dy = (maxY - minY) * TILT;
      const sx = iw / Math.max(9, maxX - minX + 5);
      const sy = (ih - headRoom - 6) / Math.max(0.1, dy + BODY + 0.6);
      const s = Math.max(1, Math.min(sx, sy));
      let feetTop = headRoom + BODY * s;
      const slack = ih - 0.4 * s - (feetTop + dy * s);
      if (slack > 0) feetTop += slack / 2;
      const sub = { x: cx, y: minY - (feetTop - ih / 2) / (s * TILT), scale: s, heading: 0 };

      screenTransform();
      ctx.save();
      ctx.fillStyle = '#000000';
      ctx.fillRect(ix - 3, iy - 3, iw + 6, ih + 6);
      ctx.beginPath();
      ctx.rect(ix, iy, iw, ih);
      ctx.clip();
      ox = ix;
      oy = iy;
      drawTrack(sub, iw, ih, time);
      screenTransform();
      drawPeels(race, sub, iw, ih, time);
      drawRings(race, sub, iw, ih, spot, time);
      const people = drawRunners(race, sub, iw, ih, time, spot, null);
      drawSpotMarks(race, sub, iw, ih, spot);
      const guard = withBubble ? bubbleGuard('inset', people.shown, iw, ih, s, th) : [];
      const subTags = drawTags(people.shown, race, sub, iw, ih, ids, new Set(ids), guard, tagBase);
      let inBubble = null;
      if (withBubble) {
        inBubble = drawBubble(race, sub, iw, ih, time, people.shown, subTags, [], th, bubbleF, 'inset');
        if (inBubble) inBubble = Object.assign(inBubble, { x: inBubble.x + ix, y: inBubble.y + iy, inset: true });
        if (inBubble && inBubble.tail) {
          const t = inBubble.tail;
          inBubble.tail = { x1: t.x1 + ix, y1: t.y1 + iy, x2: t.x2 + ix, y2: t.y2 + iy, bx: t.bx + ix, by: t.by + iy, tx: t.tx + ix, ty: t.ty + iy };
        }
      }
      // 제목
      ctx.fillStyle = 'rgba(200, 30, 30, 0.9)';
      ctx.fillRect(0, 0, iw, th);
      ctx.font = 'bold ' + titleFont + 'px system-ui, sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#ffffff';
      ctx.fillText('현장 연결', 10, th / 2 + 1);
      ox = 0;
      oy = 0;
      screenTransform();
      ctx.restore();
      screenTransform();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2;
      ctx.strokeRect(ix, iy, iw, ih);
      // 창 안 두 사람의 몸(머리~발)과 큰 이름표 자리(화면 좌표) — 점검·테스트용.
      const bodies = people.shown.filter((p) => ids.includes(p.r.id)).map((p) => {
        const head = headTop(p.sp, p.pose, s, p.J);
        return { id: p.r.id, x: p.sp.x - 0.6 * s + ix, y: head + iy, w: 1.2 * s, h: Math.max(1, p.sp.y - head) };
      });
      const tagBoxes = subTags.filter((t) => t.kind !== 'none')
        .map((t) => ({ id: t.id, kind: t.kind, text: t.text, font: t.font, x: t.x + ix, y: t.y + iy, w: t.w, h: t.h }));
      return {
        x: ix, y: iy, w: iw, h: ih, ids, bubble: inBubble, narrow: box.narrow,
        fonts: { title: titleFont, bubble: bubbleF }, tags: tagBoxes, bodies,
      };
    }

    function drawStrip(race, top, h, W) {
      screenTransform();
      ctx.fillStyle = '#1d2230';
      ctx.fillRect(0, top, W, h);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.12)';
      ctx.fillRect(0, top, W, 1);
      const padX = 18;
      const x0 = padX;
      const x1 = Math.max(x0 + 10, W - padX);
      const barY = top + Math.round(h * 0.42);
      const barH = Math.max(8, Math.round(h * 0.2));
      const toX = (p) => x0 + (clamp(p, 0, len) / len) * (x1 - x0);

      const font = stripFont(W, h);
      ctx.font = font + 'px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (const seg of course.segments) {
        const a = toX(seg.from);
        const b = toX(seg.to);
        ctx.fillStyle = seg.kind === 'corner' ? '#d9823b' : '#a9533d';
        ctx.fillRect(a, barY, b - a, barH);
        ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
        // 구간 이름의 앞 낱말(코너1·백·코너2·홈). 결승선이 있는 마지막 구간은 "홈/결승".
        const word = String(seg.name).split(' ')[0];
        ctx.fillText(seg.to >= len ? word + '/결승' : word, (a + b) / 2, top + Math.round(h * 0.2));
      }
      // 출발·결승 눈금
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(toX(0) - 1, barY - 4, 2, barH + 8);
      for (let k = 0; k < 4; k++) {
        ctx.fillStyle = k % 2 ? '#111' : '#fff';
        ctx.fillRect(toX(len) - 3, barY - 4 + (k * (barH + 8)) / 4, 3, (barH + 8) / 4);
      }

      // 사람 점(넘어진 사람은 ×)
      const runners = race && Array.isArray(race.runners) ? race.runners : [];
      const rad = runners.length > 30 ? 3 : 4;
      const cy = barY + barH + 9;
      for (const r of runners) {
        if (!r || !isNumber(r.p)) continue;
        const x = toX(r.p);
        const color = colorFor(r.id);
        if (r.state === 'fall') {
          ctx.strokeStyle = color;
          ctx.lineWidth = 2;
          line(ctx, x - rad, cy - rad, x + rad, cy + rad);
          line(ctx, x - rad, cy + rad, x + rad, cy - rad);
        } else {
          ctx.fillStyle = color;
          dot(ctx, x, cy, rad);
        }
      }
      return { top, height: h, x0, x1, font };
    }

    // 한 프레임 그리기. race가 없으면 트랙만. view: {dt, follow, camera(주면 그대로 씀), events(이번 프레임 경기 사건 — 역전·1등 말풍선)}.
    // → {camera, viewW, viewH, strip, drawn, order, tags, spotlight, inset, bubble}
    // ── VAR 판독 연출 ──
    // vv = {stage('badge'|'replay'|'freeze'|'verdict'), elapsed, actor, target, gap, time(다시 보기 경기 시각),
    //       runners(그 시각의 사람들 [{id, bib, name, p, lat, speed, state, duel}]), verdict(발표 판 글)}
    // 배지 단계는 멈춘 경기 화면 위에 배지와 깜빡이는 테두리만, 그 뒤는 결승선을 크게 확대한 다시 보기 장면.
    // → {stage, badge, board, line, marks, scene} (사각형은 화면 px)

    // 다시 보기 카메라: 결승선을 화면 가로 VAR_LINE_AT에, 두 사람 몸 가운데를 세로 가운데에.
    // 두 사람의 레인이 멀수록 덜 확대해 둘 다 화면에 담는다.
    function varCamera(vv, viewW, viewH) {
      const duel = vv.runners.filter((r) => r.duel);
      const people = duel.length ? duel : vv.runners;
      const lats = people.map((r) => (isNumber(r.lat) ? r.lat : 0.5));
      const inner = Math.min(...lats);
      const outer = Math.max(...lats);
      const f = course.pointAt(len, (inner + outer) / 2);
      const across = (outer - inner) * course.width * TILT; // 두 사람의 레인 간격이 화면 세로에서 차지하는 길이(m)
      const scale = Math.max(1, Math.min(viewW / VAR_SPAN, viewH / (across + BODY * VAR_BODY_ROOM)));
      const x = f.x + (0.5 - VAR_LINE_AT) * (viewW / scale);
      const y = f.y - (BODY * 0.45) / TILT;
      return { x, y, scale, heading: 0, mode: 'var' };
    }

    // 사람 하나의 가슴(화면 px) — 발 밑 (sx, sy)에 그릴 B 관절(drawFigure와 같은 KidRunner.fromJoints)의 가슴 점
    // (KidRunner.chest: 엉덩이→어깨 0.7). 그림과 같은 관절에서 재므로 표시가 새 몸의 가슴에 온다.
    function chestOf(pose, sx, sy, u, dir) {
      return Kid.chest(Kid.fromJoints(pose, BODY * u, dir, sx, sy));
    }

    function drawVarScene(vv, viewW, viewH) {
      const cam = varCamera(vv, viewW, viewH);
      const u = cam.scale;
      const t = isNumber(vv.time) ? vv.time : 0;
      const keepJudge = judgeDrawn;
      drawTrack(cam, viewW, viewH, t);
      judgeDrawn = keepJudge;
      screenTransform();
      const items = vv.runners.map((r) => {
        const pt = course.pointAt(r.p, r.lat);
        const sp = worldToScreen(cam, pt.x, pt.y, viewW, viewH);
        const dirX = Math.cos(pt.heading);
        const dir = Math.abs(dirX) < 1e-6 ? 1 : dirX >= 0 ? 1 : -1;
        const pose = runnerPose(r, t, { phase: strideOffset(r.id) + Math.PI * 2 * strideRate(r.speed) * t });
        // 가슴이 진행 거리 p 자리에 오게 몸을 뒤로 옮겨 그린다(가슴이 결승선에 닿는 순간 = 도착 시각).
        // 시뮬레이션의 도착은 p 기준이라 순서는 그대로이고, 그림의 가슴(B 관절)을 p에 맞춘다.
        const c0 = chestOf(pose, 0, 0, u, dir);
        return { r, pose, dir, x: sp.x - c0.x, y: sp.y };
      });
      items.sort((a, b) => a.y - b.y || a.r.id - b.r.id);
      const marks = [];
      for (const it of items) {
        const { r, pose, dir } = it;
        if (!r.duel) ctx.globalAlpha = DIM_ALPHA;
        const J = drawFigure(ctx, it.x, it.y, u, {
          shirt: colorFor(r.id), bib: r.bib, showBib: true, dir, pose, id: r.id, look: Kid.look(r.id), time: t, seed: r.id * 1.7,
        });
        ctx.globalAlpha = 1;
        // 가슴 표시는 그린 관절의 가슴, 큰 이름표는 그린 큰 머리 꼭대기 위(머리를 가리지 않게 0.1m 띄움).
        if (r.duel) marks.push({ id: r.id, r, chest: Kid.chest(J), top: Kid.headTop(J) - 0.1 * u });
      }
      return { cam, u, marks };
    }

    // 결승선 세로선과 가슴 표시, 크게 뜬 이름표.
    // avoid: 이름표가 피할 사각형(배지). 겹치면 옆(오른쪽 → 왼쪽)으로, 자리가 없으면 아래로 옮긴다. 두 이름표끼리도 피한다.
    function drawVarMarks(scene, vv, viewW, viewH, avoid) {
      const busy = Array.isArray(avoid) ? avoid.filter(Boolean).slice() : [];
      const fp = course.pointAt(len, 0.5);
      const lx = worldToScreen(scene.cam, fp.x, fp.y, viewW, viewH).x;
      ctx.strokeStyle = VAR_RED;
      ctx.lineWidth = Math.max(2, scene.u * 0.05);
      line(ctx, lx, 0, lx, viewH);
      const font = clamp(Math.round(viewW / 32), 14, 30);
      const out = [];
      for (const m of scene.marks) {
        const winner = m.id === vv.actor;
        ctx.strokeStyle = winner ? VAR_RED : VICTIM_YELLOW;
        ctx.lineWidth = Math.max(2, scene.u * 0.035);
        line(ctx, m.chest.x - scene.u * 0.6, m.chest.y, m.chest.x + scene.u * 0.6, m.chest.y);
        ctx.fillStyle = winner ? VAR_RED : VICTIM_YELLOW;
        dot(ctx, m.chest.x, m.chest.y, Math.max(4, scene.u * 0.07));
        const text = m.r.bib + '번 ' + String(m.r.name);
        ctx.font = 'bold ' + font + 'px system-ui, sans-serif';
        const w = Math.min(viewW - 8, ctx.measureText(text).width + font);
        const h = font * 1.5;
        let x = clamp(m.chest.x - w / 2, 4, Math.max(4, viewW - w - 4));
        let y = clamp(m.top - h, 4, Math.max(4, viewH - h - 4));
        for (let k = 0; k < 4; k += 1) {
          const r = busy.find((b) => overlaps({ x, y, w, h }, b, 2));
          if (!r) break;
          if (r.x + r.w + 6 + w <= viewW - 4) x = r.x + r.w + 6;
          else if (r.x - 6 - w >= 4) x = r.x - 6 - w;
          else y = Math.min(Math.max(4, viewH - h - 4), r.y + r.h + 4);
        }
        busy.push({ x, y, w, h });
        ctx.fillStyle = 'rgba(255, 255, 255, 0.94)';
        roundRect(x, y, w, h, h / 3);
        ctx.fill();
        ctx.strokeStyle = colorFor(m.id);
        ctx.lineWidth = 3;
        ctx.stroke();
        ctx.fillStyle = '#111111';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(text, x + w / 2, y + h / 2);
        out.push({ id: m.id, x: m.chest.x, y: m.chest.y, tag: { x, y, w, h } });
      }
      return { line: { x: lx }, marks: out };
    }

    // 화면 위 가운데 배지 "VAR 판독 중".
    function varBadgeRect(viewW, viewH) {
      const font = clamp(Math.round(viewW / 26), 16, 40);
      ctx.font = 'bold ' + font + 'px system-ui, sans-serif';
      const w = Math.min(viewW - 16, ctx.measureText(VAR_BADGE_TEXT).width + font * 1.6);
      const h = font * 1.7;
      return { x: Math.round((viewW - w) / 2), y: Math.max(6, Math.round(viewH * 0.04)), w, h, font };
    }

    function drawVarBadge(viewW, viewH) {
      const { x, y, w, h, font } = varBadgeRect(viewW, viewH);
      const text = VAR_BADGE_TEXT;
      ctx.font = 'bold ' + font + 'px system-ui, sans-serif';
      ctx.fillStyle = 'rgba(12, 16, 28, 0.88)';
      roundRect(x, y, w, h, h / 4);
      ctx.fill();
      ctx.strokeStyle = VAR_RED;
      ctx.lineWidth = 3;
      ctx.stroke();
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, x + w / 2, y + h / 2);
      return { x, y, w, h };
    }

    // 화면 테두리 깜빡임(배지 단계).
    function drawVarBorder(viewW, viewH, elapsed) {
      const on = Math.floor((isNumber(elapsed) ? elapsed : 0) / VAR_BLINK) % 2 === 0;
      if (!on) return false;
      const bw = Math.max(4, Math.round(Math.min(viewW, viewH) * 0.012));
      ctx.strokeStyle = VAR_RED;
      ctx.lineWidth = bw;
      ctx.strokeRect(bw / 2, bw / 2, viewW - bw, viewH - bw);
      return true;
    }

    // 화면 아래 작은 표시 "다시 보기 0.2×".
    function drawReplayLabel(viewW, viewH) {
      const font = clamp(Math.round(viewW / 40), 13, 26);
      const text = '▶ 다시 보기 0.2×';
      ctx.font = 'bold ' + font + 'px system-ui, sans-serif';
      const w = ctx.measureText(text).width + font * 1.2;
      const h = font * 1.6;
      const x = Math.round((viewW - w) / 2);
      const y = Math.round(viewH - h - Math.max(6, viewH * 0.04));
      ctx.fillStyle = 'rgba(0, 0, 0, 0.6)';
      roundRect(x, y, w, h, h / 2);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, x + w / 2, y + h / 2);
      return { x, y, w, h };
    }

    // 발표 판 "판독 결과: 1위 ○번 ○○ (0.03초 차)" — 화면 가운데 아래쪽.
    // keep: 가리지 않을 점(두 사람 가슴)·사각형(이름표)과 배지(below). 화면 아래쪽에 두되 그것들을 가리면 배지 바로 아래로.
    function drawVerdictBoard(text, viewW, viewH, keep) {
      let font = clamp(Math.round(viewW / 28), 15, 38);
      ctx.font = 'bold ' + font + 'px system-ui, sans-serif';
      const maxW = viewW - 16;
      let tw = ctx.measureText(text).width;
      if (tw + font * 2 > maxW) {
        font = Math.max(10, Math.floor((font * (maxW - font * 2)) / Math.max(1, tw)));
        ctx.font = 'bold ' + font + 'px system-ui, sans-serif';
        tw = ctx.measureText(text).width;
      }
      const w = Math.min(maxW, tw + font * 2);
      const h = font * 2.2;
      const x = Math.round((viewW - w) / 2);
      const k = keep || {};
      const covers = (yy) => {
        const box = { x, y: yy, w, h };
        return (k.points || []).some((p) => p.x >= x - 4 && p.x <= x + w + 4 && p.y >= yy - 4 && p.y <= yy + h + 4)
          || (k.rects || []).some((r) => overlaps(box, r, 0));
      };
      const bottom = Math.round(viewH - h - Math.max(8, viewH * 0.04));
      const top = k.below ? Math.round(Math.min(bottom, k.below.y + k.below.h + 8)) : bottom;
      const y = !covers(bottom) || covers(top) ? bottom : top;
      ctx.fillStyle = 'rgba(255, 214, 10, 0.96)';
      roundRect(x, y, w, h, h / 4);
      ctx.fill();
      ctx.strokeStyle = '#1b1b1b';
      ctx.lineWidth = 3;
      ctx.stroke();
      ctx.fillStyle = '#111111';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, x + w / 2, y + h / 2);
      return { x, y, w, h };
    }

    function drawVar(vv, viewW, viewH) {
      const out = { stage: vv.stage, badge: null, board: null, replay: null, line: null, marks: [], border: false, scene: false };
      screenTransform();
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, viewW, viewH);
      ctx.clip();
      ctx.globalAlpha = 1;
      if (vv.stage !== 'badge' && Array.isArray(vv.runners) && vv.runners.length) {
        const scene = drawVarScene(vv, viewW, viewH);
        out.scene = true;
        screenTransform();
        if (vv.stage === 'replay') out.replay = drawReplayLabel(viewW, viewH);
        else {
          const m = drawVarMarks(scene, vv, viewW, viewH, [varBadgeRect(viewW, viewH)]);
          out.line = m.line;
          out.marks = m.marks;
        }
      }
      if (vv.stage === 'badge') out.border = drawVarBorder(viewW, viewH, vv.elapsed);
      out.badge = drawVarBadge(viewW, viewH);
      if (vv.stage === 'verdict' && vv.verdict) {
        out.board = drawVerdictBoard(String(vv.verdict), viewW, viewH, {
          points: out.marks.map((m) => ({ x: m.x, y: m.y })),
          rects: out.marks.map((m) => m.tag),
          below: out.badge,
        });
      }
      ctx.restore();
      return out;
    }

    // 소개 단계 자막: 드론 화면 가운데에 소개 문장(여러 줄)과 그 아래 작은 줄 "곧 출발합니다".
    // intro = {text, sub}. → {x, y, w, h, font, lines(그린 줄 글)}.
    function drawIntroCaption(intro, viewW, viewH) {
      const text = String(intro.text || '');
      const sub = intro.sub ? String(intro.sub) : '';
      const maxW = Math.max(40, Math.min(viewW - 24, viewW * 0.86));
      let font = clamp(Math.round(Math.min(viewW / 26, viewH / 11)), 14, 54);
      let lines = [];
      const measure = (s) => ctx.measureText(s).width;
      // 줄이 4줄을 넘거나 드론 화면 높이를 넘으면 글자를 줄인다.
      for (;;) {
        ctx.font = 'bold ' + font + 'px system-ui, sans-serif';
        lines = wrapParts([{ text, color: null, name: false }], maxW - font * 1.6, measure).map((ln) => ln.map((p) => p.text).join(''));
        const h = font * (1.35 * lines.length + (sub ? 1.2 : 0) + 1.4);
        if ((lines.length <= 4 && h <= viewH - 16) || font <= 12) break;
        font -= 2;
      }
      const subFont = Math.max(11, Math.round(font * 0.72));
      ctx.font = 'bold ' + font + 'px system-ui, sans-serif';
      let tw = 0;
      for (const ln of lines) tw = Math.max(tw, measure(ln));
      ctx.font = 'bold ' + subFont + 'px system-ui, sans-serif';
      if (sub) tw = Math.max(tw, measure(sub));
      const w = Math.min(viewW - 16, tw + font * 1.6);
      const lineH = font * 1.35;
      const h = lineH * lines.length + (sub ? subFont * 1.7 : 0) + font * 1.0;
      const x = Math.round((viewW - w) / 2);
      const y = Math.round(Math.max(8, (viewH - h) / 2));
      screenTransform();
      ctx.save();
      ctx.globalAlpha = 1;
      ctx.fillStyle = 'rgba(12, 16, 28, 0.82)';
      roundRect(x, y, w, h, Math.min(18, h / 5));
      ctx.fill();
      ctx.strokeStyle = 'rgba(255, 214, 10, 0.95)';
      ctx.lineWidth = 3;
      ctx.stroke();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold ' + font + 'px system-ui, sans-serif';
      let cy = y + font * 0.5 + lineH / 2;
      for (const ln of lines) {
        ctx.fillText(ln, x + w / 2, cy);
        cy += lineH;
      }
      if (sub) {
        ctx.fillStyle = '#ffd60a';
        ctx.font = 'bold ' + subFont + 'px system-ui, sans-serif';
        ctx.fillText(sub, x + w / 2, cy - lineH / 2 + subFont * 1.2);
      }
      ctx.restore();
      return { x, y, w, h, font, lines: sub ? lines.concat([sub]) : lines.slice() };
    }

    function draw(race, view) {
      const v = view || {};
      if (race !== lastRace) {
        camera = null;
        goneAt = new Map();
        lastRace = race;
        clock = 0;
        seenSpot = null;
        inset = null;
        bubble = null;
        prevState = new Map();
        leaderId = null;
        lastOvertakeAt = -Infinity;
        effects = [];
        strides = new Map();
        strideAt = null;
        slips = new Map();
        judgeShot = null;
        shortcutHold = null;
      }
      ox = 0;
      oy = 0;
      frameDt = clamp(isNumber(v.dt) ? v.dt : 0, 0, DT_MAX);
      clock += frameDt;
      const W = width;
      const H = height;
      const sh = Math.min(stripHeight(H), Math.max(0, H - 40));
      const viewW = W;
      const viewH = Math.max(1, H - sh);
      const runners = race && Array.isArray(race.runners) ? race.runners : [];
      const time = race && isNumber(race.time) ? race.time : 0;
      const spot = race && typeof race.spotlight === 'function' ? race.spotlight() : null;
      // 지름길 클로즈업이 끝나도 다른 스포트라이트가 없으면 잠깐(SHORTCUT_HOLD) 그 사람을 계속 담는다(드론만, 강조·작은 창은 그대로).
      if (spot && spot.type === 'shortcut') shortcutHold = { spot, at: time };
      // 결승 앞 선두 포커스: 선두가 홈 직선에 들어선 뒤에는 끝난 지름길 장면에 머물지 않는다(드론은 선두 그룹으로).
      let front = -Infinity;
      for (const r of runners) if (r && isNumber(r.p) && r.p > front) front = r.p;
      if (shortcutHold && front >= homeStart(course)) shortcutHold = null;
      const held = !spot && shortcutHold && time >= shortcutHold.at && time - shortcutHold.at < SHORTCUT_HOLD ? shortcutHold.spot : null;
      camera = v.camera && isNumber(v.camera.scale)
        ? v.camera
        : droneCamera({
          runners, course, n: runners.length, viewW, viewH,
          current: camera, dt: v.dt, follow: v.follow, spotlight: spot || held, time,
        });

      // 스포트라이트: 두 사람이 화면 안이면 또렷하게(나머지 흐리게), 처음 볼 때 화면 밖이면 작은 창.
      // 바나나 껍질 넘어짐은 작은 창 없이 큰 화면이 클로즈업한다(넘어진 사람이 보이면 강조, 버린 사람은 보일 때만 함께).
      const ids = spotPeople(spot);
      const u = camera.scale;
      const closeup = !!spot && spot.type === 'bananaSlip';
      // 지름길도 작은 창 없이 큰 화면이 그 사람(과 심판)에게 간다.
      const bigView = closeup || (!!spot && spot.type === 'shortcut');
      const mustSee = closeup && spot.target != null ? [spot.target] : ids;
      const visible = mustSee.length > 0 && mustSee.every((id) => {
        const sp = screenOf(race, camera, viewW, viewH, id);
        return sp && inScreen(sp, viewW, viewH, u);
      });
      const newSpot = !!spot && spot !== seenSpot;
      if (spot && spot !== seenSpot) {
        seenSpot = spot;
        if (!visible && ids.length && !bigView) inset = { spot, until: clock + INSET_TIME };
        // 클로즈업이 시작되면 떠 있던 작은 창은 닫는다(큰 화면이 그 사람에게 간다).
        if (bigView) inset = null;
      }
      if (inset && clock >= inset.until) inset = null;
      trackBubble(race, v.events, spot, newSpot, time);
      if (race) trackEffects(race, time);
      if (race) trackSlips(race, v.events, spot, time);
      if (race) advanceStrides(race, time);
      judgeNow = judgeState(race, spot, time);
      judgeDrawn = null;
      const focus = spot && visible ? new Set(ids) : null;

      screenTransform();
      ctx.globalAlpha = 1;
      ctx.fillStyle = '#2b303b';
      ctx.fillRect(0, 0, W, H);

      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, viewW, viewH);
      ctx.clip();
      drawTrack(camera, viewW, viewH, time);
      screenTransform();
      drawPeels(race, camera, viewW, viewH, time);
      if (focus) drawRings(race, camera, viewW, viewH, spot, time);
      const people = drawRunners(race, camera, viewW, viewH, time, spot, focus);
      if (focus) drawSpotMarks(race, camera, viewW, viewH, spot);
      // 큰 화면에 떠 있는 말풍선 자리는 이름표·글자가 비킨다(말풍선이 자리를 지킨다). 작은 창이 말풍선을 그리면 빼고.
      const inInset = !!inset && !!bubble && bubble.ids.length > 0 && bubble.ids.every((id) => spotPeople(inset.spot).includes(id));
      const guard = race && bubble && !inInset ? bubbleGuard('main', people.shown, viewW, viewH, u, 0) : [];
      const tags = race ? drawTags(people.shown, race, camera, viewW, viewH, focus ? ids : [], null, guard) : [];
      const words = race ? drawEffects(race, camera, viewW, viewH, time, tags, guard) : [];
      let insetBox = null;
      if (inset) insetBox = drawInset(race, inset.spot, W, viewH, 0, time);
      // 말풍선: 작은 창에 그린 것이 아니면 큰 화면에(작은 창을 피해서).
      let bubbleRect = insetBox && insetBox.bubble ? insetBox.bubble : null;
      if (race && bubble && !bubbleRect) {
        // 작은 창과 "꽈당!"·"역전!" 글자를 피한다(말풍선이 그 글자를 덮지 않게).
        const avoid = (insetBox ? [{ x: insetBox.x - 3, y: insetBox.y - 3, w: insetBox.w + 6, h: insetBox.h + 6 }] : []).concat(words);
        bubbleRect = drawBubble(race, camera, viewW, viewH, time, people.shown, tags, avoid, 0, undefined, 'main');
        if (bubbleRect) bubbleRect.inset = false;
      }
      // 바나나 클로즈업: 버린 사람이 화면에 보이면 작은 말풍선 "헤헤~"
      const hehe = closeup && race ? drawHehe(race, camera, viewW, viewH, spot, time, people.shown, tags, bubbleRect) : null;
      ctx.restore();

      // VAR 판독 연출: 멈춘 경기 화면 위에 배지(배지 단계), 그 뒤는 결승선 확대 다시 보기로 드론 화면을 덮는다.
      const varBox = race && v.var && typeof v.var.stage === 'string' && v.var.stage !== 'done' ? drawVar(v.var, viewW, viewH) : null;
      // 소개 단계: 드론 화면 가운데 큰 자막.
      const introBox = v.intro && v.intro.text ? drawIntroCaption(v.intro, viewW, viewH) : null;

      const strip = drawStrip(race, viewH, sh, W);
      last = {
        camera, viewW, viewH, strip, drawn: people.drawn, order: people.order,
        tags, spotlight: spot, inset: insetBox, bubble: bubbleRect, hehe, words,
        judge: judgeDrawn ? Object.assign({}, judgeDrawn, { look: judgeNow.look }) : null,
        var: varBox,
        intro: introBox,
      };
      return last;
    }

    resize();

    return {
      draw,
      resize,
      get camera() {
        return camera;
      },
      get last() {
        return last;
      },
    };
  }

  return {
    createRenderer,
    droneCamera,
    baseSpan,
    colorFor,
    worldToScreen,
    stripHeight,
    stripFont,
    layoutTags,
    tagFont,
    layoutBubble,
    stableBubble,
    bubbleTail,
    bubbleParts,
    bubbleFont,
    INSET_TIME,
    insetRect,
    bananaStage,
    bananaLength,
    peelWidth,
    closeupSpan,
    runnerPose,
    strideRate,
    figureLook,
    drawFigure,
    drawWinner,
    judgeLook,
    judgeSpot,
    shortcutJudge,
    runnerPoint,
    CONE_COLORS,
    JUDGE_SCALE,
    sceneryLayout,
    SCENERY,
    TILT,
    BODY,
  };
});
