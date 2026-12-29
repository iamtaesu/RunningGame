// 공유 캐릭터 '꼬마 선수'(디자인 B, 큰 머리 2등신). 달리기 게임(/game/)과 달리기 추첨(/race/)이 함께 쓴다.
// 브라우저(window.KidRunner)와 Node(require)가 같은 파일을 쓴다. 의존 파일이 없다.
// 난수 함수·이미지·외부 글꼴(sans-serif만)·그림자 흐림을 쓰지 않는다. 사람마다 다른 겉모습은 id에서 정한다.
//
// 좌표·각도 규칙
// - J(관절)는 화면 좌표(px, y 아래)다. J.x·J.ground는 발 밑 땅 위치, J.dir은 1(오른쪽을 봄) 또는 -1(왼쪽).
// - 각도는 at(p, ang, len) 규칙(0은 아래, 양수는 앞)이고 J.lean·J.headRot·footA는 늘 '앞' 기준 값이다.
//   dir이 -1이면 점 좌표만 J.x를 축으로 뒤집혀 있고, draw가 그림 전체를 같은 축으로 뒤집어 그린다.
// - s는 발바닥에서 머리 꼭대기까지의 키(px)다. 시안 B의 길이(키 약 0.94 단위)를 키 1에 맞게 균일하게 키웠다(겉모습은 같다).
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.KidRunner = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const STRIDE_M = 1.8; // 달리기 한 주기(m)
  const RACE_BODY = 1.8; // fromJoints 단위 좌표의 키(m)
  const TAU = Math.PI * 2;
  const SMALL_PX = 30; // 이 키 미만이면 세부를 줄인다

  // 시안 B의 마디 길이(시안 단위). 선 자세 키 = 발바닥 + 정강이 + 넓적다리 + 몸통 + 목 + 머리(중심까지 0.92 + 반지름 1).
  const B = { sole: 0.03, shin: 0.14, thigh: 0.135, torso: 0.17, neck: 0.0, headR: 0.24, upper: 0.095, fore: 0.09 };
  const K = 1 / (B.sole + B.shin + B.thigh + B.torso + B.neck + B.headR * 1.92);
  // 키 1에 대한 비율(B 비율 상수)
  const P = Object.freeze(Object.keys(B).reduce((o, k) => { o[k] = B[k] * K; return o; }, {}));

  const SKIN = ['#f8d5b4', '#f0c39b', '#e1aa82', '#c98e66', '#a8714d'];
  const HAIR = ['#2b2118', '#3d2b1f', '#1c1c1c', '#5a3d2b', '#6f6a66', '#2b2118'];
  const INK = '#33201a';
  const SHORTS = ['#1f2a44', '#22252b', '#3b4a6b'];
  const DEFAULT_COLOR = '#e74c3c';

  function num(v, f) { return typeof v === 'number' && Number.isFinite(v) ? v : f; }
  function hash(text) {
    const t = String(text == null ? '' : text);
    let h = 2166136261;
    for (let i = 0; i < t.length; i += 1) h = Math.imul(h ^ t.charCodeAt(i), 16777619);
    return h >>> 0;
  }
  function pick(list, id, salt) { return list[hash(id + salt) % list.length]; }
  function shade(hex, k) {
    const n = parseInt(String(hex).slice(1), 16);
    if (!/^#[0-9a-fA-F]{6}$/.test(String(hex)) || !Number.isFinite(n)) return hex;
    const ch = (v) => Math.round(k < 0 ? v * (1 + k) : v + (255 - v) * k);
    return '#' + ((1 << 24) | (ch((n >> 16) & 255) << 16) | (ch((n >> 8) & 255) << 8) | ch(n & 255)).toString(16).slice(1);
  }
  function at(p, ang, len) { return { x: p.x + Math.sin(ang) * len, y: p.y + Math.cos(ang) * len }; }
  function wrapPi(a) { let r = a % TAU; if (r > Math.PI) r -= TAU; if (r < -Math.PI) r += TAU; return r; }
  // 점 p에서 방향 u(단위)·법선 n으로 (a, b)만큼 간 점. u는 발끝 쪽, n은 발바닥 쪽.
  function loc(p, u, a, b) { return { x: p.x + u.x * a - u.y * b, y: p.y + u.y * a + u.x * b }; }
  // 둥글게 가늘어지는 막대(캡슐) 하나를 현재 경로에 더한다.
  function taper(ctx, a, b, ra, rb) {
    const t = Math.atan2(b.y - a.y, b.x - a.x);
    ctx.moveTo(a.x + Math.cos(t + Math.PI / 2) * ra, a.y + Math.sin(t + Math.PI / 2) * ra);
    ctx.arc(a.x, a.y, ra, t + Math.PI / 2, t + Math.PI * 1.5);
    ctx.arc(b.x, b.y, rb, t - Math.PI / 2, t + Math.PI / 2);
    ctx.closePath();
  }
  function circ(ctx, x, y, r) { ctx.moveTo(x + r, y); ctx.arc(x, y, r, 0, TAU); }
  function lengths(s) {
    const L = {};
    for (const k of Object.keys(P)) L[k] = P[k] * s;
    return L;
  }

  // ── 겉모습 ──
  // id(숫자·문자)에서 피부·머리색·머리 모양·콧수염·안경·턱수염·모자·배를 정한다. 같은 id면 늘 같다.
  // hairStyle: 0 가르마 1 시원한 정수리 2 뽀글 3 짧은 스포츠 4 야구모자 5 삐죽
  // 유니폼 색은 모자가 있으면 모자(cap), 없으면 머리띠에 칠한다(draw의 color).
  function look(id) {
    const key = String(id == null ? '' : id);
    const hairStyle = hash(key + 'style') % 6;
    return {
      skin: pick(SKIN, key, 'skin'),
      hair: pick(HAIR, key, 'hair'),
      hairStyle,
      mustache: hash(key + 'mu') % 100 < 40,
      glasses: hash(key + 'gl') % 100 < 30,
      beard: hash(key + 'be') % 100 < 18,
      cap: hairStyle === 4,
      belly: 1 + (hash(key + 'bel') % 100) / 100 * 0.16,
      shorts: pick(SHORTS, key, 'shorts'),
    };
  }

  // 점 좌표를 x축 ax 기준으로 좌우 뒤집은 J 사본(각도는 그대로).
  function mirror(J, ax) {
    const m = (p) => ({ x: 2 * ax - p.x, y: p.y });
    const side = (sd) => Object.assign({}, sd, { knee: m(sd.knee), ankle: m(sd.ankle), elbow: m(sd.elbow), hand: m(sd.hand) });
    return Object.assign({}, J, { hip: m(J.hip), sh: m(J.sh), neck: m(J.neck), head: m(J.head), near: side(J.near), far: side(J.far) });
  }

  // ── 동작(달리기 게임) ──
  // 시안의 solvePose. opts = {d(m), moving, fast, status('jump'|'fall'|'splash'|'mud'|'boost'|null), now(ms), dir}
  // 돌려주는 J = {mode, status, boost, moving, lean, hip, sh, neck, head, headRot, L, near, far, x, ground, s, dir}
  //   near/far = {q, knee, ankle, footA, elbow, hand} (near는 카메라 쪽)
  function pose(x, ground, s, opts) {
    const o = opts || {};
    x = num(x, 0); ground = num(ground, 0); s = Math.max(1, num(s, 34));
    const dir = num(o.dir, 1) < 0 ? -1 : 1;
    const J = solvePose(x, ground, s, o);
    J.x = x; J.ground = ground; J.s = s; J.dir = 1;
    if (dir < 0) { const M = mirror(J, x); M.dir = -1; return M; }
    return J;
  }

  function solvePose(x, ground, s, o) {
    const status = o.status || null;
    const moving = !!o.moving;
    const ph = moving ? (num(o.d, 0) / STRIDE_M) * TAU : 0;
    const now = num(o.now, 0);
    const u = s * K; // 시안 단위 1의 px
    const L = lengths(s);
    if (status === 'fall') return fallPose(x, ground, u, L, now);
    const mode = status === 'jump' ? 'jump' : status === 'mud' ? 'mud' : moving ? 'run' : 'stand';
    const boost = status === 'boost';
    const lean = mode === 'jump' ? 0.3 : mode === 'mud' ? 0.4 : mode === 'run' ? (boost ? 0.36 : 0.24) : 0.04;
    const amp = boost ? 0.86 : mode === 'mud' ? 0.42 : 0.72;
    const armAmp = boost ? 1.0 : mode === 'mud' ? 0.9 : 0.82;
    const breath = Math.sin(now / 420) * 0.04;
    const side = {};
    for (const k of ['near', 'far']) {
      const q = wrapPi(ph + (k === 'far' ? Math.PI : 0));
      let tA; let bend; let uA; let fA;
      if (mode === 'jump') {
        tA = k === 'near' ? 1.35 : 0.5; bend = k === 'near' ? 1.95 : 2.15;
        uA = k === 'near' ? 1.75 : -0.75; fA = k === 'near' ? 2.55 : 0.2;
      } else if ((mode === 'run' || mode === 'mud') && moving) {
        const z = 0.75 * (q - 0.1);
        const g = Math.abs(z) < Math.PI / 2 ? Math.pow(Math.cos(z), 1.5) : 0;
        tA = lean * 0.25 + amp * Math.sin(q);
        bend = 0.2 + 1.7 * g;
        if (mode === 'mud') { tA += 0.35; bend = 0.55 + 1.2 * g; }
        uA = -armAmp * Math.sin(q) + lean * 0.4;
        fA = uA + 1.35 + 0.25 * Math.sin(q);
      } else if (mode === 'mud') {
        tA = k === 'near' ? 0.45 : -0.1; bend = k === 'near' ? 0.7 : 0.3;
        uA = k === 'near' ? 0.7 : -0.5; fA = uA + 1.4;
      } else {
        tA = k === 'near' ? 0.07 : -0.07; bend = 0.08;
        uA = (k === 'near' ? 0.14 : -0.12) + breath; fA = uA + 0.45;
      }
      side[k] = { q, tA, bend, uA, fA };
    }
    // 다리를 엉덩이 (0,0)에서 먼저 놓고 가장 낮은 발이 바닥에 닿게 엉덩이 높이를 정한다.
    let low = -Infinity;
    for (const k of ['near', 'far']) {
      const sd = side[k];
      sd.knee0 = at({ x: 0, y: 0 }, sd.tA, L.thigh);
      sd.ankle0 = at(sd.knee0, sd.tA - sd.bend, L.shin);
      low = Math.max(low, sd.ankle0.y);
    }
    let hipY;
    if (mode === 'jump') hipY = ground - L.sole - (L.thigh + L.shin) - u * 0.12;
    else hipY = ground - L.sole - low + (mode === 'mud' ? u * 0.03 : 0) - (mode === 'stand' ? breath * u * 0.05 : 0);
    const hip = { x, y: hipY };
    const sh = at(hip, Math.PI - lean, L.torso);
    const neck = at(sh, Math.PI - lean * 0.7, L.neck);
    const head = at(neck, Math.PI - lean * 0.45, L.headR * 0.92);
    const out = { mode, status, boost, moving, lean, hip, sh, neck, head, headRot: lean * 0.45, L };
    for (const k of ['near', 'far']) {
      const sd = side[k];
      const knee = { x: hip.x + sd.knee0.x, y: hip.y + sd.knee0.y };
      const ankle = { x: hip.x + sd.ankle0.x, y: hip.y + sd.ankle0.y };
      let footA = sd.tA - sd.bend + Math.PI / 2 - 0.05;
      // 바닥을 딛고 있는 발은 평평하게
      if (mode !== 'jump' && ankle.y > ground - L.sole - u * 0.02) footA = Math.PI / 2 + (footA - Math.PI / 2) * 0.3;
      let elbow = at(sh, sd.uA, L.upper);
      let hand = at(elbow, sd.fA, L.fore);
      if (mode === 'jump') {
        // 점프: 두 팔을 뒤로 젖혀 힘차게(머리에 가리지 않게)
        elbow = at(sh, k === 'near' ? -1.45 : -1.15, L.upper);
        hand = at(elbow, k === 'near' ? -1.0 : -0.7, L.fore);
      }
      out[k] = { q: sd.q, knee, ankle, footA, elbow, hand };
    }
    return out;
  }

  // 앞으로 엎어진 자세: 몸이 바닥과 나란하고 머리가 앞, 한 발은 하늘로.
  function fallPose(x, ground, u, L, now) {
    const wob = Math.sin(now / 180) * 0.08;
    const hip = { x: x - u * 0.16, y: ground - u * 0.075 };
    const sh = { x: hip.x + L.torso, y: ground - u * 0.085 };
    const neck = { x: sh.x + L.neck, y: sh.y + u * 0.005 };
    const head = { x: neck.x + L.headR * 0.85, y: ground - L.headR * 0.98 };
    const mk = (tA, sA, uA, fA, flat) => {
      const knee = at(hip, tA, L.thigh);
      const ankle = at(knee, sA, L.shin);
      const elbow = at(sh, uA, L.upper);
      const hand = at(elbow, fA, L.fore);
      return { q: 0, knee, ankle, footA: flat ? 0.1 : sA + Math.PI / 2, elbow, hand };
    };
    return {
      mode: 'fall', status: 'fall', boost: false, moving: false, lean: Math.PI / 2, hip, sh, neck, head, headRot: 1.25, L,
      near: mk(-1.5, -1.62, 1.35, 1.62, true),
      far: mk(-1.25, -2.55 + wob, 2.15 + wob, 2.75, false),
    };
  }

  // ── 다른 자세(race)를 B 비율로 ──
  // points: race runnerPose 모양 {hip, shoulder, neck, head, near:{elbow, hand, knee, foot}, far:{…}, kind?}
  //   단위 좌표(m): x는 앞(진행 방향), y는 위, 땅 y=0, 키 1.8(RACE_BODY), foot은 발목(땅 위 약 0.06).
  // 각 마디의 방향은 points를 따르고 길이·머리 크기는 B 비율(P)이다. 땅에서 떠 있는 높이는 키에 비례해 옮긴다.
  // (ox, ground)는 발 밑 땅의 화면 위치(px, 생략하면 0). dir 1은 오른쪽, -1은 왼쪽을 본다.
  function fromJoints(points, s, dir, ox, ground) {
    const p = points || {};
    s = Math.max(1, num(s, 34));
    const d = num(dir, 1) < 0 ? -1 : 1;
    ox = num(ox, 0); ground = num(ground, 0);
    const u = s * K;
    const L = lengths(s);
    const pt = (v) => ({ x: num(v && v.x, 0), y: num(v && v.y, 0) });
    // 단위 좌표 a→b 방향을 at 규칙의 각도로(화면 y 아래, 앞 기준)
    const ang = (a, b) => {
      const A = pt(a); const Bp = pt(b);
      const dx = Bp.x - A.x; const dy = -(Bp.y - A.y);
      return dx === 0 && dy === 0 ? 0 : Math.atan2(dx, dy);
    };
    const rHip = pt(p.hip); const rSh = pt(p.shoulder || p.hip);
    const rNeck = pt(p.neck || rSh); const rHead = pt(p.head || rNeck);
    const trunkA = ang(rHip, rSh);
    const hip0 = { x: 0, y: 0 };
    const sh = at(hip0, trunkA, L.torso);
    const neck = at(sh, ang(rSh, rNeck), L.neck);
    const head = at(neck, ang(rNeck, rHead), L.headR * 0.92);
    const lean = wrapPi(Math.PI - trunkA);
    const fallen = p.kind === 'fall' || Math.abs(lean) > 1;
    const J = {
      mode: fallen ? 'fall' : p.kind === 'run' ? 'run' : 'stand',
      status: p.kind === 'fall' ? 'fall' : null,
      boost: false,
      moving: p.kind === 'run',
      lean, hip: hip0, sh, neck, head,
      headRot: Math.abs(lean) > 1 ? lean * 0.8 : lean * 0.45,
      L,
    };
    // 땅에서 떠 있는 높이: race는 각 점의 아랫면(발목 0.06, 몸통 0.16, 머리 반지름 0.13), B도 같은 식으로 잰다.
    let gapRace = Infinity;
    gapRace = Math.min(gapRace, rHip.y - 0.16, rSh.y - 0.16, rHead.y - 0.13);
    let lowB = Math.max(sh.y + u * 0.085, head.y + L.headR);
    lowB = Math.max(lowB, u * 0.075);
    for (const k of ['near', 'far']) {
      const sd = p[k] || {};
      const rKnee = pt(sd.knee || rHip); const rFoot = pt(sd.foot || rKnee);
      const rElbow = pt(sd.elbow || rSh); const rHand = pt(sd.hand || rElbow);
      const shinA = ang(rKnee, rFoot);
      const knee = at(hip0, ang(rHip, rKnee), L.thigh);
      const ankle = at(knee, shinA, L.shin);
      const elbow = at(sh, ang(rSh, rElbow), L.upper);
      const hand = at(elbow, ang(rElbow, rHand), L.fore);
      J[k] = { q: 0, knee, ankle, footA: shinA + Math.PI / 2 - 0.05, elbow, hand };
      gapRace = Math.min(gapRace, rFoot.y - 0.06, rHand.y - 0.03);
      lowB = Math.max(lowB, ankle.y + L.sole, hand.y + u * 0.045);
    }
    const gap = Math.max(0, num(gapRace, 0)) * (s / RACE_BODY);
    const dy = ground - gap - lowB;
    for (const k of ['near', 'far']) {
      const sd = J[k];
      // 바닥을 딛고 있는 발은 평평하게
      if (!fallen && sd.ankle.y + dy > ground - L.sole - u * 0.02) sd.footA = Math.PI / 2 + (sd.footA - Math.PI / 2) * 0.3;
    }
    const place = (v) => ({ x: ox + d * v.x, y: v.y + dy });
    J.hip = place(J.hip); J.sh = place(J.sh); J.neck = place(J.neck); J.head = place(J.head);
    for (const k of ['near', 'far']) {
      const sd = J[k];
      J[k] = { q: 0, knee: place(sd.knee), ankle: place(sd.ankle), footA: sd.footA, elbow: place(sd.elbow), hand: place(sd.hand) };
    }
    J.x = ox; J.ground = ground; J.s = s; J.dir = d;
    return J;
  }

  // 머리 꼭대기 y(머리카락·모자 두께 조금 포함)
  function headTop(J) { return J.head.y - J.L.headR * 1.05; }
  // 가슴 점: 몸통 위쪽(엉덩이→어깨 0.7)
  function chest(J) { return { x: J.hip.x + (J.sh.x - J.hip.x) * 0.7, y: J.hip.y + (J.sh.y - J.hip.y) * 0.7 }; }

  // ── 그리기 ──
  // opts = {color(유니폼), look(look 결과, 없으면 seed로), seed, dir(J에 없을 때만), bib, showBib, status, now, small, moving, fast, d}
  function draw(ctx, J, s, opts) {
    const o = opts || {};
    s = Math.max(1, num(s, J && J.s ? J.s : 34));
    const dir = num(J.dir != null ? J.dir : o.dir, 1) < 0 ? -1 : 1;
    const ax = num(J.x, J.hip.x);
    const F = dir < 0 ? mirror(J, ax) : J; // 앞이 오른쪽인 틀에서 그린다
    const ground = num(J.ground, Math.max(F.near.ankle.y, F.far.ankle.y) + F.L.sole);
    const lk = o.look || look(o.seed);
    const color = o.color || DEFAULT_COLOR;
    const st = o.status !== undefined ? o.status : F.status;
    const moving = o.moving !== undefined ? !!o.moving : !!F.moving;
    const u = s * K;
    const tiny = o.small != null ? !!o.small : s < SMALL_PX;
    const ow = Math.max(0.9, u * 0.022);
    const now = num(o.now, 0);
    const x = ax;
    ctx.save();
    if (dir < 0) { ctx.translate(2 * ax, 0); ctx.scale(-1, 1); }
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    ctx.fillStyle = 'rgba(0,0,0,' + (st === 'jump' ? 0.14 : 0.24) + ')';
    ctx.beginPath();
    ctx.ellipse(x + u * 0.03, ground, u * (st === 'fall' ? 0.45 : st === 'jump' ? 0.18 : 0.25), Math.max(1, u * 0.045), 0, 0, TAU);
    ctx.fill();

    if (st === 'boost') {
      const c = { x: F.head.x - u * 0.08, y: (F.hip.y + F.head.y) / 2 };
      ctx.fillStyle = 'rgba(255,214,79,0.2)';
      ctx.beginPath(); ctx.ellipse(c.x, c.y, u * 0.45, u * 0.5, 0, 0, TAU); ctx.fill();
      // 등 뒤 불꽃 꼬리
      const w = Math.sin(now / 60) * u * 0.03;
      const H = F.hip;
      ctx.fillStyle = 'rgba(255,140,40,0.85)';
      ctx.beginPath();
      ctx.moveTo(H.x - u * 0.1, H.y - u * 0.12);
      ctx.quadraticCurveTo(H.x - u * 0.45, H.y - u * 0.2 + w, H.x - u * 0.62, H.y - u * 0.05);
      ctx.quadraticCurveTo(H.x - u * 0.42, H.y + u * 0.02 - w, H.x - u * 0.1, H.y + u * 0.02);
      ctx.closePath(); ctx.fill();
      ctx.fillStyle = 'rgba(255,230,120,0.95)';
      ctx.beginPath();
      ctx.moveTo(H.x - u * 0.1, H.y - u * 0.08);
      ctx.quadraticCurveTo(H.x - u * 0.32, H.y - u * 0.12 - w, H.x - u * 0.42, H.y - u * 0.04);
      ctx.quadraticCurveTo(H.x - u * 0.3, H.y - w, H.x - u * 0.1, H.y);
      ctx.closePath(); ctx.fill();
    }

    const R = (k) => k * u;
    const skinD = shade(lk.skin, -0.2);
    function inked(fill) {
      ctx.strokeStyle = INK; ctx.lineWidth = ow * 2; ctx.stroke();
      ctx.fillStyle = fill; ctx.fill();
    }
    function legPath(sd) {
      ctx.beginPath();
      taper(ctx, F.hip, sd.knee, R(0.05), R(0.042));
      taper(ctx, sd.knee, sd.ankle, R(0.042), R(0.034));
    }
    function armPath(sd) {
      ctx.beginPath();
      taper(ctx, F.sh, sd.elbow, R(0.038), R(0.033));
      taper(ctx, sd.elbow, sd.hand, R(0.033), R(0.03));
      circ(ctx, sd.hand.x, sd.hand.y, R(0.045));
    }
    function shoe(sd, near) {
      // 큼직한 둥근 운동화(유니폼 색)
      const v = { x: Math.sin(sd.footA), y: Math.cos(sd.footA) };
      const p = sd.ankle;
      const h0 = loc(p, v, R(-0.045), R(-0.03));
      const h1 = loc(p, v, R(-0.05), R(0.03));
      const t1 = loc(p, v, R(0.1), R(0.03));
      const t3 = loc(p, v, R(0.04), R(-0.04));
      const tc = loc(p, v, R(0.14), R(-0.01));
      ctx.beginPath();
      ctx.moveTo(h0.x, h0.y); ctx.lineTo(h1.x, h1.y); ctx.lineTo(t1.x, t1.y);
      ctx.quadraticCurveTo(tc.x, tc.y, t3.x, t3.y); ctx.closePath();
      inked(near ? color : shade(color, -0.25));
      if (!tiny) {
        const b0 = loc(p, v, R(-0.045), R(0.02)); const b1 = loc(p, v, R(0.1), R(0.02));
        ctx.strokeStyle = '#ffffff'; ctx.lineWidth = u * 0.022; ctx.lineCap = 'butt';
        ctx.beginPath(); ctx.moveTo(b0.x, b0.y); ctx.lineTo(b1.x, b1.y); ctx.stroke(); ctx.lineCap = 'round';
      }
    }

    armPath(F.far); inked(skinD);
    legPath(F.far); inked(skinD); shoe(F.far, false);
    legPath(F.near); inked(lk.skin); shoe(F.near, true);

    // 둥근 몸통(배) — 유니폼, 아래쪽은 반바지
    const H = F.hip; const S = F.sh;
    const tl = Math.hypot(S.x - H.x, S.y - H.y) || 1;
    const du = { x: (S.x - H.x) / tl, y: (S.y - H.y) / tl };
    const f = { x: -du.y, y: du.x };
    const c = { x: (H.x + S.x) / 2 + f.x * R(0.02), y: (H.y + S.y) / 2 + f.y * R(0.02) };
    const rx = R(0.125) * lk.belly; const ry = R(0.13);
    const rot = Math.atan2(f.y, f.x);
    ctx.beginPath(); ctx.ellipse(c.x, c.y, rx, ry, rot, 0, TAU);
    inked(color);
    // 반바지: 회전된 틀에서 아래쪽 활
    ctx.beginPath(); ctx.ellipse(c.x, c.y, rx, ry, rot, Math.PI * 0.12, Math.PI * 0.88);
    ctx.closePath();
    ctx.strokeStyle = INK; ctx.lineWidth = ow * 2; ctx.stroke(); ctx.fillStyle = lk.shorts; ctx.fill();
    if (!tiny) {
      // 배 하이라이트와 등번호
      ctx.fillStyle = 'rgba(255,255,255,0.22)';
      ctx.beginPath(); ctx.ellipse(c.x + f.x * rx * 0.35 + du.x * ry * 0.3, c.y + f.y * rx * 0.35 + du.y * ry * 0.3, rx * 0.35, ry * 0.25, rot, 0, TAU); ctx.fill();
      const showBib = o.showBib != null ? !!o.showBib : s >= 44;
      if (o.bib != null && showBib) {
        const m = { x: c.x - f.x * R(0.03) + du.x * R(0.03), y: c.y - f.y * R(0.03) + du.y * R(0.03) };
        ctx.save(); ctx.translate(m.x, m.y); ctx.rotate(num(F.lean, 0));
        ctx.fillStyle = '#ffffff'; ctx.strokeStyle = INK; ctx.lineWidth = Math.max(0.8, ow * 0.6);
        ctx.beginPath(); ctx.rect(-R(0.05), -R(0.04), R(0.1), R(0.08)); ctx.fill(); ctx.stroke();
        if (dir < 0) ctx.scale(-1, 1); // 뒤집힌 그림에서도 번호는 바로 읽히게
        ctx.fillStyle = '#1d2a44'; ctx.font = 'bold ' + Math.max(6, Math.floor(R(0.065))) + 'px sans-serif';
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(String(o.bib), 0, R(0.004));
        ctx.restore();
      }
    }
    armPath(F.near); inked(lk.skin);
    drawHead(ctx, F, lk, { tiny, ow, now, st, moving, fast: !!o.fast, color });
    effects(ctx, F, x, ground, u, o, now, st, moving);
    ctx.restore();
    return J;
  }

  // pose + draw. 달리기 게임 game/render.js의 drawRunner와 서명이 같다.
  // opts = {d, moving, fast, color, status, bib, showBib, seed(id), now, dir, small, look}
  function drawRunner(ctx, x, ground, s, opts) {
    const o = opts || {};
    const J = pose(x, ground, s, o);
    draw(ctx, J, J.s, o);
    return J;
  }

  function drawHead(ctx, J, lk, k) {
    const r = J.L.headR;
    ctx.save();
    ctx.translate(J.head.x, J.head.y);
    ctx.rotate(num(J.headRot, 0) * 0.8);
    // 땀방울(뒤로 튄다)
    if (!k.tiny && (k.fast || k.st === 'mud' || k.st === 'boost') && k.st !== 'fall') {
      const t = (((k.now / 500 + (J.hip.x % 7) * 0.13) % 1) + 1) % 1;
      ctx.fillStyle = 'rgba(190,235,255,0.95)'; ctx.strokeStyle = 'rgba(40,110,170,0.8)'; ctx.lineWidth = Math.max(0.8, r * 0.04);
      ctx.beginPath();
      for (let i = 0; i < 2; i += 1) {
        const tt = (t + i * 0.5) % 1;
        const dx = -r * (0.9 + tt * 0.7); const dy = -r * (0.75 - tt * 0.3 + i * 0.2);
        const dr = r * 0.1 * (1 - tt * 0.4);
        ctx.moveTo(dx + dr * 1.8, dy); ctx.arc(dx, dy, dr, -Math.PI * 0.4, Math.PI * 0.4, true); ctx.closePath();
      }
      ctx.fill(); ctx.stroke();
    }
    // 얼굴 + 큰 코
    ctx.beginPath();
    circ(ctx, 0, 0, r);
    circ(ctx, r * 0.94, r * 0.14, r * 0.16);
    ctx.strokeStyle = INK; ctx.lineWidth = k.ow * 2; ctx.stroke();
    ctx.fillStyle = lk.skin; ctx.fill();
    if (lk.beard) {
      // 턱수염: 귀 아래에서 턱 끝까지
      ctx.fillStyle = lk.hair;
      ctx.beginPath();
      ctx.moveTo(-r * 0.02, r * 0.38);
      ctx.quadraticCurveTo(r * 0.3, r * 0.66, r * 0.8, r * 0.62);
      ctx.lineTo(r * 0.74, r * 0.8);
      ctx.quadraticCurveTo(r * 0.3, r * 1.08, -r * 0.18, r * 0.85);
      ctx.closePath(); ctx.fill();
    }
    hair(ctx, r, lk, k);
    if (!lk.cap) headband(ctx, r, k);
    if (!k.tiny) {
      ctx.beginPath(); circ(ctx, -r * 0.1, r * 0.12, r * 0.15);
      ctx.fillStyle = lk.skin; ctx.fill(); ctx.strokeStyle = INK; ctx.lineWidth = k.ow * 0.8; ctx.stroke();
      face(ctx, r, lk, k);
    } else {
      ctx.fillStyle = INK; ctx.beginPath(); ctx.ellipse(r * 0.48, -r * 0.02, Math.max(0.7, r * 0.1), Math.max(0.9, r * 0.15), 0, 0, TAU); ctx.fill();
      if (lk.mustache) { ctx.fillStyle = lk.hair; ctx.beginPath(); ctx.ellipse(r * 0.78, r * 0.36, r * 0.2, r * 0.1, -0.2, 0, TAU); ctx.fill(); }
    }
    ctx.restore();
  }

  function hair(ctx, r, lk, k) {
    const st = lk.hairStyle;
    ctx.fillStyle = lk.hair;
    ctx.beginPath();
    if (st === 1) {
      // 시원한 정수리: 뒤·옆 머리만 + 반짝이
      ctx.arc(0, 0, r * 1.03, Math.PI * 0.68, Math.PI * 1.2);
      ctx.quadraticCurveTo(-r * 0.4, -r * 0.3, -r * 0.3, r * 0.3);
      ctx.closePath(); ctx.fill();
      if (!k.tiny) { ctx.fillStyle = 'rgba(255,255,255,0.55)'; ctx.beginPath(); ctx.ellipse(r * 0.05, -r * 0.72, r * 0.22, r * 0.09, -0.15, 0, TAU); ctx.fill(); }
    } else if (st === 2) {
      // 뽀글 파마
      for (let i = 0; i < 6; i += 1) {
        const a = Math.PI * (0.85 + i * 0.17);
        circ(ctx, Math.cos(a) * r * 0.82, Math.sin(a) * r * 0.82, r * 0.3);
      }
      ctx.fill();
    } else if (st === 4) {
      // 야구모자(유니폼 색): 둥근 모자 + 앞 챙
      ctx.fillStyle = k.color;
      ctx.arc(0, 0, r * 1.05, Math.PI * 0.95, Math.PI * 1.98);
      ctx.quadraticCurveTo(0, -r * 0.3, -r * 1.02, -r * 0.1);
      ctx.closePath();
      ctx.moveTo(r * 0.6, -r * 0.42);
      ctx.quadraticCurveTo(r * 1.25, -r * 0.5, r * 1.42, -r * 0.3);
      ctx.lineTo(r * 0.75, -r * 0.22); ctx.closePath();
      ctx.strokeStyle = INK; ctx.lineWidth = k.ow * 2; ctx.stroke(); ctx.fill();
      if (!k.tiny) {
        ctx.fillStyle = '#ffffff'; ctx.beginPath(); circ(ctx, -r * 0.15, -r * 0.62, r * 0.15); ctx.fill();
        ctx.fillStyle = lk.hair; ctx.beginPath();
        ctx.moveTo(-r * 0.98, -r * 0.1); ctx.quadraticCurveTo(-r * 0.6, 0, -r * 0.45, r * 0.25); ctx.lineTo(-r * 0.9, r * 0.35); ctx.closePath(); ctx.fill();
      }
    } else {
      ctx.arc(0, 0, r * (st === 3 ? 1.02 : 1.07), Math.PI * 0.92, Math.PI * 1.85);
      if (st === 5) {
        const n = 6;
        for (let i = n; i >= 0; i -= 1) {
          const a = Math.PI * (0.95 + (0.9 * i) / n);
          const rr = i % 2 ? r * 1.3 : r * 1.0;
          ctx.lineTo(Math.cos(a) * rr, Math.sin(a) * rr);
        }
      } else if (st === 0) {
        // 가르마: 앞머리가 이마로 쓸려 내려온다
        ctx.quadraticCurveTo(r * 0.95, -r * 0.2, r * 0.45, -r * 0.42);
        ctx.quadraticCurveTo(r * 0.05, -r * 0.45, -r * 0.3, -r * 0.2);
        ctx.quadraticCurveTo(-r * 0.5, r * 0.05, -r * 0.55, r * 0.35);
      } else {
        ctx.quadraticCurveTo(r * 0.2, -r * 0.5, -r * 0.35, -r * 0.3);
        ctx.quadraticCurveTo(-r * 0.5, r * 0.05, -r * 0.55, r * 0.35);
      }
      ctx.closePath(); ctx.fill();
    }
  }

  // 머리띠(유니폼 색): 모자가 없는 사람만. 머리카락 위, 눈썹 위 이마를 가로질러 뒤통수에서 매듭 꼬리가 날린다.
  function headband(ctx, r, k) {
    const a0 = { x: -r * 1.02, y: -r * 0.36 }; const a1 = { x: r * 1.0, y: -r * 0.5 };
    const w = r * 0.2;
    if (!k.tiny) {
      // 매듭 꼬리 두 가닥(뒤로)
      const wv = Math.sin(k.now / 120) * r * 0.08;
      ctx.fillStyle = shade(k.color, -0.15);
      ctx.beginPath();
      ctx.moveTo(-r * 0.92, -r * 0.42);
      ctx.quadraticCurveTo(-r * 1.25, -r * 0.5 + wv, -r * 1.45, -r * 0.3 + wv);
      ctx.lineTo(-r * 1.35, -r * 0.18 + wv);
      ctx.quadraticCurveTo(-r * 1.15, -r * 0.32, -r * 0.92, -r * 0.26);
      ctx.moveTo(-r * 0.92, -r * 0.34);
      ctx.quadraticCurveTo(-r * 1.2, -r * 0.2 - wv, -r * 1.32, r * 0.02 - wv);
      ctx.lineTo(-r * 1.2, r * 0.06 - wv);
      ctx.quadraticCurveTo(-r * 1.08, -r * 0.12, -r * 0.9, -r * 0.2);
      ctx.closePath(); ctx.fill();
    }
    ctx.save();
    ctx.beginPath(); circ(ctx, 0, 0, r * 1.08); ctx.clip();
    ctx.beginPath();
    ctx.moveTo(a0.x, a0.y - w / 2); ctx.lineTo(a1.x, a1.y - w / 2);
    ctx.lineTo(a1.x, a1.y + w / 2); ctx.lineTo(a0.x, a0.y + w / 2); ctx.closePath();
    ctx.fillStyle = k.color; ctx.fill();
    if (!k.tiny) { ctx.strokeStyle = INK; ctx.lineWidth = Math.max(0.8, k.ow * 0.9); ctx.stroke(); }
    ctx.restore();
  }

  function face(ctx, r, lk, k) {
    const st = k.st;
    const ex = r * 0.45; const ey = -r * 0.02;
    ctx.strokeStyle = INK; ctx.lineWidth = Math.max(1, r * 0.09);
    if (st === 'fall') {
      ctx.beginPath(); ctx.moveTo(ex - r * 0.12, ey - r * 0.12); ctx.lineTo(ex + r * 0.12, ey + r * 0.12);
      ctx.moveTo(ex + r * 0.12, ey - r * 0.12); ctx.lineTo(ex - r * 0.12, ey + r * 0.12); ctx.stroke();
    } else if (st === 'mud') {
      ctx.beginPath(); ctx.moveTo(ex - r * 0.12, ey - r * 0.13); ctx.lineTo(ex + r * 0.1, ey); ctx.lineTo(ex - r * 0.12, ey + r * 0.12); ctx.stroke();
    } else {
      ctx.fillStyle = INK;
      ctx.beginPath(); ctx.ellipse(ex, ey, r * (st === 'splash' ? 0.12 : 0.1), r * (st === 'splash' ? 0.12 : 0.15), 0, 0, TAU); ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.beginPath(); circ(ctx, ex + r * 0.03, ey - r * 0.06, r * 0.045); ctx.fill();
    }
    if (lk.glasses) {
      ctx.strokeStyle = '#1b1b1b'; ctx.lineWidth = Math.max(1, r * 0.06);
      ctx.beginPath(); circ(ctx, ex + r * 0.02, ey, r * 0.21); ctx.moveTo(ex - r * 0.19, ey - r * 0.04); ctx.lineTo(-r * 0.1, -r * 0.02); ctx.stroke();
      ctx.fillStyle = 'rgba(255,255,255,0.25)'; ctx.fill();
    }
    // 굵은 눈썹(머리 색)
    ctx.strokeStyle = lk.hairStyle === 1 || lk.hairStyle === 4 ? INK : lk.hair;
    ctx.lineWidth = Math.max(1, r * 0.1);
    ctx.beginPath();
    if (st === 'splash' || st === 'fall') { ctx.moveTo(ex - r * 0.14, -r * 0.36); ctx.quadraticCurveTo(ex, -r * 0.46, ex + r * 0.16, -r * 0.38); }
    else if (k.moving || st === 'boost' || st === 'mud') { ctx.moveTo(ex - r * 0.16, -r * 0.34); ctx.lineTo(ex + r * 0.16, -r * 0.24); }
    else { ctx.moveTo(ex - r * 0.15, -r * 0.3); ctx.lineTo(ex + r * 0.15, -r * 0.3); }
    ctx.stroke();
    // 입
    const my = lk.mustache ? r * 0.56 : r * 0.48;
    ctx.beginPath();
    if (st === 'splash') { ctx.fillStyle = '#8a2a20'; ctx.ellipse(r * 0.66, my, r * 0.08, r * 0.1, 0, 0, TAU); ctx.fill(); }
    else if (st === 'mud') { ctx.fillStyle = '#ffffff'; ctx.rect(r * 0.48, my - r * 0.06, r * 0.3, r * 0.13); ctx.fill(); ctx.lineWidth = Math.max(0.8, r * 0.05); ctx.strokeStyle = INK; ctx.stroke(); }
    else if (st === 'fall') { ctx.strokeStyle = INK; ctx.moveTo(r * 0.5, my + r * 0.05); ctx.quadraticCurveTo(r * 0.64, my - r * 0.05, r * 0.78, my + r * 0.05); ctx.stroke(); }
    else if (k.moving || st === 'boost' || st === 'jump') {
      ctx.fillStyle = '#8a2a20';
      ctx.moveTo(r * 0.42, my - r * 0.06); ctx.quadraticCurveTo(r * 0.62, my + r * 0.3, r * 0.86, my - r * 0.08); ctx.closePath(); ctx.fill();
      ctx.fillStyle = '#ff8a80'; ctx.beginPath(); ctx.ellipse(r * 0.63, my + r * 0.07, r * 0.08, r * 0.04, 0, 0, TAU); ctx.fill();
    } else { ctx.strokeStyle = INK; ctx.lineWidth = Math.max(1, r * 0.07); ctx.moveTo(r * 0.48, my); ctx.quadraticCurveTo(r * 0.64, my + r * 0.12, r * 0.8, my - r * 0.02); ctx.stroke(); }
    if (lk.mustache) {
      // 콧수염(코 밑 두 갈래)
      ctx.fillStyle = lk.hairStyle === 1 || lk.hairStyle === 4 ? shade(lk.hair, 0.1) : lk.hair;
      ctx.beginPath();
      ctx.moveTo(r * 0.48, r * 0.4);
      ctx.quadraticCurveTo(r * 0.72, r * 0.2, r * 1.0, r * 0.32);
      ctx.quadraticCurveTo(r * 1.06, r * 0.48, r * 0.9, r * 0.46);
      ctx.quadraticCurveTo(r * 0.72, r * 0.4, r * 0.48, r * 0.4);
      ctx.closePath(); ctx.fill();
    }
    ctx.fillStyle = 'rgba(255,110,110,0.4)';
    ctx.beginPath(); ctx.ellipse(r * 0.22, r * 0.3, r * 0.15, r * 0.1, 0, 0, TAU); ctx.fill();
  }

  // 상태 효과. u는 시안 단위 1의 px.
  function effects(ctx, J, x, ground, u, o, now, st, moving) {
    if (st === 'fall') {
      // 머리 위 도는 별 3개 (한 경로)
      const spin = now / 260;
      ctx.fillStyle = '#ffd54f'; ctx.strokeStyle = INK; ctx.lineWidth = Math.max(0.8, u * 0.012);
      ctx.beginPath();
      for (let i = 0; i < 3; i += 1) {
        const a = spin + (i * TAU) / 3;
        const cx = J.head.x + Math.cos(a) * u * 0.2;
        const cy = J.head.y - u * 0.24 + Math.sin(a) * u * 0.06;
        star(ctx, cx, cy, Math.max(1.6, u * (0.055 + 0.015 * Math.sin(a))), a);
      }
      ctx.fill(); if (u >= 34) ctx.stroke();
      // 흙먼지
      ctx.fillStyle = 'rgba(255,235,210,0.5)';
      ctx.beginPath(); circ(ctx, J.head.x + u * 0.16, ground - u * 0.04, u * 0.05); circ(ctx, J.head.x + u * 0.24, ground - u * 0.07, u * 0.035); ctx.fill();
    } else if (st === 'splash') {
      // 물 왕관과 물방울
      const t = (((now / 400) % 1) + 1) % 1;
      ctx.fillStyle = 'rgba(120,200,255,0.95)';
      ctx.beginPath();
      for (let i = 0; i < 6; i += 1) {
        const a = -Math.PI * (0.12 + i * 0.15);
        const rr = u * (0.2 + 0.12 * ((t + i * 0.37) % 1));
        circ(ctx, x + Math.cos(a) * rr * 1.3, ground - u * 0.03 + Math.sin(a) * rr, Math.max(0.8, u * (0.022 + 0.01 * (i % 2))));
      }
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.85)'; ctx.lineWidth = Math.max(1, u * 0.02);
      ctx.beginPath();
      ctx.moveTo(x - u * 0.22, ground - u * 0.01); ctx.quadraticCurveTo(x - u * 0.3, ground - u * 0.12, x - u * 0.24, ground - u * 0.17);
      ctx.moveTo(x + u * 0.24, ground - u * 0.01); ctx.quadraticCurveTo(x + u * 0.32, ground - u * 0.12, x + u * 0.27, ground - u * 0.16);
      ctx.stroke();
    } else if (st === 'mud') {
      // 정강이까지 덮는 진흙 더미(위가 울퉁불퉁)와 튀는 진흙
      const top = ground - u * 0.17;
      ctx.fillStyle = '#6b4428';
      ctx.beginPath();
      ctx.moveTo(x - u * 0.36, ground + u * 0.035);
      ctx.quadraticCurveTo(x - u * 0.36, top + u * 0.03, x - u * 0.22, top + u * 0.02);
      ctx.quadraticCurveTo(x - u * 0.12, top - u * 0.04, x - u * 0.02, top + u * 0.01);
      ctx.quadraticCurveTo(x + u * 0.1, top - u * 0.05, x + u * 0.22, top + u * 0.02);
      ctx.quadraticCurveTo(x + u * 0.38, top + u * 0.03, x + u * 0.38, ground + u * 0.035);
      ctx.closePath(); ctx.fill();
      ctx.fillStyle = '#7a5032';
      ctx.beginPath();
      circ(ctx, x - u * 0.14, top + u * 0.035, u * 0.035); circ(ctx, x + u * 0.13, top + u * 0.03, u * 0.03);
      const t = (((now / 350) % 1) + 1) % 1;
      circ(ctx, x - u * (0.3 + t * 0.15), top - u * (0.05 + Math.sin(t * Math.PI) * 0.1), u * 0.025);
      circ(ctx, x + u * (0.28 + t * 0.12), top - u * (0.02 + Math.sin(t * Math.PI) * 0.08), u * 0.02);
      ctx.fill();
    } else if (st === 'boost' || st === 'jump') {
      ctx.strokeStyle = st === 'boost' ? '#ffd54f' : 'rgba(255,255,255,0.8)';
      ctx.lineWidth = Math.max(1, u * 0.03);
      ctx.beginPath();
      for (let i = 0; i < 3; i += 1) {
        const yy = J.hip.y - u * 0.2 + i * u * 0.14;
        const x0 = x - u * (0.3 + i * 0.05);
        ctx.moveTo(x0, yy); ctx.lineTo(x0 - u * (0.28 + (i % 2) * 0.12), yy);
      }
      ctx.stroke();
    } else if (moving && o.fast) {
      // 뒤로 흩어지는 흙먼지 두 덩이
      const k = (((num(o.d, 0) % STRIDE_M) + STRIDE_M) % STRIDE_M) / STRIDE_M;
      ctx.fillStyle = 'rgba(255,230,200,' + (0.32 - k * 0.26).toFixed(3) + ')';
      ctx.beginPath();
      circ(ctx, x - u * (0.2 + k * 0.28), ground - u * (0.03 + k * 0.03), u * (0.03 + k * 0.04));
      circ(ctx, x - u * (0.28 + k * 0.32), ground - u * (0.02 + k * 0.06), u * (0.02 + k * 0.03));
      ctx.fill();
    }
  }

  function star(ctx, cx, cy, r, rot) {
    for (let i = 0; i < 10; i += 1) {
      const a = rot + (i * Math.PI) / 5 - Math.PI / 2;
      const rr = i % 2 ? r * 0.45 : r;
      if (i === 0) ctx.moveTo(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr);
      else ctx.lineTo(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr);
    }
    ctx.closePath();
  }

  return { look, pose, draw, drawRunner, fromJoints, headTop, chest, P, RACE_BODY };
});
