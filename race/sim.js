// 달리기 추첨 경기 규칙(화면 없음): 이름 해석, 시드 난수, 경기 시뮬레이션·사건·순위, 중계 문구.
// 브라우저(window.RaceSim, RaceCourse 다음에 싣는다)와 Node 테스트(require)가 같은 파일을 쓴다.
// 무작위는 createRng만 쓴다(브라우저 기본 난수는 쓰지 않는다).
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RaceSim = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const MAX_NAME_LENGTH = 20;
  const MAX_RUNNERS = 50;
  const MIN_RUNNERS = 2;
  const MAX_REPEAT = 20;

  const ERROR_TOO_FEW = '이름을 2개 이상 넣어 주세요';
  const WARNING_SPACED = '띄어쓰기로 나눈 명단이면 줄을 바꿔 넣어 주세요';

  function isNumber(value) {
    return typeof value === 'number' && Number.isFinite(value);
  }

  // ── 시드 난수 ────────────────────────────────────────────────

  // 32비트 정수 시드 난수(mulberry32). 0 이상 1 미만. range(min, max), int(n)도 있다.
  function createRng(seed) {
    let state = (isNumber(seed) ? Math.floor(seed) : 0) >>> 0;
    function next() {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }
    next.range = function (min, max) {
      return min + (max - min) * next();
    };
    next.int = function (n) {
      return Math.floor(next() * n);
    };
    return next;
  }

  // ── 이름 해석 ────────────────────────────────────────────────

  // 줄바꿈·쉼표·탭·전각 쉼표(，)·가운뎃점 쉼표(、)·세미콜론(; ；)으로 나눈 이름 목록.
  // NFC로 맞추고 제로폭 문자를 지운다. 줄 앞 번호("1. ", "1) ")는 떼고 숫자만 있는 조각(엑셀 번호 열)은 버린다.
  // `이름*N`은 N개, 같은 이름은 두 번째부터 `#2`, `#3`. warnings는 시작을 막지 않는 알림이다.
  function parseNames(text) {
    const names = [];
    const errors = [];
    const warnings = [];
    const used = new Set();
    const counts = new Map();
    const seen = new Map(); // 이름 → 따로 적힌 횟수(반복 표기 `*N`은 한 번으로 센다)
    const spaced = new Set();
    const droppedNames = [];
    let dropped = 0;
    const source = String(text == null ? '' : text)
      .normalize('NFC')
      .replace(/[\u200B-\u200D\u2060\uFEFF]/g, '');
    const parts = source.split(/[\r\n,\t，、;；]+/);
    for (const part of parts) {
      let item = part.trim().replace(/^\d+\s*[.)]\s*/, '').trim();
      if (!item || /^\d+$/.test(item)) continue;
      const full = names.length >= MAX_RUNNERS; // 이미 찼으면 이 조각은 빠지므로 오류를 더하지 않는다
      const raw = item;
      let repeat = 1;
      const m = /^(.*?)\s*\*\s*(\d+)$/.exec(item);
      if (m) {
        item = m[1].trim();
        repeat = parseInt(m[2], 10);
        if (!item) {
          if (!full) errors.push('"' + raw + '"에 이름이 없습니다');
          continue;
        }
        if (repeat < 1 || repeat > MAX_REPEAT) {
          const fixed = Math.min(MAX_REPEAT, Math.max(1, repeat));
          if (!full) errors.push('"' + item + '*' + m[2] + '": 개수는 1~' + MAX_REPEAT + '만 되어 ' + fixed + '개로 넣었습니다');
          repeat = fixed;
        }
      }
      const chars = Array.from(item);
      if (chars.length > MAX_NAME_LENGTH) {
        item = chars.slice(0, MAX_NAME_LENGTH).join('');
        if (!full) errors.push('"' + item + '…" 이름이 ' + MAX_NAME_LENGTH + '자를 넘어 ' + MAX_NAME_LENGTH + '자로 잘랐습니다');
      }
      let kept = 0;
      for (let i = 0; i < repeat; i++) {
        if (names.length >= MAX_RUNNERS) {
          dropped += 1;
          if (droppedNames.length < 3) droppedNames.push(item);
          continue;
        }
        let n = counts.get(item) || 0;
        let name;
        do {
          n += 1;
          name = n === 1 ? item : item + '#' + n;
        } while (used.has(name));
        counts.set(item, n);
        used.add(name);
        names.push(name);
        kept += 1;
      }
      if (kept) {
        seen.set(item, (seen.get(item) || 0) + 1);
        if (/\s/.test(item)) spaced.add(item);
      }
    }
    let duplicates = 0;
    for (const [name, times] of seen) {
      if (times < 2) continue;
      duplicates += 1;
      warnings.push('같은 이름 ' + name + ' ' + times + '번');
    }
    if (spaced.size >= 3) warnings.push(WARNING_SPACED);
    if (dropped) {
      warnings.push(
        MAX_RUNNERS + 1 + '번째부터 ' + dropped + '명은 빠집니다: ' +
          droppedNames.join(', ') + (dropped > droppedNames.length ? ' …' : '')
      );
      errors.push('사람은 ' + MAX_RUNNERS + '명까지라 앞 ' + MAX_RUNNERS + '명만 씁니다');
    }
    if (names.length < MIN_RUNNERS) errors.push(ERROR_TOO_FEW);
    return { names, errors, warnings, duplicates, dropped };
  }

  // ── 경기 ────────────────────────────────────────────────────

  const DT = 1 / 60; // 고정 시간 간격(초)
  const FINISH = 400; // 코스 길이를 모를 때의 결승 거리(1바퀴)
  const TIME_LIMIT = 90; // 이 시간이 지나면 남은 사람을 진행 거리 순서로 도착 처리(forced)

  const BASE_SPEED = 8; // 평균 기본 속력(m/s).
  const BASE_SPREAD = 0.02; // 기본 속력 ±2%(사람 간 차이 4% 이내)
  const CONDITION = 0.06; // 컨디션 흔들림 ±6%
  const CONDITION_PERIOD = [1.2, 3]; // 컨디션 목표를 새로 고르는 간격(초)
  const CONDITION_FOLLOW = 1.5; // 컨디션이 목표를 따라가는 빠르기(1/초)
  const ACCEL = 3; // 가속(m/s²)
  const DECEL = 5; // 감속(m/s²). 8의 약 60%

  const SPURT_FROM = 300; // 홈 직선(결승 직선) 시작
  const SPURT_GAIN = [0, 0.07]; // 막판 스퍼트 속력 증가 비율
  const SPURT_START = [300, 360]; // 스퍼트를 시작하는 진행 거리

  const PACK_GAP_FROM = 2.4; // 선두와 이만큼(m) 넘게 벌어지면 따라잡기 시작
  const PACK_GAP_FULL = 14; // 이만큼 벌어지면 최대
  const PACK_GAIN = 0.08; // 따라잡기 최대 속력 증가 비율

  const BOOST_TIME = 2.5;
  const BOOST_MUL = 1.6;
  const BOOST_HAZARD = 0.02; // 1초당 기본 부스터 확률
  const BOOST_HAZARD_GAP = 0.0067; // 선두와 1m 벌어질 때마다 더하는 확률
  const BOOST_NOT_BEFORE = 3; // 출발 뒤 이 시간(초) 전에는 쓰지 않는다
  const BOOST_GAP_MIN = 5; // 같은 사람의 부스터 사이 최소 간격(초)
  const BOOST_FORCE_LAST = 320; // 남은 부스터가 있으면 이 진행 거리에서 반드시 쓴다
  const BOOST_FORCE_FIRST = 245; // 부스터가 2개 남았으면 이 진행 거리에서 하나를 쓴다

  const STUMBLE_HAZARD = 0.0035; // 1초당 혼자 넘어질 확률(사람마다)
  const STUMBLE_RACE = 0.025; // 인원이 많으면 사람마다 확률을 이 값 ÷ 인원으로 줄인다(경기 전체 횟수가 너무 늘지 않게)
  const STUMBLE_TIME = [1.2, 2.0];
  const STUMBLE_NOT_BEFORE = 2;

  const LATE_MAX = 2; // 늦게 출발하는 사람 수 상한(0~2)
  const LATE_TIME = [0.4, 1.0];

  const CORNER_LIMIT = 8.2; // 코너 한계 속력(m/s). 넘으면 바깥으로 밀린다
  const CENTRIFUGAL = 0.3; // (속력 - 한계) 1m/s당 바깥으로 밀리는 옆 속력(m/s)
  const WIDE_EVENT = 1.2; // 한 코너에서 이만큼(m) 밀리면 wide 사건
  const INWARD = 0.35; // 직선에서 안쪽으로 돌아오는 옆 속력(m/s)

  const GAP_AHEAD = 1.2; // 앞사람과 이 진행 거리 안이고
  const GAP_SIDE = 0.9; // 옆 거리 이 안이면 비키거나 속력을 맞춘다
  const SIDE_STEP = 2; // 비킬 때 옆 속력(m/s)
  const SIDE_TARGET = 0.95; // 비킬 때 앞사람과 벌리는 옆 거리(m)

  const GRID_ROW = 8; // 출발선 한 줄 인원
  const GRID_DEPTH = 1.5; // 줄 사이 거리(m)
  const GRID_FRONT = 0.5; // 맨 앞줄도 출발선 이만큼 뒤(출발 대열은 p < 0, 홈 직선 위)

  // 출발 자리 유불리 없애기. 출발 자리는 시드로 섞지만, 자리 자체가 결과를 좌우하지 않게 한다.
  // - 코너에서도 진행 거리 = 속력 × 시간(레인과 무관). 바깥 레인이 손해 보지 않는다(그리기에서는 바깥이 조금 빨리 돈다).
  // - 뒷줄 보정: 인원이 많으면 뒷줄은 앞 무리에 막혀 앞으로 나오기 어렵다. 출발선에서 1m 뒤마다 기본 속력을
  //   ROW_CATCH만큼 올린다. 인원 계수는 CROWD_FROM명 이하 0 ~ CROWD_FULL명 1(14명은 막힘이 거의 없어 보정 없음).
  // - 자리 잡기: 출발 직후 코너1 물웅덩이 앞까지 사람마다 시드로 고른 옆 위치로 비어 있으면 옮겨 간다.
  //   출발 레인이 코너1의 물웅덩이·안쪽 몸싸움 자리를 그대로 정하지 않게(안쪽 출발이 꼴등이 잦던 원인).
  const ROW_CATCH = 0.007; // 출발선에서 1m 뒤마다 기본 속력 증가 비율(인원 계수 1일 때)
  const CROWD_FROM = 14;
  const CROWD_FULL = 50;
  const LANE_PICK_STEP = 2.5; // 자리 잡기 옆 속력(m/s)
  const LANE_PICK_UNTIL = 55; // 물웅덩이 구간이 없을 때 자리 잡기를 끝내는 진행 거리
  const LANE_PICK_NEAR = 0.03; // 고른 옆 위치와 이만큼 가까우면 멈춘다
  const LANE_PICK_LOOK = 0.1; // 옮겨 갈 자리가 비었는지 이만큼 옆을 본다

  const OVERTAKE_AFTER = 3; // 이 시간 뒤부터 선두 교체를 센다
  const OVERTAKE_MARGIN = 0.3; // 새 선두가 이만큼(m) 앞서야 선두 교체

  const FINISH_COAST = 9; // 도착 뒤 결승선 너머로 더 달려가는 거리(m)

  // 1·2등 근소 차: 선두가 결승 이 거리(m) 전에 오면 그때의 1·2위를 정한 도착 시각으로 달리게 한다.
  const CLOSE_AT = 40;
  const CLOSE_GAP = [0.012, 0.048]; // 1·2등 도착 시간 차이(초, 0.01~0.05 안). 시드로 고른다
  const THIRD_GAP = 0.2; // 3등은 2등보다 이 시간(초) 이상 늦게
  const THIRD_ROOM = [2.5, 0.3]; // 나머지는 2등보다 max(2.5m, 2등 속력 × 0.3초) 넘게 앞으로 오지 못한다
  const THIRD_EASE = 1; // 그 자리까지 남은 거리 1m당 2등 속력보다 더 낼 수 있는 속력(m/s)
  const CLOSE_SIDE = 1.2; // 두 사람의 옆 거리(m)가 이보다 가까우면 2위가 옆으로 비켜 나란히 들어온다

  // 반칙(pull·trip)과 감독. 감독이 한 번에 하나만, 실제로 맞닿은 두 사람 사이에서 일으킨다.
  const FOUL_NOT_BEFORE = 4; // 출발 뒤 이 시간(초) 전에는 반칙 없음
  const FOUL_SPOT = 2.2; // 반칙 스포트라이트 길이(초)
  const FOUL_AFTER_SPOT = 0.6; // 스포트라이트가 끝나고 다음 반칙까지 최소(초)
  const FOUL_START_GAP = 3; // 반칙 스포트라이트 시작 간격 최소(초)
  const FOUL_WAIT = [1.5, 6]; // 앞 반칙 연출이 끝난 뒤 감독이 더 기다리는 시간(초)
  const FOUL_FINISH_BAN = 15; // 결승선 이 거리(m) 안에서는 반칙 없음
  const LEAD_GROUP = 5; // 선두 그룹: 아직 달리는 사람 중 지금 순위 1~5위
  const BACK_FOUL_MAX = 1; // 둘 다 6위 이하인 뒤쪽 반칙은 한 경기에 최대 이 횟수
  const CONTACT_SIDE = 0.9; // 맞닿음: 옆 거리(m) 이하
  const PULL_BEHIND = [0.3, 2.0]; // pull: A가 B보다 이만큼(진행 거리) 뒤
  const TRIP_ALONG = 1.0; // trip: 나란함(앞뒤 거리 이내). A가 바로 뒤(PULL_BEHIND)여도 된다
  const PULL_SHARE = 0.5; // 둘 다 가능할 때 pull을 고를 확률
  const PULL_TIME = 1.2;
  const PULL_VICTIM_MUL = 0.5;
  const PULL_ACTOR_MUL = 1.15;
  const PULL_FALL = 0.3; // 잡아당기기 끝에 당한 사람이 넘어질 확률
  const PULL_FALL_TIME = [1.2, 2.0];
  const TRIP_TIME = [1.5, 2.2];

  const CORNER_FIGHT = 3; // 코너 인코스 몸싸움: 코너 안쪽(평균 lat < 0.5) 쌍을 고를 무게(보통 1)
  const CORNER_PULL_SHARE = 0.25; // 코너에서는 잡아당기기보다 발 걸기·밀치기가 많다

  // 코너 장치(자리는 course.js 구간의 zone).
  const SLIP_HAZARD = 0.012; // 코너에서 부스터 중 1초당 드리프트 꽈당 확률
  const SLIP_TIME = [1.5, 2.2];
  const PUDDLE_FALL = 0.4; // 물웅덩이를 밟으면 미끄러질 확률
  const PUDDLE_TIME = [1.0, 1.6];
  const CHEER_CHANCE = 0.35; // 응원 천막 앞을 지나는 하위 절반 사람이 응원 부스터를 받을 확률
  const CHEER_TIME = 1.5;
  const SHORTCUT_COUNT = [0.1, 0.45, 0.45]; // 2~4명: 경기마다 지름길 0·1·2번의 확률
  const SHORTCUT_CAUGHT = 0.5; // 걸림·성공을 반반으로 정할 때 걸림 확률
  const SHORTCUT_PLAN_ONE = 5; // 이 인원 이상이면 정확히 1명
  const SHORTCUT_PLAN_TWO = 10; // 이 인원 이상이면 정확히 2명(걸림 1·성공 1)
  const SHORTCUT_PLAN_THREE = 30; // 이 인원 이상이면 정확히 3명(걸림·성공 각 1 이상)
  // 잔디 지름길 경로(course.js shortcutPath)를 실제로 가로지른다.
  const SHORTCUT_LEAD = [0, 10]; // 보통 때: 선두가 들어가는 점(in)을 이만큼(m) 지난 뒤부터 지름길을 쓴다
  const SHORTCUT_REF = [7, 9.6]; // 이득·손해를 재는 기준 트랙 속력(그 사람의 부스터 없는 목표 속력)을 이 범위로 자른다
  const SHORTCUT_GAIN = [4.5, 7.5]; // 성공: 트랙으로 돌 때보다 이만큼(m) 이득이 되게 잔디 속력을 맞춘다
  const SHORTCUT_CROSS = [3.05, 4.9]; // 성공: 가로지르는 시간(초)
  const SHORTCUT_CATCH = 0.5; // 걸림: 경로의 이 지점(심판 앞)에서 걸린다
  const SHORTCUT_SNEAK = 1.1; // 걸릴 사람의 잔디 속력(기준 속력의 배)
  const SHORTCUT_WHISTLE = 0.5; // 걸림: 호루라기에 멈춰 서는 시간(초, stunned)
  const SHORTCUT_LOSS = [3.2, 4.0]; // 걸림: 들어서서 트랙에 다시 오르기까지(= 트랙으로 돌았을 때보다 늦어지는 시간, 초)
  const SHORTCUT_BACK = [0.75, 1.25]; // 걸림: 돌아가는 시간 ÷ 들어온 시간 범위
  // 서두름: 들어가는 점을 아직 안 지난 사람이 (남은 계획 수 × 2 + (남은 계획 수 - 1) × 3) 이하면.
  // 여러 명이 남았을수록 일찍 서둘러야 한 사람씩 차례로(겹치지 않게) 채울 수 있다.
  const SHORTCUT_HURRY = [2, 3];
  const DEVICE_SPOT = 2.0; // 장치(물웅덩이·지름길)·드리프트 꽈당 스포트라이트 길이(초)
  const BANANA_SPOT = 2.8; // 바나나 껍질 넘어짐 스포트라이트 길이(초, 클로즈업)

  // 바나나 먹으며 달리기.
  const BANANA_SHARE = 0.2; // 인원 × 0.2 반올림(최소 1명)
  const BANANA_EAT = [8, 30]; // 다 먹는 경기 시각(초)
  const PEEL_BEHIND = 0.8; // 껍질은 버린 사람 위치에서 진행 거리 이만큼 뒤
  const PEEL_FINISH_BAN = 15; // 결승선 이 거리 안에서는 버리지 않는다
  const PEEL_ALONG = 0.5; // 밟음: 진행 거리 이 안이고
  const PEEL_SIDE = 0.45; // 옆 거리(m) 이 안
  const BANANA_SLIP_TIME = [1.4, 2.0];

  // 인원 계수: 사람이 많을수록 사건 확률을 줄인다. 10명 이하 1, 그보다 많으면 sqrt(10 / n).
  const EVENT_SCALE_FROM = 10;

  // 인원 n → 사건 확률·비율에 곱하는 계수(순수 함수). 14명 약 0.85, 30명 약 0.58, 50명 약 0.45.
  function eventScale(n) {
    if (!isNumber(n) || n <= EVENT_SCALE_FROM) return 1;
    return Math.sqrt(EVENT_SCALE_FROM / n);
  }

  // 사건에 엮인 사람(선두 그룹인지 볼 때): 바나나 껍질 넘어짐은 넘어진 사람, 나머지는 actor·target.
  function eventPeople(ev) {
    if (ev.type === 'bananaSlip') return ev.target == null ? [] : [ev.target];
    const ids = [];
    if (ev.actor != null) ids.push(ev.actor);
    if (ev.target != null && ev.target !== ev.actor) ids.push(ev.target);
    return ids;
  }

  // 결승 앞 선두 포커스에서 quiet를 따지지 않는 사건(경기 흐름 사건).
  const QUIET_SKIP = { start: true, lateStart: true, finish: true, overtake: true, var: true };

  function clamp(value, min, max) {
    return value < min ? min : value > max ? max : value;
  }

  // 셔츠 기본 색(그리기에서 바꿀 수 있다). 인접 번호는 황금각만큼 색상이 벌어진다.
  function shirtColor(index) {
    const hue = Math.round((index * 137.508) % 360);
    return 'hsl(' + hue + ', 70%, 50%)';
  }

  // 지름길 계획: 경기에서 지름길을 쓸 사람 수와 차례대로의 결과(['caught', 'success', …]). 이름과 무관하게 시드로 정한다.
  // 2~4명은 확률로 0~2번(반반), 5~9명 1번(반반), 10~29명 2번(걸림 1·성공 1), 30명 이상 3번(걸림·성공 각 1 이상). 순서는 무작위.
  function shortcutPlan(n, rng) {
    const coin = () => (rng() < SHORTCUT_CAUGHT ? 'caught' : 'success');
    let plan;
    if (n >= SHORTCUT_PLAN_THREE) plan = ['caught', 'success', coin()];
    else if (n >= SHORTCUT_PLAN_TWO) plan = ['caught', 'success'];
    else if (n >= SHORTCUT_PLAN_ONE) plan = [coin()];
    else if (n >= MIN_RUNNERS) {
      const u = rng();
      const count = u < SHORTCUT_COUNT[0] ? 0 : u < SHORTCUT_COUNT[0] + SHORTCUT_COUNT[1] ? 1 : 2;
      plan = [];
      for (let k = 0; k < count; k++) plan.push(coin());
    } else plan = [];
    for (let i = plan.length - 1; i > 0; i--) {
      const j = rng.int(i + 1);
      const tmp = plan[i];
      plan[i] = plan[j];
      plan[j] = tmp;
    }
    return plan;
  }

  function createRace(options) {
    const opts = options || {};
    const names = Array.isArray(opts.names) ? opts.names.map((n) => String(n)) : [];
    const course = opts.course;
    if (!course || typeof course.segmentAt !== 'function') throw new Error('course가 필요합니다');
    const rng = createRng(isNumber(opts.seed) ? opts.seed : 0);
    const n = names.length;
    const length = isNumber(course.length) ? course.length : FINISH;
    const W = course.width;
    // 인원 계수: 혼자 넘어짐·드리프트 꽈당·물웅덩이·응원·부스터 확률과 바나나 인원 비율에 곱하고,
    // 감독의 다음 반칙까지 기다리는 시간은 이 값으로 나눈다(잔디 지름길 인원 규칙은 그대로).
    const scale = eventScale(n);
    const stumbleHazard = Math.min(STUMBLE_HAZARD, STUMBLE_RACE / Math.max(1, n)) * scale;
    // 결승 앞 선두 포커스: 선두가 홈 직선(코스 마지막 구간)에 들어선 뒤부터.
    const homeFrom = course.segmentAt(Math.max(0, length - 1e-6)).from;

    // 출발 자리(줄·레인)는 시드로 섞는다.
    const slots = [];
    for (let i = 0; i < n; i++) slots.push(i);
    for (let i = n - 1; i > 0; i--) {
      const j = rng.int(i + 1);
      const tmp = slots[i];
      slots[i] = slots[j];
      slots[j] = tmp;
    }
    const perRow = Math.min(GRID_ROW, Math.max(1, n));
    const rowCatch = ROW_CATCH * clamp((n - CROWD_FROM) / (CROWD_FULL - CROWD_FROM), 0, 1); // 뒷줄 보정(1m당)

    const runners = [];
    const inner = []; // 화면에 내보내지 않는 사람별 내부 상태(같은 index)
    for (let i = 0; i < n; i++) {
      const slot = slots[i];
      const row = Math.floor(slot / perRow);
      const col = slot % perRow;
      const rowCount = Math.min(perRow, n - row * perRow);
      runners.push({
        id: i,
        bib: i + 1,
        name: names[i],
        color: shirtColor(i),
        p: -GRID_FRONT - row * GRID_DEPTH,
        lat: (col + 0.5) / rowCount,
        speed: 0,
        state: 'run',
        stateUntil: 0,
        finished: false,
        finishTime: null,
        rank: null,
        forced: false,
        banana: null,
        shortcut: null, // 잔디 지름길 중이면 {phase('cross'|'caught'|'back'), result, u(경로 진행 비율 0~1), start, until}
        counts: { fouls: 0, falls: 0, boosts: 0 },
      });
      inner.push({
        base: BASE_SPEED * (1 + rng.range(-BASE_SPREAD, BASE_SPREAD)) * (1 + rowCatch * row * GRID_DEPTH),
        cond: rng.range(-CONDITION, CONDITION),
        condTarget: rng.range(-CONDITION, CONDITION),
        condNext: rng.range(CONDITION_PERIOD[0], CONDITION_PERIOD[1]),
        spurt: rng.range(SPURT_GAIN[0], SPURT_GAIN[1]),
        spurtAt: rng.range(SPURT_START[0], SPURT_START[1]),
        boostsLeft: rng() < 0.5 ? 1 : 2,
        lastBoost: -Infinity,
        startAt: 0,
        corner: -1, // 지금 지나는 코너의 구간 번호(-1 = 직선)
        wide: 0, // 이번 코너에서 밀려난 옆 거리(m)
        wideSaid: false,
        partner: -1, // pull 중인 상대 id
        peelDropped: false, // 바나나 껍질을 버렸는지
        upAt: -1, // 넘어짐·멈춤에서 마지막으로 일어난 시각
        puddleDone: false, // 물웅덩이를 이미 밟았는지(한 번만)
        cheerDone: false, // 응원 천막 앞을 이미 지났는지(한 번만)
        shortcutDone: false, // 지름길을 이미 썼는지(한 번만)
        inSeen: false, // 지름길 들어가는 점(in)을 지났는지(지날 때 한 번 지름길 여부를 정한다)
        cruise: BASE_SPEED, // 부스터·잡아당김 없는 지금 목표 속력(지름길 이득·손해의 기준)
        grass: null, // 잔디 지름길 중이면 내부 일정
        duel: null, // 1·2등 근소 차로 잠겼으면 {p0, v, at}
        pickLat: 0, // 자리 잡기로 옮겨 갈 옆 위치(아래에서 따로 된 난수로 정한다)
      });
    }

    // 늦게 출발하는 사람 0~2명.
    const lateCount = Math.min(n, rng.int(LATE_MAX + 1));
    const late = [];
    while (late.length < lateCount) {
      const id = rng.int(n);
      if (late.indexOf(id) < 0) late.push(id);
    }
    for (const id of late) inner[id].startAt = rng.range(LATE_TIME[0], LATE_TIME[1]);

    // 바나나 먹는 사람: 인원 × 0.2 × 인원 계수 반올림(최소 1명)을 시드로 고른다. 다 먹는 시각은 8~30초.
    const bananaCount = n ? Math.min(n, Math.max(1, Math.round(n * BANANA_SHARE * scale))) : 0;
    const pool = [];
    for (let i = 0; i < n; i++) pool.push(i);
    for (let k = 0; k < bananaCount; k++) {
      const j = k + rng.int(n - k);
      const tmp = pool[k];
      pool[k] = pool[j];
      pool[j] = tmp;
      runners[pool[k]].banana = { eatUntil: rng.range(BANANA_EAT[0], BANANA_EAT[1]), left: 1 };
    }

    // 장치 자리(course.js의 zone).
    const zoneOf = (feature) => {
      const seg = course.segments.find((s) => s.feature === feature);
      return seg && seg.zone ? seg.zone : null;
    };
    const puddleZone = zoneOf('puddle');
    const cheerZone = zoneOf('cheer');
    const shortcutZone = zoneOf('shortcut');

    // 지름길 일정: 시드로 정한 계획(shortcutPlan)대로, 경로의 들어가는 점(in)을 지나는 안쪽 레인 사람이 차례로 한다.
    // 앞 지름길(들어섬~나옴/다시 오름)이 끝나기 전에는 다음 지름길을 시작하지 않는다(정한 인원을 못 채울 때만 겹친다).
    // 계획은 경기 난수에서 한 번 뽑은 값을 시드로 한 따로 된 난수로 만든다(경기 난수를 쓰는 양이 인원에 따라 달라지지 않게).
    const path = shortcutZone && course.shortcut && course.shortcut.in ? course.shortcut : null;
    // 자리 잡기 옆 위치도 같은 따로 된 난수에서 계획 다음에 뽑는다(경기 난수의 흐름은 그대로).
    const planRng = createRng(Math.floor(rng() * 4294967296));
    const plan = shortcutZone ? shortcutPlan(n, planRng) : [];
    for (let i = 0; i < n; i++) inner[i].pickLat = planRng();
    const pickUntil = puddleZone ? puddleZone.from : LANE_PICK_UNTIL;
    const shortcutResults = [];
    let shortcutLead = Infinity; // 보통 때: 선두가 이 진행 거리를 지난 뒤부터
    let shortcutReadyAt = 0; // 다음 지름길을 시작할 수 있는 경기 시각(앞 지름길이 끝나는 때)
    let shortcutLastEnter = -Infinity;
    if (shortcutZone) {
      const lead = rng.range(SHORTCUT_LEAD[0], SHORTCUT_LEAD[1]);
      // 여러 명이 가야 하면 그만큼 일찍 시작한다(들어가는 점을 지나는 무리 안에 차례로 채우기 위해).
      if (path) shortcutLead = path.in.p + lead / Math.max(1, plan.length);
    }
    let peelId = 0;

    // 진행 거리 내림차순 순서(단계마다 삽입 정렬로 고친다). 처음 순서는 출발 자리 순서라 입력 순서와 무관하다.
    const order = [];
    for (let s = 0; s < n; s++) order.push(slots.indexOf(s));
    order.sort((a, b) => runners[b].p - runners[a].p);
    const pos = new Array(n);

    const typeCounts = {};
    let started = false;
    let leader = -1;
    let overtakes = 0;
    let finishedCount = 0;
    let pending = 0; // 아직 진행하지 않은 시간(초)
    let spot = null; // 지금(또는 마지막) 스포트라이트 {type, actor, target, start, until, foul}
    let lastFoulStart = -Infinity;
    let lastFoulEnd = -Infinity;
    let nextFoulAt = FOUL_NOT_BEFORE;
    let backFouls = 0; // 지금까지 난 뒤쪽 반칙 수(최대 BACK_FOUL_MAX)
    // 1·2등 근소 차: 잠근 두 사람 {a, b, t0, gap, ids, room, vb, varDone}(잠그기 전에는 null).
    // 각자 inner.duel = {p0, v, at}(at = 정해진 도착 시각)로 일정대로만 달린다.
    let duel = null;
    let home = false; // 선두가 홈 직선에 들어섰는지(한 번 켜지면 끝까지)
    let leadNow = new Set(); // quiet를 정할 때 쓰는 선두 그룹(단계 시작 때, 사람들이 다 움직인 뒤 다시)
    const segIndexOf = (seg) => course.segments.indexOf(seg);

    const race = {
      runners,
      peels: [],
      time: 0,
      done: n === 0,
      length,
      step,
      ranking,
      liveOrder,
      spotlight,
      stats,
      view,
    };

    // 그리기용 장면: 경기는 1/60초씩 끊어 진행하지만 화면은 120Hz·144Hz일 수 있다. 끊긴 자리를 그대로 그리면
    // 프레임마다 움직이는 카메라와 어긋나 사람이 앞뒤로 떨려 흐릿해 보이므로, 앞 단계와 지금 단계 사이를 잇는다.
    // 읽기 전용이고 경기에는 영향이 없다. 그리기가 경기가 바뀐 것으로 알지 않게 언제나 같은 객체를 돌려준다.
    const before = runners.map((r) => ({ p: r.p, lat: r.lat, shortcut: null, u: 0 }));
    const scene = { runners: runners.map((r) => Object.assign({}, r)), peels: race.peels, time: 0, done: race.done, length, liveOrder, spotlight };

    // 한 단계 진행하기 직전 자리를 기억한다.
    function remember() {
      for (let i = 0; i < n; i++) {
        const r = runners[i];
        const b = before[i];
        b.p = r.p;
        b.lat = r.lat;
        b.shortcut = r.shortcut || null;
        b.u = r.shortcut ? r.shortcut.u : 0;
      }
    }

    function view() {
      const k = race.done || race.time === 0 ? 1 : clamp(pending / DT, 0, 1);
      for (let i = 0; i < n; i++) {
        const r = runners[i];
        const b = before[i];
        const out = Object.assign(scene.runners[i], r);
        if ((r.shortcut || null) !== b.shortcut) continue; // 잔디로 들어서거나 나오는 단계는 잇지 않는다
        out.p = b.p + (r.p - b.p) * k;
        out.lat = b.lat + (r.lat - b.lat) * k;
        if (r.shortcut) out.shortcut = Object.assign({}, r.shortcut, { u: b.u + (r.shortcut.u - b.u) * k });
      }
      scene.peels = race.peels;
      scene.done = race.done;
      scene.time = race.time + (race.done ? 0 : pending);
      return scene;
    }

    // 지름길은 결과(걸림·성공) 사건만 센다(들어섬·돌아감·다시 오름은 세지 않는다).
    // 결승 앞 선두 포커스: 선두가 홈 직선에 들어선 뒤 선두 그룹 밖 사건에는 quiet: true를 싣는다(스포트라이트 없음).
    // 내보낸 사건을 돌려준다.
    function emit(list, ev) {
      if (!(ev.type === 'shortcut' && !ev.result)) typeCounts[ev.type] = (typeCounts[ev.type] || 0) + 1;
      if (home && !QUIET_SKIP[ev.type] && !eventPeople(ev).some((id) => leadNow.has(id))) ev.quiet = true;
      list.push(ev);
      return ev;
    }

    // 선두가 홈 직선에 들어서는 순간: 걸려 있던 선두 그룹 밖 스포트라이트는 끊는다.
    function enterHome() {
      home = true;
      const cur = activeSpot();
      if (!cur) return;
      const ids = cur.type === 'bananaSlip'
        ? [cur.target]
        : [cur.actor, cur.target].concat((cur.others || []).map((o) => o.actor));
      if (ids.some((id) => id != null && leadNow.has(id))) return;
      cur.until = race.time;
      if (cur.foul) lastFoulEnd = race.time;
    }

    function sortOrder() {
      for (let k = 1; k < order.length; k++) {
        const id = order[k];
        const p = runners[id].p;
        let m = k - 1;
        while (m >= 0 && runners[order[m]].p < p) {
          order[m + 1] = order[m];
          m -= 1;
        }
        order[m + 1] = id;
      }
      for (let k = 0; k < order.length; k++) pos[order[k]] = k;
    }

    // lat 자리가 비었는지(자기 자신과 except 제외, 도착한 사람은 장애물 아님).
    function sideFree(id, lat, except) {
      if (lat < 0 || lat > 1) return false;
      const p = runners[id].p;
      const k = pos[id];
      for (let m = k - 1; m >= 0; m--) {
        const o = runners[order[m]];
        if (o.p - p > GAP_AHEAD) break;
        if (o.id === except || o.finished || o.shortcut) continue;
        if (Math.abs(o.lat - lat) * W < GAP_SIDE) return false;
      }
      for (let m = k + 1; m < order.length; m++) {
        const o = runners[order[m]];
        if (p - o.p > GAP_AHEAD) break;
        if (o.id === except || o.finished || o.shortcut) continue;
        if (Math.abs(o.lat - lat) * W < GAP_SIDE) return false;
      }
      return true;
    }

    // 바로 앞을 막는 사람(앞뒤 GAP_AHEAD 이하, 옆 GAP_SIDE 이하) 중 가장 가까운 사람.
    // 잡아당기는 중인 상대는 막는 사람으로 보지 않는다(붙잡고 있으므로).
    function blockerOf(id) {
      const me = runners[id];
      const partner = inner[id].partner;
      for (let m = pos[id] - 1; m >= 0; m--) {
        const o = runners[order[m]];
        if (o.p - me.p > GAP_AHEAD) break;
        if (o.finished || o.shortcut || o.id === partner) continue; // 잔디 위 사람은 트랙을 막지 않는다
        if (Math.abs(o.lat - me.lat) * W <= GAP_SIDE) return o;
      }
      return null;
    }

    function leaderP() {
      for (let k = 0; k < order.length; k++) {
        const r = runners[order[k]];
        if (!r.finished) return r.p;
      }
      return length;
    }

    function tick(events) {
      const t0 = race.time;
      race.time = t0 + DT;
      const t = race.time;
      if (!started) {
        started = true;
        emit(events, { type: 'start', t: t0, p: 0, actor: null });
        for (const id of late) {
          emit(events, { type: 'lateStart', t: t0, p: runners[id].p, actor: id, delay: inner[id].startAt });
        }
      }
      sortOrder();
      const front = leaderP();
      const crossed = [];
      if (front >= homeFrom || finishedCount > 0 || home) {
        leadNow = leadGroupIds();
        if (!home) enterHome();
      }
      if (!duel && n >= 2 && finishedCount === 0 && front >= length - CLOSE_AT) lockDuel(t0);
      // 1·2등을 잠근 뒤 나머지가 넘지 못하는 진행 거리(2등이 들어오기 전: 2등 자리 - room,
      // 들어온 뒤 THIRD_GAP초 동안: 결승선 바로 앞). 그 뒤는 제한 없음.
      const cap = duelCap(t0, t);

      for (let k = 0; k < order.length; k++) {
        const id = order[k];
        const r = runners[id];
        const s = inner[id];

        if (r.finished) {
          // 결승선을 지나 천천히 멈춘다(그리기용).
          if (r.p < length + FINISH_COAST) {
            r.speed = Math.max(2, r.speed - DECEL * 0.5 * DT);
            r.p = Math.min(length + FINISH_COAST, r.p + r.speed * DT);
          } else r.speed = 0;
          continue;
        }

        // 잔디 지름길 중: 경로 일정대로만 움직이고 다른 사건(부스터·넘어짐·반칙·바나나)에 엮이지 않는다.
        if (s.grass) {
          grassStep(events, r, s);
          continue;
        }

        // 1·2등 근소 차로 잠긴 사람: 정한 도착 시각대로만 달리고 다른 사건에 엮이지 않는다.
        if (s.duel) {
          duelStep(r, s, crossed);
          continue;
        }

        // 상태가 끝나면 다시 달린다.
        if (
          (r.state === 'boost' || r.state === 'fall' || r.state === 'pulling' || r.state === 'stunned') &&
          t >= r.stateUntil
        ) {
          if (r.state === 'fall' || r.state === 'stunned') s.upAt = t;
          r.state = 'run';
          r.stateUntil = 0;
          s.partner = -1;
        } else if (r.state === 'pulled' && t >= r.stateUntil) {
          // 잡아당기기가 끝나면 일정 확률로 넘어진다.
          const by = s.partner;
          s.partner = -1;
          if (rng() < PULL_FALL) {
            r.state = 'fall';
            r.stateUntil = t + rng.range(PULL_FALL_TIME[0], PULL_FALL_TIME[1]);
            r.speed = 0;
            r.counts.falls += 1;
            emit(events, { type: 'fall', t, p: r.p, actor: id, cause: 'pull', by, until: r.stateUntil });
          } else {
            r.state = 'run';
            r.stateUntil = 0;
          }
        }

        // 컨디션은 짧은 주기로 새 목표를 골라 부드럽게 따라간다.
        if (t >= s.condNext) {
          s.condTarget = rng.range(-CONDITION, CONDITION);
          s.condNext = t + rng.range(CONDITION_PERIOD[0], CONDITION_PERIOD[1]);
        }
        s.cond += (s.condTarget - s.cond) * Math.min(1, CONDITION_FOLLOW * DT);

        // 바나나: 먹는 동안 속력은 같다. 다 먹으면 발밑 0.8 뒤에 껍질(결승선 15m 안이면 들고 달린다).
        if (r.banana && !s.peelDropped) {
          r.banana.left = Math.max(0, 1 - t / r.banana.eatUntil);
          if (t >= r.banana.eatUntil && r.p < length - PEEL_FINISH_BAN) {
            s.peelDropped = true;
            r.banana.left = 0;
            const peel = { id: peelId++, owner: id, p: r.p - PEEL_BEHIND, lat: r.lat, droppedAt: t, gone: false };
            race.peels.push(peel);
            emit(events, { type: 'bananaDrop', t, p: peel.p, actor: id, peel: peel.id, lat: peel.lat });
          }
        }

        if (t < s.startAt || r.state === 'fall' || r.state === 'stunned') {
          r.speed = 0;
          continue;
        }
        const seg = course.segmentAt(r.p);

        const gap = Math.max(0, front - r.p);

        // 자동 부스터와 혼자 넘어짐.
        if (r.state === 'run' && t >= BOOST_NOT_BEFORE && s.boostsLeft > 0 && t - s.lastBoost >= BOOST_GAP_MIN) {
          const forced = r.p >= BOOST_FORCE_LAST || (s.boostsLeft >= 2 && r.p >= BOOST_FORCE_FIRST);
          const hazard = (BOOST_HAZARD + BOOST_HAZARD_GAP * gap) * scale * DT;
          if (forced || rng() < hazard) {
            s.boostsLeft -= 1;
            s.lastBoost = t;
            r.state = 'boost';
            r.stateUntil = t + BOOST_TIME;
            r.counts.boosts += 1;
            emit(events, { type: 'boost', t, p: r.p, actor: id });
          }
        }
        if (r.state === 'run' && t >= STUMBLE_NOT_BEFORE && rng() < stumbleHazard * DT) {
          r.state = 'fall';
          r.stateUntil = t + rng.range(STUMBLE_TIME[0], STUMBLE_TIME[1]);
          r.speed = 0;
          r.counts.falls += 1;
          emit(events, { type: 'stumble', t, p: r.p, actor: id, until: r.stateUntil });
          continue;
        }
        // 코너에서 부스터 중 드리프트 꽈당.
        if (r.state === 'boost' && seg.kind === 'corner' && rng() < SLIP_HAZARD * scale * DT) {
          r.state = 'fall';
          r.stateUntil = t + rng.range(SLIP_TIME[0], SLIP_TIME[1]);
          r.speed = 0;
          r.counts.falls += 1;
          const ev = emit(events, { type: 'slip', t, p: r.p, actor: id, until: r.stateUntil });
          if (!ev.quiet) openSpotlight({ type: 'slip', actor: id }, DEVICE_SPOT);
          continue;
        }

        // 목표 속력: 기본 × 컨디션 × 무리 유지 × 막판 스퍼트 × 부스터.
        let target = s.base * (1 + s.cond);
        target *= 1 + PACK_GAIN * clamp((gap - PACK_GAP_FROM) / (PACK_GAP_FULL - PACK_GAP_FROM), 0, 1);
        if (r.p >= SPURT_FROM && r.p >= s.spurtAt) target *= 1 + s.spurt;
        s.cruise = target;
        if (r.state === 'boost') target *= BOOST_MUL;
        else if (r.state === 'pulled') target *= PULL_VICTIM_MUL;
        else if (r.state === 'pulling') target *= PULL_ACTOR_MUL;
        // 1·2등 잠금 중: 2등 바로 뒤 자리에 가까워질수록 2등 속력 아래로 맞춘다(3등이 붙지 않게).
        if (cap && cap.soft) target = Math.max(0, Math.min(target, cap.v + THIRD_EASE * (cap.p - r.p)));
        if (r.speed < target) r.speed = Math.min(target, r.speed + ACCEL * DT);
        else r.speed = Math.max(target, r.speed - DECEL * DT);

        // 옆 움직임: 코너에서 원심력, 직선에서 안쪽으로 천천히.
        let latMove = 0; // m/s, 바깥이 +
        let picking = false; // 자리 잡기로 옮기는 중(원심력으로 밀린 것이 아니다)
        if (seg.kind === 'corner') {
          const segIndex = segIndexOf(seg);
          if (s.corner !== segIndex) {
            s.corner = segIndex;
            s.wide = 0;
            s.wideSaid = false;
          }
          latMove = CENTRIFUGAL * Math.max(0, r.speed - CORNER_LIMIT);
          // 자리 잡기(출발 직후 ~ 코너1 물웅덩이 앞): 고른 옆 위치 쪽이 비었으면 옮겨 간다.
          const toPick = s.pickLat - r.lat;
          if (latMove === 0 && r.p < pickUntil && Math.abs(toPick) > LANE_PICK_NEAR) {
            const dir = Math.sign(toPick);
            if (sideFree(id, r.lat + dir * LANE_PICK_LOOK, -1)) {
              latMove = dir * LANE_PICK_STEP;
              picking = true;
            }
          }
        } else {
          s.corner = -1;
          if (r.lat > 0 && sideFree(id, Math.max(0, r.lat - 0.15), -1)) latMove = -INWARD;
        }

        // 옆 간격: 앞사람에 막히면 빈 쪽으로 비키고, 빈 쪽이 없으면 앞사람 속력에 맞춘다.
        const block = blockerOf(id);
        if (block) {
          const d = SIDE_TARGET / W;
          const inside = block.lat - d;
          const outside = block.lat + d;
          const inFree = sideFree(id, inside, block.id);
          const outFree = sideFree(id, outside, block.id);
          let goal = null;
          if (inFree && outFree) goal = r.lat - inside <= outside - r.lat ? inside : outside;
          else if (inFree) goal = inside;
          else if (outFree) goal = outside;
          if (goal !== null) {
            latMove = goal < r.lat ? -SIDE_STEP : SIDE_STEP;
            const maxMove = Math.abs(goal - r.lat) * W;
            if (SIDE_STEP * DT > maxMove) latMove = Math.sign(latMove) * maxMove / DT;
          } else {
            r.speed = Math.min(r.speed, block.speed);
          }
        }

        if (latMove > 0 && seg.kind === 'corner' && !picking) {
          const before = r.lat;
          r.lat = clamp(r.lat + (latMove * DT) / W, 0, 1);
          const pushed = Math.max(0, r.lat - before) * W;
          if (!block) s.wide += pushed;
          if (s.wide >= WIDE_EVENT && !s.wideSaid) {
            s.wideSaid = true;
            emit(events, { type: 'wide', t, p: r.p, actor: id });
          }
        } else {
          r.lat = clamp(r.lat + (latMove * DT) / W, 0, 1);
        }

        // 진행 거리 = 속력 × 시간. 코너에서도 레인과 무관하다(바깥 레인 손해 없음).
        const before = r.p;
        r.p = before + r.speed * DT;
        if (cap && r.p > cap.p) {
          // 넘지 못하는 자리에 막히면 실제로 간 만큼으로 속력을 맞춘다.
          r.p = Math.max(before, cap.p);
          r.speed = (r.p - before) / DT;
        }
        cornerDevices(events, r, s, k);
        if (s.grass) continue; // 방금 잔디로 들어섰다
        if (r.p >= length) {
          const frac = r.p > before ? (length - before) / (r.p - before) : 1;
          crossed.push({ r, time: t0 + DT * clamp(frac, 0, 1) });
        }
      }

      if (home) leadNow = leadGroupIds(); // 껍질 밟음은 모두 움직인 뒤의 순위로 본다
      checkPeels(events);

      // 도착: 같은 단계면 더 멀리 간 사람이 앞(잠긴 1·2등끼리는 정한 도착 시각 순서), 도착 시간은 순위 순서로 늘어나게 맞춘다.
      if (crossed.length) {
        crossed.sort((a, b) => (a.duel && b.duel ? a.time - b.time : b.r.p - a.r.p || a.time - b.time));
        let lastTime = 0;
        for (const rr of runners) if (rr.finished && rr.finishTime > lastTime) lastTime = rr.finishTime;
        for (const c of crossed) {
          lastTime = Math.max(lastTime, c.time);
          finishRunner(events, c.r, lastTime, false);
          // 2등이 들어오는 순간 VAR 판독 사건(actor = 1등, target = 2등, gap = 도착 시간 차).
          if (duel && !duel.varDone && c.r.id === duel.b && runners[duel.a].finished) {
            duel.varDone = true;
            const a = runners[duel.a];
            emit(events, { type: 'var', t: race.time, p: length, actor: a.id, target: c.r.id, gap: c.r.finishTime - a.finishTime });
          }
        }
      }

      // 선두 교체(도착한 사람이 생기면 선두는 그대로).
      sortOrder();
      if (finishedCount === 0 && n > 1) {
        const top = order[0];
        if (leader < 0) leader = top;
        else if (top !== leader && runners[top].p - runners[leader].p >= OVERTAKE_MARGIN) {
          const prev = leader;
          leader = top;
          if (t >= OVERTAKE_AFTER) {
            overtakes += 1;
            emit(events, { type: 'overtake', t, p: runners[top].p, actor: top, target: prev });
          }
        }
      }

      // 안전장치: 시간이 넘으면 남은 사람을 진행 거리 순서로 도착 처리.
      if (!race.done && race.time >= TIME_LIMIT && finishedCount < n) {
        for (const id of order.slice()) {
          const r = runners[id];
          if (!r.finished) finishRunner(events, r, race.time, true);
        }
      }
      if (finishedCount >= n) race.done = true;
      else director(events);
    }

    // ── 코너 장치 ──

    function inZone(zone, r) {
      return zone && r.p >= zone.from && r.p < zone.to && r.lat >= zone.latMin && r.lat <= zone.latMax;
    }

    function fallDown(r, range) {
      r.state = 'fall';
      r.stateUntil = race.time + rng.range(range[0], range[1]);
      r.speed = 0;
      r.counts.falls += 1;
      inner[r.id].partner = -1;
    }

    // 방금 움직인 사람(place = 이번 단계 시작 때 순서, 0부터)이 장치 자리를 지나는지 본다.
    function cornerDevices(events, r, s, place) {
      const t = race.time;
      const id = r.id;
      // 코너1 물웅덩이: 자리 안에 처음 들어오면 한 번. 40% 미끄러짐.
      if (!s.puddleDone && inZone(puddleZone, r)) {
        s.puddleDone = true;
        if (r.state === 'run' || r.state === 'boost') {
          const fell = rng() < PUDDLE_FALL * scale;
          if (fell) {
            fallDown(r, PUDDLE_TIME);
            const ev = emit(events, { type: 'puddle', t, p: r.p, actor: id, fell: true, until: r.stateUntil });
            if (!ev.quiet) openSpotlight({ type: 'puddle', actor: id }, DEVICE_SPOT);
          } else {
            emit(events, { type: 'puddle', t, p: r.p, actor: id, fell: false });
          }
        }
        return;
      }
      // 홈 직선 응원 천막: 앞을 지날 때 하위 절반이면 35% 확률로 짧은 응원 부스터.
      if (!s.cheerDone && cheerZone && r.p >= cheerZone.from && r.p < cheerZone.to) {
        s.cheerDone = true;
        if (r.state === 'run' && place >= n / 2 && rng() < CHEER_CHANCE * scale) {
          r.state = 'boost';
          r.stateUntil = t + CHEER_TIME;
          emit(events, { type: 'cheer', t, p: r.p, actor: id, place: place + 1, of: n, until: r.stateUntil });
        }
        return;
      }
      // 코너2 잔디 지름길: 경로의 들어가는 점(in)을 지나는 사람 중 정한 사람이 계획의 다음 결과대로 잔디로 들어선다.
      if (path && !s.inSeen && r.p >= path.in.p) {
        s.inSeen = true;
        if (shortcutReady(r, s)) enterGrass(events, r, s);
      }
    }

    // 이 사람이 들어가는 점을 지나는 지금 지름길로 들어서는지.
    // 보통은 달리는(run) 안쪽 레인 사람만, 선두가 정한 자리(shortcutLead)를 지난 뒤, 앞 지름길이 끝난 뒤에.
    // 아직 들어가는 점을 지나지 않은 사람이 남은 계획 수의 2배 이하로 줄면(서두름) 레인·자리를 따지지 않고
    // 부스터·잡아당기기 중인 사람도 고른다. 서두를 때는 앞 지름길이 아직 진행 중이어도 앞 사람이 들어선 지
    // SHORTCUT_HURRY_GAP초가 지났으면 겹쳐 들어서고, 이 사람을 넘기면 남은 사람으로 정한 인원을 채울 수 없으면
    // 바로 들어선다 — 정한 인원을 반드시 채우기 위해서다("코너2 끝 전에 몰아서라도 채운다").
    function shortcutReady(r, s) {
      const left = plan.length - shortcutResults.length;
      if (left <= 0 || s.shortcutDone) return false;
      const t = race.time;
      if (r.state !== 'run' && r.state !== 'boost' && r.state !== 'pulled' && r.state !== 'pulling') return false;
      const z = shortcutZone;
      if (
        t >= shortcutReadyAt && r.state === 'run' && r.lat >= z.latMin && r.lat <= z.latMax && leaderP() >= shortcutLead
      ) return true;
      let after = 0; // 이 사람 말고 아직 들어가는 점을 지나지 않은 사람
      for (let i = 0; i < n; i++) {
        if (i !== r.id && !runners[i].finished && !inner[i].inSeen) after += 1;
      }
      if (after + 1 > left * SHORTCUT_HURRY[0] + (left - 1) * SHORTCUT_HURRY[1]) return false;
      return t >= shortcutReadyAt || after < left;
    }

    // 잡아당기기 중이면 두 사람 모두 풀어 준다.
    function releasePull(r) {
      if (r.state !== 'pulled' && r.state !== 'pulling') return;
      const other = inner[r.id].partner;
      if (other >= 0 && !runners[other].finished) {
        const o = runners[other];
        if (o.state === 'pulled' || o.state === 'pulling') {
          o.state = 'run';
          o.stateUntil = 0;
        }
        inner[other].partner = -1;
      }
      inner[r.id].partner = -1;
      r.state = 'run';
      r.stateUntil = 0;
    }

    // 잔디로 들어섬: 계획의 다음 결과와 경로 일정(성공 = 가로질러 out에서 나옴, 걸림 = 가운데에서 걸려 in으로 돌아감)을 정한다.
    // 이득·손해는 그 사람의 부스터 없는 지금 목표 속력(트랙으로 돌았다면의 속력)을 기준으로 맞춘다.
    function enterGrass(events, r, s) {
      const t = race.time;
      const id = r.id;
      const result = plan[shortcutResults.length];
      shortcutResults.push(result);
      s.shortcutDone = true;
      releasePull(r);
      if (r.state === 'boost') {
        r.state = 'run';
        r.stateUntil = 0;
      }
      const from = r.p;
      const arc = path.out.p - from; // 트랙으로 돌면 가야 할 진행 거리
      const chord = path.length; // 잔디 직선 길이
      const ref = clamp(s.cruise, SHORTCUT_REF[0], SHORTCUT_REF[1]);
      const x = rng();
      const g = { result, from, to: path.out.p, start: t, ref, chord };
      if (result === 'success') {
        const want = SHORTCUT_GAIN[0] + (SHORTCUT_GAIN[1] - SHORTCUT_GAIN[0]) * x;
        g.cross = clamp((arc - want) / ref, SHORTCUT_CROSS[0], SHORTCUT_CROSS[1]);
        g.gain = arc - ref * g.cross;
        g.end = t + g.cross;
      } else {
        g.fwd = (SHORTCUT_CATCH * chord) / (SHORTCUT_SNEAK * ref);
        const loss = SHORTCUT_LOSS[0] + (SHORTCUT_LOSS[1] - SHORTCUT_LOSS[0]) * x;
        g.back = clamp(loss - g.fwd - SHORTCUT_WHISTLE, g.fwd * SHORTCUT_BACK[0], g.fwd * SHORTCUT_BACK[1]);
        g.caughtAt = t + g.fwd;
        g.backAt = g.caughtAt + SHORTCUT_WHISTLE;
        g.end = g.backAt + g.back;
      }
      s.grass = g;
      const fromLat = r.lat; // 들어서기 직전 옆 자리(그리기가 이 레인에서 잔디까지 이어 달리게 한다)
      r.lat = 0;
      r.state = 'run';
      // 잔디 위 r.speed는 진행 거리 p가 늘어나는 빠르기다(걸려 멈추거나 돌아갈 때는 0).
      r.speed = result === 'success' ? arc / g.cross : (SHORTCUT_CATCH * arc) / g.fwd;
      r.shortcut = { phase: 'cross', result, u: 0, start: t, until: g.end, fromP: from, fromLat };
      shortcutReadyAt = Math.max(shortcutReadyAt, g.end);
      shortcutLastEnter = t;
      // ref: 이득·손해를 잰 기준 트랙 속력(m/s). until: 나옴/다시 오름 예정 시각.
      const ev = emit(events, { type: 'shortcut', phase: 'enter', t, p: from, actor: id, until: g.end, ref });
      // 결승 앞 선두 포커스: 선두 그룹 밖이면 클로즈업 없이 중계 자막에만.
      if (ev.quiet) return;
      // 지름길 클로즈업: 들어섬부터 나옴/다시 오름까지, 느리게 하지 않는다. 그리기가 결과와 들어선 자리를 알도록 함께 싣는다.
      // 정한 인원을 채우려고 앞 지름길과 겹치면 앞 클로즈업을 이 사람이 끝날 때까지 늘리고 함께 담을 사람(others)에 더한다.
      const cur = activeSpot();
      if (cur && cur.type === 'shortcut') {
        cur.until = Math.max(cur.until, g.end);
        cur.others = (cur.others || []).concat([{ actor: id, result, from }]);
      } else {
        // 반칙·물웅덩이·드리프트 꽈당 강조는 끊고 건다(바나나 클로즈업은 끊지 않는다).
        const force = !cur || cur.type !== 'bananaSlip';
        const shot = openSpotlight({ type: 'shortcut', actor: id }, g.end - t, { force });
        if (shot) {
          shot.result = result;
          shot.from = from;
        }
      }
    }

    // 잔디 위 한 단계: 시간 일정대로 경로 진행 비율 u와 진행 거리 p를 정한다(p = 들어선 자리 + u × 트랙으로 돌 거리).
    function grassStep(events, r, s) {
      const t = race.time;
      const g = s.grass;
      const sc = r.shortcut;
      if (r.banana && !s.peelDropped) r.banana.left = Math.max(0, 1 - t / r.banana.eatUntil);
      const span = g.to - g.from;
      if (g.result === 'success') {
        if (t >= g.end - 1e-9) {
          leaveGrass(r, s, g.to, g.ref);
          emit(events, { type: 'shortcut', phase: 'exit', result: 'success', t, p: r.p, actor: r.id, from: g.from, gain: g.gain });
          return;
        }
        sc.u = clamp((t - g.start) / g.cross, 0, 1);
        r.p = g.from + sc.u * span;
        return;
      }
      if (sc.phase === 'cross') {
        if (t >= g.caughtAt - 1e-9) {
          sc.phase = 'caught';
          sc.u = SHORTCUT_CATCH;
          r.p = g.from + sc.u * span;
          r.state = 'stunned';
          r.stateUntil = g.backAt;
          r.speed = 0;
          emit(events, { type: 'shortcut', phase: 'caught', result: 'caught', t, p: r.p, actor: r.id, u: sc.u, until: g.end });
          return;
        }
        sc.u = SHORTCUT_CATCH * clamp((t - g.start) / g.fwd, 0, 1);
        r.p = g.from + sc.u * span;
        return;
      }
      if (sc.phase === 'caught') {
        if (t < g.backAt - 1e-9) return;
        sc.phase = 'back';
        r.state = 'run';
        r.stateUntil = 0;
        r.speed = 0; // 진행 방향 속력은 0(거꾸로 달리는 모습은 r.shortcut의 phase 'back'·u로 그린다)
        emit(events, { type: 'shortcut', phase: 'back', t, p: r.p, actor: r.id });
      }
      if (t >= g.end - 1e-9) {
        leaveGrass(r, s, g.from, g.ref);
        emit(events, { type: 'shortcut', phase: 'rejoin', t, p: r.p, actor: r.id, loss: t - g.start });
        return;
      }
      sc.u = SHORTCUT_CATCH * clamp(1 - (t - g.backAt) / g.back, 0, 1);
      r.p = g.from + sc.u * span;
    }

    // 잔디에서 트랙(안쪽 레인, 진행 거리 p)으로 돌아온다.
    function leaveGrass(r, s, p, speed) {
      s.grass = null;
      r.shortcut = null;
      r.p = p;
      r.lat = 0;
      r.state = 'run';
      r.stateUntil = 0;
      r.speed = speed;
      s.upAt = race.time;
    }

    // 바나나 껍질: 넘어지지 않은 사람의 몸 중심이 껍질 범위에 들어오면 반드시 넘어지고 껍질은 사라진다.
    function checkPeels(events) {
      const peels = race.peels;
      if (!peels.length) return;
      for (const peel of peels) {
        if (peel.gone) continue;
        for (const r of runners) {
          // 잔디 위 사람과 1·2등 근소 차로 잠긴 사람은 껍질을 밟지 않는다
          if (r.finished || r.state === 'fall' || r.shortcut || inner[r.id].duel) continue;
          if (Math.abs(r.p - peel.p) > PEEL_ALONG || Math.abs(r.lat - peel.lat) * W > PEEL_SIDE) continue;
          peel.gone = true;
          const owner = runners[peel.owner];
          if (r.state === 'pulled' || r.state === 'pulling') {
            const other = inner[r.id].partner;
            if (other >= 0 && !runners[other].finished) {
              const o = runners[other];
              if (o.state === 'pulled' || o.state === 'pulling') {
                o.state = 'run';
                o.stateUntil = 0;
              }
              inner[other].partner = -1;
            }
          }
          fallDown(r, BANANA_SLIP_TIME);
          owner.counts.fouls += 1;
          // 큰 사건 수가 인원에 따라 늘지 않게: 바나나 껍질 넘어짐 뒤에는 감독도 반칙 하나만큼 더 기다린다.
          nextFoulAt = Math.max(nextFoulAt, race.time + BANANA_SPOT + FOUL_AFTER_SPOT + (FOUL_WAIT[0] + FOUL_WAIT[1]) / 2 / scale);
          const ev = emit(events, {
            type: 'bananaSlip', t: race.time, p: r.p, actor: owner.id, target: r.id, peel: peel.id, until: r.stateUntil,
          });
          if (!ev.quiet) openSpotlight({ type: 'bananaSlip', actor: owner.id, target: r.id }, BANANA_SPOT);
          break;
        }
      }
    }

    // ── 스포트라이트(느린 장면 없음, 경기는 늘 1배) ──

    function activeSpot() {
      return spot && race.time < spot.until ? spot : null;
    }

    // 다른 스포트라이트가 없을 때만 건다(force면 지금 것을 끊고 건다). 건 스포트라이트를 돌려준다.
    function openSpotlight(info, dur, opts) {
      const o = opts || {};
      const cur = activeSpot();
      if (cur) {
        if (!o.force) return null;
        cur.until = race.time;
        if (cur.foul) lastFoulEnd = race.time;
      }
      spot = {
        type: info.type,
        actor: info.actor,
        target: info.target == null ? null : info.target,
        start: race.time,
        until: race.time + dur,
        foul: !!o.foul,
      };
      return spot;
    }

    // ── 1·2등 근소 차 ──

    // 선두가 결승 CLOSE_AT m 전에 오면 그때의 1·2위(잔디 위 사람 제외)를 잠근다. 두 사람은 이 단계 시작(t0)부터
    // 일정한 속력으로 달려 1위는 at, 2위는 at + gap에 정확히 들어온다. 걸리는 시간은 두 사람이 평소 속력으로
    // 남은 거리를 나눠 달리는 만큼이라 1위는 조금 늦추고 2위는 조금 당긴다(1위는 끝까지 앞, 따라잡기만 한다).
    function lockDuel(t0) {
      const pair = [];
      for (let k = 0; k < order.length && pair.length < 2; k++) {
        const r = runners[order[k]];
        if (!r.finished && !inner[r.id].grass) pair.push(r);
      }
      if (pair.length < 2) return;
      const a = pair[0];
      const b = pair[1];
      for (const r of pair) {
        releasePull(r);
        r.state = 'run';
        r.stateUntil = 0;
      }
      const ref = clamp((inner[a.id].cruise + inner[b.id].cruise) / 2, SHORTCUT_REF[0], SHORTCUT_REF[1]);
      const dA = Math.max(0, length - a.p);
      const dB = Math.max(0, length - b.p);
      const gap = rng.range(CLOSE_GAP[0], CLOSE_GAP[1]);
      const T = Math.max(1, (dA + dB) / (2 * ref) - gap / 2);
      const vA = dA / T;
      const vB = dB / (T + gap);
      inner[a.id].duel = { p0: a.p, v: vA, at: t0 + T };
      inner[b.id].duel = { p0: b.p, v: vB, at: t0 + T + gap };
      a.speed = vA;
      b.speed = vB;
      duel = {
        a: a.id, b: b.id, t0, gap, vb: vB, bAt: t0 + T + gap,
        room: Math.max(THIRD_ROOM[0], vB * THIRD_ROOM[1]), varDone: false,
      };
    }

    // 이 단계(t0 → t)에 나머지 사람이 넘지 못하는 진행 거리 {p, v, soft} 또는 null.
    function duelCap(t0, t) {
      if (!duel) return null;
      const b = runners[duel.b];
      if (!b.finished) {
        const d = inner[b.id].duel;
        return { p: d.p0 + d.v * (t - duel.t0) - duel.room, v: d.v, soft: true };
      }
      // 2등이 들어온 뒤 THIRD_GAP초가 지나기 전에는 결승선을 넘지 않는다(이번 단계 시작이 그 뒤여야 넘음).
      if (t0 < b.finishTime + THIRD_GAP) return { p: length - 1e-6, v: 0, soft: false };
      return null;
    }

    // 잠긴 사람 한 단계: 일정대로 진행 거리를 정하고, 2위는 1위와 옆으로 너무 가까우면 옆으로 비켜 나란히 달린다.
    function duelStep(r, s, crossed) {
      const t = race.time;
      const d = s.duel;
      if (r.banana && !s.peelDropped) r.banana.left = Math.max(0, 1 - t / r.banana.eatUntil);
      r.p = d.p0 + d.v * (t - duel.t0);
      r.speed = d.v;
      if (r.id === duel.b) {
        const a = runners[duel.a];
        const want = CLOSE_SIDE / W;
        if (Math.abs(r.lat - a.lat) < want) {
          const out = a.lat + want <= 1;
          const goal = out && (r.lat >= a.lat || a.lat - want < 0) ? a.lat + want : a.lat - want;
          const step = (SIDE_STEP * DT) / W;
          r.lat = clamp(goal > r.lat ? Math.min(goal, r.lat + step) : Math.max(goal, r.lat - step), 0, 1);
        }
      }
      if (r.p >= length) crossed.push({ r, time: d.at, duel: true });
    }

    // ── 감독(반칙 일정) ──

    function canFoul(r) {
      return (
        !r.finished &&
        !r.shortcut && // 잔디 지름길 중인 사람은 반칙에 엮이지 않는다
        !inner[r.id].duel && // 1·2등 근소 차로 잠긴 사람도
        (r.state === 'run' || r.state === 'boost') &&
        race.time >= inner[r.id].startAt &&
        inner[r.id].upAt !== race.time && // 이번 단계에 막 일어난 사람은 아직 고르지 않는다

        r.p < length - FOUL_FINISH_BAN
      );
    }

    // 지금 맞닿은 반칙 후보 쌍 [{a, b, pull}](a가 반칙하는 사람). 진행 거리 순서로 모은다.
    function foulCandidates() {
      const list = [];
      for (let k = 0; k < order.length; k++) {
        const a = runners[order[k]];
        if (!canFoul(a)) continue;
        for (let m = k - 1; m >= 0; m--) {
          const b = runners[order[m]];
          const ahead = b.p - a.p; // b가 a보다 앞선 거리(0 이상)
          if (ahead > PULL_BEHIND[1]) break;
          if (!canFoul(b) || Math.abs(b.lat - a.lat) * W > CONTACT_SIDE) continue;
          // 부스터로 날아가는 사람은 잡아당기지 않는다(발 걸기만).
          list.push({ a: a.id, b: b.id, pull: ahead >= PULL_BEHIND[0] && a.state === 'run' });
        }
        for (let m = k + 1; m < order.length; m++) {
          const b = runners[order[m]];
          if (a.p - b.p > TRIP_ALONG) break;
          if (!canFoul(b) || Math.abs(b.lat - a.lat) * W > CONTACT_SIDE) continue;
          list.push({ a: a.id, b: b.id, pull: false });
        }
      }
      return list;
    }

    // 선두 그룹: 아직 달리는 사람 중 지금 순위 1~5위의 id(해설의 선두 그룹과 같은 기준, liveOrder 순서).
    function leadGroupIds() {
      const ids = new Set();
      for (const r of liveOrder()) {
        if (r.finished) continue;
        if (ids.size >= LEAD_GROUP) break;
        ids.add(r.id);
      }
      return ids;
    }

    // 한 번에 하나: 스포트라이트가 없고, 앞 반칙 스포트라이트가 끝난 지 0.6초·시작한 지 3초가 지나고,
    // 감독이 정한 시각이 되면 맞닿은 쌍 하나를 골라 반칙한다. 후보가 없으면 기다린다.
    function director(events) {
      const t = race.time;
      if (t < nextFoulAt || activeSpot()) return;
      if (t - lastFoulStart < FOUL_START_GAP || t - lastFoulEnd < FOUL_AFTER_SPOT) return;
      const all = foulCandidates();
      if (!all.length) return;
      // 선두 그룹(아직 달리는 사람 중 1~5위) 쌍을 먼저 고른다. 둘 다 6위 이하인 뒤쪽 쌍은
      // 선두 그룹 쌍이 없고 뒤쪽 반칙을 아직 BACK_FOUL_MAX번 쓰지 않았을 때만 고른다.
      const lead = leadGroupIds();
      if (home) leadNow = lead; // 이 반칙의 quiet도 같은 선두 그룹으로 본다
      const front =all.filter((c) => lead.has(c.a) || lead.has(c.b));
      const back = !front.length;
      // 선두가 홈 직선에 들어선 뒤에는 뒤쪽 반칙을 고르지 않는다(결승 앞 선두 포커스).
      if (back && (backFouls >= BACK_FOUL_MAX || home)) return;
      const cands = back ? all : front;
      // 코너 인코스 몸싸움: 코너 안쪽 쌍을 더 잘 고르고, 코너에서는 발 걸기·밀치기가 많다.
      const weights = cands.map((c) => {
        const ra = runners[c.a];
        const rb = runners[c.b];
        c.inside = course.segmentAt(rb.p).kind === 'corner' && (ra.lat + rb.lat) / 2 < 0.5;
        return c.inside ? CORNER_FIGHT : 1;
      });
      let u = rng() * weights.reduce((sum, w) => sum + w, 0);
      let pick = 0;
      while (pick < cands.length - 1 && u >= weights[pick]) u -= weights[pick++];
      const c = cands[pick];
      const corner = course.segmentAt(runners[c.b].p).kind === 'corner';
      const type = c.pull && rng() < (corner ? CORNER_PULL_SHARE : PULL_SHARE) ? 'pull' : 'trip';
      const a = runners[c.a];
      const b = runners[c.b];
      const ev = { type, t, p: b.p, actor: a.id, target: b.id, gap: b.p - a.p, side: Math.abs(b.lat - a.lat) * W, back };
      if (c.inside) ev.inside = true;
      if (back) backFouls += 1;
      if (type === 'pull') {
        a.state = 'pulling';
        b.state = 'pulled';
        a.stateUntil = b.stateUntil = t + PULL_TIME;
        inner[a.id].partner = b.id;
        inner[b.id].partner = a.id;
      } else {
        b.state = 'fall';
        b.stateUntil = t + rng.range(TRIP_TIME[0], TRIP_TIME[1]);
        b.speed = 0;
        b.counts.falls += 1;
      }
      ev.until = b.stateUntil;
      a.counts.fouls += 1;
      emit(events, ev);
      openSpotlight({ type, actor: a.id, target: b.id }, FOUL_SPOT, { foul: true });
      lastFoulStart = t;
      lastFoulEnd = t + FOUL_SPOT;
      // 기다리는 시간은 인원 계수로 나눈다(사람이 많을수록 반칙 간격이 길다).
      nextFoulAt = lastFoulEnd + FOUL_AFTER_SPOT + rng.range(FOUL_WAIT[0], FOUL_WAIT[1]) / scale;
    }

    function finishRunner(events, r, time, forced) {
      finishedCount += 1;
      inner[r.id].grass = null;
      inner[r.id].duel = null;
      r.shortcut = null;
      r.finished = true;
      r.state = 'finished';
      r.stateUntil = 0;
      r.finishTime = time;
      r.rank = finishedCount;
      r.forced = forced;
      if (r.p < length) r.p = length;
      const ev = { type: 'finish', t: race.time, p: length, actor: r.id, rank: r.rank, time };
      if (forced) ev.forced = true;
      emit(events, ev);
    }

    // dt를 1/60초 단위로 나눠 진행하고 그동안의 사건 배열을 돌려준다.
    function step(dt) {
      const events = [];
      if (race.done) return events;
      pending += isNumber(dt) && dt > 0 ? dt : 0;
      while (pending >= DT - 1e-9 && !race.done) {
        pending -= DT;
        remember();
        tick(events);
      }
      if (race.done) pending = 0;
      return events;
    }

    function ranking() {
      return runners
        .filter((r) => r.finished)
        .sort((a, b) => a.rank - b.rank)
        .map((r) => ({
          rank: r.rank, id: r.id, bib: r.bib, name: r.name, time: r.finishTime, finishTime: r.finishTime, forced: r.forced,
        }));
    }

    // 도착한 사람은 순위대로, 나머지는 진행 거리 순서(같으면 입력 순서).
    function liveOrder() {
      return runners.slice().sort((a, b) => {
        if (a.finished && b.finished) return a.rank - b.rank;
        if (a.finished) return -1;
        if (b.finished) return 1;
        return b.p - a.p || a.id - b.id;
      });
    }

    // 지금 강조 중인 사건 {type, actor, target, start, until, foul} 또는 null(지름길은 result·from도 있다).
    // 같은 스포트라이트는 같은 객체다(다른 스포트라이트가 끊으면 until이 줄어든다). 읽기만 한다.
    function spotlight() {
      return activeSpot();
    }

    // 횟수가 가장 많은 사람(같으면 먼저 도착한·앞선 사람). 모두 0이면 null.
    function king(key) {
      const live = liveOrder();
      let best = null;
      for (const r of live) {
        const c = r.counts[key];
        if (c > 0 && (!best || c > best.count)) best = { id: r.id, bib: r.bib, name: r.name, count: c };
      }
      return best;
    }

    function stats() {
      return {
        counts: Object.assign({}, typeCounts),
        overtakes,
        foulKing: king('fouls'),
        fallKing: king('falls'),
        boostKing: king('boosts'),
        shortcutPlan: plan.slice(), // 경기 시작 때 정한 지름길 결과 차례
        shortcutResults: shortcutResults.slice(), // 지금까지 실제로 난 지름길 결과
      };
    }

    return race;
  }

  // ── 중계 문구 ────────────────────────────────────────────────

  function who(runners, id) {
    const r = runners && id != null ? runners[id] : null;
    return r ? String(r.name) : '?';
  }

  function bibName(runners, id) {
    const r = runners && id != null ? runners[id] : null;
    return r ? r.bib + '번 ' + String(r.name) : '?';
  }

  function seconds(v) {
    return isNumber(v) ? v.toFixed(2) + '초' : '';
  }

  // 사건 하나 → 짧은 한국어 문장. 이름은 문자열로만 다룬다.
  function describe(event, runners) {
    const e = event || {};
    const a = who(runners, e.actor);
    const b = who(runners, e.target);
    switch (e.type) {
      case 'start':
        return '탕! 출발!';
      case 'lateStart':
        return bibName(runners, e.actor) + ', 졸다가 늦게 출발!';
      case 'boost':
        return bibName(runners, e.actor) + ', 부스터 점화!';
      case 'stumble':
        return a + ' 혼자 꽈당!';
      case 'fall':
        return a + ' 꽈당!';
      case 'wide':
        return '코너에서 바깥으로 밀려나는 ' + a;
      case 'overtake':
        return '역전! 선두 ' + a;
      case 'pull':
        return a + ' → ' + b + ' 잡아당기기!';
      case 'trip':
        return a + ' → ' + b + ' 발 걸기!';
      case 'slip':
        return a + ', 부스터 드리프트… 데굴데굴 꽈당!';
      case 'puddle':
        return e.fell === false ? a + ', 물웅덩이를 무사히 통과!' : a + ', 물웅덩이에 미끄러져 꽈당!';
      case 'cheer':
        return a + ', 응원 천막 함성에 힘이 난다!';
      case 'shortcut':
        if (e.result === 'caught') return '잔디 지름길… 심판에게 걸렸다! (' + a + ')';
        if (e.result === 'success') return a + ', 잔디 지름길로 쏙!';
        if (e.phase === 'enter') return a + ', 잔디로 살금살금…';
        if (e.phase === 'back') return a + ', 잔디를 되돌아간다';
        if (e.phase === 'rejoin') return a + ', 다시 트랙으로';
        return a + ', 잔디 지름길로 쏙!';
      case 'bananaDrop':
        return a + ', 바나나 다 먹고 껍질 휙!';
      case 'bananaSlip':
        return b + ', ' + a + '의 바나나 껍질 밟고 꽈당!';
      case 'var':
        return 'VAR 판독!';
      case 'finish':
        return a + ' ' + e.rank + '등 도착!' + (isNumber(e.time) ? ' (' + seconds(e.time) + ')' : '');
      default:
        return a;
    }
  }

  return {
    parseNames,
    createRng,
    createRace,
    shortcutPlan,
    eventScale,
    eventPeople,
    describe,
    DT,
    TIME_LIMIT,
    MAX_RUNNERS,
    MIN_RUNNERS,
    MAX_NAME_LENGTH,
    WARNING_SPACED,
    BACK_FOUL_MAX,
  };
});
