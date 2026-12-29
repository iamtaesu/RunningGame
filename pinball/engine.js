// 행운볼 추첨 물리 엔진(화면 없음). 공은 원, 구조물은 선분·원이다.
// 브라우저(window.RouletteEngine)와 Node 테스트(require)가 같은 파일을 쓴다.
// 좌표 단위는 맵 단위(가로 800), y는 아래로 커진다. 무작위는 createRng만 쓴다.
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RouletteEngine = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // 빠르기(템포): 공 이름표를 눈으로 읽을 수 있게 전체를 TEMPO배로 느리게 돈다.
  // 속력·쳐내는 세기는 TEMPO배, 중력은 TEMPO²배, 주기·쿨다운은 1/TEMPO배라 공이 지나는 길의 모양은 그대로다.
  // 아래 기본값은 이미 TEMPO를 반영한 값이고, 맵(maps.js)은 설계값에 같은 TEMPO를 곱해 넘긴다.
  const TEMPO = 0.5;
  const FIXED_DT = 1 / 120;
  const MAX_SPEED = 500; // 최고 속력(맵 단위/초). 폭탄·범퍼에 맞아도 이보다 빨라지지 않는다
  const MAX_SUBSTEPS = 16;
  const DEFAULT_GRAVITY = 225; // 설계값 900 × TEMPO²
  const DEFAULT_BALL_R = 11;
  const BALL_RESTITUTION = 0.5;
  const REST_SPEED = 15; // 이보다 느리게 부딪히면 튀지 않고 멈춘다(바닥 떨림 방지)
  const SHAPE_CELL = 100;
  const SOLVER_ITERATIONS = 3;
  const TAU = Math.PI * 2;

  const SHAPE_DEFAULTS = {
    wall: { restitution: 0.4, thick: 0 },
    peg: { restitution: 0.5 },
    bumper: { restitution: 0.8, kick: 325 },
    spinner: { restitution: 0.5, arms: 2, length: 100, speed: 1, angle: 0, thick: 5 },
    slider: { restitution: 0.4, dx: 0, dy: 0, period: 4, phase: 0, thick: 0 },
    bomb: { blast: 160, power: 450, cooldown: 8, under: 0 }, // under: 터지는 힘의 가운데를 이만큼 아래에 둔다(공이 위로 날아간다)
    // 튕김판: 가운데 (x, y), 절반 길이 half. 위로 above·아래로 below 안에 공이 들어오면 0~delay초 뒤(시드 난수) 갑자기 튀어 올라 쳐올린다.
    launcher: { half: 50, above: 60, below: 40, kick: 450, cooldown: 7, delay: 4, rise: 60 },
  };
  const LAUNCH_SHOW = 0.6; // 튕김판이 튀어 올랐다가 제자리로 돌아오는 시간(초, 그리기용)

  function isNumber(value) {
    return typeof value === 'number' && Number.isFinite(value);
  }

  // ── 시드 난수 (mulberry32) ──────────────────────────────────

  // 32비트 정수 시드로 [0, 1) 수열을 낸다. 같은 시드면 같은 수열.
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

  // ── 구조물 모양 ──────────────────────────────────────────────

  // 구조물이 time 시각에 이루는 선분들. 선분형(wall·spinner·slider)만 값이 있다.
  // 각 선분은 {x1, y1, x2, y2}이다(그리기에서도 쓴다).
  function shapeSegments(shape, time) {
    const t = isNumber(time) ? time : 0;
    if (shape.type === 'wall') return [{ x1: shape.x1, y1: shape.y1, x2: shape.x2, y2: shape.y2 }];
    if (shape.type === 'slider') {
      const o = sliderOffset(shape, t);
      return [{ x1: shape.x1 + o.x, y1: shape.y1 + o.y, x2: shape.x2 + o.x, y2: shape.y2 + o.y }];
    }
    if (shape.type === 'spinner') {
      const base = spinnerAngle(shape, t);
      const out = [];
      for (let i = 0; i < shape.arms; i++) {
        const a = base + (i * TAU) / shape.arms;
        out.push({
          x1: shape.x,
          y1: shape.y,
          x2: shape.x + Math.cos(a) * shape.length,
          y2: shape.y + Math.sin(a) * shape.length,
        });
      }
      return out;
    }
    return [];
  }

  function spinnerAngle(shape, time) {
    return shape.angle + shape.speed * time;
  }

  // 움직이는 막대가 기준 위치에서 벗어난 양과 그 속도.
  function sliderOffset(shape, time) {
    const w = TAU / shape.period;
    const s = Math.sin(w * time + shape.phase);
    const c = Math.cos(w * time + shape.phase);
    return { x: shape.dx * s, y: shape.dy * s, vx: shape.dx * w * c, vy: shape.dy * w * c };
  }

  // 튕김판이 지금 제자리에서 올라간 높이(그리기용). 확 튀어 올랐다가 천천히 내려온다.
  function launcherRise(shape, time) {
    const age = isNumber(shape.firedAt) ? time - shape.firedAt : -1;
    if (age < 0 || age >= LAUNCH_SHOW) return 0;
    const up = LAUNCH_SHOW * 0.2;
    return shape.rise * (age < up ? age / up : 1 - (age - up) / (LAUNCH_SHOW - up));
  }

  // 구조물이 차지할 수 있는 가장 큰 사각형(움직임 포함).
  function shapeBounds(shape) {
    switch (shape.type) {
      case 'wall':
        return {
          minX: Math.min(shape.x1, shape.x2) - shape.thick,
          minY: Math.min(shape.y1, shape.y2) - shape.thick,
          maxX: Math.max(shape.x1, shape.x2) + shape.thick,
          maxY: Math.max(shape.y1, shape.y2) + shape.thick,
        };
      case 'slider': {
        const ax = Math.abs(shape.dx);
        const ay = Math.abs(shape.dy);
        return {
          minX: Math.min(shape.x1, shape.x2) - ax - shape.thick,
          minY: Math.min(shape.y1, shape.y2) - ay - shape.thick,
          maxX: Math.max(shape.x1, shape.x2) + ax + shape.thick,
          maxY: Math.max(shape.y1, shape.y2) + ay + shape.thick,
        };
      }
      case 'spinner': {
        const reach = shape.length + shape.thick;
        return { minX: shape.x - reach, minY: shape.y - reach, maxX: shape.x + reach, maxY: shape.y + reach };
      }
      default:
        return { minX: shape.x - shape.r, minY: shape.y - shape.r, maxX: shape.x + shape.r, maxY: shape.y + shape.r };
    }
  }

  // 구조물 표면이 가장 빨리 움직이는 속력(하위 단계 수 계산용).
  function shapeSurfaceSpeed(shape) {
    if (shape.type === 'spinner') return Math.abs(shape.speed) * (shape.length + shape.thick);
    if (shape.type === 'slider') return (TAU / shape.period) * Math.hypot(shape.dx, shape.dy);
    return 0;
  }

  function normalizeShape(def) {
    if (!def || typeof def !== 'object') throw new Error('구조물 정의가 없습니다');
    const defaults = SHAPE_DEFAULTS[def.type];
    if (!defaults) throw new Error('모르는 구조물 종류: ' + def.type);
    const shape = Object.assign({}, defaults, def);
    if (shape.id == null) throw new Error('구조물에 id가 없습니다');
    const need = shape.type === 'wall' || shape.type === 'slider' ? ['x1', 'y1', 'x2', 'y2'] : ['x', 'y'];
    if (shape.type === 'peg' || shape.type === 'bumper' || shape.type === 'bomb') need.push('r');
    for (const key of need) {
      if (!isNumber(shape[key])) throw new Error('구조물 ' + shape.id + '의 ' + key + '가 숫자가 아닙니다');
    }
    if (shape.type === 'spinner') shape.arms = Math.max(1, Math.floor(shape.arms));
    if (shape.type === 'slider' && !(shape.period > 0)) shape.period = SHAPE_DEFAULTS.slider.period;
    if (shape.type === 'bomb') {
      shape.armed = true;
      shape.rearmAt = 0;
    }
    if (shape.type === 'launcher') {
      shape.readyAt = 0; // 이때부터 다시 공을 기다린다
      shape.fireAt = null; // 튀어 오를 시각(공이 들어온 뒤에 정한다)
      shape.firedAt = null;
    }
    return shape;
  }

  // ── 월드 ─────────────────────────────────────────────────────

  function createWorld(options) {
    const opts = options || {};
    const width = isNumber(opts.width) ? opts.width : 800;
    const height = isNumber(opts.height) ? opts.height : null;
    const gravity = isNumber(opts.gravity) ? opts.gravity : DEFAULT_GRAVITY;
    const rng = createRng(isNumber(opts.seed) ? opts.seed : 1);

    const balls = [];
    const shapes = [];
    let time = 0;
    let acc = 0;
    let events = [];

    // 구조물 격자: 바뀔 때만 다시 만든다.
    let shapeGrid = null;
    let gridMargin = 0;
    let maxBallR = 0;
    let maxShapeSpeed = 0;

    function cellKey(cx, cy) {
      return cx + ',' + cy;
    }

    function buildShapeGrid() {
      shapeGrid = new Map();
      gridMargin = maxBallR + 2;
      maxShapeSpeed = 0;
      for (const shape of shapes) {
        maxShapeSpeed = Math.max(maxShapeSpeed, shapeSurfaceSpeed(shape));
        if (shape.type === 'bomb' || shape.type === 'launcher') continue; // 막지 않고 닿았는지만 따로 본다
        const b = shapeBounds(shape);
        const reach = gridMargin;
        const x0 = Math.floor((b.minX - reach) / SHAPE_CELL);
        const x1 = Math.floor((b.maxX + reach) / SHAPE_CELL);
        const y0 = Math.floor((b.minY - reach) / SHAPE_CELL);
        const y1 = Math.floor((b.maxY + reach) / SHAPE_CELL);
        for (let cx = x0; cx <= x1; cx++) {
          for (let cy = y0; cy <= y1; cy++) {
            const key = cellKey(cx, cy);
            let list = shapeGrid.get(key);
            if (!list) shapeGrid.set(key, (list = []));
            list.push(shape);
          }
        }
      }
    }

    function addBall(def) {
      const d = def || {};
      if (d.id == null) throw new Error('공에 id가 없습니다');
      if (balls.some((b) => b.id === d.id)) throw new Error('같은 id의 공이 있습니다: ' + d.id);
      const r = isNumber(d.r) && d.r > 0 ? d.r : DEFAULT_BALL_R;
      const ball = {
        id: d.id,
        x: isNumber(d.x) ? d.x : width / 2,
        y: isNumber(d.y) ? d.y : 0,
        vx: isNumber(d.vx) ? d.vx : 0,
        vy: isNumber(d.vy) ? d.vy : 0,
        r,
      };
      balls.push(ball);
      if (r > maxBallR) {
        maxBallR = r;
        shapeGrid = null;
      }
      return ball;
    }

    function removeBall(id) {
      const i = balls.findIndex((b) => b.id === id);
      if (i < 0) return false;
      balls.splice(i, 1);
      return true;
    }

    function addShape(def) {
      const shape = normalizeShape(def);
      if (shapes.some((s) => s.id === shape.id)) throw new Error('같은 id의 구조물이 있습니다: ' + shape.id);
      shapes.push(shape);
      shapeGrid = null;
      return shape;
    }

    function findBall(id) {
      return balls.find((b) => b.id === id) || null;
    }

    function nudge(id, vx, vy) {
      const ball = findBall(id);
      if (!ball) return false;
      ball.vx += isNumber(vx) ? vx : 0;
      ball.vy += isNumber(vy) ? vy : 0;
      clampSpeed(ball);
      return true;
    }

    function clampSpeed(ball) {
      const sp = Math.hypot(ball.vx, ball.vy);
      if (sp > MAX_SPEED) {
        const k = MAX_SPEED / sp;
        ball.vx *= k;
        ball.vy *= k;
      }
    }

    // 공을 법선 n 방향으로 밀어내고, 표면 속도(svx, svy) 기준 상대 속도로 반사한다.
    // 다가오던 중이면 법선 상대 속도(음수)를 돌려준다. 아니면 0.
    function resolveContact(ball, nx, ny, depth, svx, svy, restitution) {
      ball.x += nx * depth;
      ball.y += ny * depth;
      const rvx = ball.vx - svx;
      const rvy = ball.vy - svy;
      const vn = rvx * nx + rvy * ny;
      if (vn >= 0) return 0;
      const e = -vn < REST_SPEED ? 0 : restitution;
      ball.vx -= (1 + e) * vn * nx;
      ball.vy -= (1 + e) * vn * ny;
      return vn;
    }

    function collideSegment(ball, seg, thick, restitution, surfaceVel) {
      const ex = seg.x2 - seg.x1;
      const ey = seg.y2 - seg.y1;
      const len2 = ex * ex + ey * ey;
      let t = len2 > 0 ? ((ball.x - seg.x1) * ex + (ball.y - seg.y1) * ey) / len2 : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const px = seg.x1 + ex * t;
      const py = seg.y1 + ey * t;
      let dx = ball.x - px;
      let dy = ball.y - py;
      const dist = Math.hypot(dx, dy);
      const reach = ball.r + thick;
      if (dist >= reach) return false;
      let nx;
      let ny;
      if (dist > 1e-9) {
        nx = dx / dist;
        ny = dy / dist;
      } else if (len2 > 0) {
        // 중심이 선분 위에 있으면 위쪽을 향한 법선으로 낸다.
        const l = Math.sqrt(len2);
        nx = ey / l;
        ny = -ex / l;
        if (ny > 0) {
          nx = -nx;
          ny = -ny;
        }
      } else {
        nx = 0;
        ny = -1;
      }
      const sv = surfaceVel ? surfaceVel(px, py) : null;
      resolveContact(ball, nx, ny, reach - dist, sv ? sv.x : 0, sv ? sv.y : 0, restitution);
      return true;
    }

    function circleNormal(ball, cx, cy) {
      const dx = ball.x - cx;
      const dy = ball.y - cy;
      const dist = Math.hypot(dx, dy);
      if (dist > 1e-9) return { nx: dx / dist, ny: dy / dist, dist };
      return { nx: 0, ny: -1, dist: 0 };
    }

    function collideShape(ball, shape) {
      switch (shape.type) {
        case 'wall':
          collideSegment(ball, shape, shape.thick, shape.restitution, null);
          return;
        case 'slider': {
          const o = sliderOffset(shape, time);
          const seg = { x1: shape.x1 + o.x, y1: shape.y1 + o.y, x2: shape.x2 + o.x, y2: shape.y2 + o.y };
          collideSegment(ball, seg, shape.thick, shape.restitution, () => ({ x: o.vx, y: o.vy }));
          return;
        }
        case 'spinner': {
          const w = shape.speed;
          const surface = (px, py) => ({ x: -w * (py - shape.y), y: w * (px - shape.x) });
          for (const seg of shapeSegments(shape, time)) {
            collideSegment(ball, seg, shape.thick, shape.restitution, surface);
          }
          return;
        }
        case 'peg': {
          const c = circleNormal(ball, shape.x, shape.y);
          const reach = ball.r + shape.r;
          if (c.dist < reach) resolveContact(ball, c.nx, c.ny, reach - c.dist, 0, 0, shape.restitution);
          return;
        }
        case 'bumper': {
          const c = circleNormal(ball, shape.x, shape.y);
          const reach = ball.r + shape.r;
          if (c.dist >= reach) return;
          resolveContact(ball, c.nx, c.ny, reach - c.dist, 0, 0, shape.restitution);
          // 닿으면 바깥쪽 속력이 최소 kick이 되게 쳐낸다. 이미 그보다 빨리 멀어지는 중이면 그대로 둔다.
          const out = ball.vx * c.nx + ball.vy * c.ny;
          if (out < shape.kick) {
            ball.vx += (shape.kick - out) * c.nx;
            ball.vy += (shape.kick - out) * c.ny;
            clampSpeed(ball);
            events.push({
              type: 'bump',
              shapeId: shape.id,
              ballId: ball.id,
              x: shape.x + c.nx * shape.r,
              y: shape.y + c.ny * shape.r,
            });
          }
          return;
        }
        default:
      }
    }

    function explode(bomb, triggerBall) {
      bomb.armed = false;
      bomb.rearmAt = time + bomb.cooldown;
      events.push({ type: 'explode', shapeId: bomb.id, ballId: triggerBall.id, x: bomb.x, y: bomb.y });
      for (const ball of balls) {
        const dx = ball.x - bomb.x;
        const dy = ball.y - (bomb.y + bomb.under);
        const dist = Math.hypot(dx, dy);
        if (dist >= bomb.blast) continue;
        let nx;
        let ny;
        if (dist > 1e-9) {
          nx = dx / dist;
          ny = dy / dist;
        } else {
          const a = rng() * TAU;
          nx = Math.cos(a);
          ny = Math.sin(a);
        }
        const push = bomb.power * (1 - dist / bomb.blast);
        ball.vx += nx * push;
        ball.vy += ny * push;
        clampSpeed(ball);
      }
    }

    // 튕김판: 공을 밀어 옮기지 않고 속도만 위로 바꾼다(좁은 풍차 어귀에서 공이 벽을 뚫지 않게).
    function runLauncher(shape) {
      if (time < shape.readyAt) return;
      const inside = balls.filter(
        (b) => Math.abs(b.x - shape.x) <= shape.half + b.r && b.y >= shape.y - shape.above && b.y <= shape.y + shape.below
      );
      if (shape.fireAt === null) {
        if (inside.length) shape.fireAt = time + rng() * shape.delay;
        return;
      }
      if (time < shape.fireAt) return;
      shape.fireAt = null;
      if (!inside.length) return; // 그새 모두 빠져나갔으면 다음 공을 기다린다
      shape.firedAt = time;
      shape.readyAt = time + shape.cooldown;
      for (const ball of inside) {
        ball.vy = Math.min(ball.vy, -shape.kick * rng.range(0.75, 1));
        ball.vx += ((ball.x - shape.x) / shape.half) * shape.kick * 0.15;
        clampSpeed(ball);
      }
      events.push({ type: 'launch', shapeId: shape.id, x: shape.x, y: shape.y, count: inside.length });
    }

    function collideBalls() {
      if (balls.length < 2) return;
      const cell = maxBallR * 2;
      const grid = new Map();
      for (let i = 0; i < balls.length; i++) {
        const b = balls[i];
        const key = cellKey(Math.floor(b.x / cell), Math.floor(b.y / cell));
        let list = grid.get(key);
        if (!list) grid.set(key, (list = []));
        list.push(i);
      }
      for (let i = 0; i < balls.length; i++) {
        const a = balls[i];
        const cx = Math.floor(a.x / cell);
        const cy = Math.floor(a.y / cell);
        for (let ox = -1; ox <= 1; ox++) {
          for (let oy = -1; oy <= 1; oy++) {
            const list = grid.get(cellKey(cx + ox, cy + oy));
            if (!list) continue;
            for (const j of list) {
              if (j <= i) continue;
              const b = balls[j];
              let dx = b.x - a.x;
              let dy = b.y - a.y;
              const reach = a.r + b.r;
              const d2 = dx * dx + dy * dy;
              if (d2 >= reach * reach) continue;
              let dist = Math.sqrt(d2);
              if (dist < 1e-9) {
                // 완전히 겹치면 시드 난수 방향으로 떼어 낸다.
                const ang = rng() * TAU;
                dx = Math.cos(ang);
                dy = Math.sin(ang);
                dist = 1;
              }
              const depth = reach - (d2 < 1e-18 ? 0 : dist);
              const nx = dx / dist;
              const ny = dy / dist;
              const half = depth / 2;
              a.x -= nx * half;
              a.y -= ny * half;
              b.x += nx * half;
              b.y += ny * half;
              const vn = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny;
              if (vn < 0) {
                const e = -vn < REST_SPEED ? 0 : BALL_RESTITUTION;
                const j2 = ((1 + e) * vn) / 2;
                a.vx += j2 * nx;
                a.vy += j2 * ny;
                b.vx -= j2 * nx;
                b.vy -= j2 * ny;
              }
            }
          }
        }
      }
    }

    function keepInside(ball) {
      if (ball.x < ball.r) {
        ball.x = ball.r;
        if (ball.vx < 0) ball.vx = -ball.vx * 0.4;
      } else if (ball.x > width - ball.r) {
        ball.x = width - ball.r;
        if (ball.vx > 0) ball.vx = -ball.vx * 0.4;
      }
      if (height != null && ball.y > height - ball.r) {
        ball.y = height - ball.r;
        if (ball.vy > 0) ball.vy = -ball.vy * 0.4;
      }
    }

    function substep(h) {
      // 쿨다운이 끝난 폭탄을 다시 장전한다.
      for (const shape of shapes) {
        if (shape.type === 'bomb' && !shape.armed && time >= shape.rearmAt - 1e-9) shape.armed = true;
      }
      for (const ball of balls) {
        ball.prevX = ball.x;
        ball.prevY = ball.y;
        // gravityScale: 경기 규칙(race.js)이 앞서거나 뒤처진 공의 낙하를 늦추거나 당길 때 쓴다(없으면 1).
        ball.vy += gravity * (ball.gravityScale > 0 ? ball.gravityScale : 1) * h;
        clampSpeed(ball);
        ball.x += ball.vx * h;
        ball.y += ball.vy * h;
      }
      time += h;
      // 쌓인 공들이 서로·벽을 밀어 생기는 겹침을 몇 번 반복해 푼다. 벽이 마지막이라 벽을 뚫지 않는다.
      for (let iter = 0; iter < SOLVER_ITERATIONS; iter++) {
        collideBalls();
        for (const ball of balls) {
          const list = shapeGrid.get(cellKey(Math.floor(ball.x / SHAPE_CELL), Math.floor(ball.y / SHAPE_CELL)));
          if (list) for (const shape of list) collideShape(ball, shape);
          keepInside(ball);
        }
      }
      // 폭탄: 장전된 폭탄에 공이 닿으면 터진다(한 단계에 폭탄 하나당 한 번).
      for (const shape of shapes) {
        if (shape.type === 'launcher') runLauncher(shape);
        if (shape.type !== 'bomb' || !shape.armed) continue;
        for (const ball of balls) {
          const reach = shape.r + ball.r;
          const dx = ball.x - shape.x;
          const dy = ball.y - shape.y;
          if (dx * dx + dy * dy < reach * reach) {
            explode(shape, ball);
            break;
          }
        }
      }
      for (const ball of balls) {
        if (!isNumber(ball.x) || !isNumber(ball.y) || !isNumber(ball.vx) || !isNumber(ball.vy)) {
          ball.x = isNumber(ball.prevX) ? ball.prevX : width / 2;
          ball.y = isNumber(ball.prevY) ? ball.prevY : 0;
          ball.vx = 0;
          ball.vy = 0;
        }
        delete ball.prevX;
        delete ball.prevY;
      }
    }

    function fixedStep() {
      if (!shapeGrid) buildShapeGrid();
      let fastest = maxShapeSpeed;
      let minR = Infinity;
      for (const ball of balls) {
        fastest = Math.max(fastest, Math.hypot(ball.vx, ball.vy) + maxShapeSpeed);
        minR = Math.min(minR, ball.r);
      }
      // 한 하위 단계에 공이 반지름의 절반보다 많이 움직이지 않게 나눈다.
      // 중력으로 이번 단계에 더 빨라질 몫도 미리 넣는다.
      fastest += Math.abs(gravity) * FIXED_DT;
      const n = balls.length
        ? Math.min(MAX_SUBSTEPS, Math.max(1, Math.ceil((Math.min(fastest, MAX_SPEED + maxShapeSpeed) * FIXED_DT) / (minR * 0.5))))
        : 1;
      for (let i = 0; i < n; i++) substep(FIXED_DT / n);
    }

    // dt초를 1/120초 단위로 진행한다. 남는 시간은 다음 호출로 넘긴다.
    function step(dt) {
      events = [];
      if (isNumber(dt) && dt > 0) acc += dt;
      while (acc >= FIXED_DT - 1e-9) {
        acc -= FIXED_DT;
        fixedStep();
      }
      if (acc < 0) acc = 0;
      return events;
    }

    return {
      width,
      height,
      gravity,
      rng,
      balls,
      shapes,
      get time() {
        return time;
      },
      addBall,
      removeBall,
      addShape,
      findBall,
      nudge,
      step,
    };
  }

  return {
    TEMPO,
    FIXED_DT,
    MAX_SPEED,
    DEFAULT_GRAVITY,
    DEFAULT_BALL_R,
    createRng,
    createWorld,
    launcherRise,
    shapeSegments,
    spinnerAngle,
    sliderOffset,
  };
});
