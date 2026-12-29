// 행운볼 추첨 경기 규칙(화면 없음): 이름 해석, 공 배치, 도착·순위, 끼임 구조, 무리 맞추기, 역전 슬로모션.
// 브라우저(window.RouletteRace, RouletteEngine 다음에 싣는다)와 Node 테스트(require)가 같은 파일을 쓴다.
// 무작위는 엔진의 createRng만 쓴다.
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./engine.js'));
  else root.RouletteRace = factory(root.RouletteEngine);
})(typeof self !== 'undefined' ? self : this, function (Engine) {
  'use strict';

  const MAX_NAME_LENGTH = 20;
  const MAX_BALLS = 100;
  const MIN_BALLS = 2;
  const MAX_REPEAT = 20;
  const DEFAULT_TIME_LIMIT = 240;
  const STUCK_SECONDS = 3;
  const STUCK_DISTANCE = 2;
  // 맴돌기 구조: 움직이기는 하지만(풍차 팔 끝과 벽 사이에서 통통 튀는 등) 이 시간 동안 이 반경을 벗어나지 못한 공도 쳐낸다.
  const STALL_SECONDS = 10;
  const STALL_RADIUS = 70;
  const RESCUE_SPEED_MIN = 125; // 끼인 공을 쳐내는 속력(설계값 250~400 × 엔진 TEMPO)
  const RESCUE_SPEED_MAX = 200;
  const SHAKE_COOLDOWN = 3;
  const SHAKE_SIDE = 100; // 흔들기: 좌우 ±, 위로 MIN~MAX 속력(설계값 200, 400~700 × 엔진 TEMPO)
  const SHAKE_UP_MIN = 200;
  const SHAKE_UP_MAX = 350;
  const SLOW_MOTION_RANGE = 160;
  // 순위 뒤바뀜(역전) 슬로모션. 시간은 모두 시뮬레이션 초.
  const KEY_PLACES = 3; // liveOrder 앞 3자리가 "중요한 자리"
  const OVERTAKE_GRACE = 5; // 경기 시작 후 이 시간까지는 역전을 세지 않는다
  const OVERTAKE_WINDOW = 1; // 최근 이 시간 안에
  const OVERTAKE_TRIGGER = 2; // 역전이 이만큼 있으면
  const OVERTAKE_SLOW = 1.5; // 이 시간 동안 슬로모션
  const OVERTAKE_REST = 3; // 끝나면 이 시간 동안 다시 걸지 않는다
  // 꼴등 우선의 중요한 자리는 꼴찌 쪽 3자리인데 카메라는 선두를 따라가므로, 남은 공이 이 수 이하로 줄어
  // 꼴찌 다툼이 화면에 들어온 뒤에만 역전을 센다.
  const OVERTAKE_LAST_BALLS = 5;
  // 슬로모션 총량 상한(설계: 슬로모션은 경기 시간의 30% 이하). 위 규칙만으로는 걸고 쉬기를 되풀이해
  // 1.5 / (1.5 + 3) ≈ 33%까지 갈 수 있어(꼴등 우선은 꼴찌 쪽이 늘 뒤섞여 실제로 30%를 넘었다),
  // 지금까지의 슬로모션 초 + 1.5초가 (지금 + 1.5초)의 이 비율을 넘으면 역전 슬로모션을 걸지 않는다.
  // 결승 직전 슬로모션이 끝에 더해질 몫을 남겨 30%보다 낮게 둔다. 공이 느리게 움직이는 만큼 느린 장면이 길면 지루해 낮게 잡는다.
  const OVERTAKE_BUDGET = 0.15;
  // 무리 맞추기: 한 공만 크게 앞서거나 뒤처지지 않게, 무리의 가운데(모든 공 y의 중앙값, 도착한 공은 결승선)에서
  // 멀어진 공의 중력을 바꾼다. 가운데보다 PACK_FREE 넘게 앞선 공은 가볍게(천천히 떨어지고 크게 튕김, 최소 PACK_LEAD_MIN배),
  // PACK_FREE 넘게 뒤처진 공은 무겁게(빨리 떨어지고 덜 튕김, 최대 PACK_TRAIL_MAX배) 한다. PACK_RANGE만큼 더 멀어지면 한계에 닿는다.
  // 공의 위치만 보고 이름·번호는 보지 않으므로 공마다 확률은 같다. 공이 3개 미만이면 하지 않는다.
  const PACK_FREE = 200;
  const PACK_RANGE = 400;
  const PACK_LEAD_MIN = 0.25;
  const PACK_TRAIL_MAX = 2.5;
  // update(dt)는 받은 시간을 모아 두고 엔진의 고정 단계(1/120초)만큼씩만 진행하며 단계마다 도착·끼임·역전을 본다.
  // 그래서 같은 시드면 프레임 간격이나 배속(한 번에 넘기는 dt 크기)이 달라도 순위와 기록이 같다. 남는 시간은 다음 호출로 넘긴다.
  const UPDATE_STEP = Engine.FIXED_DT;
  const SPAWN_GAP = 6; // 시작 격자에서 공 사이 기본 틈

  const ERROR_TOO_FEW = '이름을 2개 이상 넣어 주세요';
  const WARNING_SPACED = '띄어쓰기로 나눈 명단이면 줄을 바꿔 넣어 주세요';

  function isNumber(value) {
    return typeof value === 'number' && Number.isFinite(value);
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
      const full = names.length >= MAX_BALLS; // 이미 찼으면 이 조각은 빠지므로 오류를 더하지 않는다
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
        if (names.length >= MAX_BALLS) {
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
        MAX_BALLS + 1 + '번째부터 ' + dropped + '개는 빠집니다: ' +
          droppedNames.join(', ') + (dropped > droppedNames.length ? ' …' : '')
      );
      errors.push('공은 ' + MAX_BALLS + '개까지라 앞 ' + MAX_BALLS + '개만 씁니다');
    }
    if (names.length < MIN_BALLS) errors.push(ERROR_TOO_FEW);
    return { names, errors, warnings, duplicates, dropped };
  }

  // ── 공 배치 ──────────────────────────────────────────────────

  // spawn 사각형 안에 count개를 겹치지 않는 격자로 놓을 칸 중심들.
  // 틈을 줄여도 다 안 들어가면 spawn 아래로 줄을 늘린다.
  function spawnCells(spawn, count, r) {
    const d = r * 2;
    let gap = SPAWN_GAP;
    let cols;
    let rows;
    for (;;) {
      const pitch = d + gap;
      cols = Math.max(1, Math.floor((spawn.w + gap) / pitch));
      rows = Math.ceil(count / cols);
      if (rows * pitch - gap <= spawn.h || gap <= 1) break;
      gap -= 1;
    }
    const pitch = d + gap;
    const usedCols = Math.min(cols, count);
    const gridW = usedCols * pitch - gap;
    const gridH = rows * pitch - gap;
    const x0 = spawn.x + (spawn.w - gridW) / 2 + r;
    const y0 = spawn.y + Math.max(0, (spawn.h - gridH) / 2) + r;
    const cells = [];
    for (let i = 0; i < count; i++) {
      const row = Math.floor(i / cols);
      const col = i % cols;
      cells.push({ x: x0 + col * pitch, y: y0 + row * pitch, jitter: gap / 2 });
    }
    return cells;
  }

  // ── 경기 ─────────────────────────────────────────────────────

  function createRace(options) {
    const opts = options || {};
    const map = opts.map;
    if (!map || !Array.isArray(map.shapes) || !map.spawn || !isNumber(map.goalY)) {
      throw new Error('맵 정의가 올바르지 않습니다');
    }
    const names = Array.isArray(opts.names) ? opts.names.map(String) : [];
    if (names.length < 1) throw new Error('이름이 없습니다');
    const seed = isNumber(opts.seed) ? Math.floor(opts.seed) >>> 0 : 1;
    const direction = opts.direction === 'last' ? 'last' : 'first';
    const goalY = map.goalY;
    const timeLimit = isNumber(map.timeLimit) && map.timeLimit > 0 ? map.timeLimit : DEFAULT_TIME_LIMIT;
    const ballR = isNumber(map.ballR) && map.ballR > 0 ? map.ballR : Engine.DEFAULT_BALL_R;

    const world = Engine.createWorld({
      width: isNumber(map.width) ? map.width : 800,
      height: map.height,
      gravity: map.gravity,
      seed,
    });
    for (const def of map.shapes) world.addShape(def);
    // 경기 규칙용 난수(배치·끼임 구조·흔들기). 엔진 난수와 따로 둔다.
    const rng = Engine.createRng((seed ^ 0x9e3779b9) >>> 0);

    // 이름 순서를 시드로 섞어 격자 칸에 놓는다. 공 id는 이름 순서(0부터)이고 색 번호도 같다.
    const cells = spawnCells(map.spawn, names.length, ballR);
    const order = names.map((_, i) => i);
    for (let i = order.length - 1; i > 0; i--) {
      const j = rng.int(i + 1);
      const t = order[i];
      order[i] = order[j];
      order[j] = t;
    }
    // 칸 중심에서 ±jitter 안으로 흔들되 spawn 밖으로는 나가지 않는다(칸이 이미 밖이면 그대로).
    function jittered(center, jitter, min, max) {
      const lo = Math.min(jitter, Math.max(0, center - min));
      const hi = Math.min(jitter, Math.max(0, max - center));
      return center + rng.range(-lo, hi);
    }

    const entries = [];
    const stuck = new Map();
    for (let i = 0; i < names.length; i++) {
      const cell = cells[order[i]];
      const x = jittered(cell.x, cell.jitter, map.spawn.x + ballR, map.spawn.x + map.spawn.w - ballR);
      const y = jittered(cell.y, cell.jitter, map.spawn.y + ballR, map.spawn.y + map.spawn.h - ballR);
      const ball = world.addBall({ id: i, x, y, r: ballR });
      ball.name = names[i];
      ball.color = i;
      entries.push({ id: i, name: names[i], color: i, finished: false, place: null, time: null, forced: false });
      stuck.set(i, { x, y, t: 0, ax: x, ay: y, at: 0 });
    }

    const finished = []; // 도착 순서
    let doneSent = false;
    const prevSpots = new Map(); // 공 id → 한 단계 앞 자리(그리기용)
    let pending = 0; // update가 받았지만 아직 진행하지 않은 시간(한 단계 미만)
    let lastShake = -Infinity;
    let keyIds = null; // 지난 단계의 중요한 자리 공 id 순서
    const overtakeTimes = []; // 최근 역전 시각
    let overtakeSlowStart = -Infinity;
    let overtakeSlowEnd = -Infinity;
    let overtakeSlowCount = 0;
    let slowSeconds = 0; // 지금까지 슬로모션이었던 시뮬레이션 초(결승 직전 + 역전)

    function active() {
      return world.balls;
    }

    function byLead(a, b) {
      return b.y - a.y || a.id - b.id;
    }

    function finishBall(ball, forced, out) {
      const entry = entries[ball.id];
      entry.finished = true;
      entry.place = finished.length + 1;
      entry.time = world.time;
      entry.forced = forced;
      finished.push(entry);
      world.removeBall(ball.id);
      stuck.delete(ball.id);
      const ev = { type: 'finish', ballId: ball.id, name: entry.name, place: entry.place };
      if (forced) ev.forced = true;
      out.push(ev);
    }

    function checkGoal(out) {
      const crossed = active().filter((b) => b.y > goalY).sort(byLead);
      for (const ball of crossed) finishBall(ball, false, out);
    }

    function checkStuck(out) {
      const now = world.time;
      for (const ball of active()) {
        const s = stuck.get(ball.id);
        if (Math.hypot(ball.x - s.ax, ball.y - s.ay) >= STALL_RADIUS) {
          s.ax = ball.x;
          s.ay = ball.y;
          s.at = now;
        }
        const stalled = now - s.at >= STALL_SECONDS;
        if (!stalled && Math.hypot(ball.x - s.x, ball.y - s.y) >= STUCK_DISTANCE) {
          s.x = ball.x;
          s.y = ball.y;
          s.t = now;
        } else if (stalled || now - s.t >= STUCK_SECONDS) {
          // 위쪽 반원 안의 무작위 방향으로 살짝 쳐낸다.
          const angle = -Math.PI * rng.range(0.15, 0.85);
          const sp = rng.range(RESCUE_SPEED_MIN, RESCUE_SPEED_MAX);
          world.nudge(ball.id, Math.cos(angle) * sp, Math.sin(angle) * sp);
          s.x = s.ax = ball.x;
          s.y = s.ay = ball.y;
          s.t = s.at = now;
          out.push({ type: 'rescue', ballId: ball.id });
        }
      }
    }

    // 무리의 가운데 y: 모든 공 y의 중앙값(도착한 공은 goalY).
    function packCenter() {
      const ys = active().map((b) => Math.min(b.y, goalY));
      for (let i = 0; i < finished.length; i++) ys.push(goalY);
      ys.sort((a, b) => a - b);
      const mid = Math.floor(ys.length / 2);
      return ys.length % 2 ? ys[mid] : (ys[mid - 1] + ys[mid]) / 2;
    }

    // 무리에서 멀어진 공의 중력 배율을 정한다(위 PACK_* 설명).
    function balancePack() {
      const balls = active();
      if (names.length < 3 || !balls.length) return;
      const center = packCenter();
      for (const ball of balls) {
        const ahead = ball.y - center;
        const behind = center - ball.y;
        let scale = 1;
        if (ahead > PACK_FREE) scale = 1 - (1 - PACK_LEAD_MIN) * Math.min(1, (ahead - PACK_FREE) / PACK_RANGE);
        else if (behind > PACK_FREE) scale = 1 + (PACK_TRAIL_MAX - 1) * Math.min(1, (behind - PACK_FREE) / PACK_RANGE);
        ball.gravityScale = scale;
      }
    }

    function checkTimeLimit(out) {
      if (world.time < timeLimit - 1e-9 || !active().length) return;
      const rest = active().slice().sort(byLead);
      for (const ball of rest) finishBall(ball, true, out);
    }

    // 중요한 자리(liveOrder 앞 3자리)의 공 id 순서.
    function keyPlaces() {
      return liveOrder()
        .slice(0, KEY_PLACES)
        .map((item) => item.ballId);
    }

    function sameIds(a, b) {
      if (a.length !== b.length) return false;
      for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
      return true;
    }

    // 도착이 없던 단계에서 중요한 자리의 순서가 바뀌면 역전. 최근 1초 안에 2번 이상이면
    // 1.5초 슬로모션, 끝난 뒤 3초는 다시 걸지 않는다. 시작 후 5초까지는 세지 않는다.
    function checkOvertake(arrived, out) {
      const ids = keyPlaces();
      const prev = keyIds;
      keyIds = ids;
      const now = world.time;
      if (!prev || arrived || now < OVERTAKE_GRACE - 1e-9 || sameIds(prev, ids)) return;
      if (direction === 'last' && active().length > OVERTAKE_LAST_BALLS) return;
      out.push({ type: 'overtake', ids: ids.slice() });
      overtakeTimes.push(now);
      while (overtakeTimes.length && overtakeTimes[0] < now - OVERTAKE_WINDOW - 1e-9) overtakeTimes.shift();
      if (now < overtakeSlowEnd + OVERTAKE_REST - 1e-9) return;
      if (slowSeconds + OVERTAKE_SLOW > OVERTAKE_BUDGET * (now + OVERTAKE_SLOW) + 1e-9) return;
      if (overtakeTimes.length >= OVERTAKE_TRIGGER) {
        overtakeSlowStart = now;
        overtakeSlowEnd = now + OVERTAKE_SLOW;
        overtakeSlowCount += 1;
        overtakeTimes.length = 0;
      }
    }

    // dt초 진행한다. 엔진 이벤트 + finish/rescue/overtake/done 이벤트를 돌려준다.
    function update(dt) {
      const out = [];
      if (isNumber(dt) && dt > 0) pending += dt;
      while (pending >= UPDATE_STEP - 1e-9) {
        const h = UPDATE_STEP;
        pending -= h;
        if (!doneSent && slowMotion()) slowSeconds += h;
        if (!doneSent) balancePack();
        for (const ball of world.balls) prevSpots.set(ball.id, { x: ball.x, y: ball.y });
        const events = world.step(h);
        for (const ev of events) out.push(ev);
        if (doneSent) continue;
        const before = finished.length;
        checkGoal(out);
        checkStuck(out);
        checkTimeLimit(out);
        checkOvertake(finished.length !== before, out);
        if (!active().length) {
          doneSent = true;
          out.push({ type: 'done' });
        }
      }
      if (pending < 0) pending = 0;
      return out;
    }

    // 그리기용 장면: 경기는 1/120초씩 끊어 진행하므로, 화면 주사율이 다르거나 느린 장면이면 공이 어떤 프레임에는 멈춰
    // 카메라와 어긋나 떨려 보인다. 앞 단계와 지금 단계 사이를 이은 자리를 돌려준다. 읽기 전용이고 경기에는 영향이 없다.
    function view() {
      const k = doneSent ? 1 : Math.min(1, pending / UPDATE_STEP);
      const balls = world.balls.map((ball) => {
        const b = prevSpots.get(ball.id);
        return b ? Object.assign({}, ball, { x: b.x + (ball.x - b.x) * k, y: b.y + (ball.y - b.y) * k }) : ball;
      });
      return { map, world: { balls, shapes: world.shapes, time: Math.max(0, world.time - (1 - k) * UPDATE_STEP) } };
    }

    // 모든 미도착 공에 무작위 위쪽 속도. 3초에 한 번만 받는다.
    function shake() {
      if (doneSent || !active().length) return false;
      if (world.time - lastShake < SHAKE_COOLDOWN - 1e-9) return false;
      lastShake = world.time;
      for (const ball of active()) {
        world.nudge(ball.id, rng.range(-SHAKE_SIDE, SHAKE_SIDE), -rng.range(SHAKE_UP_MIN, SHAKE_UP_MAX));
      }
      return true;
    }

    // 흔들기를 다시 받을 때까지 남은 초(0이면 지금 받음).
    function shakeCooldown() {
      return Math.max(0, SHAKE_COOLDOWN - (world.time - lastShake));
    }

    function rankFor(place) {
      return direction === 'first' ? place : names.length - place + 1;
    }

    // 도착한 공의 순위. first면 먼저 도착한 순서, last면 늦게 도착한 순서가 1위.
    function ranking() {
      const list = direction === 'first' ? finished.slice() : finished.slice().reverse();
      return list.map((e, i) => ({
        rank: i + 1,
        ballId: e.id,
        name: e.name,
        place: e.place,
        time: e.time,
        forced: e.forced,
      }));
    }

    // 진행 중 순위판: 도착한 공(도착 순서) 뒤에 미도착 공(앞선 순서). last면 뒤집는다.
    function liveOrder() {
      const list = finished.map((e) => ({
        ballId: e.id,
        name: e.name,
        finished: true,
        place: e.place,
        rank: rankFor(e.place),
        forced: e.forced,
      }));
      for (const ball of active().slice().sort(byLead)) {
        list.push({ ballId: ball.id, name: entries[ball.id].name, finished: false, place: null, rank: null, forced: false });
      }
      return direction === 'first' ? list : list.reverse();
    }

    function leader() {
      let best = null;
      for (const b of active()) if (!best || byLead(b, best) < 0) best = b;
      return best;
    }

    // 카메라가 따라갈 공 id: 순서 기준(1등 우선·꼴등 우선)과 상관없이 아직 도착하지 않은 공 중 가장 앞선 공.
    // 꼴등 우선이라고 뒤처진 공을 일부러 따라가지 않는다. 공이 줄어 마지막 공만 남으면 그 공이 대상이 된다.
    // 모두 도착하면 null.
    function cameraTarget() {
      if (!active().length) return null;
      return leader().id;
    }

    // 역전 슬로모션 구간이면 true.
    function overtakeSlowMotion() {
      if (doneSent || !active().length) return false;
      return world.time >= overtakeSlowStart && world.time < overtakeSlowEnd - 1e-9;
    }

    // 결승 직전 긴장 구간이거나 역전 슬로모션 구간이면 true.
    function slowMotion() {
      const rest = active();
      if (!rest.length) return false;
      if (overtakeSlowMotion()) return true;
      const near = goalY - SLOW_MOTION_RANGE;
      if (direction === 'first') return finished.length === 0 && leader().y > near;
      return rest.length <= 2 && leader().y > near;
    }

    return {
      map,
      world,
      seed,
      direction,
      goalY,
      timeLimit,
      names: names.slice(),
      entries,
      get time() {
        return world.time;
      },
      get finishedCount() {
        return finished.length;
      },
      get done() {
        return doneSent;
      },
      // 역전 슬로모션이 걸린 횟수.
      get overtakeSlowCount() {
        return overtakeSlowCount;
      },
      // 지금까지 슬로모션이었던 시뮬레이션 초(결승 직전 + 역전).
      get slowSeconds() {
        return slowSeconds;
      },
      update,
      view,
      shake,
      shakeCooldown,
      ranking,
      liveOrder,
      cameraTarget,
      slowMotion,
      overtakeSlowMotion,
    };
  }

  return {
    MAX_NAME_LENGTH,
    MAX_BALLS,
    MIN_BALLS,
    DEFAULT_TIME_LIMIT,
    SHAKE_COOLDOWN,
    KEY_PLACES,
    OVERTAKE_GRACE,
    OVERTAKE_WINDOW,
    OVERTAKE_SLOW,
    OVERTAKE_REST,
    OVERTAKE_LAST_BALLS,
    SLOW_MOTION_RANGE,
    STUCK_SECONDS,
    STALL_SECONDS,
    STALL_RADIUS,
    PACK_FREE,
    PACK_RANGE,
    PACK_LEAD_MIN,
    PACK_TRAIL_MAX,
    ERROR_TOO_FEW,
    WARNING_SPACED,
    parseNames,
    spawnCells,
    createRace,
  };
});
