// 달리기 추첨 운동장 코스(화면 없음): 구간, 진행 거리 → 좌표, 코너의 진행 비율.
// 브라우저(window.RaceCourse)와 Node 테스트(require)가 같은 파일을 쓴다.
// 단위는 m. 직선은 x축과 나란하고 y는 아래로 커진다. 운동장 가운데가 (0, 0).
// 백 직선이 위쪽, 홈 직선이 아래쪽, 달리는 방향은 화면에서 시계 반대
// (아래쪽 홈 직선은 왼쪽→오른쪽, 위쪽 직선은 오른쪽→왼쪽).
// 경기는 정확히 1바퀴(400m)다. 출발선과 결승선은 같은 자리(홈 직선 끝, 화면 아래 오른쪽)이고,
// 출발 대열은 출발선 뒤 홈 직선(p < 0)에 선다.
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RaceCourse = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const STRAIGHT = 100; // 직선 길이
  const RADIUS = STRAIGHT / Math.PI; // 안쪽 기준선 반지름(반원 둘레 100)
  const WIDTH = 10; // 트랙 폭
  const LANES = 8; // 그리는 레인 수
  const LENGTH = 400; // 경기 거리(정확히 1바퀴)
  const STANDS = 14; // 트랙 바깥 풍경까지 포함한 여백
  const HALF = STRAIGHT / 2;

  // 구간 순서. side: 직선이면 'back'(위)·'home'(아래), 코너면 'left'·'right'.
  // zone: 장치 자리(진행 거리 from~to, 옆 위치 latMin~latMax). 경기 규칙과 그리기가 같이 쓴다.
  //   puddle: 물웅덩이 자리(밟으면 미끄러질 수 있음). 출발 혼잡을 피해 코너1 뒤쪽 절반 안.
  //   shortcut: 안쪽 잔디 지름길을 시작할 수 있는 자리(안쪽 레인만).
  //   cheer: 홈 직선 옆 응원 천막 앞(여기를 지날 때 응원). 결승선 15m 안은 피한다.
  const SEGMENTS = [
    {
      kind: 'corner', from: 0, to: 100, name: '코너1 물웅덩이', feature: 'puddle', side: 'right',
      zone: { from: 55, to: 61, latMin: 0.14, latMax: 0.3 },
    },
    { kind: 'straight', from: 100, to: 200, name: '백 직선', feature: null, side: 'back' },
    {
      kind: 'corner', from: 200, to: 300, name: '코너2 잔디 지름길', feature: 'shortcut', side: 'left',
      zone: { from: 215, to: 275, latMin: 0, latMax: 0.35 },
    },
    {
      kind: 'straight', from: 300, to: 400, name: '홈 직선', feature: 'cheer', side: 'home',
      zone: { from: 310, to: 370, latMin: 0, latMax: 1 },
    },
  ];

  function isNumber(value) {
    return typeof value === 'number' && Number.isFinite(value);
  }

  function clamp(value, min, max) {
    return value < min ? min : value > max ? max : value;
  }

  // 방향 각도를 (-π, π]로 맞춘다.
  function normalizeAngle(a) {
    let h = a % (Math.PI * 2);
    if (h > Math.PI) h -= Math.PI * 2;
    if (h <= -Math.PI) h += Math.PI * 2;
    return h;
  }

  function createCourse() {
    const segments = SEGMENTS.map((s) => {
      const copy = Object.assign({}, s);
      if (s.zone) copy.zone = Object.freeze(Object.assign({}, s.zone));
      return Object.freeze(copy);
    });

    // p가 속한 구간. 경계값은 뒤 구간에 속한다. 400 이상과 0 미만(출발선 뒤 대열)은
    // 마지막 구간(홈 직선)이다 — 출발선과 결승선이 같은 자리라 출발선 뒤가 곧 홈 직선이다.
    function segmentIndex(p) {
      const v = isNumber(p) ? p : 0;
      if (v < 0) return segments.length - 1;
      for (let i = segments.length - 1; i > 0; i--) {
        if (v >= segments[i].from) return i;
      }
      return 0;
    }

    function segmentAt(p) {
      return segments[segmentIndex(p)];
    }

    // 진행 거리 p(안쪽 기준선 위 거리), 옆 위치 lat(0=안쪽, 1=바깥) → {x, y, heading}.
    // heading은 달리는 방향 각도(atan2(dy, dx), 화면 좌표). p가 0 미만(출발선 뒤 대열)이나
    // 400 초과(결승선 지난 사람)여도 홈 직선을 따라 이어 그린다.
    function pointAt(p, lat) {
      const v = isNumber(p) ? p : 0;
      const seg = segmentAt(v);
      const r = RADIUS + clamp(isNumber(lat) ? lat : 0, 0, 1) * WIDTH;
      const s = v < 0 ? v + LENGTH - seg.from : v - seg.from;
      if (seg.kind === 'straight') {
        if (seg.side === 'back') return { x: HALF - s, y: -r, heading: Math.PI };
        return { x: -HALF + s, y: r, heading: 0 };
      }
      const theta = clamp(s, 0, STRAIGHT) / RADIUS; // 0~π
      if (seg.side === 'left') {
        return {
          x: -HALF - r * Math.sin(theta),
          y: -r * Math.cos(theta),
          heading: normalizeAngle(Math.atan2(Math.sin(theta), -Math.cos(theta))),
        };
      }
      return {
        x: HALF + r * Math.sin(theta),
        y: r * Math.cos(theta),
        heading: normalizeAngle(-theta),
      };
    }

    // 뛴 거리 1m당 진행 거리(코스 기하). 코너에서 바깥일수록 작다(dp = ds × R / (R + lat × W)).
    // 경기 계산(sim.js)은 출발 자리 유불리를 없애려고 이 값을 쓰지 않는다(진행 거리는 레인과 무관).
    function progressRate(p, lat) {
      if (segmentAt(p).kind !== 'corner') return 1;
      const l = clamp(isNumber(lat) ? lat : 0, 0, 1);
      return RADIUS / (RADIUS + l * WIDTH);
    }

    const outer = RADIUS + WIDTH + STANDS;
    const bounds = Object.freeze({
      minX: -HALF - outer,
      minY: -outer,
      maxX: HALF + outer,
      maxY: outer,
      width: STRAIGHT + outer * 2,
      height: outer * 2,
    });

    const course = {
      length: LENGTH,
      width: WIDTH,
      radius: RADIUS,
      lanes: LANES,
      straight: STRAIGHT,
      segments: Object.freeze(segments),
      segmentAt,
      pointAt,
      progressRate,
      bounds,
    };
    course.shortcut = shortcutPath(course); // 코너2 잔디 지름길 경로(shortcutPath와 같은 값)
    return Object.freeze(course);
  }

  const SHORTCUT_TRIM = 33; // 지름길 경로: 코너2 앞뒤 끝에서 이만큼(진행 거리) 들어온 안쪽 가장자리 두 점을 잇는다(호 34m)
  const JUDGE_INSET = 3.5; // 심판은 경로 가운데에서 잔디 안쪽(운동장 가운데 쪽)으로 이만큼(m)

  // 코너2 잔디 지름길 경로(순수 함수): 안쪽 가장자리(lat 0)의 들어가는 점 in과 나오는 점 out을 잇는 잔디 위 직선,
  // 심판 고정 자리 judge. → {in: {x, y, p}, out: {x, y, p}, judge: {x, y}, length(직선 길이 m), arc(트랙으로 돌면 진행 거리)}.
  // 경기·그리기·카메라가 같은 값을 쓴다. 지름길 구간이 없는 코스면 null.
  function shortcutPath(course) {
    if (!course || !Array.isArray(course.segments) || typeof course.pointAt !== 'function') return null;
    const seg = course.segments.find((s) => s.feature === 'shortcut');
    if (!seg) return null;
    const trim = Math.min(SHORTCUT_TRIM, (seg.to - seg.from) * 0.45);
    const pIn = seg.from + trim;
    const pOut = seg.to - trim;
    const a = course.pointAt(pIn, 0);
    const b = course.pointAt(pOut, 0);
    const arcMid = course.pointAt((pIn + pOut) / 2, 0);
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    // 트랙(호 가운데)에서 직선 가운데로 향하는 방향 = 잔디 안쪽.
    const dx = mid.x - arcMid.x;
    const dy = mid.y - arcMid.y;
    const d = Math.hypot(dx, dy) || 1;
    return Object.freeze({
      in: Object.freeze({ x: a.x, y: a.y, p: pIn }),
      out: Object.freeze({ x: b.x, y: b.y, p: pOut }),
      judge: Object.freeze({ x: mid.x + (dx / d) * JUDGE_INSET, y: mid.y + (dy / d) * JUDGE_INSET }),
      length: Math.hypot(b.x - a.x, b.y - a.y),
      arc: pOut - pIn,
    });
  }

  return {
    createCourse,
    shortcutPath,
    LENGTH,
    WIDTH,
    RADIUS,
    LANES,
  };
});
