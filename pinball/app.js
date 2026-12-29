// 행운볼 추첨 화면: 입력·버튼·순위판·결과 화면, 저장(localStorage 'roulette:v1').
// 브라우저에서는 engine·maps·race·render·sound 다음에 싣고, 점검 훅 window.RouletteApp을 만든다.
// Node 테스트(require)에서는 순수 함수와 boot(win)을 내보낸다.
// 입력한 이름은 textContent로만 화면에 넣는다.
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(
      require('./maps.js'),
      require('./race.js'),
      require('./render.js'),
      require('./sound.js')
    );
  } else {
    const api = factory(root.RouletteMaps, root.RouletteRace, root.RouletteRender, root.RouletteSound);
    root.RouletteApp = root.document ? api.boot(root) : api;
  }
})(typeof self !== 'undefined' ? self : this, function (Maps, Race, Render, Sound) {
  'use strict';

  const STORAGE_KEY = 'roulette:v1';
  const RANDOM_MAP = 'random';
  const MAX_FRAME_DT = 0.1; // 프레임당 최대 진행(초). 탭이 숨었다 돌아와도 한 번에 많이 가지 않는다.
  const SLOW_FACTOR = 0.5; // 슬로모션 배속(공이 이미 천천히 움직여 절반이면 충분하다)
  // 빨리 감기: 경기 화면이 BOOST_AFTER초(화면 시간) 넘게 이어지면 그때부터 BOOST_FACTOR배속으로 진행한다.
  // 한 프레임에 경기(시뮬레이션) 시간을 더 많이 진행시킬 뿐 물리 단계 길이는 그대로라 순위는 바뀌지 않는다.
  // 느린 장면(슬로모션)에는 그대로 곱한다(0.5 × 1.5 = 0.75배속).
  const BOOST_AFTER = 60;
  const BOOST_FACTOR = 1.5;
  const RESULT_DELAY = 1.2; // 모두 도착한 뒤 결과 판을 띄우기까지(초)
  const LIVE_REFRESH = 0.2; // 순위판 갱신 간격(초)
  const MAX_TEXT = 10000; // 저장하는 이름 글의 최대 길이
  const FAST_CHUNK = 1; // fastForward 한 번에 진행할 길이(초)
  const HISTORY_MAX = 5; // 저장해 두는 지난 결과 수(최신이 앞)
  const HISTORY_NAMES = 100; // 결과 한 건에 저장하는 최대 순위 수(공 상한과 같다)
  const CONFIRM_MS = 3000; // 두 번 누르기: 처음 누른 뒤 이 안에 다시 눌러야 실행
  const CONFIRM_MIN_MS = 400; // 두 번 누르기: 처음 누른 뒤 이 안의 누름은 무시(더블클릭 방지)
  // 두 번 누르기 버튼의 대기 글(처음 누른 뒤 3초 동안 보인다).
  const CONFIRM_TEXT = Object.freeze({
    stop: '한 번 더 누르기',
    again: '한 번 더 누르기',
    edit: '한 번 더 누르기',
    redraw: '한 번 더 누르기',
    import: '한 번 더 누르면 지금 명단을 바꿉니다',
  });
  // 다른 추첨 화면(달리기)의 저장 키. 명단 가져오기에서 읽기만 하고 쓰지 않는다.
  const OTHER_KEY = 'race:v1';
  const REDRAW_MAX = 10; // 당첨자 빼고 다시: 한 번에 뺄 수 있는 최대 인원(1~10)
  // 키보드(입력 칸에 포커스가 없을 때): Space·Enter는 시작만, F 전체 화면.
  // 되돌릴 수 없는 버튼(다시·그만하기·빼고 다시·고치기)은 키로 실행하지 않는다.
  // 한글 입력 상태에서도 되게 물리 키(code)를 먼저 보고, 없으면 key를 본다.
  const KEY_CODES = Object.freeze({ Space: 'start', Enter: 'start', NumpadEnter: 'start', KeyF: 'fullscreen' });
  const KEY_NAMES = Object.freeze({ ' ': 'start', Spacebar: 'start', Enter: 'start', f: 'fullscreen', F: 'fullscreen' });
  // 당첨 연출: 결과 판 뒤로 떨어지는 색종이(2~3초). 움직임 줄이기 설정이면 만들지 않는다.
  const CONFETTI_COUNT = 40;
  const CONFETTI_MS = 3000; // 색종이를 치우는 시각(마지막 조각이 떨어진 뒤)
  const CONFETTI_COLORS = Object.freeze(['#ffce4a', '#8adbb8', '#ff8f7a', '#8ab8ff', '#c59cf0', '#ffffff']);

  function isNumber(value) {
    return typeof value === 'number' && Number.isFinite(value);
  }

  // 글을 입력하는 칸(입력 칸·선택 칸·편집 가능한 요소)인지.
  function isTypingTarget(target) {
    if (!target) return false;
    if (target.isContentEditable) return true;
    const tag = String(target.tagName || '').toUpperCase();
    return tag === 'TEXTAREA' || tag === 'INPUT' || tag === 'SELECT';
  }

  // ── 주소로 명단 받기 ──
  // 주소 끝의 '#names=명단 글'을 이름 칸에 넣는다. 붙은 글이 없거나 읽을 수 없으면 null(저장된 명단을 그대로 쓴다).
  const HASH_NAMES = '#names=';
  const HASH_NAMES_MAX = 2000;
  function hashNames(hash) {
    if (typeof hash !== 'string' || !hash.startsWith(HASH_NAMES)) return null;
    let text = '';
    try {
      text = decodeURIComponent(hash.slice(HASH_NAMES.length));
    } catch (error) {
      return null;
    }
    text = text.slice(0, HASH_NAMES_MAX).trim();
    return text ? text : null;
  }

  // keydown → 'start' | 'fullscreen' | ''. 입력 칸 포커스·조합 키(Ctrl·Alt·Cmd)·누르고 있기·한글 조합 중이면 ''.
  function keyAction(event) {
    if (!event || event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return '';
    const has = (table, k) => typeof k === 'string' && Object.prototype.hasOwnProperty.call(table, k);
    const action = has(KEY_CODES, event.code) ? KEY_CODES[event.code] : has(KEY_NAMES, event.key) ? KEY_NAMES[event.key] : '';
    if (!action || isTypingTarget(event.target)) return '';
    return action;
  }

  // 움직임 줄이기 설정(prefers-reduced-motion: reduce)이면 true.
  function prefersReducedMotion(win) {
    try {
      return !!(win && typeof win.matchMedia === 'function' && win.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch (error) {
      return false;
    }
  }

  // 색종이 조각 배치(늘 같은 모양): 가로 위치 %, 지연·떨어지는 시간(초), 색, 옆으로 흔들림(px), 기울기(도).
  // 마지막 조각도 CONFETTI_MS 안에 다 떨어진다(지연 ≤ 0.5초 + 시간 ≤ 2.5초).
  function confettiPieces(count) {
    const n = isNumber(count) && count > 0 ? Math.floor(count) : 0;
    const out = [];
    for (let i = 0; i < n; i++) {
      const a = ((i * 0.618034) % 1 + 1) % 1;
      const b = ((i * 0.381966 + 0.27) % 1 + 1) % 1;
      out.push({
        left: Math.round((2 + a * 96) * 10) / 10,
        delay: Math.round(b * 0.5 * 100) / 100,
        duration: Math.round((2 + ((i * 7) % 11) / 22) * 100) / 100,
        color: CONFETTI_COLORS[i % CONFETTI_COLORS.length],
        drift: ((i * 37) % 81) - 40,
        tilt: ((i * 53) % 180) - 90,
      });
    }
    return out;
  }

  // ── 순수 함수 ────────────────────────────────────────────────

  function defaultSettings() {
    return { text: '', mapId: RANDOM_MAP, direction: 'first' };
  }

  function isMapChoice(id) {
    return id === RANDOM_MAP || Maps.list.some((m) => m.id === id);
  }

  // 저장값을 검사해 고친다. 항목이 깨졌으면 그 항목만 기본값. 지난 결과(history)는 있을 때만 둔다.
  function normalizeSettings(value) {
    const d = defaultSettings();
    if (!value || typeof value !== 'object' || Array.isArray(value)) return d;
    const out = {
      text: typeof value.text === 'string' ? value.text.slice(0, MAX_TEXT) : d.text,
      mapId: isMapChoice(value.mapId) ? value.mapId : d.mapId,
      direction: value.direction === 'first' || value.direction === 'last' ? value.direction : d.direction,
    };
    const history = normalizeHistory(value.history);
    if (history.length) out.history = history;
    return out;
  }

  // 지난 결과 한 건 {at, direction, map, ranking: [{rank, name, time, forced}]}. 깨졌으면 null.
  function normalizeEntry(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    if (!isNumber(value.at) || !Array.isArray(value.ranking)) return null;
    const ranking = [];
    for (const r of value.ranking.slice(0, HISTORY_NAMES)) {
      if (!r || typeof r !== 'object' || typeof r.name !== 'string') continue;
      ranking.push({
        rank: isNumber(r.rank) ? r.rank : ranking.length + 1,
        name: r.name.slice(0, 40),
        time: isNumber(r.time) ? r.time : null,
        forced: r.forced === true,
      });
    }
    if (!ranking.length) return null;
    return {
      at: value.at,
      direction: value.direction === 'last' ? 'last' : 'first',
      map: typeof value.map === 'string' ? value.map.slice(0, 40) : '',
      ranking,
    };
  }

  // 지난 결과 목록을 검사한다. 최신이 앞, 최대 5건.
  function normalizeHistory(value) {
    if (!Array.isArray(value)) return [];
    const out = [];
    for (const item of value) {
      const entry = normalizeEntry(item);
      if (entry) out.push(entry);
      if (out.length >= HISTORY_MAX) break;
    }
    return out;
  }

  // 끝난 경기 → 지난 결과 한 건(끝난 시각·순서 기준·맵 이름·순위).
  function historyEntry(race, mapName, at) {
    return normalizeEntry({
      at,
      direction: race.direction,
      map: mapName,
      ranking: race.ranking().map((r) => ({ rank: r.rank, name: r.name, time: r.time, forced: !!r.forced })),
    });
  }

  // 새 결과를 맨 앞에 넣는다. 6건째가 되면 가장 오래된 것이 빠진다.
  function addHistory(history, entry) {
    const list = normalizeHistory(history);
    return entry ? [entry].concat(list).slice(0, HISTORY_MAX) : list;
  }

  // 끝난 시각 표시: "12월 19일 20:05".
  function formatWhen(at) {
    if (!isNumber(at)) return '';
    const d = new Date(at);
    const two = (n) => (n < 10 ? '0' : '') + n;
    return d.getMonth() + 1 + '월 ' + d.getDate() + '일 ' + two(d.getHours()) + ':' + two(d.getMinutes());
  }

  // 두 번 누르기 확인. state는 {key, at} 또는 null, now는 ms.
  // 처음 누르면 대기, 0.4초 안의 누름은 무시(대기 유지), 0.4~3초 사이의 같은 버튼 누름만 실행.
  function confirmStep(state, key, now) {
    const t = isNumber(now) ? now : 0;
    if (state && state.key === key && isNumber(state.at)) {
      const dt = t - state.at;
      if (dt >= 0 && dt < CONFIRM_MIN_MS) return { state, fire: false };
      if (dt >= CONFIRM_MIN_MS && dt <= CONFIRM_MS) return { state: null, fire: true };
    }
    return { state: { key, at: t }, fire: false };
  }

  // 지금 확인을 기다리는 버튼 key(없거나 3초가 지났으면 null).
  function pendingKey(state, now) {
    if (!state || !isNumber(state.at)) return null;
    const dt = (isNumber(now) ? now : 0) - state.at;
    return dt >= 0 && dt <= CONFIRM_MS ? state.key : null;
  }

  // 저장소에서 읽는다. 없거나 깨진 값이면 기본값.
  function loadSettings(storage) {
    try {
      const raw = storage ? storage.getItem(STORAGE_KEY) : null;
      if (raw == null) return defaultSettings();
      return normalizeSettings(JSON.parse(raw));
    } catch (error) {
      return defaultSettings();
    }
  }

  // 저장한다. 저장소가 없거나 막혀 있으면 false.
  function saveSettings(storage, settings) {
    if (!storage) return false;
    try {
      storage.setItem(STORAGE_KEY, JSON.stringify(normalizeSettings(settings)));
      return true;
    } catch (error) {
      return false;
    }
  }

  // 이름 글 → 공 수 표시·오류·알림·시작 가능 여부.
  // empty: 아무것도 넣지 않은 처음 화면(오류를 빨간 글 대신 흐린 안내로 보인다).
  // warningSummary: 시작 버튼 옆 요약("중복 2건 · 3개 제외"). 알림은 시작을 막지 않는다.
  function describeInput(text) {
    const parsed = Race.parseNames(text);
    const count = parsed.names.length;
    const summary = [];
    if (parsed.duplicates) summary.push('중복 ' + parsed.duplicates + '건');
    if (parsed.warnings.includes(Race.WARNING_SPACED)) summary.push('띄어쓰기 확인');
    if (parsed.dropped) summary.push(parsed.dropped + '개 제외');
    return {
      names: parsed.names,
      errors: parsed.errors,
      warnings: parsed.warnings,
      warningSummary: summary.join(' · '),
      empty: !String(text == null ? '' : text).trim(),
      count,
      countText: '공 ' + count + '개',
      canStart: count >= Race.MIN_BALLS,
    };
  }

  // 이름 글 → 입력 조각 [{item, count}]과 공 이름 → 조각 번호(Map).
  // 나눔·정리·번호(#2) 규칙은 race.js parseNames와 같다(조각 하나씩 parseNames로 읽어 이름과 개수를 얻는다).
  function nameSlots(text) {
    const source = String(text == null ? '' : text)
      .normalize('NFC')
      .replace(/[​-‍⁠﻿]/g, '');
    const slots = [];
    const owner = new Map();
    const used = new Set();
    const counts = new Map();
    let total = 0;
    for (const part of source.split(/[\r\n,\t，、;；]+/)) {
      const one = Race.parseNames(part).names;
      if (!one.length) continue;
      const item = one[0];
      slots.push({ item, count: one.length });
      for (let i = 0; i < one.length && total < Race.MAX_BALLS; i++) {
        let n = counts.get(item) || 0;
        let name;
        do {
          n += 1;
          name = n === 1 ? item : item + '#' + n;
        } while (used.has(name));
        counts.set(item, n);
        used.add(name);
        owner.set(name, slots.length - 1);
        total += 1;
      }
    }
    return { slots, owner };
  }

  // 이름 글에서 공 이름들을 하나씩 뺀 글(한 줄에 "이름" 또는 "이름*개수"). `이름*3`은 개수만 하나 준다.
  function removeNames(text, names) {
    const { slots, owner } = nameSlots(text);
    let removed = 0;
    for (const name of names || []) {
      const i = owner.get(name);
      if (i == null || slots[i].count <= 0) continue;
      slots[i].count -= 1;
      removed += 1;
    }
    const lines = slots
      .filter((s) => s.count > 0)
      .map((s) => (s.count > 1 || /\*\s*\d+$/.test(s.item) ? s.item + '*' + s.count : s.item));
    return { text: lines.join('\n'), removed };
  }

  function clampRedraw(n) {
    return isNumber(n) ? Math.max(1, Math.min(REDRAW_MAX, Math.round(n))) : 1;
  }

  // 당첨자 빼고 다시: 결과 순위 앞 n명(꼴등 우선이면 늦게 도착한 n명 = 도착 순서의 아래)을 뺀 명단과 버튼 상태.
  function redrawPlan(text, ranking, n, direction) {
    const count = clampRedraw(n);
    const names = (ranking || []).slice(0, count).map((r) => r.name);
    const r = removeNames(text, names);
    const left = describeInput(r.text).count;
    const canRedraw = r.removed > 0 && left >= Race.MIN_BALLS;
    return {
      n: count,
      names,
      text: r.text,
      left,
      canRedraw,
      label: (direction === 'last' ? '아래에서 ' : '위에서 ') + count + '명 빼고 다시',
      reason: canRedraw
        ? ''
        : '빼고 나면 공이 ' + left + '개만 남아 다시 할 수 없습니다. 빼는 수를 줄이세요(공 ' + Race.MIN_BALLS + '개 이상 필요).',
    };
  }

  // 달리기 추첨 화면이 저장한 명단 글(없거나 깨졌으면 ''). 읽기만 한다.
  function readOtherText(storage) {
    try {
      const raw = storage ? storage.getItem(OTHER_KEY) : null;
      if (raw == null) return '';
      const value = JSON.parse(raw);
      const text = value && typeof value.text === 'string' ? value.text.slice(0, MAX_TEXT) : '';
      return text.trim() ? text : '';
    } catch (error) {
      return '';
    }
  }

  // 맵 선택값(무작위 포함)과 시드로 실제 맵을 고른다.
  function resolveMap(mapId, seed) {
    if (mapId !== RANDOM_MAP) {
      const found = Maps.byId(mapId);
      if (found) return found;
    }
    const s = isNumber(seed) ? Math.floor(seed) >>> 0 : 0;
    return Maps.list[s % Maps.list.length];
  }

  function basisText(direction) {
    return direction === 'last' ? '꼴등 우선: 가장 늦게 도착한 순서' : '1등 우선: 먼저 도착한 순서';
  }

  // 두 프레임 사이 시간(ms) → 이번 프레임에 진행할 초(0~0.1).
  function frameSeconds(ms) {
    if (!isNumber(ms) || ms <= 0) return 0;
    return Math.min(MAX_FRAME_DT, ms / 1000);
  }

  // 경기 화면이 elapsed초(화면 시간) 이어졌을 때의 배속. BOOST_AFTER초부터 BOOST_FACTOR.
  function boostFactor(elapsed) {
    return isNumber(elapsed) && elapsed >= BOOST_AFTER ? BOOST_FACTOR : 1;
  }

  // 이번 프레임(frameDt초)에 진행할 경기 시간. slow면 느린 장면 배속, elapsed(경기 화면이 이어진 초)가 넘었으면 빨리 감기 배속을 곱한다.
  function simSeconds(frameDt, slow, elapsed) {
    return frameDt * (slow ? SLOW_FACTOR : 1) * boostFactor(elapsed);
  }

  // 배속 표시 글("1.5배속").
  function boostLabel() {
    return BOOST_FACTOR + '배속';
  }

  function formatTime(t) {
    return isNumber(t) ? t.toFixed(1) + '초' : '-';
  }

  // 시작 위치용 32비트 시드. crypto.getRandomValues를 쓴다.
  function newSeed(win) {
    const c = win && win.crypto;
    if (c && typeof c.getRandomValues === 'function') {
      const a = new Uint32Array(1);
      c.getRandomValues(a);
      return a[0];
    }
    return Math.imul(Date.now() >>> 0, 2654435761) >>> 0;
  }

  // 입력 칸 아래 "확인 필요" 상자와 시작 버튼 옆 요약을 만든다. index.html은 그대로 두고
  // 오류 목록 뒤에 상자를, 시작 버튼을 한 줄(.start-row)로 감싸 그 옆에 요약을 붙인다.
  function mountInputNotes(doc, el) {
    const box = doc.createElement('div');
    box.className = 'warnings';
    box.hidden = true;
    const title = doc.createElement('strong');
    title.className = 'warnings-title';
    title.textContent = '확인 필요';
    const list = doc.createElement('ul');
    box.append(title, list);
    const summary = doc.createElement('span');
    summary.className = 'warn-summary';
    summary.hidden = true;
    if (el.errors && typeof el.errors.after === 'function') el.errors.after(box);
    if (el.start && typeof el.start.before === 'function') {
      const row = doc.createElement('div');
      row.className = 'start-row';
      el.start.before(row);
      row.append(el.start, summary);
    }
    return { box, list, summary };
  }

  // describeInput 결과를 오류·알림 칸에 보인다. 빈 처음 화면의 오류는 흐린 안내(.is-hint)로 바꾼다.
  function showInputNotes(doc, el, notes, info) {
    el.errors.className = info.empty ? 'errors is-hint' : 'errors';
    el.errors.replaceChildren(
      ...info.errors.map((message) => {
        const li = doc.createElement('li');
        li.textContent = message;
        return li;
      })
    );
    notes.list.replaceChildren(
      ...info.warnings.map((message) => {
        const li = doc.createElement('li');
        li.textContent = message;
        return li;
      })
    );
    notes.box.hidden = info.warnings.length === 0;
    notes.summary.textContent = info.warningSummary;
    notes.summary.hidden = !info.warningSummary;
  }

  // 결과 판 한 줄(지금 결과와 지난 결과가 같은 모양).
  function resultRow(doc, r) {
    const li = doc.createElement('li');
    li.className = r.rank <= 3 ? 'top top-' + r.rank : '';
    const rank = doc.createElement('span');
    rank.className = 'rank';
    rank.textContent = r.rank + '위';
    const name = doc.createElement('span');
    name.className = 'name';
    name.textContent = r.name;
    const time = doc.createElement('span');
    time.className = 'time';
    time.textContent = formatTime(r.time) + (r.forced ? ' · 시간 초과' : '');
    li.append(rank, name, time);
    return li;
  }

  // 글이 칸보다 길면 글씨를 줄여 한 줄에 넣는다(칸에는 줄바꿈하지 않는 스타일을 함께 준다). min은 가장 작은 배율이다.
  // 한 줄에 들어가면 true. 화면 배치를 못 재는 환경(가짜 DOM)에서는 아무것도 하지 않는다.
  function fitLine(node, min) {
    const style = node && node.style;
    const view = node && node.ownerDocument && node.ownerDocument.defaultView;
    if (!style || !view || typeof node.scrollWidth !== 'number') return true;
    style.fontSize = '';
    const room = node.clientWidth;
    if (room < 1 || node.scrollWidth <= room) return true;
    const base = parseFloat(view.getComputedStyle(node).fontSize);
    let k = 1;
    while (node.scrollWidth > room && k > min) {
      // 폭은 정수로 반올림돼 읽히므로 2% 여유를 둔다(1px 안쪽으로 넘쳐 '…'가 남지 않게).
      k = Math.max(min, Math.min(k - 0.01, (0.98 * k * room) / node.scrollWidth));
      style.fontSize = (base * k).toFixed(2) + 'px';
    }
    return node.scrollWidth <= room;
  }

  // 두 번 누르기 버튼의 글을 바꾼다. 확인 대기(waiting) 동안에는 버튼의 크기를 그대로 묶어 두 번째 누를 자리가
  // 움직이지 않게 하고, 확인 글이 길면 글씨를 줄인다. 대기가 끝나면 묶은 것을 푼다.
  // mark는 버튼의 모양(클래스)을 바꾸는 함수다. 크기를 묶은 뒤, 글씨를 맞추기 전에 부른다.
  const HOLD_STYLES = ['boxSizing', 'flex', 'width', 'height', 'minWidth', 'paddingInline', 'whiteSpace', 'fontSize'];
  function labelButton(button, text, waiting, mark) {
    const style = button.style;
    if (waiting && style && !button.held && typeof button.getBoundingClientRect === 'function') {
      const box = button.getBoundingClientRect();
      if (box.width > 0 && box.height > 0) {
        button.held = true;
        Object.assign(style, {
          boxSizing: 'border-box', flex: '0 0 auto', width: box.width + 'px', height: box.height + 'px',
          minWidth: '0', paddingInline: '4px', whiteSpace: 'nowrap',
        });
      }
    }
    if (!waiting && button.held) {
      button.held = false;
      for (const name of HOLD_STYLES) style[name] = '';
    }
    mark();
    if (button.textContent === text) return;
    button.textContent = text;
    if (button.held) fitLine(button, 0.5);
  }

  // 결과 판의 이름은 한 줄이다. 칸보다 긴 이름은 그 이름만 글씨를 NAME_FIT_MIN까지 줄인다. 그래도 넘치는 아주 긴 이름만
  // (사람이 많아 칸이 좁을 때) 두 줄로 꺾는다(is-long). 이름이 잘려 안 보이는 일은 없다.
  // 그다음 결과 판이 화면 안에 스크롤 없이 들어가게 4위부터의 글자 배율(--fit)을 1에서 FIT_MIN까지 줄인다.
  // 1~3위 당첨 카드의 배율은 줄이지 않는다. 화면 배치를 못 재는 환경(가짜 DOM)에서는 아무것도 하지 않는다.
  const FIT_MIN = 0.5;
  const FIT_STEP = 0.05;
  const NAME_FIT_MIN = 0.5;
  function fitNames(list) {
    if (typeof list.querySelectorAll !== 'function') return;
    for (const name of list.querySelectorAll('.name')) {
      name.classList.remove('is-long');
      if (!fitLine(name, NAME_FIT_MIN)) name.classList.add('is-long');
    }
  }
  function fitResult(box, list) {
    const style = list && list.style;
    if (!box || box.hidden || !style || typeof style.setProperty !== 'function') return null;
    let fit = 1;
    style.setProperty('--fit', '1');
    if (typeof list.scrollHeight !== 'number') return fit;
    const over = () => list.scrollHeight > list.clientHeight + 1 || box.scrollHeight > box.clientHeight + 1;
    const step = () => {
      fit = Math.round((fit - FIT_STEP) * 100) / 100;
      style.setProperty('--fit', String(fit));
      fitNames(list);
    };
    fitNames(list);
    while (fit > FIT_MIN + 1e-9 && over()) step();
    return fit;
  }

  // ── 화면 ─────────────────────────────────────────────────────

  function boot(win) {
    const doc = win.document;
    const $ = (id) => doc.getElementById(id);
    const el = {
      canvas: $('board'),
      names: $('names'),
      count: $('count'),
      errors: $('errors'),
      map: $('map'),
      dirFirst: $('dir-first'),
      dirLast: $('dir-last'),
      start: $('start'),
      setup: $('setup'),
      live: $('live'),
      liveBasis: $('live-basis'),
      liveList: $('live-list'),
      shake: $('shake'),
      stop: $('stop'),
      result: $('result'),
      resultBasis: $('result-basis'),
      resultList: $('result-list'),
      again: $('again'),
      edit: $('edit'),
      soundHint: $('sound-hint'),
      fullscreen: $('fullscreen'),
      resultTitle: $('result-title'),
      resultWhen: $('result-when'),
      historyOpen: $('history-open'),
      historyPrev: $('history-prev'),
      historyNext: $('history-next'),
      historyClose: $('history-close'),
      redrawBox: $('redraw-box'),
      redraw: $('redraw'),
      redrawLess: $('redraw-less'),
      redrawMore: $('redraw-more'),
      redrawCount: $('redraw-count'),
      redrawNote: $('redraw-note'),
      importList: $('import-list'),
      winner: $('winner'),
      winnerBall: $('winner-ball'),
      confetti: $('confetti'),
    };
    // 지난 결과·빼고 다시·가져오기·당첨 표시 요소가 없는 문서(옛 테스트의 가짜 DOM)에서도 돌도록 화면에 붙이지 않은 요소로 채운다.
    for (const key of [
      'resultTitle', 'resultWhen', 'historyOpen', 'historyPrev', 'historyNext', 'historyClose',
      'redrawBox', 'redraw', 'redrawLess', 'redrawMore', 'redrawCount', 'redrawNote', 'importList',
      'winner', 'winnerBall', 'confetti', 'soundHint',
    ]) {
      if (!el[key]) {
        el[key] = doc.createElement(
          /^(resultWhen|redrawNote|soundHint)$/.test(key) ? 'p' : /^(redrawBox|redrawCount|winner|winnerBall)$/.test(key) ? 'span' : key === 'confetti' ? 'div' : 'button'
        );
        if (/^(winner|confetti)$/.test(key)) el[key].hidden = true;
      }
    }

    let storage = null;
    try {
      storage = win.localStorage || null;
    } catch (error) {
      storage = null;
    }

    const notes = mountInputNotes(doc, el);
    let settings = loadSettings(storage);
    const sound = Sound.createSound(win);
    const renderer = Render.createRenderer(el.canvas);

    let mode = 'input';
    let race = null;
    let preview = null;
    let previewMap = null;
    let pendingSeed = newSeed(win);
    let lastNames = null;
    let pinned = null;
    let doneWait = null;
    let raceClock = 0; // 경기 화면이 이어진 시간(화면 초). fastForward로 건너뛴 시간은 세지 않는다
    let boosted = false; // 배속 표시를 붙였는지
    let lastFrame = null;
    let liveTimer = 0;
    let liveKey = '';
    let shakeLabel = '';
    let dirty = true;
    let viewing = -1; // 지난 결과 보기 중이면 history 번호(0이 최신), 아니면 -1
    let confirm = null; // 두 번 누르기 대기 {key, at}
    let guarded = false; // beforeunload를 걸었는지
    const rows = new Map(); // 공 id → 순위판 줄
    const perf = win.performance && typeof win.performance.now === 'function' ? win.performance : null;
    const clock = () => (perf ? perf.now() : Date.now());
    let redrawN = 1; // 당첨자 빼고 다시: 뺄 인원(1~10)
    const confirmButtons = { stop: el.stop, again: el.again, edit: el.edit, redraw: el.redraw, import: el.importList };
    const confirmLabels = {};
    for (const key of Object.keys(confirmButtons)) confirmLabels[key] = confirmButtons[key].textContent;
    let announced = ''; // 이번 경기에서 띄운 당첨 순간 발표 글(경기마다 한 번)
    let announcements = []; // 이번 경기에서 띄운 발표 글 목록(점검 훅용)
    let confettiTimer = null;
    const wake = { sentinel: null, pending: false }; // 화면 꺼짐 방지(Wake Lock)

    // ── 입력 ──

    function applySettings() {
      el.names.value = settings.text;
      el.map.value = settings.mapId;
      el.dirFirst.checked = settings.direction === 'first';
      el.dirLast.checked = settings.direction === 'last';
    }

    function readControls() {
      return {
        text: String(el.names.value || ''),
        mapId: el.map.value,
        direction: el.dirLast.checked ? 'last' : 'first',
        history: settings.history,
      };
    }

    function onChange() {
      settings = normalizeSettings(readControls());
      saveSettings(storage, settings);
      refreshInput();
    }

    function refreshInput() {
      const info = describeInput(el.names.value);
      el.count.textContent = info.countText;
      showInputNotes(doc, el, notes, info);
      el.start.disabled = !info.canStart;
      updateImport();
      buildPreview(info.names);
      return info;
    }

    // ── 명단 가져오기(달리기 추첨 화면의 저장 명단을 읽기만 한다) ──

    // 입력 화면이고 달리기 쪽에 지금과 다른 명단이 있을 때만 버튼을 보인다.
    function updateImport() {
      const other = mode === 'input' && viewing < 0 ? readOtherText(storage) : '';
      el.importList.hidden = !other || other === String(el.names.value || '');
    }

    function importList() {
      if (mode !== 'input') return;
      const other = readOtherText(storage);
      if (!other) return updateImport();
      // 입력 칸에 글이 있으면 두 번 누르기로 덮어쓴다.
      if (String(el.names.value || '').trim() && !pressConfirm('import')) return;
      el.names.value = other;
      onChange();
    }

    // ── 당첨자 빼고 다시 ──

    function currentPlan() {
      return redrawPlan(el.names.value, race ? race.ranking() : [], redrawN, race ? race.direction : settings.direction);
    }

    // 결과 판의 "위에서 N명 빼고 다시" 버튼 글·비활성·이유와 −/+ 단추.
    function updateRedraw() {
      if (mode !== 'result' || !race) return;
      const plan = currentPlan();
      confirmLabels.redraw = plan.label;
      el.redraw.disabled = !plan.canRedraw;
      el.redrawNote.textContent = plan.reason;
      el.redrawNote.hidden = !plan.reason;
      el.redrawCount.textContent = redrawN + '명';
      el.redrawLess.disabled = redrawN <= 1;
      el.redrawMore.disabled = redrawN >= REDRAW_MAX;
    }

    function changeRedraw(delta) {
      if (mode !== 'result') return;
      redrawN = clampRedraw(redrawN + delta);
      updateRedraw();
      resetConfirm();
    }

    // 두 번째 누름이면 뺀 명단으로 입력 칸을 바꾸고(저장) 바로 새 경기를 시작한다.
    function redraw() {
      if (mode !== 'result' || !race) return;
      const plan = currentPlan();
      if (!plan.canRedraw || !pressConfirm('redraw')) return;
      el.names.value = plan.text;
      onChange();
      const info = describeInput(el.names.value);
      if (info.canStart) startRace(info.names, newSeed(win));
    }

    // 시작 전 캔버스: 선택한 맵의 윗부분과 공 배치. 시작하면 같은 시드로 같은 배치가 나온다.
    function buildPreview(names) {
      previewMap = resolveMap(settings.mapId, pendingSeed);
      preview = null;
      if (names.length) {
        try {
          preview = Race.createRace({ map: previewMap, names, seed: pendingSeed, direction: settings.direction });
        } catch (error) {
          preview = null;
        }
      }
      renderer.setMap(previewMap);
      dirty = true;
    }

    function drawPreview() {
      if (preview) renderer.draw({ race: preview, targetId: null, dt: 0, snap: true });
      else renderer.draw({ map: previewMap, balls: [], dt: 0, snap: true });
      dirty = false;
    }

    // ── 화면 전환 ──

    function showPanels() {
      if (mode !== 'input') viewing = -1;
      const past = viewing >= 0;
      el.setup.hidden = mode !== 'input';
      el.live.hidden = mode === 'input';
      el.result.hidden = mode !== 'result' && !past;
      el.result.className = past ? 'result is-history' : 'result';
      el.shake.hidden = mode !== 'racing';
      el.stop.hidden = mode !== 'racing';
      el.again.hidden = past;
      el.edit.hidden = past;
      el.historyPrev.hidden = !past;
      el.historyNext.hidden = !past;
      el.historyClose.hidden = !past;
      el.historyOpen.hidden = mode !== 'input' || past || !historyList().length;
      el.redrawBox.hidden = mode !== 'result' || past;
      // 당첨 표시는 방금 끝난 결과 판에만(지난 결과 보기에는 없다). 결과 판이 닫히면 색종이도 치운다.
      el.winner.hidden = mode !== 'result' || past;
      if (mode !== 'result') clearConfetti();
      updateRedraw();
      updateImport();
      resetConfirm();
      guardLeave(mode !== 'input');
      fitResult(el.result, el.resultList);
    }

    // ── 당첨 연출: 결과 판 위쪽 1위 공의 색 원과 결과 판 뒤 색종이 ──

    function clearConfetti() {
      if (confettiTimer != null && typeof win.clearTimeout === 'function') win.clearTimeout(confettiTimer);
      confettiTimer = null;
      if (el.confetti.children && el.confetti.children.length) el.confetti.replaceChildren();
      el.confetti.hidden = true;
    }

    function celebrate(first) {
      clearConfetti();
      const entry = first && race ? race.entries[first.ballId] : null;
      el.winnerBall.style.backgroundColor = entry ? Render.colorFor(entry.color) : '';
      if (!entry || prefersReducedMotion(win)) return;
      el.confetti.replaceChildren(
        ...confettiPieces(CONFETTI_COUNT).map((p) => {
          const piece = doc.createElement('i');
          const s = piece.style;
          s.left = p.left + '%';
          s.backgroundColor = p.color;
          s.animationDelay = p.delay + 's';
          s.animationDuration = p.duration + 's';
          if (typeof s.setProperty === 'function') {
            s.setProperty('--drift', p.drift + 'px');
            s.setProperty('--tilt', p.tilt + 'deg');
          }
          return piece;
        })
      );
      el.confetti.hidden = false;
      if (typeof win.setTimeout === 'function') confettiTimer = win.setTimeout(clearConfetti, CONFETTI_MS);
    }

    // ── 화면 꺼짐 방지: 화면이 보이는 동안 Wake Lock을 잡고, 탭이 다시 보이면 다시 잡는다 ──
    // 지원하지 않거나 거절되면 조용히 넘어간다.

    function holdWakeLock() {
      const nav = win.navigator;
      const api = nav && nav.wakeLock;
      if (wake.sentinel || wake.pending || !api || typeof api.request !== 'function' || doc.hidden) return;
      wake.pending = true;
      Promise.resolve()
        .then(() => api.request('screen'))
        .then((sentinel) => {
          wake.pending = false;
          if (!sentinel) return;
          wake.sentinel = sentinel;
          if (typeof sentinel.addEventListener === 'function') {
            sentinel.addEventListener('release', () => {
              if (wake.sentinel === sentinel) wake.sentinel = null;
            });
          }
          if (doc.hidden) releaseWakeLock(); // 기다리는 사이 탭이 숨겨졌다: 다시 보일 때 새로 잡는다
        })
        .catch(() => {
          wake.pending = false;
        });
    }

    function releaseWakeLock() {
      const held = wake.sentinel;
      wake.sentinel = null;
      if (!held || typeof held.release !== 'function') return;
      Promise.resolve()
        .then(() => held.release())
        .catch(() => {});
    }

    // ── 키보드 ──

    function onKey(event) {
      const action = keyAction(event);
      if (!action) return;
      const prevent = () => {
        if (typeof event.preventDefault === 'function') event.preventDefault();
      };
      if (action === 'start') {
        const target = event.target;
        // 버튼에 포커스가 있으면 Space·Enter는 그 버튼의 일이다. 되돌릴 수 없는 버튼이면 키로 누르지 않게 막는다.
        if (target && ['BUTTON', 'SUMMARY', 'A'].includes(String(target.tagName || '').toUpperCase())) {
          if (Object.keys(confirmButtons).some((k) => confirmButtons[k] === target)) prevent();
          return;
        }
        if (startFromInput()) prevent();
        else if (mode !== 'input') prevent(); // 경기 중·결과 판에서는 아무것도 하지 않는다(페이지 스크롤도 막음)
        return;
      }
      if (action === 'fullscreen') {
        if (!fullscreenSupported()) return;
        prevent();
        toggleFullscreen();
        return;
      }
    }

    // ── 실수로 나가기 방지: 경기 중과 결과 판에서만 새로고침·탭 닫기 전에 브라우저가 묻는다 ──

    function onBeforeUnload(event) {
      if (mode === 'input') return undefined;
      if (event && typeof event.preventDefault === 'function') event.preventDefault();
      if (event) event.returnValue = '';
      return '';
    }

    function guardLeave(on) {
      if (on === guarded) return;
      guarded = on;
      if (on) {
        if (typeof win.addEventListener === 'function') win.addEventListener('beforeunload', onBeforeUnload);
      } else if (typeof win.removeEventListener === 'function') {
        win.removeEventListener('beforeunload', onBeforeUnload);
      }
    }

    // ── 두 번 누르기 확인(브라우저 확인 창 대신) ──

    function showConfirm() {
      const key = pendingKey(confirm, clock());
      if (!key) confirm = null;
      for (const name of Object.keys(confirmButtons)) {
        const button = confirmButtons[name];
        const waiting = key === name;
        const text = waiting ? CONFIRM_TEXT[name] : confirmLabels[name];
        const cls = waiting ? 'is-confirming' : '';
        labelButton(button, text, waiting, () => {
          if (button.className !== cls) button.className = cls;
        });
      }
    }

    function resetConfirm() {
      confirm = null;
      showConfirm();
    }

    // 버튼 key를 눌렀다. 두 번째 누름(0.4~3초)이면 true.
    function pressConfirm(key) {
      const r = confirmStep(confirm, key, clock());
      confirm = r.state;
      showConfirm();
      return r.fire;
    }

    // ── 지난 결과 ──

    function historyList() {
      return Array.isArray(settings.history) ? settings.history : [];
    }

    // 결과 판이 뜨는 순간 이력 맨 앞에 넣고 저장한다. 저장소가 막혀 있으면 이번 창에서만 기억한다.
    function recordResult() {
      const map = race && race.map && typeof race.map.name === 'string' ? race.map.name : '';
      const entry = historyEntry(race, map, Date.now());
      settings = normalizeSettings(Object.assign({}, settings, { history: addHistory(historyList(), entry) }));
      saveSettings(storage, settings);
    }

    function showHistory(index) {
      const list = historyList();
      if (mode !== 'input' || !list.length) return;
      viewing = Math.max(0, Math.min(list.length - 1, index));
      const entry = list[viewing];
      el.resultTitle.textContent = '지난 결과 (' + (viewing + 1) + '/' + list.length + ')';
      el.resultWhen.textContent = formatWhen(entry.at) + (entry.map ? ' · ' + entry.map : '');
      el.resultWhen.hidden = false;
      el.resultBasis.textContent = basisText(entry.direction);
      el.resultList.replaceChildren(...entry.ranking.map((r) => resultRow(doc, r)));
      el.historyPrev.disabled = viewing <= 0;
      el.historyNext.disabled = viewing >= list.length - 1;
      showPanels();
    }

    function closeHistory() {
      if (viewing < 0) return;
      viewing = -1;
      el.resultList.replaceChildren();
      showPanels();
    }

    function startRace(names, seed) {
      const map = resolveMap(settings.mapId, seed);
      race = Race.createRace({ map, names, seed, direction: settings.direction });
      lastNames = names.slice();
      renderer.setMap(map);
      sound.unlock();
      mode = 'racing';
      pinned = null;
      doneWait = null;
      raceClock = 0;
      boosted = false;
      liveTimer = 0;
      liveKey = '';
      shakeLabel = '';
      announced = '';
      announcements = [];
      rows.clear();
      el.liveList.replaceChildren();
      el.resultList.replaceChildren();
      el.liveBasis.textContent = basisText(race.direction);
      pendingSeed = newSeed(win);
      showPanels();
      renderLive();
      updateShake();
      renderer.draw({ race: race.view(), targetId: race.cameraTarget(), dt: 0, snap: true });
    }

    function toInput() {
      mode = 'input';
      race = null;
      pinned = null;
      doneWait = null;
      showPanels();
      refreshInput();
    }

    function showResult() {
      if (!race) return;
      mode = 'result';
      doneWait = null;
      pinned = null;
      el.resultTitle.textContent = '추첨 결과';
      el.resultWhen.textContent = '';
      el.resultWhen.hidden = true;
      el.resultBasis.textContent = basisText(race.direction);
      const ranking = race.ranking();
      el.resultList.replaceChildren(...ranking.map((r) => resultRow(doc, r)));
      recordResult();
      celebrate(ranking[0]);
      showPanels();
      renderLive();
      sound.fanfare();
      dirty = true;
    }

    // ── 순위판 ──

    function rowFor(item) {
      let row = rows.get(item.ballId);
      if (row) return row;
      const li = doc.createElement('li');
      const rank = doc.createElement('span');
      rank.className = 'rank';
      const dot = doc.createElement('span');
      dot.className = 'dot';
      dot.style.backgroundColor = Render.colorFor(race.entries[item.ballId].color);
      const name = doc.createElement('button');
      name.type = 'button';
      name.className = 'name';
      name.textContent = item.name;
      name.addEventListener('click', () => togglePin(item.ballId));
      li.append(rank, dot, name);
      row = { li, rank, rankText: '', state: '' };
      rows.set(item.ballId, row);
      return row;
    }

    function renderLive() {
      if (!race) return;
      liveTimer = 0;
      const order = race.liveOrder();
      const nodes = [];
      for (const item of order) {
        const row = rowFor(item);
        const rankText = item.finished ? item.rank + '위' : '';
        if (row.rankText !== rankText) {
          row.rank.textContent = rankText;
          row.rankText = rankText;
        }
        const state = (item.finished ? 'done' : '') + (pinned === item.ballId ? ' pinned' : '');
        if (row.state !== state) {
          row.li.className = state.trim();
          row.state = state;
        }
        nodes.push(row.li);
      }
      const key = order.map((item) => item.ballId).join(',');
      if (key !== liveKey) {
        el.liveList.replaceChildren(...nodes);
        liveKey = key;
      }
    }

    // 이름을 누르면 그 공을 따라가고, 다시 누르면 자동으로 돌아간다.
    function togglePin(ballId) {
      if (mode !== 'racing' || !race) return;
      const entry = race.entries[ballId];
      if (!entry || entry.finished || pinned === ballId) pinned = null;
      else pinned = ballId;
      renderLive();
    }

    function updateShake() {
      if (!race || mode !== 'racing') return;
      const left = race.done ? 0 : race.shakeCooldown();
      const label = left > 0 ? '흔들기 (' + Math.ceil(left) + '초)' : '흔들기';
      if (label !== shakeLabel) {
        el.shake.textContent = label;
        shakeLabel = label;
      }
      el.shake.disabled = race.done || left > 0;
    }

    // ── 진행 ──

    function targetId() {
      if (!race) return null;
      if (pinned != null) {
        const entry = race.entries[pinned];
        if (entry && !entry.finished) return pinned;
        pinned = null;
        liveTimer = LIVE_REFRESH;
      }
      return race.cameraTarget();
    }

    function absorb(events, live) {
      let finished = false;
      let done = false;
      for (const ev of events) {
        if (ev.type === 'finish') finished = true;
        else if (ev.type === 'done') done = true;
      }
      if (live) {
        renderer.handle(events);
        sound.handle(events);
      }
      // 당첨이 정해진 순간(1등 우선: 첫 도착, 꼴등 우선: 마지막 도착) 캔버스에 크게 발표한다. 경기마다 한 번.
      // 화면 없이 건너뛸 때도 띄워 둔다(그 뒤 그린 화면에 보인다). 경기는 모든 공이 도착할 때까지 이어진다.
      if (finished && !announced) {
        const ev = events.find((e) => Render.decidesWinner(e, race.direction, race.names.length));
        if (ev) {
          announced = Render.winnerText(race.direction, ev.name);
          announcements.push(announced);
          renderer.announce(announced);
        }
      }
      if (finished) liveTimer = LIVE_REFRESH;
      if (done && doneWait == null) doneWait = 0;
    }

    // 역전 슬로모션 중이면 true(그리기가 막 시작된 프레임에 "역전!"을 띄운다).
    function overtakeNow() {
      return mode === 'racing' && !!race && typeof race.overtakeSlowMotion === 'function' && race.overtakeSlowMotion();
    }

    function step(dt) {
      let drawDt = dt;
      if (mode === 'racing' && !race.done) {
        const sim = simSeconds(dt, race.slowMotion(), raceClock);
        raceClock += dt;
        if (!boosted && boostFactor(raceClock) !== 1) {
          boosted = true;
          el.liveBasis.textContent = basisText(race.direction) + ' · ' + boostLabel();
        }
        absorb(race.update(sim), true);
        drawDt = sim;
      }
      if (mode === 'racing' && doneWait != null) {
        doneWait += dt;
        if (doneWait >= RESULT_DELAY) showResult();
      }
      liveTimer += dt;
      if (mode === 'racing' && liveTimer >= LIVE_REFRESH) renderLive();
      updateShake();
      if (mode === 'racing' || dirty || renderer.effects.active) {
        renderer.draw({ race: race.view(), targetId: targetId(), dt: drawDt, overtake: overtakeNow() });
        dirty = false;
      }
    }

    // 캔버스 픽셀 크기를 화면 크기에 맞춘다. 바뀌었으면 true.
    function fitCanvas() {
      const c = el.canvas;
      const ratio = Math.min(2, Math.max(1, win.devicePixelRatio || 1));
      const w = Math.max(1, Math.round((c.clientWidth || 0) * ratio));
      const h = Math.max(1, Math.round((c.clientHeight || 0) * ratio));
      if (c.width === w && c.height === h) return false;
      c.width = w;
      c.height = h;
      return true;
    }

    function frame(now) {
      win.requestAnimationFrame(frame);
      const dt = lastFrame == null ? 0 : frameSeconds(now - lastFrame);
      lastFrame = now;
      if (fitCanvas()) dirty = true;
      try {
        if (confirm) showConfirm(); // 3초가 지나면 원래 글로
        if (mode === 'input') {
          if (dirty) drawPreview();
        } else {
          step(dt);
        }
      } catch (error) {
        if (win.console) win.console.error(error);
      }
    }

    // ── 버튼 ──

    function showSoundHint(status) {
      el.soundHint.hidden = status === 'ready';
      el.soundHint.textContent = status === 'unsupported'
        ? '이 브라우저에서 소리를 재생할 수 없습니다. 소리를 지원하는 브라우저를 사용하세요.'
        : '소리 재생을 허용하려면 화면을 한 번 눌러 주세요. 기기 음량도 확인하세요.';
    }

    // 입력 화면에서 추첨을 시작한다(버튼·Space·Enter). 시작했으면 true.
    function startFromInput() {
      if (mode !== 'input') return false;
      const info = describeInput(el.names.value);
      if (!info.canStart) return false;
      startRace(info.names, pendingSeed);
      return true;
    }

    function fullscreenSupported() {
      const de = doc.documentElement;
      return !!(de && typeof de.requestFullscreen === 'function');
    }

    function updateFullscreenButton() {
      el.fullscreen.textContent = doc.fullscreenElement ? '전체 화면 끝내기' : '전체 화면';
    }

    function toggleFullscreen() {
      if (!fullscreenSupported()) return;
      const p = doc.fullscreenElement ? doc.exitFullscreen() : doc.documentElement.requestFullscreen();
      if (p && typeof p.catch === 'function') p.catch(() => {});
    }

    el.names.addEventListener('input', onChange);
    el.map.addEventListener('change', onChange);
    el.dirFirst.addEventListener('change', onChange);
    el.dirLast.addEventListener('change', onChange);
    el.start.addEventListener('click', startFromInput);
    el.shake.addEventListener('click', () => {
      if (mode === 'racing' && race && race.shake()) updateShake();
    });
    el.stop.addEventListener('click', () => {
      if (mode !== 'racing') return;
      if (pressConfirm('stop')) toInput();
    });
    el.again.addEventListener('click', () => {
      if (mode !== 'result' || !lastNames) return;
      if (pressConfirm('again')) startRace(lastNames, newSeed(win));
    });
    el.edit.addEventListener('click', () => {
      if (mode !== 'result') return;
      if (pressConfirm('edit')) toInput();
    });
    el.redraw.addEventListener('click', redraw);
    el.redrawLess.addEventListener('click', () => changeRedraw(-1));
    el.redrawMore.addEventListener('click', () => changeRedraw(1));
    el.importList.addEventListener('click', importList);
    // 다른 탭의 달리기 화면이 명단을 바꾸면 가져오기 버튼을 다시 본다.
    if (typeof win.addEventListener === 'function') {
      win.addEventListener('storage', (event) => {
        if (!event || event.key == null || event.key === OTHER_KEY) updateImport();
      });
    }
    el.historyOpen.addEventListener('click', () => showHistory(0));
    el.historyPrev.addEventListener('click', () => showHistory(viewing - 1));
    el.historyNext.addEventListener('click', () => showHistory(viewing + 1));
    el.historyClose.addEventListener('click', closeHistory);
    el.fullscreen.hidden = !fullscreenSupported();
    el.fullscreen.addEventListener('click', toggleFullscreen);
    if (typeof doc.addEventListener === 'function') {
      doc.addEventListener('fullscreenchange', updateFullscreenButton);
      doc.addEventListener('keydown', onKey);
      for (const type of ['click', 'keydown']) {
        doc.addEventListener(type, sound.unlock);
      }
      doc.addEventListener('visibilitychange', () => {
        if (doc.hidden) releaseWakeLock();
        else {
          holdWakeLock();
          sound.unlock();
        }
      });
    }
    if (typeof win.addEventListener === 'function') {
      win.addEventListener('resize', () => {
        dirty = true;
        fitResult(el.result, el.resultList);
      });
    }

    sound.prepare(showSoundHint);
    applySettings();
    // 주소 끝에 붙은 명단을 이름 칸에 넣고 저장한 뒤, 주소에서 지운다(새로고침해도 다시 덮지 않게).
    const given = hashNames(win.location ? win.location.hash : '');
    if (given != null && el.names.value !== given) {
      el.names.value = given;
      onChange();
    }
    if (given != null && win.history && typeof win.history.replaceState === 'function') {
      try {
        win.history.replaceState(null, '', win.location.pathname + win.location.search);
      } catch (error) {
        // 주소를 못 바꿔도 명단은 이미 들어갔다.
      }
    }
    showPanels();
    refreshInput();
    fitCanvas();
    holdWakeLock();
    if (typeof win.requestAnimationFrame === 'function') win.requestAnimationFrame(frame);

    // ── 점검 훅(테스트가 쓴다) ──
    return {
      // 입력칸을 채우고 바로 시작한다. names는 배열이나 글. 시작했으면 true.
      start(options) {
        const o = options || {};
        if (o.names != null) el.names.value = Array.isArray(o.names) ? o.names.join('\n') : String(o.names);
        if (o.mapId != null) el.map.value = isMapChoice(o.mapId) ? o.mapId : RANDOM_MAP;
        if (o.direction === 'first' || o.direction === 'last') {
          el.dirFirst.checked = o.direction === 'first';
          el.dirLast.checked = o.direction === 'last';
        }
        onChange();
        const info = describeInput(el.names.value);
        if (!info.canStart) return false;
        startRace(info.names, isNumber(o.seed) ? Math.floor(o.seed) >>> 0 : pendingSeed);
        return true;
      },
      // 화면 없이 seconds초만큼 경기를 진행한다. 모두 도착하면 바로 결과 화면.
      fastForward(seconds) {
        if (mode !== 'racing' || !race) return mode;
        let left = isNumber(seconds) && seconds > 0 ? seconds : 0;
        while (left > 1e-9 && !race.done) {
          const h = Math.min(left, FAST_CHUNK);
          absorb(race.update(h), false);
          left -= h;
        }
        if (race.done) showResult();
        else renderLive();
        updateShake();
        renderer.draw({ race: race.view(), targetId: targetId(), dt: 0, snap: true, overtake: overtakeNow() });
        return mode;
      },
      state() {
        return mode;
      },
      // 지금 경기 진행 배속(느린 장면 제외). 60초(화면 시간) 뒤 1.5.
      speed() {
        return mode === 'racing' ? boostFactor(raceClock) : 1;
      },
      // 경기 화면이 이어진 시간(화면 초).
      raceClock() {
        return raceClock;
      },
      // 경기 시간(초), 모두 도착했는지, 지금 느린 장면인지.
      simTime() {
        return race ? race.time : 0;
      },
      raceDone() {
        return !!race && race.done;
      },
      slowNow() {
        return !!race && !race.done && race.slowMotion();
      },
      ranking() {
        return race ? race.ranking() : [];
      },
      // 저장해 둔 지난 결과(최신이 앞).
      history() {
        return historyList().slice();
      },
      // 지난 결과 보기를 연다(index 0이 최신). 입력 화면이고 이력이 있어야 열린다. 보고 있는 번호(-1이면 닫힘).
      showHistory(index) {
        showHistory(isNumber(index) ? index : 0);
        return viewing;
      },
      // 이번 경기에서 띄운 당첨 순간 발표 글 목록과 마지막으로 그린 발표 글 자리(캔버스 픽셀, 없으면 null).
      announcements() {
        return announcements.slice();
      },
      bannerBox() {
        return renderer.bannerBox;
      },
      // 당첨 연출 상태: 당첨 표시가 보이는지, 1위 공 색, 색종이 조각 수.
      celebration() {
        return {
          winner: !el.winner.hidden,
          color: el.winnerBall.style.backgroundColor || '',
          confetti: el.confetti.hidden ? 0 : (el.confetti.children || []).length,
        };
      },
    };
  }

  return {
    STORAGE_KEY,
    OTHER_KEY,
    REDRAW_MAX,
    removeNames,
    redrawPlan,
    readOtherText,
    RANDOM_MAP,
    MAX_FRAME_DT,
    SLOW_FACTOR,
    defaultSettings,
    normalizeSettings,
    loadSettings,
    saveSettings,
    describeInput,
    resolveMap,
    basisText,
    BOOST_AFTER,
    BOOST_FACTOR,
    boostFactor,
    boostLabel,
    frameSeconds,
    simSeconds,
    formatTime,
    newSeed,
    HISTORY_MAX,
    CONFIRM_MS,
    CONFIRM_MIN_MS,
    CONFIRM_TEXT,
    normalizeHistory,
    historyEntry,
    addHistory,
    formatWhen,
    confirmStep,
    pendingKey,
    FIT_MIN,
    NAME_FIT_MIN,
    fitLine,
    fitResult,
    labelButton,
    keyAction,
    hashNames,
    isTypingTarget,
    prefersReducedMotion,
    CONFETTI_COUNT,
    CONFETTI_MS,
    confettiPieces,
    boot,
  };
});
