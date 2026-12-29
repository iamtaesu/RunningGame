// 행운볼 추첨 맵 정의(데이터). 구조물은 엔진(engine.js)의 구조물 정의 그대로다.
// 브라우저(window.RouletteMaps)와 Node(require)가 같은 파일을 쓴다. 무작위를 쓰지 않는다.
//
// 맵: {id, name, width: 800, height, spawn: {x, y, w, h}, goalY, timeLimit, theme, shapes, finale?}
// finale: {y1, y2 = goalY} 결승 깔때기 구간(높이 600~1200).
// passageWidth(map, y): 높이 y의 가로선에서 가장 넓은 빈 폭(좁은 목·넓은 방을 재는 도구).
// 바깥 벽은 wall에 outer: 'left' | 'right' | 'top' | 'bottom'을 붙인다.
// 왼쪽·오른쪽 바깥 벽은 맨 위(y=0)에서 결승선 아래까지 끊김 없이 이어진다(tests/roulette/maps.test.js가 검사).
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RouletteMaps = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const WIDTH = 800;
  const FINALE_HEIGHT = 1200; // 결승 구간 높이(600~1200)
  // 빠르기(템포). 아래 맵의 세기·속도·주기 숫자는 설계값이고, builder가 엔진에 넘길 때 바꾼다:
  // 범퍼 kick·폭탄 power × TEMPO, 폭탄 쿨다운·움직이는 막대 주기 ÷ TEMPO, 풍차(회전 막대) 속도 × SPINNER_TEMPO.
  // TEMPO는 엔진(engine.js)의 TEMPO와 같아야 한다(tests/roulette/maps.test.js가 검사).
  const TEMPO = 0.5;
  const SPINNER_TEMPO = 0.375; // 풍차는 다른 것보다 더 천천히 돈다(TEMPO × 0.75)
  // 골인 구멍과 마지막 풍차(세 맵 공통). 결승 깔때기 끝에 둥근 풍차 집이 있고 그 바닥에 골인 구멍(결승 목)이 뚫려 있다.
  // 네 팔 풍차가 집 안을 꽉 채워 돌아서, 공은 팔 사이 칸에 실려야만 구멍까지 내려간다(회전문).
  const GOAL_WIDTH = 52; // 골인 구멍 폭(공 지름 22의 두 배 남짓)
  const GOAL_NECK = 110; // 구멍 아래 결승 목 길이(결승선은 목 안)
  const GATE_ARM = 66; // 마지막 풍차 팔 길이
  const GATE_ARMS = 4;
  const GATE_CLEAR = 5; // 팔 끝과 풍차 집 벽 사이 틈(공이 못 지나가는 틈)
  const GATE_LIP = 25; // 풍차 집 벽이 풍차 가운데 높이보다 위로 더 감싸는 각도(도)
  const GATE_SPEED = 1.8; // 마지막 풍차 설계 속도(rad/s, SPINNER_TEMPO를 곱해 쓴다)
  const GATE_HAT_RISE = 60; // 어귀 위 범퍼가 집 위 끝보다 높은 정도
  const GATE_HAT_R = 12;
  const GATE_HAT_KICK = 600; // 설계 세기(TEMPO를 곱해 쓴다)
  const GATE_ARC_STEPS = 6; // 풍차 집의 둥근 벽 한쪽을 나누는 선분 수
  // 코스 중간의 풍차는 팔이 길어(85 이상) 공이 자주 맞고 순위가 뒤섞인다. 좁은 문 안 회전문(door)과 마지막 풍차(gate)만 작다.
  const BOMB_COOLDOWN = 4; // 폭탄 쿨다운 설계 기본값(초)

  function round3(value) {
    return Math.round(value * 1000) / 1000;
  }

  // 맵 하나의 구조물을 모으는 도구. id는 접두어와 순번으로 붙인다.
  function builder() {
    const shapes = [];
    const counts = {};
    function add(prefix, def) {
      counts[prefix] = (counts[prefix] || 0) + 1;
      const shape = Object.assign({ id: prefix + '-' + counts[prefix] }, def);
      shapes.push(shape);
      return shape;
    }
    return {
      shapes,
      wall(x1, y1, x2, y2, extra) {
        return add('wall', Object.assign({ type: 'wall', x1, y1, x2, y2 }, extra));
      },
      peg(x, y, r, extra) {
        return add('peg', Object.assign({ type: 'peg', x, y, r }, extra));
      },
      bumper(x, y, r, extra) {
        const def = Object.assign({ type: 'bumper', x, y, r }, extra);
        if (def.kick !== undefined) def.kick = round3(def.kick * TEMPO);
        return add('bumper', def);
      },
      spinner(x, y, length, speed, extra) {
        return add('spinner', Object.assign({ type: 'spinner', x, y, length, speed: round3(speed * SPINNER_TEMPO) }, extra));
      },
      slider(x1, y1, x2, y2, dx, dy, period, extra) {
        return add('slider', Object.assign({ type: 'slider', x1, y1, x2, y2, dx, dy, period: round3(period / TEMPO) }, extra));
      },
      bomb(x, y, r, extra) {
        const def = Object.assign({ type: 'bomb', x, y, r, cooldown: BOMB_COOLDOWN }, extra);
        if (def.power !== undefined) def.power = round3(def.power * TEMPO);
        def.cooldown = round3(def.cooldown / TEMPO);
        return add('bomb', def);
      },
    };
  }

  // 바깥 벽: 위·양옆(맨 위에서 바닥까지)·바닥.
  function outerWalls(b, height) {
    b.wall(0, 0, WIDTH, 0, { outer: 'top' });
    b.wall(0, 0, 0, height, { outer: 'left' });
    b.wall(WIDTH, 0, WIDTH, height, { outer: 'right' });
    b.wall(0, height, WIDTH, height, { outer: 'bottom' });
  }

  // 엇갈린 핀 숲. y0부터 rows줄, 줄 간격 dy, 핀 간격 dx.
  function pegForest(b, y0, rows, dx, dy, r, skip) {
    for (let row = 0; row < rows; row++) {
      const offset = row % 2 ? dx / 2 : 0;
      for (let x = 40 + offset; x <= WIDTH - 40; x += dx) {
        const y = y0 + row * dy;
        if (skip && skip(x, y)) continue;
        b.peg(x, y, 7);
      }
    }
  }

  // 좁은 목: 양쪽 벽에서 비탈(depth)이 모여들고, 그 아래 length 동안 너비 gate인 문들만 열린다.
  // centers = 문 가운데 x 목록(왼쪽부터). 문 바깥과 문 사이는 벽으로 둘러싼 닫힌 바위라 공이 들어가지 않는다.
  // 바위 폭을 180 이하로 두면 passageWidth로 재도 목 구간의 모든 빈 폭이 좁다. 목 아래 끝 y를 돌려준다.
  function neck(b, y, depth, gate, length, centers) {
    const half = gate / 2;
    const top = y + depth;
    const bottom = top + length;
    const first = centers[0] - half;
    const last = centers[centers.length - 1] + half;
    // 양옆 바위: 비탈 → 문 기둥 → 벽 쪽으로 내려가는 밑면.
    b.wall(0, y, first, top);
    b.wall(first, top, first, bottom);
    b.wall(first, bottom, 0, bottom + first * 0.5);
    b.wall(WIDTH, y, last, top);
    b.wall(last, top, last, bottom);
    b.wall(last, bottom, WIDTH, bottom + (WIDTH - last) * 0.5);
    // 문 사이 바위: 뾰족한 지붕과 밑면을 가진 마름모.
    for (let i = 0; i + 1 < centers.length; i++) {
      const l = centers[i] + half;
      const r = centers[i + 1] - half;
      const mid = (l + r) / 2;
      const peak = top - (r - l) * 0.45;
      const foot = bottom + (r - l) * 0.35;
      b.wall(mid, peak, l, top);
      b.wall(mid, peak, r, top);
      b.wall(l, top, l, bottom);
      b.wall(r, top, r, bottom);
      b.wall(l, bottom, mid, foot);
      b.wall(r, bottom, mid, foot);
    }
    return bottom;
  }

  // 마지막 풍차 집의 자리: 구멍 가운데 x가 cx, 결승선이 goalY일 때
  // {cx, y(풍차 가운데), r(집 반지름), neckTop(구멍 높이), lipX(집 벽 위 끝이 가운데에서 떨어진 가로 거리), lipY(그 높이)}.
  function gatePlace(cx, goalY) {
    const r = GATE_ARM + GATE_CLEAR;
    const neckTop = goalY - GOAL_NECK;
    const y = neckTop - Math.sqrt(r * r - (GOAL_WIDTH / 2) * (GOAL_WIDTH / 2));
    const lip = (GATE_LIP * Math.PI) / 180;
    return { cx, y, r, neckTop, lipX: r * Math.cos(lip), lipY: y - r * Math.sin(lip) };
  }

  // 결승 깔때기: y1에서 양쪽 바깥 벽부터 모여들어 마지막 풍차 집의 위 끝에 닿고, 둥근 집 벽을 따라 내려가
  // 바닥의 골인 구멍(폭 GOAL_WIDTH)에서 결승 목이 되어 결승선 아래까지 이어진다. 집 안에는 마지막 풍차가 돈다.
  // 반환값은 맵에 넣을 finale. opts.cx = 구멍 가운데 x(기본 가운데). opts.spin = 풍차가 도는 방향(1 또는 -1).
  // opts.waists = 중간에 꺾이는 허리 [{y, left, right}](위에서부터)로 깔때기 모양을 바꾼다(두 단 깔때기 등).
  function finaleFunnel(b, y1, goalY, opts) {
    const o = opts || {};
    const g = gatePlace(o.cx === undefined ? WIDTH / 2 : o.cx, goalY);
    const half = GOAL_WIDTH / 2;
    const left = [[0, y1]];
    const right = [[WIDTH, y1]];
    for (const w of o.waists || []) {
      left.push([w.left, w.y]);
      right.push([w.right, w.y]);
    }
    // 집 벽: 위 끝(가운데 높이보다 GATE_LIP도 위)에서 구멍 가장자리까지 둥글게.
    const from = Math.PI + (GATE_LIP * Math.PI) / 180;
    const to = Math.PI / 2 + Math.asin(half / g.r);
    for (let i = 0; i < GATE_ARC_STEPS; i++) {
      const a = from + ((to - from) * i) / GATE_ARC_STEPS;
      const dx = round3(g.r * Math.cos(a)); // 왼쪽 벽 기준(음수)
      const py = round3(g.y + g.r * Math.sin(a));
      left.push([g.cx + dx, py]);
      right.push([g.cx - dx, py]);
    }
    left.push([g.cx - half, g.neckTop], [g.cx - half, goalY + 40]);
    right.push([g.cx + half, g.neckTop], [g.cx + half, goalY + 40]);
    for (const side of [left, right]) {
      for (let i = 1; i < side.length; i++) b.wall(side[i - 1][0], side[i - 1][1], side[i][0], side[i][1]);
    }
    b.spinner(g.cx, round3(g.y), GATE_ARM, (o.spin === 1 ? 1 : -1) * GATE_SPEED, { arms: GATE_ARMS, gate: true });
    // 풍차 집 어귀 위 작은 범퍼: 풍차 앞에 모인 공을 되쳐 차례를 섞는다.
    b.bumper(g.cx, round3(g.lipY - GATE_HAT_RISE), GATE_HAT_R, { kick: GATE_HAT_KICK });
    return { y1, y2: goalY };
  }

  // 좁은 목의 문마다 좌우로 왕복하는 막대 문. 높이 y에 길이 len, 진폭 dx.
  // 한쪽 끝으로 가도 반대쪽에 공 하나 지나갈 틈이 남아 막히지 않는다.
  function gateDoors(b, y, centers, len, dx, period) {
    centers.forEach((c, i) => {
      b.slider(c - len / 2, y, c + len / 2, y, dx, 0, period + i * 0.37, { phase: i * 1.3 });
    });
  }

  // ── 통통 범퍼 숲 ────────────────────────────────────────────
  // 핀 숲과 범퍼가 많은 넓은 방과 좁은 목이 번갈아 나오고, 방마다 폭탄·회전 막대가 있다.
  // 마지막은 풍차 둘이 도는 큰 결승 깔때기와, 골인 구멍 위 마지막 풍차. 튕김 위주.
  function bumperForest() {
    const b = builder();
    const near = (list, d) => (x, y) => list.some(([bx, by]) => Math.hypot(x - bx, y - by) < d);

    // 1방: 첫 핀 숲과 범퍼 셋.
    const bumpers1 = [
      [220, 470],
      [580, 470],
      [400, 620],
    ];
    pegForest(b, 320, 7, 80, 60, 7, near(bumpers1, 60));
    for (const [x, y] of bumpers1) b.bumper(x, y, 26);

    // 1목: 문 둘(가운데 바위 위 범퍼가 공을 갈라 친다) → 문마다 아래 폭탄.
    b.bumper(400, 790, 22);
    let y = neck(b, 760, 130, 150, 80, [245, 555]);
    b.bomb(245, y + 45, 18);
    b.bomb(555, y + 45, 18);

    // 2방: 범퍼 숲. 아래쪽 양옆에 회전 막대.
    const bumpers2 = [
      [400, y + 170],
      [160, y + 250],
      [640, y + 250],
      [280, y + 390],
      [520, y + 390],
    ];
    pegForest(b, y + 130, 6, 90, 70, 7, near(bumpers2, 62));
    for (const [x, py] of bumpers2) b.bumper(x, py, 28);
    b.spinner(190, y + 610, 115, -2.5);
    b.spinner(610, y + 610, 115, 2.5);
    y += 720;

    // 2목: 좁은 문 셋(바위 위 범퍼 둘) → 가운데 아래 폭탄.
    b.bumper(282, y + 60, 18);
    b.bumper(518, y + 60, 18);
    y = neck(b, y, 130, 130, 80, [165, 400, 635]);
    b.bomb(400, y + 60, 18);

    // 3방: 큰 범퍼 사이 핀, 가운데 회전 막대.
    const bumpers3 = [
      [560, y + 190],
      [190, y + 260],
      [420, y + 340],
      [650, y + 400],
    ];
    pegForest(b, y + 130, 6, 80, 65, 7, near(bumpers3, 60));
    for (const [x, py] of bumpers3) b.bumper(x, py, 26);
    b.spinner(400, y + 590, 130, 2.2);
    b.bumper(160, y + 500, 22, { kick: 800 });
    b.bumper(640, y + 500, 22, { kick: 800 });
    b.bumper(220, y + 640, 18, { kick: 800 });
    b.bumper(580, y + 640, 18, { kick: 800 });
    y += 720;

    // 3목: 문 둘(조금 왼쪽으로 치우침, 바위 위 범퍼) → 문마다 아래 폭탄.
    b.bumper(385, y + 28, 22);
    y = neck(b, y, 130, 150, 80, [225, 545]);
    b.bomb(225, y + 45, 18);
    b.bomb(545, y + 45, 18);

    // 4방: 촘촘한 핀 숲 가운데 큰 범퍼 둘과 폭탄.
    const bumpers4 = [
      [270, y + 300],
      [530, y + 300],
    ];
    pegForest(b, y + 140, 8, 70, 50, 7, near(bumpers4.concat([[400, y + 420]]), 58));
    for (const [x, py] of bumpers4) b.bumper(x, py, 30);
    b.bomb(400, y + 420, 18);
    // 숲 아래 범퍼 무리: 양옆으로 빠진 공을 가운데로 되친다.
    b.bumper(110, y + 540, 22, { kick: 800 });
    b.bumper(690, y + 540, 22, { kick: 800 });
    b.bumper(250, y + 570, 18, { kick: 800 });
    b.bumper(550, y + 570, 18, { kick: 800 });
    y += 620;

    // 4목: 문 둘(가운데 바위가 넓음, 바위 위 범퍼) → 문마다 아래 범퍼.
    b.bumper(400, y + 22, 24, { kick: 850 });
    y = neck(b, y, 130, 140, 80, [240, 560]);
    b.bumper(240, y + 70, 22, { kick: 850 });
    b.bumper(560, y + 70, 22, { kick: 850 });

    // 5방: 엇갈린 짧은 비탈 둘 사이로 범퍼와 회전 막대.
    b.wall(0, y + 160, 300, y + 230);
    b.wall(WIDTH, y + 330, 500, y + 400);
    b.bumper(560, y + 200, 26);
    b.bumper(240, y + 380, 26);
    b.spinner(400, y + 290, 100, -2.6);
    pegForest(b, y + 470, 3, 90, 60, 7);
    y += 660;

    // 5목: 좁은 문 셋(바위 위 범퍼 둘) → 양옆 아래 범퍼.
    b.bumper(285, y + 62, 18, { kick: 850 });
    b.bumper(515, y + 62, 18, { kick: 850 });
    y = neck(b, y, 130, 130, 80, [170, 400, 630]);
    b.bumper(170, y + 70, 20, { kick: 850 });
    b.bumper(400, y + 90, 20, { kick: 850 });
    b.bumper(630, y + 70, 20, { kick: 850 });

    // 6방: 마지막 핀 숲과 범퍼.
    const bumpers6 = [
      [200, y + 230],
      [600, y + 230],
      [400, y + 350],
    ];
    const sides6 = [
      [110, y + 150],
      [690, y + 150],
    ];
    pegForest(b, y + 140, 5, 80, 60, 7, near(bumpers6.concat(sides6), 56));
    for (const [x, py] of bumpers6) b.bumper(x, py, 24);
    for (const [x, py] of sides6) b.bumper(x, py, 22, { kick: 800 });
    y += 480;

    // 결승 깔때기: 풍차 둘이 깔때기 가운데를 휘젓고, 끝에 마지막 풍차와 골인 구멍(finaleFunnel).
    const goalY = y + FINALE_HEIGHT;
    const height = goalY + 200;
    const finale = finaleFunnel(b, y, goalY);
    const gate = gatePlace(WIDTH / 2, goalY);
    const fy = (t) => y + (goalY - y) * t;
    const funnelBumpers = [
      [270, fy(0.09)],
      [530, fy(0.09)],
      [150, fy(0.17)],
      [650, fy(0.17)],
      [400, fy(0.24)],
      [180, fy(0.31)],
      [620, fy(0.31)],
      [400, fy(0.34)],
    ];
    // 깔때기 윗부분 핀 숲: 공이 천천히 내려오며 깔때기에 고인다(깔때기 벽 안쪽만).
    const wallX = (py) => ((gate.cx - gate.lipX) * (py - y)) / (gate.lipY - y);
    pegForest(b, fy(0.06), 7, 70, 55, 7, (x, py) => near(funnelBumpers, 56)(x, py) || x < wallX(py) + 40 || x > WIDTH - wallX(py) - 40);
    for (const [x, py] of funnelBumpers) b.bumper(x, py, 24);
    b.spinner(280, fy(0.42), 110, 2.2);
    b.spinner(520, fy(0.42), 110, -2.2);
    b.bomb(400, fy(0.52), 18, { cooldown: 2, blast: 180 });
    b.bumper(282, fy(0.56), 16, { kick: 750 });
    b.bumper(518, fy(0.56), 16, { kick: 750 });
    // 마지막 풍차 위 범퍼 둘과 폭탄: 풍차 앞에 고인 공을 되쳐서 마지막까지 순서가 바뀐다.
    b.bumper(325, goalY - 400, 16, { kick: 700 });
    b.bumper(475, goalY - 400, 16, { kick: 700 });
    b.bomb(400, goalY - 370, 14, { cooldown: 2.5, blast: 150, power: 750 });
    outerWalls(b, height);

    return {
      id: 'bumper-forest',
      name: '통통 범퍼 숲',
      width: WIDTH,
      height,
      spawn: { x: 150, y: 30, w: 500, h: 220 },
      goalY,
      finale,
      timeLimit: 240,
      theme: {
        bg: '#eaf7e4',
        wall: '#3f7d4e',
        accent: '#ff8a3d',
        peg: '#6fae6a',
        bumper: '#ff6f91',
        spinner: '#5b8def',
        slider: '#8e6cd8',
        bomb: '#3a3a46',
        goal: '#2d2d2d',
      },
      shapes: b.shapes,
    };
  }

  // ── 폭탄 공장 ──────────────────────────────────────────────
  // 폭탄이 깔린 작업실(넓은 방)과 움직이는 막대 문이 지키는 좁은 문(목)이 번갈아 나온다.
  // 문을 빠져나오면 바로 폭탄이 기다린다. 마지막은 한쪽으로 치우친 출하구 깔때기와 큰 풍차, 골인 구멍 위 마지막 풍차.
  function bombFactory() {
    const b = builder();
    const near = (list, d) => (x, y) => list.some(([bx, by]) => Math.hypot(x - bx, y - by) < d);
    const DOOR = 1.5; // 막대 문 기본 주기(초)

    // 1작업실: 핀 사이 폭탄 둘과 범퍼 셋.
    const room1 = [
      [250, 430],
      [550, 430],
      [400, 340],
      [110, 520],
      [690, 520],
    ];
    pegForest(b, 300, 5, 90, 60, 7, near(room1, 55));
    b.bomb(250, 430, 18);
    b.bomb(550, 430, 18);
    b.bumper(400, 340, 26);
    b.bumper(110, 520, 24);
    b.bumper(690, 520, 24);

    // 1문: 문 둘, 문마다 막대 문 → 아래 폭탄.
    let y = neck(b, 600, 120, 150, 80, [245, 555]);
    gateDoors(b, y - 55, [245, 555], 60, 32, DOOR);
    b.bomb(245, y + 50, 18);
    b.bomb(555, y + 50, 18);

    // 2작업실: 범퍼와 핀 아래, 벽 쪽 기울어진 움직이는 선반과 회전 막대 둘.
    b.bumper(400, y + 170, 28);
    b.bumper(400, y + 320, 22);
    pegForest(b, y + 140, 4, 100, 60, 7, near([[400, y + 170], [400, y + 320]], 50));
    b.slider(30, y + 370, 150, y + 405, 40, 0, 2.6);
    b.slider(770, y + 370, 650, y + 405, -40, 0, 2.6);
    b.spinner(280, y + 470, 90, 2.6);
    b.spinner(520, y + 470, 90, -2.6);
    y += 540;

    // 2문: 좁은 문 셋, 막대 문 셋 → 문 사이 아래 폭탄 둘.
    y = neck(b, y, 120, 130, 80, [165, 400, 635]);
    gateDoors(b, y - 55, [165, 400, 635], 50, 28, DOOR);
    b.bomb(280, y + 60, 18);
    b.bomb(520, y + 60, 18);

    // 3작업실: 폭탄 넷이 엇갈린 폭탄 밭과 범퍼.
    const room3 = [
      [160, y + 220],
      [400, y + 200],
      [640, y + 220],
      [280, y + 360],
      [520, y + 360],
    ];
    pegForest(b, y + 140, 5, 80, 65, 7, (x, py) => near(room3, 55)(x, py) || near([[400, y + 470]], 105)(x, py));
    b.bomb(160, y + 220, 18);
    b.bomb(640, y + 220, 18);
    b.bumper(400, y + 200, 28);
    b.bomb(280, y + 360, 18);
    b.bomb(520, y + 360, 18);
    b.spinner(400, y + 470, 85, -2.8);
    y += 520;

    // 3문: 문 둘(오른쪽으로 치우침), 막대 문.
    y = neck(b, y, 120, 150, 80, [255, 560]);
    gateDoors(b, y - 55, [255, 560], 60, 32, DOOR);

    // 4작업실: 범퍼·폭탄·핀 아래 가운데 회전 막대와 벽 쪽 움직이는 선반.
    const room4 = [
      [255, y + 110],
      [560, y + 110],
      [150, y + 230],
      [650, y + 230],
    ];
    pegForest(b, y + 170, 3, 90, 60, 7, near(room4, 55));
    b.bumper(255, y + 110, 24);
    b.bumper(560, y + 110, 24);
    b.bomb(150, y + 230, 18);
    b.bomb(650, y + 230, 18);
    b.spinner(400, y + 440, 125, 2.3);
    b.slider(30, y + 400, 170, y + 440, 50, 0, 2.2);
    b.slider(770, y + 400, 630, y + 440, -50, 0, 2.2);
    y += 530;

    // 4문: 좁은 문 셋, 막대 문 → 아래 범퍼와 폭탄.
    y = neck(b, y, 120, 130, 80, [170, 400, 630]);
    gateDoors(b, y - 55, [170, 400, 630], 50, 28, DOOR);
    b.bomb(400, y + 70, 18);
    b.bumper(200, y + 90, 22);
    b.bumper(600, y + 90, 22);

    // 5작업실: 촘촘한 핀 숲 가운데 폭탄, 아래 회전 막대 둘.
    pegForest(b, y + 170, 6, 70, 50, 7, near([[400, y + 290]], 50));
    b.bomb(400, y + 290, 18);
    b.spinner(160, y + 540, 105, -2.4);
    b.spinner(640, y + 540, 105, 2.4);
    y += 620;

    // 5문: 문 둘, 막대 문 → 아래 폭탄.
    y = neck(b, y, 120, 150, 80, [240, 560]);
    gateDoors(b, y - 55, [240, 560], 60, 32, DOOR);
    b.bomb(240, y + 50, 18);
    b.bomb(560, y + 50, 18);

    // 6작업실: 핀 숲과 범퍼, 아래 벽 쪽 움직이는 선반.
    const room6 = [
      [400, y + 200],
      [180, y + 300],
      [620, y + 300],
    ];
    pegForest(b, y + 140, 5, 80, 60, 7, near(room6, 55));
    for (const [x, py] of room6) b.bumper(x, py, 24);
    b.slider(30, y + 420, 170, y + 460, 50, 0, 2.4);
    b.slider(770, y + 420, 630, y + 460, -50, 0, 2.4);
    y += 520;

    // 6문: 좁은 문 셋(바위 위 범퍼 둘), 막대 문 → 문 사이 아래 폭탄 둘.
    b.bumper(282, y + 60, 16, { kick: 800 });
    b.bumper(518, y + 60, 16, { kick: 800 });
    y = neck(b, y, 120, 130, 80, [165, 400, 635]);
    gateDoors(b, y - 55, [165, 400, 635], 50, 28, DOOR);
    b.bomb(280, y + 60, 18);
    b.bomb(520, y + 60, 18);

    // 7작업실(포장실): 마지막 핀 숲과 범퍼 둘, 아래 서로 엇갈려 오가는 컨베이어 막대 둘.
    const room7 = [
      [260, y + 260],
      [540, y + 260],
    ];
    pegForest(b, y + 150, 4, 80, 60, 7, near(room7, 55));
    for (const [x, py] of room7) b.bumper(x, py, 26);
    b.slider(130, y + 400, 270, y + 400, 70, 0, 2.0);
    b.slider(530, y + 400, 670, y + 400, -70, 0, 2.0);
    y += 440;

    // 결승 깔때기(출하구): 오른쪽으로 치우친 골인 구멍과 마지막 풍차. 큰 풍차 하나가 깔때기 가운데를 휘젓고,
    // 그 아래 컨베이어 막대가 오가며, 깔때기 폭탄이 고인 공을 흩뜨린다.
    const goalY = y + FINALE_HEIGHT;
    const height = goalY + 200;
    const cx = 520;
    const finale = finaleFunnel(b, y, goalY, { cx });
    const gate = gatePlace(cx, goalY);
    const fy = (t) => y + (goalY - y) * t;
    // 깔때기 벽(마지막 풍차 집 위 끝까지)의 x
    const slope = (py) => (py - y) / (gate.lipY - y);
    const leftX = (py) => (cx - gate.lipX) * slope(py);
    const rightX = (py) => WIDTH - (WIDTH - cx - gate.lipX) * slope(py);
    const funnelBumpers = [
      [200, fy(0.15)],
      [620, fy(0.15)],
    ];
    // 풍차 옆 범퍼 둘과 폭탄: 풍차로 내려가는 공을 되쳐 순서를 섞는다.
    const sideBumpers = [
      [260, fy(0.37)],
      [640, fy(0.37)],
    ];
    const windmill = [450, fy(0.5)];
    const midBomb = [300, fy(0.43)];
    // 깔때기 핀 숲은 풍차 팔이 닿는 곳(풍차 중심에서 155 안)을 비우고 풍차 옆까지 내려온다.
    pegForest(
      b,
      fy(0.05),
      11,
      75,
      50,
      7,
      (x, py) =>
        near(funnelBumpers.concat(sideBumpers, [[420, fy(0.2)], midBomb]), 56)(x, py) ||
        near([windmill], 155)(x, py) ||
        x < leftX(py) + 40 ||
        x > rightX(py) - 40
    );
    for (const [x, py] of funnelBumpers) b.bumper(x, py, 24);
    b.bomb(420, fy(0.2), 18, { blast: 140, power: 700 });
    b.spinner(windmill[0], windmill[1], 130, 2.2, { arms: 3 });
    for (const [x, py] of sideBumpers) b.bumper(x, py, 16, { kick: 750 });
    b.bomb(midBomb[0], midBomb[1], 16, { cooldown: 2, blast: 170 });
    // 풍차 아래 컨베이어 막대: 좌우로 오가며 떨어지는 공을 받았다 놓는다.
    b.slider(425, fy(0.62), 545, fy(0.62), 65, 0, 2.2);
    b.bomb(cx - 40, fy(0.68), 16, { blast: 130, power: 650, cooldown: 3 });
    outerWalls(b, height);

    return {
      id: 'bomb-factory',
      name: '폭탄 공장',
      width: WIDTH,
      height,
      spawn: { x: 150, y: 30, w: 500, h: 220 },
      goalY,
      finale,
      timeLimit: 240,
      theme: {
        bg: '#f4ece1',
        wall: '#5b4a3f',
        accent: '#e8412c',
        peg: '#9b8574',
        bumper: '#f2b705',
        spinner: '#3d7ea6',
        slider: '#d9662b',
        bomb: '#26232b',
        goal: '#2b2b2b',
      },
      shapes: b.shapes,
    };
  }

  // ── 풍차 계곡 ──────────────────────────────────────────────
  // 넓은 들판(방)과 좁은 목이 번갈아 나온다. 목의 절반은 벽 없이 큰 풍차가 나란히 서서
  // 가로를 거의 막는 "풍차 관문"이고, 들판 아래에도 큰 풍차가 돈다.
  // 마지막은 허리가 잘록한 두 단 결승 깔때기에 큰 풍차가 위아래로 서고, 골인 구멍 위에 마지막 풍차가 돈다.
  function windmillValley() {
    const b = builder();
    const near = (list, d) => (x, y) => list.some(([bx, by]) => Math.hypot(x - bx, y - by) < d);
    // 벽 목(neck)과 같지만 문 사이 바위 꼭대기에 공을 가르는 핀을 얹는다.
    // kick을 주면 핀 대신 그 세기의 작은 범퍼를 얹어 공을 갈라 친다.
    function splitNeck(y, depth, gate, length, centers, kick) {
      const top = y + depth;
      for (let i = 0; i + 1 < centers.length; i++) {
        const l = centers[i] + gate / 2;
        const r = centers[i + 1] - gate / 2;
        if (kick) b.bumper((l + r) / 2, top - (r - l) * 0.45 - 16, 14, { kick });
        else b.peg((l + r) / 2, top - (r - l) * 0.45 - 12, 8);
      }
      return neck(b, y, depth, gate, length, centers);
    }

    // 1들판: 핀 숲과 범퍼, 가운데 폭탄.
    const field1 = [
      [400, 400],
      [150, 470],
      [650, 470],
    ];
    pegForest(b, 290, 5, 85, 60, 7, near(field1, 55));
    b.bomb(400, 400, 18);
    b.bumper(150, 470, 24);
    b.bumper(650, 470, 24);

    // 1관문: 큰 풍차 둘이 나란히 서로 반대로 돈다(가운데 틈과 양옆 틈).
    let y = 700;
    b.spinner(220, y, 150, 1.2, { arms: 3 });
    b.spinner(580, y, 150, -1.2, { arms: 3 });
    y += 150;

    // 2들판: 범퍼 고리와 폭탄 둘, 아래 가운데 큰 풍차.
    const field2 = [
      [400, y + 90],
      [220, y + 170],
      [580, y + 170],
      [400, y + 260],
    ];
    pegForest(b, y + 60, 4, 90, 60, 7, near(field2, 52));
    b.bumper(400, y + 90, 26);
    b.bomb(220, y + 170, 18);
    b.bomb(580, y + 170, 18);
    b.bumper(400, y + 260, 22);
    b.spinner(400, y + 420, 185, -1.0, { arms: 4 });
    y += 560;

    // 2목: 좁은 문 셋 → 아래 범퍼 둘.
    y = splitNeck(y, 120, 130, 80, [165, 400, 635]);
    b.bumper(280, y + 70, 22);
    b.bumper(520, y + 70, 22);

    // 3들판: 핀 숲 가운데 폭탄, 아래 풍차 셋이 계단처럼.
    pegForest(b, y + 140, 4, 80, 60, 7, near([[400, y + 230]], 50));
    b.bomb(400, y + 230, 18);
    b.spinner(170, y + 460, 125, 1.5, { arms: 2 });
    b.spinner(400, y + 560, 125, -1.3, { arms: 3 });
    b.spinner(630, y + 660, 125, 1.5, { arms: 2 });
    y += 820;

    // 3관문: 풍차 셋이 나란히(가운데가 반대로).
    b.spinner(140, y, 105, -1.6, { arms: 2 });
    b.spinner(400, y, 105, 1.4, { arms: 3 });
    b.spinner(660, y, 105, -1.6, { arms: 2 });
    y += 130;

    // 4들판: 범퍼와 핀, 폭탄.
    const field4 = [
      [200, y + 130],
      [600, y + 130],
      [400, y + 230],
    ];
    const sides4 = [
      [130, y + 330],
      [670, y + 330],
    ];
    pegForest(b, y + 60, 5, 80, 60, 7, (x, py) => near(field4.concat(sides4), 55)(x, py) || near([[400, y + 420]], 165)(x, py));
    b.bumper(200, y + 130, 26);
    b.bumper(600, y + 130, 26);
    b.bomb(400, y + 230, 18);
    for (const [x, py] of sides4) b.bumper(x, py, 22, { kick: 800 });
    b.spinner(400, y + 420, 145, 1.2, { arms: 4 });
    y += 560;

    // 4목: 문 둘(바위 위 범퍼) → 문마다 아래 범퍼.
    y = splitNeck(y, 120, 150, 80, [245, 555], 800);
    b.bumper(245, y + 70, 22);
    b.bumper(555, y + 70, 22);

    // 5들판: 핀 숲과 폭탄 둘.
    pegForest(b, y + 140, 5, 80, 60, 7, near([[260, y + 260], [540, y + 260]], 50));
    b.bomb(260, y + 260, 18);
    b.bomb(540, y + 260, 18);
    y += 480;

    // 5관문: 큰 풍차 둘(1관문보다 조금 작고 빠름).
    b.spinner(225, y, 140, -1.5, { arms: 3 });
    b.spinner(575, y, 140, 1.5, { arms: 3 });
    y += 140;

    // 6들판: 핀 숲과 범퍼, 아래 엇갈린 풍차 둘.
    const field6 = [
      [400, y + 140],
      [180, y + 220],
      [620, y + 220],
    ];
    const sides6 = [
      [120, y + 330],
      [680, y + 330],
    ];
    pegForest(b, y + 70, 5, 80, 60, 7, near(field6.concat(sides6), 55));
    for (const [x, py] of field6) b.bumper(x, py, 24);
    for (const [x, py] of sides6) b.bumper(x, py, 22, { kick: 800 });
    // 들판 아래: 엇갈려 도는 풍차 둘과 목 앞 범퍼 줄(풍차 둘이 같은 높이면 가로를 막아 좁은 목이 된다).
    b.spinner(270, y + 350, 125, 2.4, { arms: 3 });
    b.spinner(530, y + 480, 125, -2.4, { arms: 3 });
    b.bumper(690, y + 440, 20, { kick: 800 });
    for (const x of [130, 330, 670]) b.bumper(x, y + 548, 18, { kick: 800 });
    y += 580;

    // 6목: 좁은 문 셋(바위 위 범퍼 둘), 문마다 작은 풍차 회전문 → 가운데 문 아래 폭탄.
    // 풍차 팔 끝(두께 포함)이 문 기둥에 닿을 만큼 길어, 공이 팔 끝과 기둥 사이에 끼어 맴돌지 않고 팔에 실려 넘어간다.
    [170, 400, 630].forEach((x, i) => b.spinner(x, y + 160, 60, i % 2 ? -3.2 : 3.2, { arms: 3, door: true }));
    y = splitNeck(y, 120, 130, 80, [170, 400, 630], 800);
    b.bomb(400, y + 70, 18);
    b.bumper(250, y + 95, 16, { kick: 800 });
    b.bumper(550, y + 95, 16, { kick: 800 });

    // 7들판: 마지막 긴 핀 숲. 범퍼 셋과 폭탄, 아래 작은 풍차 둘.
    const field7 = [
      [250, y + 230],
      [550, y + 230],
      [400, y + 400],
      [170, y + 520],
      [630, y + 520],
    ];
    const sides7 = [
      [100, y + 360],
      [700, y + 360],
      [400, y + 600],
    ];
    pegForest(b, y + 150, 9, 80, 60, 7, near(field7.concat(sides7), 55));
    b.bumper(250, y + 230, 24);
    b.bumper(550, y + 230, 24);
    b.bomb(400, y + 400, 18);
    b.bumper(170, y + 520, 24);
    b.bumper(630, y + 520, 24);
    for (const [x, py] of sides7) b.bumper(x, py, 20, { kick: 800 });
    b.spinner(280, y + 690, 105, 3, { arms: 3 });
    b.spinner(520, y + 690, 105, -3, { arms: 3 });    y += 760;

    // 결승 깔때기: 위 그릇에서 허리(폭 300)로 모였다가 아래 그릇에서 다시 마지막 풍차 집으로 모인다.
    // 위 그릇에는 큰 4팔 풍차, 허리에는 3팔 풍차 회전문, 아래 그릇 끝에는 마지막 풍차(finaleFunnel)가 선다.
    const goalY = y + FINALE_HEIGHT;
    const height = goalY + 200;
    const finale = finaleFunnel(b, y, goalY, {
      waists: [
        { y: y + 520, left: 250, right: 550 },
        { y: y + 660, left: 255, right: 545 },
      ],
    });
    const upperX = (py) => (250 * (py - y)) / 520; // 위 그릇 왼쪽 벽 x
    const funnelBumpers = [
      [170, y + 150],
      [630, y + 150],
    ];
    // 위 그릇: 핀 숲이 큰 풍차를 둘러싸고(풍차 팔이 닿는 곳은 비움), 풍차 위 폭탄과 양옆 범퍼가
    // 고인 공을 되쳐 순서를 섞는다.
    const bowlToys = funnelBumpers.concat([
      [400, y + 150],
      [195, y + 260],
      [605, y + 260],
    ]);
    pegForest(
      b,
      y + 60,
      8,
      75,
      55,
      7,
      (x, py) =>
        near(bowlToys, 56)(x, py) || near([[400, y + 330]], 168)(x, py) || x < upperX(py) + 40 || x > WIDTH - upperX(py) - 40
    );
    for (const [x, py] of funnelBumpers) b.bumper(x, py, 24);
    b.bomb(400, y + 150, 16, { cooldown: 2, blast: 170 });
    b.bumper(195, y + 260, 16, { kick: 750 });
    b.bumper(605, y + 260, 16, { kick: 750 });
    b.spinner(400, y + 330, 150, 3.2, { arms: 4 });
    // 허리 회전문: 위 그릇에 고인 공을 아무렇게나 아래 그릇으로 쳐 넣는다.
    b.spinner(400, y + 600, 120, -3, { arms: 3 });
    b.bumper(265, y + 470, 12, { kick: 450 }); // 벽을 타고 허리로 내려오는 공을 회전문 쪽으로 되친다
    b.bumper(535, y + 470, 12, { kick: 450 });
    // 아래 그릇: 범퍼 둘과 폭탄이 공을 흩뜨리고, 그 아래 마지막 풍차가 공을 골인 구멍으로 실어 내린다.
    b.bumper(330, y + 780, 14, { kick: 700 });
    b.bumper(470, y + 780, 14, { kick: 700 });
    b.bomb(400, y + 790, 12, { cooldown: 2, blast: 130, power: 650 });
    outerWalls(b, height);

    return {
      id: 'windmill-valley',
      name: '풍차 계곡',
      width: WIDTH,
      height,
      spawn: { x: 150, y: 30, w: 500, h: 200 },
      goalY,
      finale,
      timeLimit: 240,
      theme: {
        bg: '#e6f1fb',
        wall: '#4b6a8c',
        accent: '#f6a623',
        peg: '#7f9bb8',
        bumper: '#e85d75',
        spinner: '#f0c419',
        slider: '#6c8ebf',
        bomb: '#2e3440',
        goal: '#1f2a36',
      },
      shapes: b.shapes,
    };
  }

  const list = [bumperForest(), bombFactory(), windmillValley()];

  function byId(id) {
    return list.find((m) => m.id === id) || null;
  }

  // 높이 y의 가로선에서 wall·slider(기준 위치)·spinner(회전 원의 현)를 뺀 빈 구간 중 가장 넓은 폭(0~width).
  // 원 구조물(peg·bumper·bomb)은 무시한다. 코스가 좁아졌다 넓어지는지 재는 도구.
  function passageWidth(map, y) {
    const width = map.width || WIDTH;
    const blocks = [];
    for (const s of map.shapes) {
      if (s.type === 'wall' || s.type === 'slider') {
        const top = Math.min(s.y1, s.y2);
        const bottom = Math.max(s.y1, s.y2);
        if (y < top || y > bottom) continue;
        if (s.y1 === s.y2) blocks.push([Math.min(s.x1, s.x2), Math.max(s.x1, s.x2)]);
        else {
          const x = s.x1 + ((s.x2 - s.x1) * (y - s.y1)) / (s.y2 - s.y1);
          blocks.push([x, x]);
        }
      } else if (s.type === 'spinner') {
        const dy = Math.abs(y - s.y);
        const length = s.length || 0;
        if (dy > length) continue;
        const half = Math.sqrt(length * length - dy * dy);
        blocks.push([s.x - half, s.x + half]);
      }
    }
    blocks.sort((a, b) => a[0] - b[0]);
    let best = 0;
    let free = 0; // 지금까지 막힌 구간의 오른쪽 끝
    for (const [a, b] of blocks) {
      const left = Math.max(0, Math.min(width, a));
      if (left > free) best = Math.max(best, left - free);
      free = Math.max(free, Math.min(width, b));
    }
    best = Math.max(best, width - free);
    return best;
  }

  return { WIDTH, TEMPO, SPINNER_TEMPO, GOAL_WIDTH, GATE_ARM, GATE_ARMS, GATE_CLEAR, GATE_SPEED, list, byId, passageWidth };
});
