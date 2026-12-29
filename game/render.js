// 달리기 게임 레인 그리기: 레인 배치 · 카메라 · 거리→x · 컷오프 거리 · 캔버스 그리기.
// 옆에서 본 직선 레인을 뛰는 사람 수만큼 위아래로 쌓는다. 위에 관중석·광고판, 아래에 잔디밭과 거리 표지판이 있고
// 캐릭터는 공유 캐릭터 '꼬마 선수'(common/kid.js, 브라우저 전역 KidRunner)로 그린다. 오른쪽을 보고 달린다.
// 브라우저(window.GameRender)와 Node(require — 테스트)가 같은 파일을 쓴다.
// 브라우저에서는 HTML이 /common/kid.js와 /game/shared.js를 이 파일보다 먼저 불러야 한다.
// Math.random을 쓰지 않는다. 흔들림은 id·시각에서 만든다. 이름은 fillText로만 그린다.
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./shared.js'), require('../common/kid.js'));
  else root.GameRender = factory(root.GameShared, root.KidRunner);
})(typeof self !== 'undefined' ? self : this, function (Shared, Kid) {
  'use strict';

  const R = Object.freeze({
    LANE_MAX_H: 64,
    VIEW_SCREEN: 40, // 전광판 보이는 폭(m)
    VIEW_PHONE: 16, // 휴대폰 보이는 폭(m)
    LEADER_AT: 0.78,
    ME_AT: 0.4,
    LEADER_MIN_X0: -3, // 출발 직후에는 출발선이 왼쪽에 보이게 x0를 이 값보다 작게 두지 않는다
    MAX_WIDEN: 2.5, // TOP 5를 담으려고 넓힐 수 있는 최대 배율
    CUTOFF_WIDEN: 3, // 컷오프를 담으려고 넓힐 수 있는 최대 배율(전광판 40m → 120m)
    TICK_M: 10,
    SMALL_LANE_H: 18, // 이보다 낮은 레인은 TOP 5·나 말고는 순위 숫자로 쓴다
    STRIDE_M: 1.8, // 다리 한 주기 거리(선수 그림은 common/kid.js가 같은 값을 쓴다)
    EFFECT_MS: 2200, // 응원 이모지가 떠올라 사라지는 시간
    MUD_BLOBS: 4, // 진흙 띠 한 레인의 밝은 얼룩 최대 수(그리기 비용)
    GRAIN_MIN_H: 24, // 레인이 이보다 낮으면(사람이 많으면) 고무 바닥 결 점을 그리지 않는다
    MANY_LANES: 20, // 전광판 레인이 이보다 많으면 관중석을 낮추고 단순하게 그린다
    STANDS_MANY_MIN: 56, // 그때 관중석 최소 높이(px). 피버 깃발이 이 띠 안에 들어간다
    LANE_NO_MIN: 9, // 전광판 왼쪽 끝 레인 번호 최소 글자(px)
    LANE_NO_K: 0.7, // 레인이 좁으면 레인 번호 글자 = 레인 높이 × 0.7
  });

  const PALETTE = [
    '#e74c3c', '#3498db', '#2ecc71', '#f39c12', '#9b59b6', '#1abc9c', '#e67e22', '#34495e',
    '#ff6b9d', '#00a8cc', '#8bc34a', '#ffb300', '#7e57c2', '#26a69a', '#d84315', '#5c6bc0',
  ];
  const EMOJI = { clap: '👏', fire: '🎉', cheer: '📣' };

  function num(v, fallback) {
    return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  }

  function hash(text) {
    const s = String(text == null ? '' : text);
    let h = 2166136261;
    for (let i = 0; i < s.length; i += 1) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
    return h >>> 0;
  }

  // 0 이상 1 미만의 결정적 값.
  function unit(text) {
    return (hash(text) % 100000) / 100000;
  }

  function colorOf(id) {
    return PALETTE[hash(id) % PALETTE.length];
  }

  // 레인마다 {y, h}. 높이는 height/count, 최대 64px. 위에서부터 붙여 쌓는다.
  function laneLayout(count, top, height) {
    const n = Math.max(0, Math.floor(num(count, 0)));
    if (!n) return [];
    const t = num(top, 0);
    const h = Math.min(R.LANE_MAX_H, Math.max(0, num(height, 0)) / n);
    const lanes = [];
    for (let i = 0; i < n; i += 1) lanes.push({ y: t + i * h, h });
    return lanes;
  }

  function byDistance(rows) {
    return (rows || []).slice().sort((a, b) => {
      const ra = num(a.rank, Infinity);
      const rb = num(b.rank, Infinity);
      if (ra !== rb) return ra - rb;
      return num(b.d, 0) - num(a.d, 0);
    });
  }

  // 보이는 범위 {x0, x1}(m).
  // focus === 'leaders'(전광판): 1위를 폭의 78%에 둔다. TOP 5 중 화면 왼쪽 밖에 있는 사람이 있으면
  //   1위를 78%에 둔 채로 폭을 넓혀(최대 2.5배) 담는다.
  //   opts.cutoffD가 있으면(1R·2R PLAYING 전광판) 컷오프 거리(여유 4%)부터 1위(78%)까지 담도록 더 넓힌다.
  //   넓이 상한은 보이는 폭의 3배(CUTOFF_WIDEN). opts가 없으면 위 규칙 그대로다(휴대폰·결승·연습).
  // focus === id(휴대폰): 그 사람을 40%에 둔다. 그 사람이 없으면 1위를 따라간다.
  function camera(rows, viewMeters, focus, opts) {
    const view = Math.max(1, num(viewMeters, R.VIEW_SCREEN));
    const list = byDistance(rows);
    if (focus != null && focus !== 'leaders') {
      const me = list.find((r) => r.id === focus);
      if (me) {
        const x0 = num(me.d, 0) - view * R.ME_AT;
        return { x0, x1: x0 + view };
      }
    }
    if (!list.length) return { x0: R.LEADER_MIN_X0, x1: R.LEADER_MIN_X0 + view };
    const lead = num(list[0].d, 0);
    let x0 = lead - view * R.LEADER_AT;
    const top5 = list.slice(0, 5);
    const last = Math.min.apply(null, top5.map((r) => num(r.d, 0)));
    const margin = view * 0.04;
    if (last - margin < x0) {
      const minX0 = lead - view * R.MAX_WIDEN * R.LEADER_AT;
      x0 = Math.max(minX0, last - margin);
    }
    const cutoffD = opts && focus === 'leaders' ? num(opts.cutoffD, null) : null;
    if (cutoffD != null && cutoffD - margin < x0) {
      const minX0 = lead - view * R.CUTOFF_WIDEN * R.LEADER_AT;
      x0 = Math.max(minX0, cutoffD - margin);
    }
    if (x0 < R.LEADER_MIN_X0) {
      return { x0: R.LEADER_MIN_X0, x1: R.LEADER_MIN_X0 + Math.max(view, (lead - R.LEADER_MIN_X0) / R.LEADER_AT) };
    }
    return { x0, x1: x0 + (lead - x0) / R.LEADER_AT };
  }

  function toX(m, cam, width) {
    const span = cam.x1 - cam.x0 || 1;
    return ((num(m, 0) - cam.x0) / span) * num(width, 0);
  }

  // 컷오프 순위(safeRank) 사람의 거리. 없으면 null.
  function cutoffMeters(rows, safeRank) {
    const k = Math.floor(num(safeRank, 0));
    if (k < 1 || !rows || !rows.length) return null;
    const hasRank = rows.every((r) => typeof r.rank === 'number');
    const ranked = hasRank ? rows : Shared.rankRows(rows);
    const row = ranked.find((r) => r.rank === k);
    return row ? num(row.d, 0) : null;
  }

  // 레인 순서는 순위가 바뀌어도 흔들리지 않게 lane(있으면) → joinedAt → id 순으로 정한다.
  function laneOrder(rows) {
    return (rows || []).slice().sort((a, b) => {
      const la = num(a.lane, Infinity);
      const lb = num(b.lane, Infinity);
      if (la !== lb) return la - lb;
      const ja = num(a.joinedAt, Infinity);
      const jb = num(b.joinedAt, Infinity);
      if (ja !== jb) return ja - jb;
      return String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0;
    });
  }

  const SKIN = ['#f6d2b0', '#eec39a', '#e0ac86', '#c98e66'];
  const ADS = [
    { text: '달리기 게임', bg: '#ffcf3f', fg: '#3a2a00' },
    { text: 'MINI GAME', bg: '#3fa7ff', fg: '#ffffff' },
    { text: '아무나 화이팅', bg: '#ff6f61', fg: '#ffffff' },
    { text: '운동회', bg: '#5fd28b', fg: '#0f3b22' },
  ];

  function line(ctx, x1, y1, x2, y2) {
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
  }

  function roundRect(ctx, x, y, w, h, r) {
    const rr = Math.max(0, Math.min(r, w / 2, h / 2));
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

  function pxPerMeter(cam, width) {
    return width / (cam.x1 - cam.x0 || 1);
  }

  // ── 운동장 ──

  // 관중석: 어두운 계단 위에 사람들(머리·몸)이 줄지어 앉아 있다. 카메라보다 느리게 흐른다(원근감).
  // lite(레인이 많은 전광판): 관중을 두 줄로, 몸은 사각형 하나, 손 흔들기 없이 그린다(그리기 비용).
  function drawStands(ctx, cam, width, standH, now, lite) {
    const crowdH = standH * 0.7;
    const g = ctx.createLinearGradient ? ctx.createLinearGradient(0, 0, 0, crowdH) : null;
    if (g) {
      g.addColorStop(0, '#1b2440');
      g.addColorStop(1, '#2e3a5f');
      ctx.fillStyle = g;
    } else {
      ctx.fillStyle = '#26304f';
    }
    ctx.fillRect(0, 0, width, crowdH);
    const rows = lite ? 2 : 3;
    const rowH = crowdH / rows;
    const fan = Math.max(6, rowH * 0.62);
    const spacing = fan * (lite ? 1.6 : 1.25);
    const shift = cam.x0 * pxPerMeter(cam, width) * 0.35;
    for (let r = 0; r < rows; r += 1) {
      // 계단 줄
      ctx.fillStyle = r % 2 ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.12)';
      ctx.fillRect(0, r * rowH, width, rowH);
      const offset = shift + r * spacing * 0.5;
      const first = Math.floor(offset / spacing) - 1;
      const last = Math.ceil((offset + width) / spacing) + 1;
      for (let i = first; i <= last; i += 1) {
        const key = 'fan:' + r + ':' + i;
        if (unit(key + 'e') < 0.12) continue; // 빈자리
        const x = i * spacing - offset;
        const wave = !lite && Math.sin(num(now, 0) / 260 + i * 0.7 + r) > 0.85 ? fan * 0.18 : 0;
        const base = (r + 1) * rowH - 1;
        ctx.fillStyle = PALETTE[hash(key) % PALETTE.length];
        if (lite) {
          ctx.fillRect(x - fan * 0.42, base - fan * 0.72, fan * 0.84, fan * 0.72);
        } else {
          roundRect(ctx, x - fan * 0.42, base - fan * 0.72 - wave, fan * 0.84, fan * 0.72, fan * 0.3);
          ctx.fill();
        }
        ctx.fillStyle = SKIN[hash(key + 's') % SKIN.length];
        ctx.beginPath();
        ctx.arc(x, base - fan * 0.9 - wave, fan * 0.26, 0, Math.PI * 2);
        ctx.fill();
        if (wave) {
          ctx.strokeStyle = ctx.fillStyle;
          ctx.lineWidth = Math.max(1, fan * 0.12);
          ctx.lineCap = 'round';
          line(ctx, x + fan * 0.3, base - fan * 0.6 - wave, x + fan * 0.45, base - fan * 1.2 - wave);
        }
      }
    }
    // 광고판 줄: 트랙 옆에 붙어 있어 카메라와 같이 흐른다.
    const adY = crowdH;
    const adH = standH - crowdH;
    ctx.fillStyle = '#10172b';
    ctx.fillRect(0, adY, width, adH);
    const ppm = pxPerMeter(cam, width);
    const step = 14;
    const firstAd = Math.floor(cam.x0 / step) - 1;
    const lastAd = Math.ceil(cam.x1 / step) + 1;
    const fontPx = Math.max(8, Math.floor(adH * 0.55));
    ctx.font = 'bold ' + fontPx + 'px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let k = firstAd; k <= lastAd; k += 1) {
      const ad = ADS[((k % ADS.length) + ADS.length) % ADS.length];
      const x = toX(k * step, cam, width);
      const w = step * ppm - 4;
      ctx.fillStyle = ad.bg;
      ctx.fillRect(x + 2, adY + 2, w, adH - 4);
      if (w > fontPx * 3) {
        ctx.fillStyle = ad.fg;
        ctx.fillText(ad.text, x + 2 + w / 2, adY + adH / 2 + 1);
      }
    }
  }

  // 트랙: 붉은 고무 바닥, 흰 레인 선, 레인 번호, 출발선.
  // labels: 레인마다 출발선에 쓸 번호(없으면 i+1, 빈 문자열이면 쓰지 않는다).
  function drawLanes(ctx, cam, width, lanes, labels) {
    if (!lanes.length) return;
    const top = lanes[0].y;
    const bottom = lanes[lanes.length - 1].y + lanes[lanes.length - 1].h;
    ctx.fillStyle = '#b9472f';
    ctx.fillRect(0, top, width, bottom - top);
    for (let i = 0; i < lanes.length; i += 1) {
      const { y, h } = lanes[i];
      ctx.fillStyle = i % 2 ? '#c4513a' : '#cc5a40';
      ctx.fillRect(0, y, width, h);
      // 위쪽이 조금 밝은 결
      ctx.fillStyle = 'rgba(255,255,255,0.06)';
      ctx.fillRect(0, y, width, h * 0.35);
    }
    // 고무 바닥의 결: 거리 기준 짧은 점들(카메라와 같이 흐른다). 레인이 낮으면(사람이 많으면) 거의 보이지 않아 생략한다.
    const ppm = pxPerMeter(cam, width);
    if (ppm > 6 && lanes[0].h >= R.GRAIN_MIN_H) {
      ctx.fillStyle = 'rgba(0,0,0,0.07)';
      const gap = 1.3;
      for (let m = Math.floor(cam.x0 / gap) * gap; m < cam.x1; m += gap) {
        const x = toX(m, cam, width);
        for (let i = 0; i < lanes.length; i += 1) {
          const u = unit('grain:' + Math.round(m / gap) + ':' + i);
          ctx.fillRect(x + u * gap * ppm, lanes[i].y + lanes[i].h * (0.2 + u * 0.6), Math.max(1, ppm * 0.25), 1);
        }
      }
    }
    // 흰 레인 선
    ctx.strokeStyle = '#f7efe4';
    ctx.lineWidth = Math.max(1, Math.min(3, lanes[0].h * 0.06));
    for (let i = 0; i <= lanes.length; i += 1) {
      const y = i < lanes.length ? lanes[i].y : bottom;
      line(ctx, 0, y, width, y);
    }
    // 출발선과 레인 번호
    const x0 = toX(0, cam, width);
    if (x0 > -40 && x0 < width + 40) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(x0 - 3, top, 6, bottom - top);
      const fp = Math.floor(lanes[0].h * 0.55);
      if (fp >= 9) {
        ctx.font = 'bold ' + fp + 'px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = 'rgba(255,255,255,0.85)';
        for (let i = 0; i < lanes.length; i += 1) {
          const label = labels && labels[i] != null ? String(labels[i]) : String(i + 1);
          if (label) ctx.fillText(label, x0 + fp * 1.2, lanes[i].y + lanes[i].h / 2);
        }
      }
    }
  }

  // 트랙 아래 잔디밭: 깎은 줄무늬(5m마다)와 10m마다 거리 표지판.
  function drawInfield(ctx, cam, width, y, height, fontPx) {
    if (height <= 0) return;
    ctx.fillStyle = '#e9e2d0'; // 연석
    ctx.fillRect(0, y, width, Math.min(height, 4));
    const gy = y + 4;
    const gh = height - 4;
    if (gh <= 0) return;
    ctx.fillStyle = '#3f8f3a';
    ctx.fillRect(0, gy, width, gh);
    ctx.fillStyle = '#4b9c44';
    const band = 5;
    for (let m = Math.floor(cam.x0 / band) * band; m < cam.x1; m += band) {
      if (Math.round(m / band) % 2) continue;
      const xa = toX(m, cam, width);
      ctx.fillRect(xa, gy, toX(m + band, cam, width) - xa, gh);
    }
    drawMarkers(ctx, cam, width, gy, fontPx);
  }

  function drawMarkers(ctx, cam, width, y, fontPx) {
    const first = Math.ceil(cam.x0 / R.TICK_M) * R.TICK_M;
    ctx.font = 'bold ' + fontPx + 'px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let m = Math.max(0, first); m <= cam.x1; m += R.TICK_M) {
      const x = toX(m, cam, width);
      const label = m === 0 ? '출발' : m + 'm';
      const w = label.length * fontPx * 0.62 + 10;
      const h = fontPx + 6;
      ctx.fillStyle = 'rgba(0,0,0,0.25)';
      roundRect(ctx, x - w / 2 + 2, y + 4, w, h, 4);
      ctx.fill();
      ctx.fillStyle = m === 0 ? '#ffd54f' : '#ffffff';
      roundRect(ctx, x - w / 2, y + 2, w, h, 4);
      ctx.fill();
      ctx.fillStyle = '#1d2a44';
      ctx.fillText(label, x, y + 2 + h / 2 + 1);
    }
  }

  // 트랙 위 10m마다 옅은 거리 선(레인을 가로지른다).
  function drawTicks(ctx, cam, width, top, bottom) {
    const first = Math.ceil(cam.x0 / R.TICK_M) * R.TICK_M;
    ctx.strokeStyle = 'rgba(255,255,255,0.22)';
    ctx.lineWidth = 1;
    for (let m = Math.max(R.TICK_M, first); m <= cam.x1; m += R.TICK_M) {
      const x = toX(m, cam, width);
      line(ctx, x, top, x, bottom);
    }
  }

  function drawObstacle(ctx, ob, cam, width, lane) {
    const x = toX(ob.at, cam, width);
    const { y, h } = lane;
    const ground = y + h * 0.9;
    if (ob.type === 'hurdle') {
      const hh = h * 0.55;
      const wbar = Math.max(4, h * 0.16);
      // 그림자
      ctx.fillStyle = 'rgba(0,0,0,0.22)';
      ctx.beginPath();
      ctx.ellipse(x + h * 0.05, ground, Math.max(2, h * 0.16), Math.max(1, h * 0.04), 0, 0, Math.PI * 2);
      ctx.fill();
      // 다리와 받침
      ctx.strokeStyle = '#eceff1';
      ctx.lineCap = 'round';
      ctx.lineWidth = Math.max(1, h * 0.05);
      line(ctx, x, ground, x, ground - hh);
      line(ctx, x - h * 0.1, ground, x + h * 0.06, ground);
      // 줄무늬 가로대
      const by = ground - hh - wbar * 0.3;
      const bw = Math.max(1.5, h * 0.09);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(x - wbar / 2, by, wbar, bw);
      ctx.fillStyle = '#212121';
      ctx.fillRect(x - wbar / 2, by, wbar / 3, bw);
      ctx.fillRect(x + wbar / 6, by, wbar / 3, bw);
    } else if (ob.type === 'puddle') {
      const rx = Math.max(3, h * 0.55);
      const ry = Math.max(1.5, h * 0.12);
      ctx.fillStyle = '#1e6fb0';
      ctx.beginPath();
      ctx.ellipse(x, ground - ry * 0.3, rx, ry, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#4fb3f6';
      ctx.beginPath();
      ctx.ellipse(x, ground - ry * 0.45, rx * 0.82, ry * 0.7, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,0.7)';
      ctx.beginPath();
      ctx.ellipse(x - rx * 0.3, ground - ry * 0.65, rx * 0.25, ry * 0.18, 0, 0, Math.PI * 2);
      ctx.fill();
    } else if (ob.type === 'mud') {
      const x2 = toX(ob.at + ob.len, cam, width);
      const w = Math.max(2, x2 - x);
      const my = y + h * 0.62;
      const mh = h * 0.32;
      ctx.fillStyle = '#5b3a22';
      roundRect(ctx, x, my, w, mh, mh * 0.45);
      ctx.fill();
      // 무늬: 레인당 밝은 얼룩 몇 개(최대 MUD_BLOBS)를 한 경로로 칠한다(50레인에서도 그리기 호출이 적게).
      ctx.fillStyle = '#7a5032';
      const n = Math.max(1, Math.min(R.MUD_BLOBS, Math.floor(w / Math.max(6, h * 0.9))));
      const rx = Math.max(1.5, Math.min(w / n * 0.32, h * 0.22));
      const ry = Math.max(1, mh * 0.2);
      ctx.beginPath();
      for (let i = 0; i < n; i += 1) {
        const u = unit('mud:' + ob.at + ':' + i);
        const cx = x + (i + 0.5) * (w / n);
        const cy = my + mh * (0.35 + u * 0.3);
        ctx.moveTo(cx + rx, cy);
        ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
      }
      ctx.fill();
    }
  }

  // 이름표: 둥근 알약. me는 노란색, TOP 5(전광판)는 순위 메달.
  function nameTag(ctx, label, x, y, fp, kind, rank) {
    ctx.font = 'bold ' + fp + 'px sans-serif';
    const tw = (ctx.measureText ? num(ctx.measureText(label).width, 0) : 0) || label.length * fp * 0.9;
    const medal = kind === 'top' ? fp * 1.1 : 0;
    const padX = fp * 0.4;
    const w = tw + padX * 2 + medal;
    const h = fp + Math.max(2, fp * 0.35);
    const left = x - w;
    ctx.fillStyle = kind === 'me' ? '#ffd54f' : 'rgba(16,23,43,0.72)';
    roundRect(ctx, left, y - h / 2, w, h, h / 2);
    ctx.fill();
    if (medal) {
      ctx.fillStyle = rank === 1 ? '#ffd54f' : rank === 2 ? '#cfd8dc' : rank === 3 ? '#ffab76' : '#90caf9';
      ctx.beginPath();
      ctx.arc(left + h / 2, y, h * 0.38, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#1d2a44';
      ctx.font = 'bold ' + Math.max(7, Math.floor(fp * 0.75)) + 'px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(rank), left + h / 2, y + 0.5);
      ctx.font = 'bold ' + fp + 'px sans-serif';
    }
    ctx.fillStyle = kind === 'me' ? '#1d2a44' : '#ffffff';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, left + padX + medal, y + 0.5);
  }

  // 컷오프 점선과 이름표. 이름표는 선수 이름표를 가리지 않게 트랙 아래 잔디 띠(top = 연석 아래)에 두고
  // 캔버스 안쪽으로 당긴다. 컷오프가 화면 왼쪽 밖이면 점선 대신 왼쪽 끝에 "◀ 컷오프 −38m"(화면 왼쪽 끝에서
  // 떨어진 거리)를 쓴다. insideOnly(휴대폰)면 밖일 때 아무것도 그리지 않는다(칩이 같은 정보를 준다).
  // 점선(drawCutoffLine)은 선수 뒤·이름표 아래에, 이름표(drawCutoff)는 왼쪽 밖 "◀ N위" 표시 뒤 맨 위에 그린다.
  // 돌려주는 값: {x(점선 x, 밖이면 null), labelX(이름표 가운데 x, 없으면 null)}.
  function drawCutoffLine(ctx, cutoff, cam, width, top, bottom) {
    const x = toX(cutoff.d, cam, width);
    if (x > width + 2 || x < -2) return;
    ctx.save();
    ctx.strokeStyle = 'rgba(255,45,45,0.95)';
    ctx.lineWidth = 3;
    ctx.setLineDash([10, 8]);
    line(ctx, x, top, x, bottom);
    ctx.setLineDash([]);
    ctx.restore();
  }

  function drawCutoff(ctx, cutoff, cam, width, top, fontPx, left, insideOnly) {
    const minX = num(left, 0) + 2;
    const x = toX(cutoff.d, cam, width);
    if (x > width + 2) return { x: null, labelX: null };
    const inside = x >= -2;
    if (!inside && insideOnly) return { x: null, labelX: null };
    const label = inside
      ? '컷오프 ' + cutoff.rank + '위'
      : '◀ 컷오프 −' + Math.max(1, Math.round(cam.x0 - cutoff.d)) + 'm';
    ctx.font = 'bold ' + fontPx + 'px sans-serif';
    const w = (ctx.measureText ? num(ctx.measureText(label).width, 0) : 0) || label.length * fontPx * 0.9;
    const pillW = w + 16;
    const half = pillW / 2;
    const cx = inside ? Math.max(half + minX, Math.min(width - half - 2, x)) : half + minX;
    ctx.fillStyle = '#ff2d2d';
    roundRect(ctx, cx - half, top + 2, pillW, fontPx + 8, (fontPx + 8) / 2);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText(label, cx, top + 6);
    return { x: inside ? x : null, labelX: cx };
  }

  // 전광판 레인 번호 글자 크기: 9px 이상, 레인이 좁으면 레인 높이의 70%, 크면 fontPx까지.
  function laneNoPx(laneH, fontPx) {
    return Math.max(R.LANE_NO_MIN, Math.min(fontPx, Math.floor(laneH * R.LANE_NO_K)));
  }

  // 전광판: 레인마다 왼쪽 끝에 레인 번호(휴대폰의 "전광판 N번 레인"과 같은 번호). 어두운 세로 띠 하나 위에 쓴다.
  // 돌려주는 값: 띠 폭(px). 왼쪽 밖 표시·컷오프 표는 이 띠 오른쪽에 둔다.
  function drawLaneNumbers(ctx, lanes, labels, fontPx) {
    if (!lanes.length) return 0;
    const fp = laneNoPx(lanes[0].h, fontPx);
    const colW = Math.ceil(fp * 1.5 + 6);
    const top = lanes[0].y;
    const bottom = lanes[lanes.length - 1].y + lanes[lanes.length - 1].h;
    ctx.fillStyle = 'rgba(16,23,43,0.6)';
    ctx.fillRect(0, top, colW, bottom - top);
    ctx.font = 'bold ' + fp + 'px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#ffffff';
    for (let i = 0; i < lanes.length; i += 1) {
      const label = labels && labels[i] != null ? String(labels[i]) : String(i + 1);
      if (label) ctx.fillText(label, colW / 2, lanes[i].y + lanes[i].h / 2 + 0.5);
    }
    return colW;
  }

  // 화면 왼쪽 밖 선수: 그 레인 왼쪽 끝(레인 번호 띠 오른쪽, left)에 "◀ 12위".
  function drawOffscreen(ctx, lane, rank, fontPx, left) {
    const fp = Math.max(8, Math.min(fontPx, Math.floor(lane.h * 0.62)));
    const label = '◀ ' + (rank ? rank + '위' : '');
    const x0 = num(left, 0) + 2;
    ctx.font = 'bold ' + fp + 'px sans-serif';
    const w = (ctx.measureText ? num(ctx.measureText(label).width, 0) : 0) || label.length * fp * 0.9;
    const cy = lane.y + lane.h / 2;
    ctx.fillStyle = 'rgba(16,23,43,0.72)';
    roundRect(ctx, x0, cy - fp / 2 - 2, w + 10, fp + 4, (fp + 4) / 2);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, x0 + 5, cy + 0.5);
  }

  // effects = [{kind: 'clap'|'fire'|'cheer' 또는 emoji, at(ms)}]. 아래에서 떠오르며 사라진다.
  // 가로 위치와 흔들림은 at·순번에서 만든다(Math.random 없음).
  function drawEffects(ctx, effects, now, width, height, seed) {
    let drawn = 0;
    const size = Math.max(18, Math.min(48, height * 0.06));
    ctx.font = size + 'px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let i = 0; i < (effects || []).length; i += 1) {
      const e = effects[i];
      const age = num(now, 0) - num(e.at, 0);
      if (age < 0 || age > R.EFFECT_MS) continue;
      const p = age / R.EFFECT_MS;
      const key = String(seed) + ':' + e.at + ':' + i;
      const baseX = num(e.x, unit(key)) * width;
      const sway = Math.sin(age / 180 + unit(key + 's') * Math.PI * 2) * size * 0.6;
      const y = height - size - p * height * 0.7;
      ctx.globalAlpha = Math.max(0, 1 - p * p);
      ctx.fillText(EMOJI[e.kind] || e.emoji || e.kind || '👏', baseX + sway, y);
      drawn += 1;
    }
    ctx.globalAlpha = 1;
    return drawn;
  }

  // 레인 캔버스 한 장을 그린다.
  // opts = {width, height, rows, cam, game, seed, cutoff, focusId, effects, now}
  //   rows: [{id, name, d, rank, lane?, joinedAt?, v?, status?, laneNo?, empty?}] 뛰는 사람만(탈락자는 넣지 않는다).
  //     empty: true인 행은 레인만 그리고 사람은 그리지 않는다(휴대폰의 빈 자리). laneNo가 있으면 출발선의
  //     레인 번호를 그 값으로 쓰고, null이면 비운다(휴대폰은 내 레인에만 전광판 레인 번호를 쓴다).
  //     v가 있으면 0.3m/s 미만일 때 서 있는 모습, 없으면 d > 0일 때 달린다.
  //     status('fall'|'splash'|'mud'|'jump'|'boost')는 focusId인 사람에게만 그린다.
  //   cutoff: {rank, d} | null. 넣으면 빨간 점선과 "컷오프 N위"를 그린다(1R·2R PLAYING에서만 넘긴다).
  //   board: true면 전광판 규칙(낮은 레인은 TOP 5·나 말고는 순위 숫자)을 쓴다. 기본은 width >= 640.
  // 위에서부터 관중석·광고판 → 트랙(레인) → 잔디밭(거리 표지판) 순서다.
  //   cam이 없고 전광판 초점(focusId 없음)이면 cutoff.d를 카메라에 넘겨 컷오프부터 1위까지 담는다.
  //   cutoff가 있으면 컷오프 순위보다 뒤(탈락권) 선수의 레인을 옅은 빨강으로 칠한다.
  //   board에서 화면 왼쪽 밖 선수는 그 레인 왼쪽 끝에 "◀ 12위"를 쓴다. 휴대폰은 "◀ 컷오프 −xm"를 그리지 않는다.
  //   선수를 모두 그린 뒤 컷오프 점선, 그다음 이름표를 그린다(휴대폰은 내 선수·내 이름표가 각각 맨 마지막).
  //   "컷오프 N위" 표는 트랙 아래 잔디 띠에 둔다.
  //   board에서는 레인마다 왼쪽 끝에 레인 번호를 늘 쓴다(9px 이상, 좁은 레인은 레인 높이의 70%).
  //   레인이 많은 전광판은 관중석을 낮추고 레인 결 점·관중 세부를 줄여 그리기 호출을 줄인다.
  // 돌려주는 값: {lanes, obstacles: [{type, at, x}], cutoffX, cutoffLabelX, offscreen, effects} — 화면 점검·테스트용 요약.
  //   offscreen: 왼쪽 밖 표시 수. cutoffLabelX: 컷오프 이름표 가운데 x(없으면 null).
  //   laneNoPx: 왼쪽 끝 레인 번호 글자 px(board가 아니면 null).
  function drawTrack(ctx, opts) {
    const o = opts || {};
    const width = Math.max(1, num(o.width, 300));
    const height = Math.max(1, num(o.height, 150));
    const rows = laneOrder(o.rows);
    const hasCutoff = !!(o.cutoff && typeof o.cutoff.d === 'number');
    const focus = o.focusId != null ? o.focusId : 'leaders';
    const camOpts = hasCutoff && focus === 'leaders' ? { cutoffD: o.cutoff.d } : undefined;
    const cam = o.cam || camera(rows.filter((r) => !r.empty), width >= 640 ? R.VIEW_SCREEN : R.VIEW_PHONE, focus, camOpts);
    const now = num(o.now, 0);
    const board = o.board != null ? !!o.board : width >= 640;
    const fontPx = Math.round(Math.max(11, Math.min(18, height * 0.025)));
    // 전광판 레인이 많으면(MANY_LANES 초과) 관중석을 낮춰(최소 STANDS_MANY_MIN) 레인 높이를 확보하고 단순하게 그린다.
    const many = board && rows.length > R.MANY_LANES;
    const boardStand = Math.max(48, Math.min(130, height * 0.13));
    const standH = Math.round(board
      ? (many ? Math.max(Math.min(boardStand, R.STANDS_MANY_MIN), boardStand * R.MANY_LANES / rows.length) : boardStand)
      : Math.max(30, Math.min(64, height * 0.18)));
    const top = standH + 3;
    const infieldMin = fontPx + 14;
    const lanes = laneLayout(rows.length, top, Math.max(0, height - infieldMin - top));
    const trackBottom = lanes.length ? lanes[lanes.length - 1].y + lanes[lanes.length - 1].h : top;
    const summary = { lanes, obstacles: [], cutoffX: null, cutoffLabelX: null, offscreen: 0, effects: 0, laneNoPx: null };

    ctx.save();
    drawStands(ctx, cam, width, standH, now, many);
    ctx.fillStyle = '#e9e2d0';
    ctx.fillRect(0, standH, width, 3);
    const laneLabels = rows.map((r, i) => (r.laneNo === undefined ? i + 1 : r.laneNo == null ? '' : r.laneNo));
    if (lanes.length) {
      drawLanes(ctx, cam, width, lanes, laneLabels);
      drawTicks(ctx, cam, width, top, trackBottom);
    }
    drawInfield(ctx, cam, width, trackBottom, height - trackBottom, fontPx);

    if (o.game === 'obstacle' && lanes.length) {
      const list = Shared.course(o.seed != null ? o.seed : 0);
      for (const ob of list) {
        const xa = toX(ob.at, cam, width);
        const xb = toX(ob.at + ob.len, cam, width);
        if (xb < -20 || xa > width + 20) continue;
        summary.obstacles.push({ type: ob.type, at: ob.at, x: xa });
        for (const lane of lanes) drawObstacle(ctx, ob, cam, width, lane);
      }
    }

    // 내 레인 강조·탈락권 레인은 선수보다 먼저(다른 선수가 위에 겹쳐 보이게)
    const cutRank = hasCutoff ? num(o.cutoff.rank, 0) : 0;
    for (let i = 0; i < rows.length; i += 1) {
      if (cutRank && !rows[i].empty && num(rows[i].rank, 0) > cutRank) {
        ctx.fillStyle = 'rgba(255,70,70,0.16)';
        ctx.fillRect(0, lanes[i].y, width, lanes[i].h);
      }
      if (o.focusId != null && rows[i].id === o.focusId) {
        ctx.fillStyle = 'rgba(255,241,118,0.18)';
        ctx.fillRect(0, lanes[i].y, width, lanes[i].h);
      }
    }

    // 레인이 좁을수록(사람이 많을수록) 레인보다 크게 그려 위 레인에 겹친다(아래 레인이 앞에 보인다).
    // 꼬마 선수는 머리 지름이 키의 약 0.51배라, 배율을 1.9 이하로 두어(머리 지름 ≤ 레인 높이 0.97배)
    // 좁은 레인(50명 전광판, 레인 약 18px → 키 약 34px)에서도 위 레인 선수와 머리끼리 거의 겹치지 않게 한다.
    const sizeK = (h) => Math.max(1.1, Math.min(1.9, 1.9 - ((h - 16) / 40) * 0.8));
    const offscreen = [];
    // 그리는 순서(아래 레인 선수가 위 레인 이름표를 덮지 않게): 선수 모두 → 컷오프 점선 → 이름표 모두.
    // 휴대폰(board 아님)에서는 내 선수(focusId)를 선수 중 맨 마지막에, 내 이름표를 이름표 중 맨 마지막에 그린다.
    const shown = [];
    let mine = null;
    for (let i = 0; i < rows.length; i += 1) {
      const r = rows[i];
      if (r.empty) continue;
      const lane = lanes[i];
      const x = toX(r.d, cam, width);
      const s = lane.h * sizeK(lane.h);
      if (board && x < 0) offscreen.push(i); // 전광판: 왼쪽 밖 선수는 레인 왼쪽 끝에 표시
      if (x < -s || x > width + s) continue;
      const item = { i, r, lane, x, s, ground: lane.y + lane.h * 0.9, isMe: o.focusId != null && r.id === o.focusId };
      if (!board && item.isMe) mine = item;
      else shown.push(item);
    }
    if (mine) shown.push(mine);
    for (const { i, r, x, s, ground, isMe } of shown) {
      const moving = typeof r.v === 'number' ? r.v >= 0.3 : num(r.d, 0) > 0;
      const fast = typeof r.v === 'number' ? r.v >= 6 : moving;
      Kid.drawRunner(ctx, x, ground, s, {
        d: r.d, moving, fast, color: colorOf(r.id), status: isMe ? r.status : null, bib: i + 1, seed: r.id, now,
      });
    }

    // 컷오프 점선은 이름표 아래에 깐다.
    if (hasCutoff && lanes.length) drawCutoffLine(ctx, o.cutoff, cam, width, top, trackBottom);

    for (const { r, lane, x, s, ground, isMe } of shown) {
      // 이름표: 캐릭터 왼쪽.
      const rank = num(r.rank, 0);
      const top5 = rank >= 1 && rank <= 5;
      const useNumber = board && lane.h < R.SMALL_LANE_H && !top5 && !isMe;
      const label = useNumber ? (rank ? String(rank) : '') : String(r.name == null ? '' : r.name);
      if (!label) continue;
      const fp = Math.max(8, Math.min(fontPx, Math.floor(lane.h * 0.62)));
      const ty = lane.h < 30 ? lane.y + lane.h / 2 : ground - s * 0.55;
      if (useNumber) {
        ctx.font = 'bold ' + fp + 'px sans-serif';
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = 'rgba(255,255,255,0.85)';
        ctx.fillText(label, x - s * 0.3, ty);
      } else {
        nameTag(ctx, label, x - s * 0.3, ty, fp, isMe ? 'me' : board && top5 ? 'top' : 'plain', rank);
      }
    }

    // 전광판: 레인 번호는 선수 위에(왼쪽 끝 띠), 왼쪽 밖 표시·컷오프 표는 그 띠 오른쪽에.
    const numW = board ? drawLaneNumbers(ctx, lanes, laneLabels, fontPx) : 0;
    summary.laneNoPx = board && lanes.length ? laneNoPx(lanes[0].h, fontPx) : null;
    for (const i of offscreen) drawOffscreen(ctx, lanes[i], num(rows[i].rank, 0), fontPx, numW);
    summary.offscreen = offscreen.length;

    // "컷오프 N위" 표는 선수 이름표를 가리지 않게 트랙 아래 잔디 띠(연석 아래)에 둔다.
    // 휴대폰은 컷오프가 화면 밖이면 표를 그리지 않는다(칩이 같은 정보를 준다).
    if (hasCutoff && lanes.length) {
      const cut = drawCutoff(ctx, o.cutoff, cam, width, trackBottom + 2, fontPx, numW, !board);
      summary.cutoffX = cut.x;
      summary.cutoffLabelX = cut.labelX;
    }

    summary.effects = drawEffects(ctx, o.effects, now, width, height, o.seed);
    ctx.restore();
    return summary;
  }

  return {
    R,
    laneLayout,
    camera,
    toX,
    cutoffMeters,
    laneOrder,
    colorOf,
    drawTrack,
  };
});
