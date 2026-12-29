// 행운볼 추첨 그리기: 캔버스 2D로 맵·공·결승선·미니맵·효과를 그리고 카메라를 움직인다.
// 브라우저(window.RouletteRender, RouletteEngine 다음에 싣는다)와 Node 테스트(require)가 같은 파일을 쓴다.
// 무작위(효과 입자·화면 흔들림)는 엔진의 createRng만 쓴다.
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./engine.js'));
  else root.RouletteRender = factory(root.RouletteEngine);
})(typeof self !== 'undefined' ? self : this, function (Engine) {
  'use strict';

  const TAU = Math.PI * 2;
  const CAMERA_ANCHOR = 0.4; // 대상 공을 화면 세로 40% 지점에 둔다
  const CAMERA_RATE = 2.5; // 클수록 빨리 따라간다(1/초)
  const MAX_PARTICLES = 320; // 효과 입자 상한(폭탄이 연달아 터져도 이 이상 늘지 않는다)
  const MAX_FLASHES = 8;
  const MAX_SHAKE = 18; // 화면 흔들림 최대 폭(맵 단위)
  const BUMP_GLOW = 0.18; // 범퍼가 맞고 커졌다 돌아오는 시간(초)
  const EXPLODE_PARTICLES = 26;
  const LAUNCH_PARTICLES = 14;
  const FINISH_PARTICLES = 14;
  const BUMP_PARTICLES = 3;
  const PARTICLE_GRAVITY = 700;
  const OVERTAKE_TEXT = '역전!';
  const OVERTAKE_LIFE = 1.2; // "역전!" 표시가 떠 있는 시간(그리기 dt 기준 초, 슬로모션 중이면 시뮬레이션 초)
  const WINNER_LIFE = 2.6; // 당첨 순간 발표("1위 ○○!"·"당첨 ○○!")가 떠 있는 시간(초)
  const BANNER_FIT = 0.92; // 발표 글은 본 화면 폭의 이 비율 안에 들어가게 글자를 줄인다(긴 이름)
  const FONT = 'system-ui, -apple-system, "Segoe UI", "Apple SD Gothic Neo", "Malgun Gothic", sans-serif';

  const DEFAULT_THEME = {
    bg: '#f2f2f2',
    wall: '#444a55',
    accent: '#ff8a3d',
    peg: '#8a8f99',
    bumper: '#ff6f91',
    spinner: '#5b8def',
    slider: '#8e6cd8',
    bomb: '#2e2e36',
    goal: '#222222',
  };

  function isNumber(value) {
    return typeof value === 'number' && Number.isFinite(value);
  }

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  // ── 순수 함수 ────────────────────────────────────────────────

  // 공 번호별 색. 황금각으로 색상을 돌려 인접 번호끼리 겹치지 않는다.
  function colorFor(index) {
    const i = isNumber(index) ? Math.floor(Math.abs(index)) : 0;
    const hue = (i * 137.508) % 360;
    // 밝기를 세 단계로 번갈아 비슷한 색상도 구분되게 한다.
    const light = [52, 44, 60][i % 3];
    return 'hsl(' + hue.toFixed(1) + ', 78%, ' + light + '%)';
  }

  // 카메라 위쪽 y(맵 단위). 대상 공을 화면 세로 40% 지점에 두도록 부드럽게 따라가고
  // 맵 위·아래 끝을 넘지 않는다. currentY가 없으면 곧바로 목표 위치를 낸다.
  function cameraY(opts) {
    const o = opts || {};
    const scale = isNumber(o.scale) && o.scale > 0 ? o.scale : 1;
    const viewMap = (isNumber(o.viewHeight) && o.viewHeight > 0 ? o.viewHeight : 0) / scale;
    const maxY = Math.max(0, (isNumber(o.mapHeight) ? o.mapHeight : 0) - viewMap);
    const hasCurrent = isNumber(o.currentY);
    if (!isNumber(o.targetY)) return clamp(hasCurrent ? o.currentY : 0, 0, maxY);
    const desired = clamp(o.targetY - viewMap * CAMERA_ANCHOR, 0, maxY);
    if (!hasCurrent) return desired;
    const dt = isNumber(o.dt) && o.dt > 0 ? o.dt : 0;
    const k = 1 - Math.exp(-CAMERA_RATE * dt);
    return clamp(o.currentY + (desired - o.currentY) * k, 0, maxY);
  }

  // 당첨 순간 발표 글. 1등 우선이면 "1위 ○○!", 꼴등 우선이면 "당첨 ○○!".
  function winnerText(direction, name) {
    return (direction === 'last' ? '당첨 ' : '1위 ') + String(name == null ? '' : name) + '!';
  }

  // 이 도착(finish 이벤트)으로 당첨(1위)이 정해졌는지. 1등 우선이면 첫 공 도착(place 1),
  // 꼴등 우선이면 마지막 공 도착(place = 공 수).
  function decidesWinner(ev, direction, total) {
    if (!ev || ev.type !== 'finish' || !isNumber(ev.place)) return false;
    return direction === 'last' ? isNumber(total) && ev.place === total : ev.place === 1;
  }

  // ── 효과 ─────────────────────────────────────────────────────

  // 이벤트(bump, explode, finish)를 받아 효과를 쌓고 update(dt)로 시간에 따라 없앤다.
  // explode는 {x, y, blast?}, finish는 {x, y}(그리기가 마지막 공 위치를 붙여 준다)를 쓴다.
  function createEffects(options) {
    const opts = options || {};
    const maxParticles = isNumber(opts.maxParticles) && opts.maxParticles >= 0 ? Math.floor(opts.maxParticles) : MAX_PARTICLES;
    const rng = Engine.createRng(isNumber(opts.seed) ? opts.seed : 0x5eed);
    const particles = [];
    const flashes = [];
    const bumps = new Map(); // shapeId → 남은 시간
    let shake = 0;
    let banner = null; // "역전!"·당첨 발표 {text, age, life, winner}. 입자가 아니라 글자 하나라 입자 상한과 무관하다.

    function spawn(p) {
      particles.push(p);
      if (particles.length > maxParticles) particles.splice(0, particles.length - maxParticles);
    }

    function burst(x, y, count, speedMin, speedMax, lifeMin, lifeMax, size, colorOf, up) {
      for (let i = 0; i < count; i++) {
        const a = up ? -Math.PI * rng.range(0.1, 0.9) : rng() * TAU;
        const sp = rng.range(speedMin, speedMax);
        const life = rng.range(lifeMin, lifeMax);
        spawn({
          x,
          y,
          vx: Math.cos(a) * sp,
          vy: Math.sin(a) * sp,
          age: 0,
          life,
          size: size * rng.range(0.6, 1.2),
          color: colorOf(i),
          spin: rng.range(-8, 8),
        });
      }
    }

    function add(ev) {
      if (!ev || typeof ev !== 'object') return;
      if (ev.type === 'bump') {
        if (ev.shapeId != null) bumps.set(ev.shapeId, BUMP_GLOW);
        if (isNumber(ev.x) && isNumber(ev.y)) {
          burst(ev.x, ev.y, BUMP_PARTICLES, 80, 200, 0.15, 0.3, 3, () => '#fff7c2', false);
        }
      } else if (ev.type === 'explode') {
        if (!isNumber(ev.x) || !isNumber(ev.y)) return;
        const radius = isNumber(ev.blast) && ev.blast > 0 ? ev.blast : 160;
        flashes.push({ x: ev.x, y: ev.y, radius, age: 0, life: 0.35 });
        if (flashes.length > MAX_FLASHES) flashes.splice(0, flashes.length - MAX_FLASHES);
        const debris = ['#ffd23f', '#ff8a3d', '#e8412c', '#3a3a46'];
        burst(ev.x, ev.y, EXPLODE_PARTICLES, 200, 620, 0.5, 1.1, 5, (i) => debris[i % debris.length], false);
        shake = Math.min(MAX_SHAKE, shake + 12);
      } else if (ev.type === 'launch') {
        if (!isNumber(ev.x) || !isNumber(ev.y)) return;
        burst(ev.x, ev.y, LAUNCH_PARTICLES, 200, 460, 0.3, 0.7, 4, (i) => (i % 2 ? '#ffffff' : '#ffd23f'), false);
        shake = Math.min(MAX_SHAKE, shake + 6);
      } else if (ev.type === 'finish') {
        if (!isNumber(ev.x) || !isNumber(ev.y)) return;
        const base = isNumber(ev.ballId) ? ev.ballId : 0;
        burst(ev.x, ev.y, FINISH_PARTICLES, 150, 380, 0.6, 1.2, 4, (i) => colorFor(base + i * 7), true);
      } else if (ev.type === 'overtake-slow') {
        // 역전 슬로모션이 막 걸렸다: "역전!"을 짧게 띄운다(이미 떠 있으면 처음부터). 당첨 발표 중이면 가리지 않는다.
        if (banner && banner.winner) return;
        banner = { text: OVERTAKE_TEXT, age: 0, life: OVERTAKE_LIFE };
      } else if (ev.type === 'winner') {
        // 당첨이 정해진 순간: "역전!"과 같은 방식으로 더 오래 띄운다.
        if (typeof ev.text !== 'string' || !ev.text) return;
        banner = { text: ev.text, age: 0, life: WINNER_LIFE, winner: true };
      }
    }

    function update(dt) {
      const h = isNumber(dt) && dt > 0 ? dt : 0;
      if (!h) return;
      let w = 0;
      for (let i = 0; i < particles.length; i++) {
        const p = particles[i];
        p.age += h;
        if (p.age >= p.life) continue;
        p.vy += PARTICLE_GRAVITY * h;
        p.vx *= 1 - Math.min(1, 1.5 * h);
        p.x += p.vx * h;
        p.y += p.vy * h;
        particles[w++] = p;
      }
      particles.length = w;
      w = 0;
      for (let i = 0; i < flashes.length; i++) {
        const f = flashes[i];
        f.age += h;
        if (f.age < f.life) flashes[w++] = f;
      }
      flashes.length = w;
      for (const [id, left] of bumps) {
        if (left - h <= 0) bumps.delete(id);
        else bumps.set(id, left - h);
      }
      shake *= Math.exp(-8 * h);
      if (shake < 0.3) shake = 0;
      if (banner) {
        banner.age += h;
        if (banner.age >= banner.life) banner = null;
      }
    }

    // 이번 프레임의 화면 흔들림 이동량(맵 단위).
    function shakeOffset() {
      if (!shake) return { x: 0, y: 0 };
      return { x: (rng() * 2 - 1) * shake, y: (rng() * 2 - 1) * shake };
    }

    // 범퍼가 맞은 정도 0~1(1이면 방금 맞음).
    function bumpLevel(shapeId) {
      const left = bumps.get(shapeId);
      return left ? left / BUMP_GLOW : 0;
    }

    function clear() {
      particles.length = 0;
      flashes.length = 0;
      bumps.clear();
      shake = 0;
      banner = null;
    }

    return {
      maxParticles,
      particles,
      flashes,
      add,
      update,
      shakeOffset,
      bumpLevel,
      clear,
      get shake() {
        return shake;
      },
      get banner() {
        return banner;
      },
      get active() {
        return particles.length + flashes.length + bumps.size > 0 || shake > 0 || !!banner;
      },
    };
  }

  // ── 그리기 ───────────────────────────────────────────────────

  // 공의 이름 글씨 크기(맵 단위).
  const LABEL_SIZE = 13;

  // canvas: width/height(장치 픽셀)와 getContext('2d')를 가진 캔버스.
  // options: {context, minimap(기본 true), seed, maxParticles}
  function createRenderer(canvas, options) {
    const opts = options || {};
    if (!canvas) throw new Error('캔버스가 없습니다');
    const ctx = opts.context || (canvas.getContext && canvas.getContext('2d'));
    if (!ctx) throw new Error('캔버스 2D 문맥을 얻지 못했습니다');
    const showMinimap = opts.minimap !== false;
    const effects = createEffects({ seed: opts.seed, maxParticles: opts.maxParticles });

    let map = null;
    let theme = DEFAULT_THEME;
    let shapesById = new Map();
    let camY = null;
    let lastTargetY = null;
    let wasOvertake = false; // 지난 프레임이 역전 슬로모션 중이었는지
    let bannerBox = null; // 마지막으로 그린 발표 글 {text, x, y, w, h, size, winner}(캔버스 픽셀, 없으면 null)
    const lastPos = new Map(); // 공 id → 마지막으로 본 위치(도착 효과 자리)

    function setMap(next) {
      map = next || null;
      theme = Object.assign({}, DEFAULT_THEME, (map && map.theme) || {});
      shapesById = new Map(((map && map.shapes) || []).map((s) => [s.id, s]));
      camY = null;
      lastTargetY = null;
      wasOvertake = false;
      bannerBox = null;
      lastPos.clear();
      effects.clear();
    }

    // 캔버스 크기에 맞춘 배치. 맵 가로는 미니맵을 뺀 폭에 맞추고, 미니맵은 오른쪽 가장자리에 세로로 둔다.
    function layout() {
      const width = Math.max(1, canvas.width || 0);
      const height = Math.max(1, canvas.height || 0);
      const mapW = (map && map.width) || 800;
      const mapH = (map && map.height) || height;
      let mini = null;
      let mainWidth = width;
      if (showMinimap) {
        const pad = Math.max(4, Math.round(Math.min(width, height) * 0.012));
        const maxW = Math.max(16, width * 0.12);
        let s = (height - pad * 2) / mapH;
        if (mapW * s > maxW) s = maxW / mapW;
        const w = mapW * s;
        const h = mapH * s;
        mini = { x: width - pad - w, y: pad, w, h, scale: s, pad };
        mainWidth = Math.max(1, width - w - pad * 2);
      }
      const scale = mainWidth / mapW;
      return { width, height, mainWidth, scale, viewHeight: height / scale, minimap: mini };
    }

    // 이벤트를 받아 효과를 쌓는다. finish에는 공의 마지막 위치를, explode에는 폭발 반경을 붙인다.
    function handle(events) {
      if (!Array.isArray(events)) return;
      for (const ev of events) {
        if (!ev) continue;
        if (ev.type === 'finish') {
          const p = lastPos.get(ev.ballId);
          const goalY = map && isNumber(map.goalY) ? map.goalY : p ? p.y : 0;
          effects.add({ type: 'finish', ballId: ev.ballId, x: p ? p.x : ((map && map.width) || 800) / 2, y: goalY });
        } else if (ev.type === 'explode') {
          const shape = shapesById.get(ev.shapeId);
          effects.add(Object.assign({}, ev, { blast: shape ? shape.blast : ev.blast }));
        } else if (ev.type === 'bump') {
          effects.add(ev);
        }
      }
    }

    // ── 맵 구조물 ──

    function line(x1, y1, x2, y2) {
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    }

    function circle(x, y, r) {
      ctx.beginPath();
      ctx.arc(x, y, r, 0, TAU);
      ctx.fill();
    }

    function shapeVisible(s, top, bottom) {
      let minY;
      let maxY;
      if (s.type === 'wall' || s.type === 'slider') {
        const dy = Math.abs(s.dy || 0);
        minY = Math.min(s.y1, s.y2) - dy;
        maxY = Math.max(s.y1, s.y2) + dy;
      } else {
        const reach = s.type === 'spinner' ? s.length || 0 : s.type === 'launcher' ? s.rise : s.r || 0;
        minY = s.y - reach;
        maxY = s.y + reach;
      }
      return maxY >= top - 20 && minY <= bottom + 20;
    }

    function drawShape(s, time) {
      ctx.lineCap = 'round';
      switch (s.type) {
        case 'wall':
          ctx.strokeStyle = theme.wall;
          ctx.lineWidth = Math.max(5, (s.thick || 0) * 2);
          line(s.x1, s.y1, s.x2, s.y2);
          return;
        case 'slider':
          ctx.strokeStyle = theme.slider;
          ctx.lineWidth = Math.max(8, (s.thick || 0) * 2);
          for (const seg of Engine.shapeSegments(s, time)) line(seg.x1, seg.y1, seg.x2, seg.y2);
          return;
        case 'launcher': {
          // 튕김판: 쉴 때는 어귀에 흐리게 걸쳐 있고(공이 지나간다), 칠 때 또렷해지며 확 튀어 오른다.
          const rise = Engine.launcherRise(s, time);
          ctx.globalAlpha = rise > 0 ? 1 : 0.4;
          ctx.strokeStyle = theme.launcher || theme.accent;
          if (rise > 0) {
            ctx.lineWidth = 4;
            for (const x of [-0.5, 0.5]) line(s.x + x * s.half, s.y, s.x + x * s.half, s.y - rise);
          }
          ctx.lineWidth = 10;
          line(s.x - s.half, s.y - rise, s.x + s.half, s.y - rise);
          ctx.globalAlpha = 1;
          return;
        }
        case 'spinner': {
          ctx.strokeStyle = theme.spinner;
          ctx.lineWidth = Math.max(8, (s.thick || 0) * 2);
          for (const seg of Engine.shapeSegments(s, time)) line(seg.x1, seg.y1, seg.x2, seg.y2);
          ctx.fillStyle = theme.wall;
          circle(s.x, s.y, Math.max(6, (s.thick || 5) * 1.6));
          return;
        }
        case 'peg':
          ctx.fillStyle = theme.peg;
          circle(s.x, s.y, s.r);
          return;
        case 'bumper': {
          const k = effects.bumpLevel(s.id);
          const r = s.r * (1 + 0.25 * k);
          ctx.fillStyle = theme.bumper;
          circle(s.x, s.y, r);
          ctx.fillStyle = k > 0 ? 'rgba(255,255,255,' + (0.25 + 0.55 * k).toFixed(3) + ')' : 'rgba(255,255,255,0.25)';
          circle(s.x, s.y, r * 0.55);
          return;
        }
        case 'bomb': {
          const armed = s.armed !== false;
          ctx.globalAlpha = armed ? 1 : 0.3;
          ctx.fillStyle = theme.bomb;
          circle(s.x, s.y, s.r);
          // 심지
          ctx.strokeStyle = theme.wall;
          ctx.lineWidth = 3;
          const fx = s.x + s.r * 0.55;
          const fy = s.y - s.r * 0.85;
          line(s.x + s.r * 0.35, s.y - s.r * 0.6, fx, fy);
          if (armed) {
            // 장전 시 심지 끝이 깜빡인다.
            const blink = 0.5 + 0.5 * Math.sin(time * 14 + (s.x + s.y) * 0.01);
            ctx.fillStyle = blink > 0.5 ? '#ffd23f' : theme.accent;
            circle(fx, fy, 3 + 3 * blink);
          }
          ctx.globalAlpha = 1;
          return;
        }
        default:
      }
    }

    // 체크무늬 결승선.
    function drawGoal(goalY, mapW) {
      const size = 20;
      const cols = Math.ceil(mapW / size);
      for (let row = 0; row < 2; row++) {
        for (let col = 0; col < cols; col++) {
          ctx.fillStyle = (row + col) % 2 ? '#ffffff' : theme.goal;
          ctx.fillRect(col * size, goalY + row * size, Math.min(size, mapW - col * size), size);
        }
      }
    }

    function drawBall(b) {
      const color = colorFor(isNumber(b.color) ? b.color : b.id);
      ctx.fillStyle = color;
      circle(b.x, b.y, b.r);
      ctx.strokeStyle = 'rgba(0,0,0,0.45)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(b.x, b.y, b.r, 0, TAU);
      ctx.stroke();
    }

    // 이름표 자리(맵 단위 사각형). 글자 폭은 measureText가 있으면 재고, 없으면 글자 수로 어림한다.
    // 오른쪽 맵 끝을 넘으면 공 왼쪽에 놓는다(left: true).
    function labelBox(b, mapW) {
      const text = String(b.name);
      const measured = typeof ctx.measureText === 'function' ? ctx.measureText(text) : null;
      const w = measured && isNumber(measured.width) && measured.width > 0 ? measured.width : text.length * LABEL_SIZE;
      const h = LABEL_SIZE * 1.25;
      const left = b.x + b.r + 4 + w > mapW;
      const x = left ? b.x - b.r - 4 - w : b.x + b.r + 4;
      return { x: x - 2, y: b.y - h / 2, w: w + 4, h, left };
    }

    function overlaps(a, list) {
      for (const o of list) {
        if (a.x < o.x + o.w && o.x < a.x + a.w && a.y < o.y + o.h && o.y < a.y + a.h) return true;
      }
      return false;
    }

    // 이름표가 서로 겹치면 읽을 수 없으므로, 따라가는 공 → 앞선(아래쪽) 공 순서로 놓고 겹치는 이름표는 건너뛴다.
    function drawLabels(balls, targetId, mapW) {
      const order = balls.filter((b) => b.name != null).sort((a, b) => {
        if (a.id === targetId) return -1;
        if (b.id === targetId) return 1;
        return b.y - a.y || a.id - b.id;
      });
      const placed = [];
      for (const b of order) {
        const box = labelBox(b, mapW);
        if (b.id !== targetId && overlaps(box, placed)) continue;
        placed.push(box);
        drawLabel(b, b.id === targetId, box.left);
      }
      ctx.textAlign = 'left';
    }

    function drawLabel(b, highlight, left) {
      if (b.name == null) return;
      const text = String(b.name);
      ctx.textAlign = left ? 'right' : 'left';
      const x = left ? b.x - b.r - 4 : b.x + b.r + 4;
      const y = b.y;
      ctx.lineWidth = 3.5;
      ctx.strokeStyle = 'rgba(255,255,255,0.9)';
      ctx.strokeText(text, x, y);
      ctx.fillStyle = highlight ? '#d6261c' : '#1d1d24';
      ctx.fillText(text, x, y);
    }

    function drawEffects() {
      for (const f of effects.flashes) {
        const k = 1 - f.age / f.life;
        ctx.globalAlpha = 0.55 * k;
        ctx.fillStyle = '#fff3b0';
        circle(f.x, f.y, f.radius * (0.4 + 0.6 * (1 - k)));
        ctx.globalAlpha = 0.8 * k;
        ctx.fillStyle = '#ffffff';
        circle(f.x, f.y, f.radius * 0.25);
      }
      for (const p of effects.particles) {
        ctx.globalAlpha = Math.max(0, 1 - p.age / p.life);
        ctx.fillStyle = p.color;
        ctx.fillRect(p.x - p.size / 2, p.y - p.size / 2, p.size, p.size);
      }
      ctx.globalAlpha = 1;
    }

    // "역전!" 표시: 본 화면 위쪽 가운데에 큰 글씨. 처음에 살짝 커졌다가 끝에서 흐려진다(픽셀 좌표).
    // 당첨 발표("1위 ○○!")도 같은 방식으로 그리고, 긴 이름이면 본 화면 폭 안에 들어가게 글자를 줄인다.
    function drawBanner(L) {
      const b = effects.banner;
      bannerBox = null;
      if (!b) return;
      const k = b.age / b.life;
      const alpha = k < 0.75 ? 1 : Math.max(0, (1 - k) / 0.25);
      const pop = k < 0.15 ? 1 + 0.35 * (1 - k / 0.15) : 1;
      let size = Math.max(18, Math.round(Math.min(L.mainWidth * 0.12, L.height * 0.11) * pop));
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = alpha;
      ctx.font = '900 ' + size + 'px ' + FONT;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const measure = () => {
        const m = typeof ctx.measureText === 'function' ? ctx.measureText(b.text) : null;
        return m && isNumber(m.width) && m.width > 0 ? m.width : b.text.length * size * 0.9;
      };
      let w = measure();
      const room = L.mainWidth * BANNER_FIT;
      if (w > room) {
        size = Math.max(12, Math.floor((size * room) / w));
        ctx.font = '900 ' + size + 'px ' + FONT;
        w = Math.min(measure(), room);
      }
      const x = L.mainWidth / 2;
      const y = L.height * 0.16;
      bannerBox = { text: b.text, x: x - w / 2, y: y - size * 0.6, w, h: size * 1.2, size, winner: !!b.winner };
      ctx.lineWidth = Math.max(3, size * 0.12);
      ctx.strokeStyle = 'rgba(29,29,36,0.85)';
      ctx.strokeText(b.text, x, y);
      ctx.fillStyle = '#ffd23f';
      ctx.fillText(b.text, x, y);
      ctx.globalAlpha = 1;
      ctx.textAlign = 'left';
    }

    function drawMinimap(L, balls, top, targetId) {
      const m = L.minimap;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = 'rgba(255,255,255,0.85)';
      ctx.fillRect(m.x - 2, m.y - 2, m.w + 4, m.h + 4);
      ctx.fillStyle = theme.bg;
      ctx.fillRect(m.x, m.y, m.w, m.h);
      // 맵 좌표로 그린다.
      ctx.setTransform(m.scale, 0, 0, m.scale, m.x, m.y);
      const px = 1 / m.scale; // 미니맵 1픽셀의 맵 단위 길이
      ctx.lineCap = 'round';
      ctx.strokeStyle = theme.wall;
      ctx.lineWidth = 1.5 * px;
      for (const s of map.shapes) {
        if (s.type === 'wall') line(s.x1, s.y1, s.x2, s.y2);
      }
      for (const s of map.shapes) {
        if (s.type === 'bumper') ctx.fillStyle = theme.bumper;
        else if (s.type === 'bomb') ctx.fillStyle = theme.bomb;
        else if (s.type === 'spinner') ctx.fillStyle = theme.spinner;
        else continue;
        const r = Math.max(s.type === 'spinner' ? s.length * 0.5 : s.r, 2 * px);
        circle(s.x, s.y, r);
      }
      if (isNumber(map.goalY)) {
        ctx.fillStyle = theme.goal;
        ctx.fillRect(0, map.goalY, map.width || 800, 3 * px);
      }
      for (const b of balls) {
        ctx.fillStyle = colorFor(isNumber(b.color) ? b.color : b.id);
        circle(b.x, b.y, Math.max(b.r, (b.id === targetId ? 3.5 : 2.2) * px));
      }
      // 지금 보이는 영역 상자(픽셀 좌표).
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      const boxY = m.y + top * m.scale;
      const boxH = Math.min(m.h - (boxY - m.y), L.viewHeight * m.scale);
      ctx.strokeStyle = theme.accent;
      ctx.lineWidth = 2;
      ctx.strokeRect(m.x, boxY, m.w, Math.max(2, boxH));
    }

    // 한 프레임을 그린다.
    // frame: {race | world, map, targetId(따라갈 공 id, null이면 그대로), dt(초), snap(카메라를 바로 옮김),
    //         overtake(역전 슬로모션 중이면 true — 막 시작된 프레임에 "역전!"을 띄운다)}
    function draw(frame) {
      const f = frame || {};
      const race = f.race || null;
      const nextMap = f.map || (race && race.map) || map;
      if (nextMap !== map) setMap(nextMap);
      if (!map) throw new Error('그릴 맵이 없습니다');
      const overtake = !!f.overtake;
      if (overtake && !wasOvertake) effects.add({ type: 'overtake-slow' });
      wasOvertake = overtake;
      const world = f.world || (race && race.world) || null;
      const balls = world ? world.balls : Array.isArray(f.balls) ? f.balls : [];
      const shapes = world ? world.shapes : map.shapes;
      const time = world ? world.time : isNumber(f.time) ? f.time : 0;
      const dt = isNumber(f.dt) && f.dt > 0 ? f.dt : 0;
      const targetId = f.targetId != null ? f.targetId : null;

      effects.update(dt);
      for (const b of balls) lastPos.set(b.id, { x: b.x, y: b.y });

      const L = layout();
      const mapW = map.width || 800;
      const mapH = map.height || L.viewHeight;
      if (targetId != null) {
        const t = balls.find((b) => b.id === targetId);
        if (t) lastTargetY = t.y;
      }
      camY = cameraY({
        viewHeight: L.height,
        scale: L.scale,
        mapHeight: mapH,
        targetY: lastTargetY,
        currentY: f.snap ? null : camY,
        dt,
      });
      const top = camY;
      const bottom = top + L.viewHeight;

      // 배경
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 1;
      ctx.fillStyle = theme.bg;
      ctx.fillRect(0, 0, L.width, L.height);

      // 본 화면(맵 좌표). 흔들림은 본 화면에만 준다.
      const sh = effects.shakeOffset();
      ctx.setTransform(L.scale, 0, 0, L.scale, sh.x * L.scale, (sh.y - top) * L.scale);
      for (const s of shapes) {
        if (shapeVisible(s, top, bottom)) drawShape(s, time);
      }
      if (isNumber(map.goalY) && map.goalY + 40 >= top && map.goalY <= bottom) drawGoal(map.goalY, mapW);
      const visible = balls.filter((b) => b.y + b.r >= top - 30 && b.y - b.r <= bottom + 30);
      for (const b of visible) drawBall(b);
      ctx.font = 'bold ' + LABEL_SIZE + 'px ' + FONT;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      drawLabels(visible, targetId, mapW);
      drawEffects();
      drawBanner(L);

      if (L.minimap) drawMinimap(L, balls, top, targetId);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      return L;
    }

    return {
      canvas,
      context: ctx,
      effects,
      setMap,
      layout,
      handle,
      draw,
      // 당첨 순간 발표 글을 띄운다(app.js가 순서 기준에 따라 경기마다 한 번 부른다).
      announce(text) {
        effects.add({ type: 'winner', text });
      },
      get bannerBox() {
        return bannerBox;
      },
      get cameraY() {
        return camY;
      },
      get map() {
        return map;
      },
    };
  }

  return {
    MAX_PARTICLES,
    CAMERA_ANCHOR,
    OVERTAKE_TEXT,
    OVERTAKE_LIFE,
    WINNER_LIFE,
    winnerText,
    decidesWinner,
    colorFor,
    cameraY,
    createEffects,
    createRenderer,
  };
});
