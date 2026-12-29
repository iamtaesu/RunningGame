// 달리기 추첨 해설자: 꼭 필요한 경기 사건만 해설자 말투의 한국어 문장으로 만든다(화면·소리 없음).
// 말하는 것: 소개 · 반칙(잡아당기기·발 걸기) · 바나나 껍질 넘어짐 · 지름길 걸림·성공 · 역전 · 마지막 직선과 "30미터!"
// · 1등 도착 · 2·3등 도착(한 문장) · 마무리. 사람 사건은 선두 그룹(달리는 사람 중 상위 5명)만 말한다
// (바나나 껍질 넘어짐·지름길은 누구든). 그 밖의 사건(부스터·넘어짐·늦은 출발 등)은 문장을 내지 않는다.
// 문장은 {text, kind, priority, excitement}. priority: 'big'(큰 사건) · 'event'(그 밖의 문장) · 'status'(상황).
// 사건마다 틀이 3가지 이상이고 시드 난수로 고른다(같은 시드·같은 호출이면 같은 문장). 시드 없는 난수는 쓰지 않는다.
// 이름은 문자열로만 다루고 어디로도 보내지 않는다. 조사는 sound.js의 hasFinal과 같은 규칙.
// createNarration은 해설자 문장을 음성(sound.js의 createSpeaker)으로 문장 사이를 쉬며 차례로 말한다.
// 브라우저(window.RaceCommentary)와 Node 테스트(require)가 같은 파일을 쓴다.
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = factory(() => require('./sound.js'));
  else root.RaceCommentary = factory(() => root.RaceSound || null);
})(typeof self !== 'undefined' ? self : this, function (loadSound) {
  'use strict';

  const RATE_MIN = 1.05;
  const RATE_SPAN = 0.35;
  const DEFAULT_LENGTH = 400;
  const HOME_STRETCH = 100; // 마지막 100m(홈 직선)
  const LAST_METERS = 30; // "30미터!" 카운트다운
  const LAST_METERS_UNTIL = 20; // 버려진 "30미터!"를 다시 낼 수 있는 마지막 자리(결승까지 남은 m)
  const LEAD_GROUP = 5; // 선두 그룹: 달리는 사람 중 상위 5명
  const OVERTAKE_GAP = 10; // 홈 직선 전 역전은 마지막 역전 문장에서 이만큼(초) 지나야 말한다
  const PERSON_GAP = 6; // 사람 사건 문장(반칙·바나나·홈 직선 전 역전) 사이 최소 경기 시간(초)
  const STATUS_MEMORY = 3; // 바로 앞 3문장과 같은 틀을 쓰지 않는다
  const BIG_EXCITE = 0.75; // 반칙·바나나·지름길·역전의 최소 흥분도

  function clamp01(v) {
    return v < 0 ? 0 : v > 1 ? 1 : v;
  }

  function isNumber(v) {
    return typeof v === 'number' && Number.isFinite(v);
  }

  // 빠르기 = 1.05 + 0.35 × 흥분도(0~1로 자른 뒤).
  function speechRate(excitement) {
    const e = isNumber(excitement) ? clamp01(excitement) : 0;
    return RATE_MIN + RATE_SPAN * e;
  }

  // 이름 끝 받침(sound.js와 같은 규칙). sound.js를 못 불러오면 같은 규칙의 사본을 쓴다.
  function fallbackHasFinal(name) {
    const chars = Array.from(String(name == null ? '' : name).trim());
    const last = chars.length ? chars[chars.length - 1] : '';
    const code = last ? last.codePointAt(0) : 0;
    if (code >= 0xac00 && code <= 0xd7a3) return (code - 0xac00) % 28 !== 0;
    if (/[0-9]/.test(last)) return '013678'.includes(last);
    return false;
  }

  let soundModule;
  function hasFinal(name) {
    if (soundModule === undefined) {
      try {
        soundModule = loadSound() || null;
      } catch (error) {
        soundModule = null;
      }
    }
    const fn = soundModule && typeof soundModule.hasFinal === 'function' ? soundModule.hasFinal : fallbackHasFinal;
    return fn(name);
  }

  // 조사 붙이기: 이/가, 을/를, 은/는, 과/와.
  const I = (n) => n + (hasFinal(n) ? '이' : '가');
  const R = (n) => n + (hasFinal(n) ? '을' : '를');
  const N = (n) => n + (hasFinal(n) ? '은' : '는');
  const W = (n) => n + (hasFinal(n) ? '과' : '와');

  // mulberry32: 32비트 시드 난수(0 이상 1 미만).
  function createRng(seed) {
    let s = (isNumber(seed) ? Math.floor(seed) : 0) >>> 0;
    return function rng() {
      s = (s + 0x6d2b79f5) >>> 0;
      let t = s;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // ── 사건 틀 ─────────────────────────────────────────────────
  // c = {a, b, rank, left, place, of}. a는 주인공(actor), b는 상대(target·by).

  const EVENT_LINES = {
    shortcutCaught: [
      (c) => c.a + ', 지름길 쓰다 심판에게 딱 걸렸다! 삐익!',
      (c) => '삐익! 심판이 봤어요! ' + c.a + ', 꼼수 들켰습니다!',
      (c) => '걸렸다! ' + c.a + ', 잔디 지름길에서 심판에게 붙잡힙니다!',
      (c) => '호루라기! ' + I(c.a) + ' 지름길 쓰다 걸렸어요!',
    ],
    shortcutSuccess: [
      (c) => c.a + ', 몰래 지름길 성공! 심판은 못 봤어요!',
      (c) => '이럴 수가! ' + I(c.a) + ' 잔디 지름길로 쏙 빠져나갑니다!',
      (c) => '심판이 딴 데 보는 사이! ' + c.a + ', 지름길 성공!',
      (c) => c.a + ', 지름길로 몇 걸음 벌었습니다! 성공!',
    ],
    bananaSlip: [
      (c) => c.b + ', ' + c.a + '의 바나나 껍질에 꽈당!',
      (c) => '미끄덩! ' + I(c.b) + ' ' + c.a + '의 바나나 껍질을 밟았어요!',
      (c) => '아이고! ' + c.a + '의 바나나 껍질에 ' + c.b + ' 벌러덩!',
      (c) => c.a + '의 바나나 껍질! ' + c.b + ', 그대로 꽈당입니다!',
    ],
    bananaSelf: [
      (c) => c.a + ', 자기 바나나 껍질에 꽈당!',
      (c) => '이런! ' + I(c.a) + ' 자기가 버린 껍질을 밟았어요!',
      (c) => c.a + ', 제 바나나 껍질에 미끄덩! 벌러덩!',
    ],
    pull: [
      (c) => I(c.a) + ' ' + R(c.b) + ' 잡아당긴다! 반칙입니다!',
      (c) => '어어! ' + c.a + ', ' + c.b + '의 옷을 잡아당겨요!',
      (c) => '반칙! ' + I(c.a) + ' ' + c.b + '의 옷자락을 붙잡습니다!',
      (c) => c.a + ', ' + R(c.b) + ' 끌어당깁니다! 이건 반칙!',
    ],
    trip: [
      (c) => I(c.a) + ' ' + c.b + ' 발을 걸었다! 꽈당!',
      (c) => '반칙! ' + c.a + ', ' + c.b + '의 발을 겁니다!',
      (c) => '아, 발 걸기! ' + I(c.b) + ' ' + c.a + '에게 걸려 넘어집니다!',
      (c) => c.a + '의 발 걸기! ' + c.b + ' 쓰러집니다!',
    ],
    overtake: [
      (c) => '역전! 역전입니다! 선두는 ' + c.a + '!',
      (c) => '선두가 바뀝니다! ' + I(c.a) + ' 앞으로 나섭니다!',
      (c) => '역전! ' + c.a + ', 드디어 맨 앞!',
      (c) => c.a + ', 선두 탈환! 역전입니다!',
    ],
    // 1등 도착: 1·2등이 근소한 차로 들어와 VAR로 가리므로 이름을 말하지 않는다.
    finish1: [
      () => '거의 동시에 들어옵니다!',
      () => '아! 거의 동시에 들어옵니다!',
      () => '들어옵니다! 거의 동시에 들어옵니다!',
    ],
    // 2등이 들어와 VAR 연출이 시작될 때.
    varStart: [
      () => 'VAR 판독에 들어갑니다!',
      () => '누가 먼저일까요? VAR 판독에 들어갑니다!',
      () => '너무 가깝습니다! VAR 판독에 들어갑니다!',
    ],
    // 발표 때(1등 이름이 반드시 들어간다).
    varVerdict: [
      (c) => 'VAR 판독 결과, 1등은 ' + c.a + '!',
      (c) => 'VAR 판독 결과! 1등은 ' + c.a + '입니다!!',
      (c) => 'VAR 판독 결과, 1등은 ' + c.a + '! ' + c.g + '초 차이로 우승!',
    ],
    // 3등이 들어오면 2·3등을 한 문장으로(c.b가 없으면 2등만: 2명 경기).
    podium: [
      (c) => '2등 ' + c.a + (c.b != null ? ', 3등 ' + c.b + '!' : '!'),
      (c) => '이어서 2등은 ' + c.a + (c.b != null ? ', 3등은 ' + c.b + '입니다!' : '입니다!'),
      (c) => '2등 ' + c.a + (c.b != null ? ', 3등 ' + c.b : '') + '! 시상대가 정해졌습니다!',
    ],
    // 선두가 홈 직선(결승 100m 전)에 들어설 때 한 번.
    homeStretch: [
      (c) => '마지막 직선! 선두는 ' + c.a + '!',
      (c) => '자, 마지막 직선입니다! 선두는 ' + c.a + '!',
      (c) => '마지막 직선! 맨 앞은 ' + c.a + '!',
    ],
    // 결승 30m 전에 한 번.
    lastMeters: [
      () => '30미터!',
      () => '30미터! 이제 곧 결승!',
      () => '결승까지 30미터!',
    ],
  };

  // 큰 사건. 바나나 자기 껍질도 바나나 넘어짐이다.
  const BIG = {
    pull: BIG_EXCITE,
    trip: BIG_EXCITE,
    bananaSlip: BIG_EXCITE,
    bananaSelf: BIG_EXCITE,
    shortcutCaught: BIG_EXCITE,
    shortcutSuccess: BIG_EXCITE,
    overtake: BIG_EXCITE,
    finish1: 1,
    varStart: 1,
    varVerdict: 1,
  };
  // 큰 사건이 아닌 문장(마지막 직선·30미터·2·3등)의 흥분도: 기본값에 더하는 양(SMALL_FLOOR보다 작지 않게).
  const SMALL_BONUS = { homeStretch: 0.1, lastMeters: 0.2, podium: 0.3 };
  const SMALL_FLOOR = { homeStretch: 0.75, lastMeters: 0.9, podium: 0.85 };
  // 문장 kind(마지막 직선·30미터·2·3등은 사건 종류가 아니라 이 이름).
  const LINE_KIND = { homeStretch: 'homeStretch', lastMeters: 'countdown', podium: 'podium' };

  // ── 상황 틀 ─────────────────────────────────────────────────

  // 진행 비율로 구간 이름(400m 코스: 코너1 물웅덩이 · 백 직선 · 코너2 잔디 지름길 · 홈 직선).
  function segmentOf(p, length) {
    const f = p / length;
    if (f < 0.25) return 'corner1';
    if (f < 0.5) return 'back';
    if (f < 0.75) return 'corner2';
    return 'home';
  }

  // 결승까지 남은 거리를 10m 단위로 반올림(최소 10).
  function roundMeters(left) {
    return Math.max(10, Math.round(left / 10) * 10);
  }

  const STATUS_LINES = {
    leader: [
      (c) => '선두는 ' + c.a + '! 힘차게 달립니다!',
      (c) => '지금 맨 앞은 ' + c.a + '입니다!',
      (c) => c.a + ', 선두를 지키고 있어요!',
      (c) => '현재 1위 ' + c.a + '! 기세가 좋습니다!',
    ],
    gapClose: [
      (c) => '선두 ' + c.a + ', 그 뒤를 ' + I(c.b) + ' 바짝 쫓습니다!',
      (c) => W(c.a) + ' ' + c.b + ', 거의 붙어서 달립니다!',
      (c) => c.b + ', ' + c.a + ' 바로 뒤! 한 뼘 차이예요!',
    ],
    gapSteps: [
      (c) => '선두 ' + c.a + ', 2위 ' + c.b + '보다 몇 걸음 앞서 있습니다!',
      (c) => c.b + ', ' + c.a + '에게 몇 걸음 뒤져 있어요! 따라잡을까요?',
      (c) => N(c.a) + ' 몇 걸음 앞, ' + N(c.b) + ' 그 뒤를 노립니다!',
    ],
    gapFar: [
      (c) => N(c.a) + ' 2위 ' + c.b + '보다 크게 앞서 있습니다!',
      (c) => c.a + ', 저만치 달아났어요! ' + c.b + ' 분발해야죠!',
      (c) => '선두 ' + c.a + ', 여유 있게 앞서갑니다! 2위는 ' + c.b + '!',
    ],
    corner1: [
      (c) => '지금 선두는 코너1 물웅덩이 구간! 미끄러지면 안 돼요!',
      (c) => '코너1을 돌고 있습니다! 물웅덩이 조심!',
      (c) => c.a + ', 코너1 물웅덩이 옆을 지납니다!',
    ],
    back: [
      (c) => '백 직선입니다! 쭉쭉 뻗어 나가요!',
      (c) => '선두 ' + c.a + ', 백 직선을 달립니다!',
      (c) => '자, 백 직선! 아직 승부는 모릅니다!',
    ],
    corner2: [
      (c) => '코너2 잔디 지름길 구간! 심판이 지켜보고 있어요!',
      (c) => c.a + ', 코너2를 돕니다! 잔디 지름길 유혹이 있죠!',
      (c) => '코너2! 심판이 두리번두리번합니다!',
    ],
    home: [
      (c) => '홈 직선! 이제 마지막 승부입니다!',
      (c) => '마지막 홈 직선에 들어섰습니다! 응원 천막도 들썩!',
      (c) => c.a + ', 홈 직선을 달려옵니다!',
    ],
    countdown: [
      (c) => c.m + '미터! 결승까지 ' + c.m + '미터 남았습니다!',
      (c) => '결승까지 ' + c.m + '미터! ' + c.a + ', 힘을 냅니다!',
      (c) => c.m + '미터 남았다! 선두 ' + c.a + '!',
    ],
    pack: [
      (c) => '앞 무리 ' + c.k + '명이 뭉쳐 있습니다! 누가 튀어나올까요!',
      (c) => '선두 그룹 ' + c.k + '명! 어깨를 나란히 하고 달립니다!',
      (c) => '앞쪽에 ' + c.k + '명이 한 덩어리! 혼전입니다!',
    ],
    spread: [
      (c) => '대열이 길게 늘어졌습니다! 선두는 ' + c.a + '!',
      (c) => '선두 ' + c.a + '부터 맨 뒤까지, 간격이 벌어지고 있어요!',
      (c) => '무리가 흩어집니다! ' + c.a + ' 앞장서 달려요!',
    ],
    last: [
      (c) => '맨 뒤 ' + c.z + ', 힘내세요! 아직 끝나지 않았어요!',
      (c) => c.z + ', 지금은 맨 뒤지만 포기는 없습니다!',
      (c) => '맨 뒤에서 ' + I(c.z) + ' 열심히 쫓아갑니다!',
    ],
    third: [
      (c) => '3위 ' + c.c3 + ', 앞의 두 사람을 노립니다!',
      (c) => c.c3 + ', 3위로 따라붙어요!',
      (c) => '그 뒤 3위는 ' + c.c3 + '! 아직 모릅니다!',
    ],
    // 1등이 도착한 뒤(아직 달리는 사람만 남음): "선두·1위"라고 하지 않는다.
    chase: [
      (c) => '아직 달리는 사람 중 맨 앞은 ' + c.a + '!',
      (c) => c.a + ', 다음 순위를 향해 달립니다!',
      (c) => '이어서 ' + c.a + ' 들어올 차례입니다!',
    ],
    countdownRest: [
      (c) => c.a + ', 결승까지 ' + c.m + '미터!',
      (c) => c.m + '미터 남았습니다! ' + c.a + ' 힘내요!',
      (c) => '결승선까지 ' + c.m + '미터! ' + c.a + '!',
    ],
    rest: [
      (c) => '아직 ' + c.k + '명이 달리고 있습니다!',
      (c) => '남은 ' + c.k + '명, 끝까지 힘내세요!',
      (c) => c.k + '명이 아직 결승선을 향해 갑니다!',
    ],
    clock: [
      (c) => '경기 시작 ' + c.sec + '초! 선두는 ' + c.a + '!',
      (c) => c.sec + '초 지났습니다! ' + c.a + ' 앞장섭니다!',
      (c) => '벌써 ' + c.sec + '초! 승부는 지금부터!',
    ],
  };

  // createCommentator({seed, count}) → {intro, onEvents, status, closing, excitement}.
  function createCommentator(options) {
    const o = options || {};
    const rng = createRng(o.seed);
    const count = isNumber(o.count) && o.count > 0 ? Math.floor(o.count) : 0;
    const used = {}; // 틀 묶음별 최근 고른 번호(바로 앞 2개는 다시 쓰지 않는다)
    const statusHistory = []; // 최근 상황 틀 이름

    // 묶음에서 최근 쓰지 않은 틀 하나를 시드 난수로 고른다.
    function pick(key, list, ctx) {
      const recent = used[key] || (used[key] = []);
      const avoid = recent.slice(-Math.min(2, list.length - 1));
      const allowed = [];
      for (let i = 0; i < list.length; i++) if (!avoid.includes(i)) allowed.push(i);
      const idx = allowed[Math.floor(rng() * allowed.length)];
      recent.push(idx);
      if (recent.length > 4) recent.shift();
      return list[idx](ctx);
    }

    function lengthOf(snap) {
      return snap && isNumber(snap.length) && snap.length > 0 ? snap.length : DEFAULT_LENGTH;
    }

    function orderOf(snap) {
      return snap && Array.isArray(snap.order) ? snap.order.filter(Boolean) : [];
    }

    function leadP(snap) {
      let best = -Infinity;
      for (const r of orderOf(snap)) if (isNumber(r.p) && r.p > best) best = r.p;
      return best === -Infinity ? 0 : best;
    }

    // 기본 흥분도: 진행에 따라 0.2 → 0.6, 홈 직선 마지막 100m는 최소 0.7.
    function excitement(snap) {
      const length = lengthOf(snap);
      const p = leadP(snap);
      let e = 0.2 + 0.4 * clamp01(p / length);
      if (p >= length - HOME_STRETCH) e = Math.max(e, 0.7);
      return clamp01(e);
    }

    function nameOf(snap, id) {
      if (id == null) return null;
      for (const r of orderOf(snap)) if (r.id === id) return String(r.name);
      return null;
    }

    function total(snap) {
      return count || orderOf(snap).length;
    }

    function line(text, kind, priority, ex) {
      return { text, kind, priority, excitement: clamp01(ex) };
    }

    // 간격을 두고 내는 문장의 마지막 경기 시각("문"):
    // overtake — 홈 직선 전 역전은 10초에 한 번, banana — 선두 그룹 밖 바나나 클로즈업은 10초에 한 번,
    // person — 사람 사건 문장(반칙·바나나·홈 직선 전 역전) 사이 6초. 인원이 많아 사건이 몰려도 양이 같게.
    // 이어 말하기가 그 문장을 말하지 못하고 버리면 forget(line)으로 되돌린다("마지막으로 말한" 문장 기준).
    const gates = { overtake: -Infinity, banana: -Infinity, person: -Infinity };
    const GAPS = { overtake: OVERTAKE_GAP, banana: OVERTAKE_GAP, person: PERSON_GAP };

    // 문을 통과하면(사람 사건 문과 함께) 그 시각을 기록하고 되돌릴 정보를, 아니면 null.
    function pass(name, t) {
      const names = name === 'person' ? ['person'] : [name, 'person'];
      for (const n of names) if (t - gates[n] < GAPS[n]) return null;
      const gate = names.map((n) => ({ name: n, prev: gates[n], at: t }));
      for (const n of names) gates[n] = t;
      return gate;
    }

    // 말하지 못하고 버린 문장의 문 기록을 되돌린다(그 뒤 다른 문장이 문을 지났으면 그대로).
    // "마지막 직선!"·"30미터!"를 버렸으면 아직 맞는 동안 다시 낸다(countdownKeys의 창 안에서만).
    function forget(l) {
      for (const g of (l && l.gate) || []) if (gates[g.name] === g.at) gates[g.name] = g.prev;
      if (l && l.once === 'homeStretch') homeSaid = false;
      if (l && l.once === 'lastMeters') metersSaid = false;
    }

    // 한 경기에 한 번씩만 내는 문장의 기억.
    let homeSaid = false; // "마지막 직선!"
    let metersSaid = false; // "30미터!"
    let podiumSaid = false; // 2·3등 문장
    let secondName = null; // 2등으로 들어온 사람 이름
    let verdictSaid = false; // VAR 발표 문장을 냈는지
    let podiumLater = false; // 2명 경기: 2등 문장을 VAR 발표 뒤로 미룸

    function timeOf(snap) {
      return snap && isNumber(snap.time) ? snap.time : 0;
    }

    // 선두 그룹: 아직 달리는 사람 중 순위 1~5위의 id(5명 이하면 모두).
    function leadGroup(snap) {
      const ids = new Set();
      for (const r of orderOf(snap)) {
        if (r.finished) continue;
        if (ids.size >= LEAD_GROUP) break;
        ids.add(r.id);
      }
      return ids;
    }

    // 바나나 껍질 넘어짐에 드론 클로즈업이 걸렸는지. snap.spot(race.spotlight())이 없으면(모르면) 걸린 것으로 본다.
    // 다른 클로즈업 중이라 비추지 못한 넘어짐은 다른 사람 사건처럼 선두 그룹일 때만 말한다.
    function bananaCloseup(e, snap) {
      if (!snap || snap.spot === undefined) return true;
      const s = snap.spot;
      return !!s && s.type === 'bananaSlip' && s.target === e.target;
    }

    // 사건 하나 → 틀 묶음 이름과 바탕 정보(말하지 않는 사건이면 null). 목록에 든 사건만.
    function eventKey(e, snap) {
      const a = nameOf(snap, e.actor);
      const b = nameOf(snap, e.target);
      switch (e.type) {
        // 드론 클로즈업 사건(지름길 걸림·성공, 바나나 껍질 넘어짐)은 선두 그룹이 아니어도 말한다.
        // 지름길은 경기당 최대 3번이라 늘 말한다.
        case 'shortcut':
          if (a == null) return null;
          if (e.result === 'caught') return { key: 'shortcutCaught', c: { a } };
          if (e.result === 'success') return { key: 'shortcutSuccess', c: { a } };
          return null; // 들어섬(enter)·돌아감(back)·다시 오름(rejoin)은 결과가 없어 말하지 않는다
        // 바나나 껍질 넘어짐: 넘어진 사람이 선두 그룹이면, 아니면 드론 클로즈업이 걸린 것만 10초에 한 번.
        case 'bananaSlip': {
          if (b == null) return null;
          const outside = !leadGroup(snap).has(e.target);
          if (outside && !bananaCloseup(e, snap)) return null;
          const gate = pass(outside ? 'banana' : 'person', timeOf(snap));
          if (!gate) return null;
          if (a == null || e.actor === e.target) return { key: 'bananaSelf', c: { a: b }, gate };
          return { key: 'bananaSlip', c: { a, b }, gate };
        }
        // 반칙은 두 사람 중 한 명이라도 선두 그룹이면.
        case 'pull':
        case 'trip': {
          if (a == null || b == null) return null;
          const group = leadGroup(snap);
          if (!group.has(e.actor) && !group.has(e.target)) return null;
          const gate = pass('person', timeOf(snap));
          return gate ? { key: e.type, c: { a, b }, gate } : null;
        }
        // 역전(늘 선두 그룹): 홈 직선(결승 100m 전)부터는 모두, 그 전에는 마지막으로 말한 역전에서 10초가 지났을 때만.
        case 'overtake': {
          if (a == null) return null;
          if (leadP(snap) >= lengthOf(snap) - HOME_STRETCH) return { key: 'overtake', c: { a } };
          const gate = pass('overtake', timeOf(snap));
          return gate ? { key: 'overtake', c: { a }, gate } : null;
        }
        // 도착: 1등은 그대로, 2·3등은 3등이 들어올 때 한 문장(2명 경기는 2등 때), 4등 이후는 말하지 않는다.
        // VAR: 2등 도착 순간 "VAR 판독에 들어갑니다!", 발표 때(화면이 만든 varVerdict) 1등 이름.
        case 'var':
          return { key: 'varStart', c: {} };
        case 'varVerdict': {
          if (a == null) return null;
          verdictSaid = true;
          const g = isNumber(e.gap) ? e.gap.toFixed(2) : '0.0';
          return { key: 'varVerdict', c: { a, g } };
        }
        case 'finish': {
          if (a == null || !isNumber(e.rank)) return null;
          if (e.rank === 1) return { key: 'finish1', c: { a } };
          const n = total(snap);
          if (e.rank === 2) {
            secondName = a;
            // 2명 경기의 2등 문장은 VAR 발표 뒤에(onEvents가 발표 문장 다음에 낸다).
            if (n === 2 && !podiumSaid) {
              podiumSaid = true;
              if (!verdictSaid) {
                podiumLater = true;
                return null;
              }
              return { key: 'podium', c: { a } };
            }
            return null;
          }
          if (e.rank === 3 && !podiumSaid) {
            podiumSaid = true;
            let second = secondName;
            if (second == null) {
              const r2 = orderOf(snap).find((r) => r.finished && r.rank === 2);
              second = r2 ? String(r2.name) : null;
            }
            return second == null ? null : { key: 'podium', c: { a: second, b: a } };
          }
          return null;
        }
        default:
          return null; // 부스터·넘어짐·늦은 출발·코너 밀림·물웅덩이·응원·바나나 버림 등
      }
    }

    // 지금 상태(snap)로 내는 마지막 직선 카운트다운: 선두가 홈 직선에 들어설 때와 결승 30m 전에 한 번씩.
    // 이어 말하기가 (지름길 문장 등에 밀려) 버리면 forget으로 다시 낸다: "마지막 직선!"은 결승 30m 전까지,
    // "30미터!"는 결승 20m 전까지만(그 뒤에는 틀린 말이라 내지 않고 끝난 것으로 둔다).
    function countdownKeys(snap) {
      const out = [];
      if (homeSaid && metersSaid) return out;
      const order = orderOf(snap);
      if (order.some((r) => r.finished)) return out; // 1등이 들어온 뒤에는 하지 않는다
      const lead = order.find((r) => isNumber(r.p));
      if (!lead) return out;
      const length = lengthOf(snap);
      if (!homeSaid && lead.p >= length - HOME_STRETCH) {
        homeSaid = true;
        if (lead.p < length - LAST_METERS) out.push({ key: 'homeStretch', c: { a: String(lead.name) } });
      }
      if (!metersSaid && lead.p >= length - LAST_METERS) {
        metersSaid = true;
        if (lead.p < length - LAST_METERS_UNTIL) out.push({ key: 'lastMeters', c: {} });
      }
      return out;
    }

    // 사건 배열과 지금 상태 → 문장 배열(말하지 않는 사건은 건너뛴다). 사건이 없어도 매 프레임 불러도 된다.
    function onEvents(events, snap) {
      const out = [];
      const base = excitement(snap);
      const list = Array.isArray(events) ? events : [];
      for (const e of list) {
        if (!e || typeof e.type !== 'string') continue;
        const k = eventKey(e, snap);
        if (!k) continue;
        const text = pick(k.key, EVENT_LINES[k.key], k.c);
        const l =
          BIG[k.key] != null
            ? line(text, e.type, 'big', Math.max(base + 0.2, BIG[k.key]))
            : line(text, LINE_KIND[k.key] || e.type, 'event', Math.max(base + (SMALL_BONUS[k.key] || 0.1), SMALL_FLOOR[k.key] || 0));
        if (k.gate) l.gate = k.gate;
        out.push(l);
        if (k.key === 'varVerdict' && podiumLater && secondName != null) {
          podiumLater = false;
          const p = line(pick('podium', EVENT_LINES.podium, { a: secondName }), LINE_KIND.podium, 'event',
            Math.max(base + SMALL_BONUS.podium, SMALL_FLOOR.podium));
          out.push(p);
        }
      }
      if (snap) {
        for (const k of countdownKeys(snap)) {
          const text = pick(k.key, EVENT_LINES[k.key], k.c);
          const l = line(text, LINE_KIND[k.key], 'event', Math.max(base + SMALL_BONUS[k.key], SMALL_FLOOR[k.key]));
          l.once = k.key;
          out.push(l);
        }
      }
      return out;
    }

    // 지금 상황 문장 하나(또는 null). 바로 앞 3문장과 같은 틀은 쓰지 않는다.
    // createNarration은 부르지 않는다(남겨 둔 함수).
    function status(snap) {
      const length = lengthOf(snap);
      const running = orderOf(snap).filter((r) => !r.finished && isNumber(r.p));
      if (!running.length) return null;
      const lead = running[0];
      const a = String(lead.name);
      const seg = segmentOf(lead.p, length);
      const left = length - lead.p;
      const onHome = seg === 'home' && left > 0;
      const time = snap && isNumber(snap.time) ? snap.time : 0;

      // 1등이 이미 도착했으면 남은 사람 중 맨 앞을 "선두·1위"라고 하지 않는다.
      const someoneDone = orderOf(snap).some((r) => r.finished);

      // 지금 쓸 수 있는 틀: [틀 이름, 묶음 이름, 바탕 정보]
      const frames = [];
      // 출발선 뒤(p < 0, 홈 직선 대열)에서는 구간 이름을 말하지 않는다.
      const segFrame = lead.p >= 0 ? ['segment', seg, { a }] : null;
      if (someoneDone) {
        frames.push(['leader', 'chase', { a }]);
        if (segFrame) frames.push(segFrame);
        if (onHome) frames.push(['countdown', 'countdownRest', { a, m: roundMeters(left) }]);
        frames.push(['rest', 'rest', { k: running.length }]);
        if (running.length >= 2) frames.push(['last', 'last', { z: String(running[running.length - 1].name) }]);
      }
      if (!someoneDone) frames.push(['leader', 'leader', { a }]);
      if (!someoneDone && segFrame) frames.push(segFrame);
      if (!someoneDone && time >= 3) frames.push(['clock', 'clock', { a, sec: Math.floor(time) }]);
      if (!someoneDone && onHome) frames.push(['countdown', 'countdown', { a, m: roundMeters(left) }]);
      if (!someoneDone && running.length >= 2) {
        const second = running[1];
        const gap = lead.p - second.p;
        const g = gap < 1.5 ? 'gapClose' : gap < 6 ? 'gapSteps' : 'gapFar';
        frames.push(['gap', g, { a, b: String(second.name) }]);
      }
      if (!someoneDone && running.length >= 3) {
        frames.push(['third', 'third', { c3: String(running[2].name) }]);
        frames.push(['last', 'last', { z: String(running[running.length - 1].name) }]);
        const k = running.filter((r) => lead.p - r.p <= 5).length;
        frames.push(k >= 3 ? ['pack', 'pack', { k }] : ['spread', 'spread', { a }]);
      }

      const fresh = frames.filter((f) => !statusHistory.includes(f[0]));
      if (!fresh.length) return null;
      // 홈 직선에서는 남은 거리 카운트다운을 먼저 쓴다.
      const chosen = fresh.find((f) => f[0] === 'countdown') || fresh[Math.floor(rng() * fresh.length)];
      let text = pick(chosen[1], STATUS_LINES[chosen[1]], chosen[2]);
      if (onHome && chosen[0] !== 'countdown') text += ' 결승까지 ' + roundMeters(left) + '미터!';
      statusHistory.push(chosen[0]);
      while (statusHistory.length > STATUS_MEMORY) statusHistory.shift();
      const out = line(text, 'status', 'status', excitement(snap));
      out.frame = chosen[0];
      return out;
    }

    // 카운트다운 시작 때 소개 한마디(인원수가 들어간다).
    function intro() {
      const list = [
        () => '자, 운동회 최고의 하이라이트! 달리기 추첨! 오늘 ' + count + '명이 출발선에 섰습니다!',
        () => '여러분, 달리기 추첨 시간입니다! ' + count + '명의 선수가 출발선에 섰어요!',
        () => '드디어 달리기 추첨! 오늘의 주인공 ' + count + '명, 준비됐나요?',
      ];
      return line(pick('intro', list, {}), 'intro', 'event', 0.4);
    }

    // 결과 화면 때 마지막 한마디(1등 이름, 반칙왕이 있으면 반칙왕).
    function closing(stats, ranking) {
      const first = Array.isArray(ranking) && ranking.length ? ranking[0] : null;
      const w = first && first.name != null ? String(first.name) : null;
      const foul = stats && stats.foulKing && stats.foulKing.name != null ? String(stats.foulKing.name) : null;
      const tail = foul ? ' 반칙왕은 ' + foul + '!' : '';
      if (w == null) return line('경기 끝! 모두 수고하셨습니다!', 'closing', 'big', 0.8);
      const list = [
        () => '오늘의 우승은 ' + w + '!' + tail + ' 모두 수고하셨습니다!',
        () => '경기 끝! 1등은 ' + w + '!' + tail + ' 모두 박수!',
        () => '우승 ' + w + ', 축하합니다!' + tail + ' 모두 정말 잘 달렸어요!',
      ];
      return line(pick('closing', list, {}), 'closing', 'big', 0.8);
    }

    return { intro, onEvents, status, closing, excitement, forget };
  }

  // ── 이어 말하기 ─────────────────────────────────────────────

  const SENTENCE_GAP = 0.8; // 문장 사이 최소 쉼(초)
  const BIG_STALE = 3; // 이보다 오래 기다린 문장은 버린다(초)
  // 기다리는 자리(하나) 다툼: VAR 발표 > 1등 > VAR 시작 > 반칙·바나나·지름길 > 마지막 직선·30미터·2·3등 > 역전.
  const WAIT_RANK = {
    varVerdict: 6,
    finish: 5,
    var: 4,
    pull: 3,
    trip: 3,
    bananaSlip: 3,
    shortcut: 3,
    homeStretch: 2,
    countdown: 2,
    podium: 2,
    overtake: 1,
  };
  const waitRank = (line) => (line && WAIT_RANK[line.kind] != null ? WAIT_RANK[line.kind] : 0);
  // 말을 끊을 수 있는 문장: 1등 도착과 VAR 발표.
  const CUTS = { finish: true, varVerdict: true };

  // createNarration({commentator, speaker}) → {frame, intro, closing, cancel}.
  // speaker는 sound.js의 createSpeaker(say·cancel·speaking·priority·enabled·available).
  // frame(events, snap, now)은 경기 화면 매 프레임에 부르고, 이번에 말하기 시작한 문장 배열을 돌려준다.
  // 1등은 말하는 중이면 끊고 바로 말한다(더 중요한 것을 말하는 중이면 기다림).
  // 그 밖의 문장은 말이 끝나고 0.8초 쉰 뒤에 말하고, 기다리는 자리는 하나(더 중요한 것이 차지), 3초 넘게 기다리면 버린다.
  // 상황 문장(status)은 부르지 않는다. 소리 끔·음성 없음이면 문장을 만들지도 말하지도 않는다.
  function createNarration(options) {
    const o = options || {};
    const commentator = o.commentator;
    const speaker = o.speaker;
    let wait = null; // 기다리는 문장 하나 {line, at}
    let currentLine = null; // 마지막으로 말하기 시작한 문장
    let lastEnd = -Infinity; // 마지막 말이 끝난 시각
    let wasBusy = false;

    function active() {
      return !!(commentator && speaker && speaker.available && speaker.enabled);
    }

    function say(line, interrupt) {
      if (!line || !line.text) return false;
      const r = speaker.say(line.text, line.kind, {
        priority: line.priority,
        excitement: line.excitement,
        interrupt: !!interrupt,
      });
      if (r === 'speak') {
        wasBusy = true;
        currentLine = line;
        return true;
      }
      return false;
    }

    // 기다리는 자리에 둔다(지금 기다리는 것이 더 중요하면 버림, 같거나 덜 중요하면 새것이 차지).
    function hold(line, t) {
      if (wait && waitRank(wait.line) > waitRank(line)) return drop(line);
      if (wait) drop(wait.line);
      wait = { line, at: t };
    }

    // 말하지 못하고 버린 문장: 해설자의 "10초에 한 번" 기록을 되돌린다(마지막으로 "말한" 문장 기준).
    function drop(line) {
      if (commentator && typeof commentator.forget === 'function') commentator.forget(line);
    }

    function frame(events, snap, now) {
      const spoken = [];
      if (!active()) {
        wait = null;
        wasBusy = false;
        return spoken;
      }
      const t = isNumber(now) ? now : 0;
      let busy = speaker.speaking;
      if (wasBusy && !busy) lastEnd = t;
      wasBusy = busy;

      // 사건이 없어도 부른다(마지막 직선·30미터는 지금 상태로 정해진다).
      const lines = commentator.onEvents(Array.isArray(events) ? events : [], snap) || [];
      for (const line of lines) {
        if (!line || !line.text) continue;
        // 1등: 말하는 중이면(그보다 중요한 것이 아니면) 끊고 바로.
        if (CUTS[line.kind] && busy && !(CUTS[currentLine && currentLine.kind] && waitRank(currentLine) >= waitRank(line))) {
          if (say(line, true)) {
            spoken.push(line);
            busy = true;
            continue;
          }
        }
        hold(line, t);
      }

      if (wait && t - wait.at > BIG_STALE) {
        drop(wait.line);
        wait = null;
      }
      if (wait && !speaker.speaking && t - lastEnd >= SENTENCE_GAP) {
        const line = wait.line;
        wait = null;
        if (say(line, false)) spoken.push(line);
        else drop(line);
      }
      wasBusy = speaker.speaking;
      return spoken;
    }

    function clear() {
      wait = null;
      currentLine = null;
      lastEnd = -Infinity;
      wasBusy = false;
      if (speaker) speaker.cancel();
    }

    // 카운트다운 시작 때 소개 한마디. 말했으면 그 문장, 아니면 null.
    function intro() {
      clear();
      if (!active()) return null;
      const line = commentator.intro();
      return say(line, true) ? line : null;
    }

    // 결과 화면: 말하던 것을 멈추고 마지막 한 문장만 말한다.
    function closing(stats, ranking) {
      clear();
      if (!active()) return null;
      const line = commentator.closing(stats, ranking);
      return say(line, true) ? line : null;
    }

    return {
      frame,
      intro,
      closing,
      cancel: clear,
      // 기다리는 문장 글(없으면 null)
      get waiting() {
        return wait ? wait.line.text : null;
      },
    };
  }

  return { createCommentator, createNarration, speechRate, hasFinal, SENTENCE_GAP, BIG_STALE };
});
