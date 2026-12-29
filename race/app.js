// 달리기 추첨 화면: 입력·버튼·카운트다운·순위판·중계 자막·결과 화면, 저장(localStorage 'race:v1').
// 브라우저에서는 course·sim·render·sound·commentary 다음에 싣고, 점검 훅 window.RaceApp을 만든다.
// Node 테스트(require)에서는 순수 함수와 boot(win)을 내보낸다.
// 입력한 이름은 textContent로만 화면에 넣는다.
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(
      require('./course.js'),
      require('./sim.js'),
      require('./render.js'),
      require('./sound.js'),
      require('./commentary.js')
    );
  } else {
    const api = factory(root.RaceCourse, root.RaceSim, root.RaceRender, root.RaceSound, root.RaceCommentary);
    root.RaceApp = root.document ? api.boot(root) : api;
  }
})(typeof self !== 'undefined' ? self : this, function (Course, Sim, Render, Sound, Commentary) {
  'use strict';

  const STORAGE_KEY = 'race:v1';
  const MAX_FRAME_DT = 0.1; // 프레임당 최대 진행(초). 탭이 숨었다 돌아와도 한 번에 많이 가지 않는다.
  const COUNTDOWN = 3; // "3, 2, 1" 카운트다운 길이(초, 숫자당 1초). 경기 시간에 넣지 않는다.
  const INTRO_MAX = 8; // 소개 멘트 단계 최대 길이(초). 끝 알림을 놓쳐도 이만큼 지나면 카운트다운.
  const INTRO_GAP = 0.5; // 소개 멘트가 끝나고 카운트다운까지 쉬는 시간(초)
  const RESULT_DELAY = 1.5; // 모두 도착한 뒤 결과 판을 띄우기까지(초)
  const LIVE_REFRESH = 0.2; // 순위판 갱신 간격(초)
  const CAPTION_LINES = 5; // 중계 자막 줄 수
  const MAX_TEXT = 10000; // 저장하는 이름 글의 최대 길이
  const FAST_CHUNK = 1; // fastForward 한 번에 진행할 길이(초)
  const HISTORY_MAX = 5; // 저장해 두는 지난 결과 수(최신이 앞)
  const HISTORY_NAMES = 50; // 결과 한 건에 저장하는 최대 순위 수(인원 상한과 같다)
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
  // 다른 추첨 화면(행운볼)의 저장 키. 명단 가져오기에서 읽기만 하고 쓰지 않는다.
  const OTHER_KEY = 'roulette:v1';
  const REDRAW_MAX = 10; // 당첨자 빼고 다시: 한 번에 뺄 수 있는 최대 인원(1~10)
  // 소리 버튼 글: 지금 상태를 적는다(달리기 게임 전광판과 같은 문구·아이콘).
  const SOUND_ON_LABEL = '🔊 소리 켬';
  const SOUND_OFF_LABEL = '🔇 소리 끔';
  // 키보드(입력 칸에 포커스가 없을 때): Space·Enter는 시작만, F 전체 화면, M 소리 켬/끔.
  // 되돌릴 수 없는 버튼(다시·그만하기·빼고 다시·고치기)은 키로 실행하지 않는다.
  // 한글 입력 상태에서도 되게 물리 키(code)를 먼저 보고, 없으면 key를 본다.
  const KEY_CODES = Object.freeze({ Space: 'start', Enter: 'start', NumpadEnter: 'start', KeyF: 'fullscreen', KeyM: 'sound' });
  const KEY_NAMES = Object.freeze({ ' ': 'start', Spacebar: 'start', Enter: 'start', f: 'fullscreen', F: 'fullscreen', m: 'sound', M: 'sound' });
  // 당첨 연출: 결과 판 뒤로 떨어지는 색종이(2~3초). 움직임 줄이기 설정이면 만들지 않는다.
  const CONFETTI_COUNT = 40;
  const CONFETTI_MS = 3000; // 색종이를 치우는 시각(마지막 조각이 떨어진 뒤)
  const CONFETTI_COLORS = Object.freeze(['#ffce4a', '#8adbb8', '#ff8f7a', '#8ab8ff', '#c59cf0', '#ffffff']);

  function soundLabel(on) {
    return on ? SOUND_ON_LABEL : SOUND_OFF_LABEL;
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

  // keydown → 'start' | 'fullscreen' | 'sound' | ''. 입력 칸 포커스·조합 키(Ctrl·Alt·Cmd)·누르고 있기·한글 조합 중이면 ''.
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
    const n = typeof count === 'number' && Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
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
  const NO_KINGS = '반칙·꽈당·부스터 없이 깨끗한 경기!';
  const TITLE_INPUT = '달리기 추첨';
  const TITLE_RACING = '달리기 순위';
  // VAR 판독 연출 시간표(화면 초): 배지 → 0.2배 다시 보기 → 멈춘 장면(결승선·가슴 표시) → 발표 → 경기 이어 감.
  const VAR_STAGES = Object.freeze([
    ['badge', 1],
    ['replay', 3.6],
    ['freeze', 0.8],
    ['verdict', 3], // 발표 판이 머무는 시간(1.6초 → 3초)
  ]);
  const VAR_TIME = VAR_STAGES.reduce((sum, s) => sum + s[1], 0); // 연출 전체 길이(초)
  const VAR_REPLAY_RATE = 0.2; // 다시 보기 빠르기(경기 시간 / 화면 시간)
  const VAR_RECORD = 1.5; // 결승 직전 기록해 두는 길이(경기 초)
  const VAR_RECORD_FROM = 40; // 선두가 결승선 이 거리 안이면 기록을 시작한다(m)
  const VAR_RECORD_PEOPLE = 4; // 한 장면에 기록하는 사람 수(진행 거리 앞에서부터)
  const VAR_JUDGING = '판독 중';
  const INTRO_SOON = '곧 출발합니다'; // 소개 단계 캔버스 자막의 둘째 줄

  function isNumber(value) {
    return typeof value === 'number' && Number.isFinite(value);
  }

  // ── 순수 함수 ────────────────────────────────────────────────

  function defaultSettings() {
    return { text: '', sound: true };
  }

  // 저장값을 검사해 고친다. 항목이 깨졌으면 그 항목만 기본값. 지난 결과(history)는 있을 때만 둔다.
  function normalizeSettings(value) {
    const d = defaultSettings();
    if (!value || typeof value !== 'object' || Array.isArray(value)) return d;
    const out = {
      text: typeof value.text === 'string' ? value.text.slice(0, MAX_TEXT) : d.text,
      sound: typeof value.sound === 'boolean' ? value.sound : d.sound,
    };
    const history = normalizeHistory(value.history);
    if (history.length) out.history = history;
    return out;
  }

  // 지난 결과 한 건 {at, kings, ranking: [{rank, bib, name, time, forced}]}. 깨졌으면 null.
  // 달리기는 코스가 하나이고 순서 기준이 없어 맵 이름·순서 기준을 두지 않는다.
  function normalizeEntry(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    if (!isNumber(value.at) || !Array.isArray(value.ranking)) return null;
    const ranking = [];
    for (const r of value.ranking.slice(0, HISTORY_NAMES)) {
      if (!r || typeof r !== 'object' || typeof r.name !== 'string') continue;
      ranking.push({
        rank: isNumber(r.rank) ? r.rank : ranking.length + 1,
        bib: isNumber(r.bib) ? r.bib : null,
        name: r.name.slice(0, 40),
        time: isNumber(r.time) ? r.time : null,
        forced: r.forced === true,
      });
    }
    if (!ranking.length) return null;
    return {
      at: value.at,
      kings: typeof value.kings === 'string' ? value.kings.slice(0, 300) : '',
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

  // 끝난 경기 → 지난 결과 한 건(끝난 시각·순위·반칙왕 줄).
  function historyEntry(ranking, kings, at) {
    return normalizeEntry({
      at,
      kings,
      ranking: ranking.map((r) => ({ rank: r.rank, bib: r.bib, name: r.name, time: r.time, forced: !!r.forced })),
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

  // 결과 판의 이름 칸: "3번 이름"(번호가 없으면 이름만).
  function rankLabel(r) {
    return (isNumber(r.bib) ? r.bib + '번 ' : '') + r.name;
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

  // 이름 글 → 인원 표시·오류·알림·시작 가능 여부.
  // empty: 아무것도 넣지 않은 처음 화면(오류를 빨간 글 대신 흐린 안내로 보인다).
  // warningSummary: 시작 버튼 옆 요약("중복 2건 · 3명 제외"). 알림은 시작을 막지 않는다.
  function describeInput(text) {
    const parsed = Sim.parseNames(text);
    const count = parsed.names.length;
    const summary = [];
    if (parsed.duplicates) summary.push('중복 ' + parsed.duplicates + '건');
    if (parsed.warnings.includes(Sim.WARNING_SPACED)) summary.push('띄어쓰기 확인');
    if (parsed.dropped) summary.push(parsed.dropped + '명 제외');
    return {
      names: parsed.names,
      errors: parsed.errors,
      warnings: parsed.warnings,
      warningSummary: summary.join(' · '),
      empty: !String(text == null ? '' : text).trim(),
      count,
      countText: count + '명',
      canStart: count >= Sim.MIN_RUNNERS,
    };
  }

  // 이름 글 → 입력 조각 [{item, count}]과 사람 이름 → 조각 번호(Map).
  // 나눔·정리·번호(#2) 규칙은 sim.js parseNames와 같다(조각 하나씩 parseNames로 읽어 이름과 인원을 얻는다).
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
      const one = Sim.parseNames(part).names;
      if (!one.length) continue;
      const item = one[0];
      slots.push({ item, count: one.length });
      for (let i = 0; i < one.length && total < Sim.MAX_RUNNERS; i++) {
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

  // 이름 글에서 사람 이름들을 하나씩 뺀 글(한 줄에 "이름" 또는 "이름*인원"). `이름*3`은 인원만 하나 준다.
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

  // 당첨자 빼고 다시: 결과 순위 위에서 n명을 뺀 명단과 버튼 상태.
  function redrawPlan(text, ranking, n) {
    const count = clampRedraw(n);
    const names = (ranking || []).slice(0, count).map((r) => r.name);
    const r = removeNames(text, names);
    const left = describeInput(r.text).count;
    const canRedraw = r.removed > 0 && left >= Sim.MIN_RUNNERS;
    return {
      n: count,
      names,
      text: r.text,
      left,
      canRedraw,
      label: '위에서 ' + count + '명 빼고 다시',
      reason: canRedraw
        ? ''
        : '빼고 나면 ' + left + '명만 남아 다시 할 수 없습니다. 빼는 수를 줄이세요(' + Sim.MIN_RUNNERS + '명 이상 필요).',
    };
  }

  // 행운볼 추첨 화면이 저장한 명단 글(없거나 깨졌으면 ''). 읽기만 한다.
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

  // 두 프레임 사이 시간(ms) → 이번 프레임에 진행할 초(0~0.1).
  function frameSeconds(ms) {
    if (!isNumber(ms) || ms <= 0) return 0;
    return Math.min(MAX_FRAME_DT, ms / 1000);
  }

  // 카운트다운 남은 시간 → 보여 줄 글자('3'·'2'·'1', 끝났으면 '').
  function countdownLabel(left) {
    if (!isNumber(left) || left <= 0) return '';
    const n = Math.ceil((left / COUNTDOWN) * 3 - 1e-9);
    return String(Math.max(1, Math.min(3, n)));
  }

  function formatTime(t) {
    return isNumber(t) ? t.toFixed(2) + '초' : '-';
  }

  // 사건 하나 → 중계 자막 한 줄(자막으로 쓰지 않는 사건이면 null).
  // 코너에서 밀려남은 너무 잦고, 물웅덩이를 무사히 지나간 것은 사건이 아니라 뺀다.
  function captionFor(event, runners) {
    if (!event || typeof event.type !== 'string') return null;
    if (event.type === 'wide') return null;
    if (event.type === 'puddle' && event.fell === false) return null;
    // 잔디 지름길은 결과(걸림·성공) 사건만 자막으로 쓴다(들어섬·돌아감·다시 오름은 뺀다).
    if (event.type === 'shortcut' && event.result !== 'caught' && event.result !== 'success') return null;
    return Sim.describe(event, runners);
  }

  // 반칙왕·꽈당왕·부스터왕 한 줄(race.stats()에서).
  function kingsText(stats) {
    const s = stats || {};
    const parts = [
      ['반칙왕', s.foulKing],
      ['꽈당왕', s.fallKing],
      ['부스터왕', s.boostKing],
    ]
      .filter((item) => item[1])
      .map((item) => item[0] + ' ' + item[1].bib + '번 ' + String(item[1].name) + ' (' + item[1].count + '회)'); // "번"은 등번호와 헷갈려 "회"
    return parts.length ? parts.join(' · ') : NO_KINGS;
  }

  // VAR 연출 시작부터 지난 시간(화면 초) → 단계 'badge'|'replay'|'freeze'|'verdict'|'done'(순수 함수).
  function varStage(elapsed) {
    const t = isNumber(elapsed) ? Math.max(0, elapsed) : 0;
    let end = 0;
    for (const [name, length] of VAR_STAGES) {
      end += length;
      if (t < end - 1e-9) return name;
    }
    return 'done';
  }

  // 단계가 시작되는 시각(화면 초, VAR 연출 시작 기준). 없는 단계면 VAR_TIME.
  function varStageStart(stage) {
    let start = 0;
    for (const [name, length] of VAR_STAGES) {
      if (name === stage) return start;
      start += length;
    }
    return VAR_TIME;
  }

  // 다시 보기·멈춘 장면에서 보여 줄 경기 시각: 1등 가슴이 결승선에 닿는 순간(t1) 앞 (다시 보기 길이 × 0.2)초부터 t1까지.
  function varReplayTime(elapsed, t1) {
    const span = varStageLength('replay') * VAR_REPLAY_RATE;
    const k = Math.min(1, Math.max(0, ((isNumber(elapsed) ? elapsed : 0) - varStageStart('replay')) / varStageLength('replay')));
    return t1 - span + span * k;
  }

  function varStageLength(stage) {
    const s = VAR_STAGES.find((item) => item[0] === stage);
    return s ? s[1] : 0;
  }

  // 발표 판 문구: "판독 결과: 1위 ○번 ○○ (0.03초 차)".
  function varVerdictText(winner, gap) {
    const name = winner ? winner.bib + '번 ' + String(winner.name) : '';
    return '판독 결과: 1위 ' + name + ' (' + (isNumber(gap) ? gap.toFixed(2) : '-') + '초 차)';
  }

  // 경기 중 단계(소개 멘트·카운트다운·달리는 중·VAR 판독). 결과 판이 뜨면 경기 중이 아니다.
  function isRunning(mode) {
    return mode === 'intro' || mode === 'countdown' || mode === 'racing' || mode === 'var';
  }

  // 패널 제목: 경기 중(소개 멘트부터 결과 판이 뜨기 전까지)은 "달리기 순위", 그 밖에는 "달리기 추첨".
  function panelTitle(mode) {
    return isRunning(mode) ? TITLE_RACING : TITLE_INPUT;
  }

  // 전체 화면 버튼을 보일지: 브라우저가 전체 화면을 허락하고(document.fullscreenEnabled) 요청 함수가 있어야 한다.
  function fullscreenAvailable(doc) {
    const de = doc && doc.documentElement;
    return !!(doc && doc.fullscreenEnabled && de && typeof de.requestFullscreen === 'function');
  }

  // 시드용 32비트 수. crypto.getRandomValues를 쓴다.
  function newSeed(win) {
    const c = win && win.crypto;
    if (c && typeof c.getRandomValues === 'function') {
      const a = new Uint32Array(1);
      c.getRandomValues(a);
      return a[0];
    }
    return Math.imul(Date.now() >>> 0, 2654435761) >>> 0;
  }

  // 해설 시드: 경기 시드에서 만든다(같은 경기면 같은 해설).
  function commentarySeed(seed) {
    return (Math.imul((isNumber(seed) ? seed : 0) >>> 0, 2654435761) ^ 0x5bd1e995) >>> 0;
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

  // ── 화면 ─────────────────────────────────────────────────────

  function boot(win) {
    const doc = win.document;
    const $ = (id) => doc.getElementById(id);
    const el = {
      canvas: $('board'),
      title: $('panel-title'),
      countdown: $('countdown'),
      names: $('names'),
      count: $('count'),
      errors: $('errors'),
      start: $('start'),
      setup: $('setup'),
      live: $('live'),
      liveList: $('live-list'),
      captions: $('captions'),
      stop: $('stop'),
      result: $('result'),
      resultList: $('result-list'),
      resultKings: $('result-kings'),
      again: $('again'),
      edit: $('edit'),
      sound: $('sound'),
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
      winner: $('winner'),
      importList: $('import-list'),
      winnerKid: $('winner-kid'),
      confetti: $('confetti'),
    };
    // 지난 결과·빼고 다시·가져오기·당첨 표시 요소가 없는 문서(옛 테스트의 가짜 DOM)에서도 돌도록 화면에 붙이지 않은 요소로 채운다.
    for (const key of [
      'resultTitle', 'resultWhen', 'historyOpen', 'historyPrev', 'historyNext', 'historyClose',
      'redrawBox', 'redraw', 'redrawLess', 'redrawMore', 'redrawCount', 'redrawNote', 'importList',
      'winner', 'winnerKid', 'confetti',
    ]) {
      if (!el[key]) {
        el[key] = doc.createElement(
          /^(resultWhen|redrawNote)$/.test(key) ? 'p'
            : /^(redrawBox|redrawCount|winner)$/.test(key) ? 'span'
              : key === 'winnerKid' ? 'canvas' : key === 'confetti' ? 'div' : 'button'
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
    sound.setEnabled(settings.sound);
    // 해설자 음성(경기 내내 중계). speechSynthesis가 없는 브라우저에서는 조용히 아무것도 하지 않는다.
    const perf = win.performance && typeof win.performance.now === 'function' ? win.performance : null;
    const speaker = Sound.createSpeaker({
      synth: win.speechSynthesis || null,
      Utterance: win.SpeechSynthesisUtterance || null,
      enabled: settings.sound,
      clock: () => (perf ? perf.now() : Date.now()) / 1000,
    });
    let narration = null; // 경기마다 새 해설(해설 시드는 경기 시드에서)
    const course = Course.createCourse();
    // 말풍선 문장은 음성과 같은 speechLine을 쓴다.
    const renderer = Render.createRenderer(el.canvas, { course, lineFor: Sound.speechLine });

    let mode = 'input'; // 'input' | 'intro' | 'countdown' | 'racing' | 'var' | 'result'
    let race = null;
    let varEnabled = false; // 이 경기에서 VAR 연출을 할지(instant 시작·건너뛰기는 연출 없이 결과만)
    let varShow = null; // 지금·지난 VAR {actor, target, gap, t1, t2, elapsed, stage, revealed, tape}
    let varTape = []; // 결승 직전 기록 [{t, rs: [{id, p, lat, state, speed, shortcut}]}]
    let preview = null;
    let pendingSeed = newSeed(win);
    let lastNames = null;
    let pinned = null;
    let countdownLeft = 0;
    let introTime = 0; // 소개 단계에 머문 시간(초)
    let introQuiet = 0; // 소개 멘트가 끝난 뒤 지난 시간(초)
    let countdownText = '';
    let doneWait = null;
    let paused = false;
    let lastFrame = null;
    let frameNow = 0; // 이번 프레임 시각(초, 해설 이어 말하기용)
    let sizeKey = '';
    let liveTimer = 0;
    let liveKey = '';
    let captions = [];
    let heldCaptions = []; // VAR 발표 전까지 자막 목록에 넣지 않고 두는 1·2등 도착 자막
    let introText = ''; // 소개 단계에 캔버스 가운데 띄우는 소개 문장
    let frameEvents = null; // 이번 프레임 경기 사건(말풍선용, 그린 뒤 비운다)
    let dirty = true;
    let viewing = -1; // 지난 결과 보기 중이면 history 번호(0이 최신), 아니면 -1
    let confirm = null; // 두 번 누르기 대기 {key, at}
    let guarded = false; // beforeunload를 걸었는지
    const rows = new Map(); // 사람 id → 순위판 줄
    const clock = () => (perf ? perf.now() : Date.now()); // 두 번 누르기 시계(ms)
    let redrawN = 1; // 당첨자 빼고 다시: 뺄 인원(1~10)
    const confirmButtons = { stop: el.stop, again: el.again, edit: el.edit, redraw: el.redraw, import: el.importList };
    const confirmLabels = {};
    for (const key of Object.keys(confirmButtons)) confirmLabels[key] = confirmButtons[key].textContent;
    let winnerId = null; // 당첨 표시에 그린 1위 선수 id(없으면 null)
    let confettiTimer = null;
    const wake = { sentinel: null, pending: false }; // 화면 꺼짐 방지(Wake Lock)

    // ── 입력 ──

    function applySettings() {
      el.names.value = settings.text;
      updateSoundButton();
    }

    function onChange() {
      settings = normalizeSettings({ text: String(el.names.value || ''), sound: settings.sound, history: settings.history });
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

    // ── 명단 가져오기(행운볼 추첨 화면의 저장 명단을 읽기만 한다) ──

    // 입력 화면이고 행운볼 쪽에 지금과 다른 명단이 있을 때만 버튼을 보인다.
    function updateImport() {
      const other = mode === 'input' && viewing < 0 ? readOtherText(storage) : '';
      el.importList.hidden = !other || other === String(el.names.value || '');
    }

    // 50명을 넘는 명단이면 입력 칸 아래 "확인 필요" 상자에 초과 알림이 그대로 뜬다.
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
      return redrawPlan(el.names.value, race ? race.ranking() : [], redrawN);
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
      if (info.canStart) startRace(info.names, newSeed(win), false);
    }

    // 시작 전 캔버스: 출발선에 늘어선 캐릭터. 대열 모양만 보여 주고, 실제 자리는 [추첨 시작]을 누르는 순간
    // 새 시드로 다시 섞는다(미리 보기로 자리를 고를 수 없게).
    function buildPreview(names) {
      preview = null;
      if (names.length) {
        try {
          preview = Sim.createRace({ names, seed: pendingSeed, course });
        } catch (error) {
          preview = null;
        }
      }
      dirty = true;
    }

    // ── 그리기 ──

    function followId() {
      if (!race || pinned == null) return null;
      const r = race.runners[pinned];
      if (!r || r.finished) {
        pinned = null;
        liveTimer = LIVE_REFRESH;
        return null;
      }
      return pinned;
    }

    // 지금 화면 크기에서 카메라를 목표 자리로 바로 옮긴 값(건너뛰기 뒤에 쓴다).
    function snapCamera(target) {
      const last = renderer.last;
      let viewW = last ? last.viewW : 0;
      let viewH = last ? last.viewH : 0;
      if (!(viewW > 0 && viewH > 0)) {
        const size = renderer.resize();
        const sh = Math.min(Render.stripHeight(size.height), Math.max(0, size.height - 40));
        viewW = size.width;
        viewH = Math.max(1, size.height - sh);
      }
      return Render.droneCamera({
        runners: target.runners,
        course,
        n: target.runners.length,
        viewW,
        viewH,
        current: null,
        dt: 0,
        follow: followId(),
        spotlight: target.spotlight(),
      });
    }

    function render(dt, snap) {
      const shown = mode === 'input' ? preview : race;
      const target = shown ? shown.view() : shown; // 경기 단계 사이를 이은 자리(주사율이 높은 화면에서 떨리지 않게)
      const view = { dt, follow: mode === 'input' ? null : followId() };
      if (snap && target) view.camera = snapCamera(target);
      if (mode === 'var' && varShow) view.var = varView();
      // 소개 단계: 소개 문장과 "곧 출발합니다"를 캔버스 가운데 큰 자막으로(음성과 따로 화면 상태로 그린다).
      if (mode === 'intro' && introText) view.intro = { text: introText, sub: INTRO_SOON };
      if (frameEvents && mode !== 'input') view.events = frameEvents;
      frameEvents = null;
      renderer.draw(target, view);
      dirty = false;
    }

    // 캔버스 픽셀 크기를 화면 크기에 맞춘다. 바뀌었으면 true.
    function fitCanvas() {
      const size = renderer.resize();
      const key = size.width + 'x' + size.height + '@' + size.pixelRatio;
      if (key === sizeKey) return false;
      sizeKey = key;
      return true;
    }

    // ── 화면 전환 ──

    function showPanels() {
      const running = isRunning(mode);
      el.setup.hidden = mode !== 'input';
      el.live.hidden = mode === 'input';
      el.result.hidden = mode !== 'result';
      el.stop.hidden = !running;
      el.countdown.hidden = mode !== 'countdown';
      if (el.title) el.title.textContent = panelTitle(mode);
      // 좁은 화면 경기 중 배치(한 화면, 페이지 스크롤 없음)는 CSS가 이 클래스로 고른다.
      const de = doc.documentElement;
      if (de && de.classList) de.classList.toggle('race-running', running);
      // 지난 결과 보기(입력 화면에서 결과 판 모양으로 띄운다).
      if (mode !== 'input') viewing = -1;
      const past = viewing >= 0;
      if (past) el.result.hidden = false;
      el.result.className = past ? 'result is-history' : 'result';
      el.again.hidden = past;
      el.edit.hidden = past;
      el.historyPrev.hidden = !past;
      el.historyNext.hidden = !past;
      el.historyClose.hidden = !past;
      el.historyOpen.hidden = mode !== 'input' || past || !historyList().length;
      el.redrawBox.hidden = mode !== 'result' || past;
      // 당첨 표시는 방금 끝난 결과 판에만(지난 결과 보기에는 없다). 결과 판이 닫히면 색종이도 치운다.
      el.winner.hidden = mode !== 'result' || past || winnerId == null;
      if (mode !== 'result') clearConfetti();
      updateRedraw();
      updateImport();
      resetConfirm();
      guardLeave(mode !== 'input');
      fitResult(el.result, el.resultList);
    }

    // ── 당첨 연출: 결과 판 위쪽 1위 캐릭터와 결과 판 뒤 색종이 ──

    function clearConfetti() {
      if (confettiTimer != null && typeof win.clearTimeout === 'function') win.clearTimeout(confettiTimer);
      confettiTimer = null;
      if (el.confetti.children && el.confetti.children.length) el.confetti.replaceChildren();
      el.confetti.hidden = true;
    }

    function celebrate(first) {
      clearConfetti();
      winnerId = first && isNumber(first.id) ? first.id : null;
      if (winnerId == null) return;
      Render.drawWinner(el.winnerKid, first);
      if (prefersReducedMotion(win)) return;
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
        if (target && String(target.tagName || '').toUpperCase() === 'BUTTON') {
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
      prevent();
      toggleSound();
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

    function resultRow(r) {
      const li = doc.createElement('li');
      li.className = r.rank <= 3 ? 'top top-' + r.rank : '';
      const rank = doc.createElement('span');
      rank.className = 'rank';
      rank.textContent = r.rank + '위';
      const name = doc.createElement('span');
      name.className = 'name';
      name.textContent = rankLabel(r);
      const time = doc.createElement('span');
      time.className = 'time';
      time.textContent = formatTime(r.time) + (r.forced ? ' · 시간 초과' : '');
      li.append(rank, name, time);
      return li;
    }

    // 결과 판이 뜨는 순간 이력 맨 앞에 넣고 저장한다. 저장소가 막혀 있으면 이번 창에서만 기억한다.
    function recordResult(ranking, kings) {
      const entry = historyEntry(ranking, kings, Date.now());
      settings = normalizeSettings(Object.assign({}, settings, { history: addHistory(historyList(), entry) }));
      saveSettings(storage, settings);
    }

    function showHistory(index) {
      const list = historyList();
      if (mode !== 'input' || !list.length) return;
      viewing = Math.max(0, Math.min(list.length - 1, index));
      const entry = list[viewing];
      el.resultTitle.textContent = '지난 결과 (' + (viewing + 1) + '/' + list.length + ')';
      el.resultWhen.textContent = formatWhen(entry.at);
      el.resultWhen.hidden = false;
      el.resultList.replaceChildren(...entry.ranking.map(resultRow));
      el.resultKings.textContent = entry.kings;
      el.historyPrev.disabled = viewing <= 0;
      el.historyNext.disabled = viewing >= list.length - 1;
      showPanels();
    }

    function closeHistory() {
      if (viewing < 0) return;
      viewing = -1;
      el.resultList.replaceChildren();
      el.resultKings.textContent = '';
      showPanels();
    }

    function showCountdown(label) {
      if (label === countdownText) return false;
      countdownText = label;
      el.countdown.textContent = label;
      return true;
    }

    function startRace(names, seed, instant, withVar) {
      race = Sim.createRace({ names, seed, course });
      lastNames = names.slice();
      varEnabled = !instant || !!withVar;
      varShow = null;
      varTape = [];
      sound.unlock();
      stopNarration();
      narration = Commentary.createNarration({
        commentator: Commentary.createCommentator({ seed: commentarySeed(seed), count: names.length }),
        speaker,
      });
      frameEvents = null;
      mode = instant ? 'racing' : 'intro';
      countdownLeft = 0;
      countdownText = '';
      introTime = 0;
      introQuiet = 0;
      paused = false;
      pinned = null;
      doneWait = null;
      liveTimer = 0;
      liveKey = '';
      captions = [];
      heldCaptions = [];
      introText = '';
      rows.clear();
      el.liveList.replaceChildren();
      el.resultList.replaceChildren();
      el.resultKings.textContent = '';
      pendingSeed = newSeed(win); // 다음 미리 보기용(경기 시드와 따로)
      showCountdown('');
      if (instant) showPanels();
      else {
        // 소개 한마디를 말했으면 소개 단계(끝나면 카운트다운), 소리 끔·음성 없음이면 바로 카운트다운.
        const line = narration.intro();
        addSpoken([line]);
        introText = line && line.text ? line.text : '';
        if (line) showPanels();
        else beginCountdown();
      }
      renderLive();
      renderCaptions();
      render(0);
    }

    // 소개 단계를 마치고 카운트다운을 시작한다: 첫 숫자 "3"과 삑.
    function beginCountdown() {
      mode = 'countdown';
      countdownLeft = COUNTDOWN;
      introTime = 0;
      introQuiet = 0;
      showPanels();
      tickCountdown();
      dirty = true;
    }

    // 숫자가 바뀌었으면 삑과 함께 목소리로 외친다("쓰리!"·"투!"·"원!"). 앞 숫자를 말하는 중이면 끊는다.
    // 숫자·삑은 음성을 기다리지 않는다. 카운트다운 목소리는 중계 자막에 넣지 않는다.
    function tickCountdown() {
      const label = countdownLabel(countdownLeft);
      if (!showCountdown(label)) return;
      sound.beep();
      if (!settings.sound) return;
      const line = Sound.countdownLine(Number(label));
      if (line) {
        speaker.say(line, 'count', {
          priority: 'big',
          interrupt: true,
          rate: Sound.COUNT_RATE,
          pitch: Sound.COUNT_PITCH,
        });
      }
    }

    // 카운트다운이 끝나 출발한다(출발 총은 첫 단계의 start 사건). 소개 중이면 소개도 건너뛴다.
    // 출발할 때는 말을 끊지도 새로 말하지도 않는다("원!"이 끝까지 나온다).
    function go() {
      if (mode !== 'countdown' && mode !== 'intro') return;
      mode = 'racing';
      countdownLeft = 0;
      showCountdown('');
      showPanels();
    }

    // 말하던 해설과 기다리던 문장을 모두 멈춘다.
    function stopNarration() {
      if (narration) narration.cancel();
      speaker.cancel();
    }

    function toInput() {
      stopNarration(); // 그만하기·이름 고치기: 말하던 해설을 바로 멈춘다
      mode = 'input';
      race = null;
      varShow = null;
      varTape = [];
      heldCaptions = [];
      frameEvents = null;
      pinned = null;
      paused = false;
      doneWait = null;
      showPanels();
      refreshInput();
    }

    // live: 화면에서 경기를 보다가 결과가 떴으면 true(마지막 한 문장을 말한다). 화면 없이 건너뛰었으면 멈추기만.
    function showResult(live) {
      if (!race) return;
      stopNarration(); // 결과 화면: 하던 해설을 멈춘다
      if (live && narration) narration.closing(race.stats(), race.ranking());
      mode = 'result';
      doneWait = null;
      pinned = null;
      paused = false;
      const ranking = race.ranking();
      const kings = kingsText(race.stats());
      el.resultTitle.textContent = '추첨 결과';
      el.resultWhen.textContent = '';
      el.resultWhen.hidden = true;
      el.resultList.replaceChildren(...ranking.map(resultRow));
      el.resultKings.textContent = kings;
      recordResult(ranking, kings);
      celebrate(ranking[0]);
      showPanels();
      renderLive();
      sound.fanfare();
      dirty = true;
    }

    // ── 순위판 ──

    function rowFor(r) {
      let row = rows.get(r.id);
      if (row) return row;
      const li = doc.createElement('li');
      const pos = doc.createElement('span');
      pos.className = 'rank';
      const dot = doc.createElement('span');
      dot.className = 'dot';
      dot.style.backgroundColor = Render.colorFor(r.id);
      const bib = doc.createElement('span');
      bib.className = 'bib';
      bib.textContent = String(r.bib);
      const name = doc.createElement('button');
      name.type = 'button';
      name.className = 'name';
      name.textContent = r.name;
      name.addEventListener('click', () => togglePin(r.id));
      const note = doc.createElement('span');
      note.className = 'note';
      li.append(pos, dot, bib, name, note);
      row = { li, pos, note, bib, name, label: r.name, bibText: String(r.bib), posText: '', noteText: '', nameText: r.name, state: '' };
      rows.set(r.id, row);
      return row;
    }

    // VAR 발표 전이면 1·2등 두 사람의 id(순위판에서 이름 대신 "판독 중"), 아니면 null.
    function judgingIds() {
      if (!varShow || varShow.revealed) return null;
      return [varShow.actor, varShow.target];
    }

    function renderLive() {
      if (!race) return;
      liveTimer = 0;
      const order = race.liveOrder();
      const judging = judgingIds();
      const nodes = [];
      order.forEach((r, i) => {
        const row = rowFor(r);
        const hidden = !!judging && judging.includes(r.id);
        const posText = r.finished ? r.rank + '위' : String(i + 1);
        if (row.posText !== posText) {
          row.pos.textContent = posText;
          row.posText = posText;
        }
        // VAR 판독 중: 1·2위 자리는 이름 대신 "판독 중"(등번호·시간도 발표 때 뜬다).
        const nameText = hidden ? VAR_JUDGING : row.label;
        if (row.nameText !== nameText) {
          row.name.textContent = nameText;
          row.bib.textContent = hidden ? '' : row.bibText;
          row.nameText = nameText;
        }
        const fallen = !r.finished && r.state === 'fall';
        const noteText = hidden ? '' : r.finished ? formatTime(r.finishTime) : fallen ? '꽈당' : '';
        if (row.noteText !== noteText) {
          row.note.textContent = noteText;
          row.noteText = noteText;
        }
        const state = [r.finished ? 'done' : '', hidden ? 'judging' : '', fallen ? 'fallen' : '', pinned === r.id ? 'pinned' : '']
          .filter(Boolean)
          .join(' ');
        if (row.state !== state) {
          row.li.className = state;
          row.state = state;
        }
        nodes.push(row.li);
      });
      const key = order.map((r) => r.id).join(',');
      if (key !== liveKey) {
        el.liveList.replaceChildren(...nodes);
        liveKey = key;
      }
    }

    // 이름을 누르면 드론이 그 사람을 따라가고, 다시 누르면 자동으로 돌아간다.
    function togglePin(id) {
      if (!isRunning(mode) || !race) return;
      const r = race.runners[id];
      if (!r || r.finished || pinned === id) pinned = null;
      else pinned = id;
      renderLive();
      dirty = true;
    }

    // 중계 자막: 최근 5줄(새 줄이 위).
    function renderCaptions() {
      el.captions.replaceChildren(
        ...captions
          .slice(-CAPTION_LINES)
          .reverse()
          .map((text) => {
            const li = doc.createElement('li');
            li.textContent = text;
            return li;
          })
      );
    }

    // ── 진행 ──

    // 해설자가 말한 상황·작은 사건 문장을 중계 자막에 한 줄씩 더한다(큰 사건은 말풍선과 사건 줄).
    function addSpoken(lines) {
      let added = false;
      for (const line of lines || []) {
        if (!line || line.priority === 'big' || !line.text) continue;
        captions.push(line.text);
        added = true;
      }
      if (!added) return;
      if (captions.length > CAPTION_LINES * 4) captions = captions.slice(-CAPTION_LINES);
      renderCaptions();
    }

    // 해설에 넘기는 지금 상황(race.liveOrder()와 같은 순서).
    function snapshot() {
      return {
        time: race.time,
        length: course.length,
        order: race.liveOrder().map((r) => ({ id: r.id, name: r.name, p: r.p, finished: r.finished, rank: r.rank })),
        spot: race.spotlight(), // 해설: 드론 클로즈업이 걸린 바나나 넘어짐은 선두 그룹이 아니어도 말한다
      };
    }

    // VAR 연출을 하는 경기를 화면에서 볼 때, 발표 전의 1·2등 도착 자막은 보류한다(순위판의 "판독 중"과 맞춘다).
    function holdsFinish(ev, live) {
      return live && varEnabled && ev.type === 'finish' && ev.rank <= 2 && !(varShow && varShow.revealed);
    }

    // 보류한 1·2등 도착 자막을 자막 목록에 넣는다(발표 때, 또는 발표 없이 3등이 들어오거나 끝났을 때). 넣었으면 true.
    function releaseHeld() {
      if (!heldCaptions.length) return false;
      captions.push(...heldCaptions);
      heldCaptions = [];
      if (captions.length > CAPTION_LINES * 4) captions = captions.slice(-CAPTION_LINES);
      return true;
    }

    function absorb(events, live) {
      let added = live ? false : releaseHeld(); // 화면 없이 건너뛰면 보류하지 않는다
      for (const ev of events) {
        const line = captionFor(ev, race.runners);
        if (line && holdsFinish(ev, live)) heldCaptions.push(line);
        else if (line) {
          if (ev.type === 'finish' && releaseHeld()) added = true;
          captions.push(line);
          added = true;
        }
        if (ev.type === 'finish') {
          liveTimer = LIVE_REFRESH;
          if (pinned === ev.actor) pinned = null;
        }
      }
      if (captions.length > CAPTION_LINES * 4) captions = captions.slice(-CAPTION_LINES);
      if (added) renderCaptions();
      if (live) {
        // 결승 앞 선두 그룹 밖 사건(quiet)은 중계 자막에만 나온다(효과음·해설·말풍선 없음).
        const loud = events.filter((ev) => ev.quiet !== true);
        // VAR 연출을 하지 않는 경기(instant 시작)는 판독 결과를 바로 낸다.
        if (!varEnabled) {
          for (const ev of events) if (ev.type === 'var') loud.push(verdictEvent(ev));
        }
        sound.handle(loud);
        // 큰 사건은 말풍선(그리기)으로, 해설은 매 프레임 이어 말한다. 화면 없이 건너뛸 때·소리 끔이면 말하지 않는다.
        if (narration && speaker.enabled && speaker.available) addSpoken(narration.frame(loud, snapshot(), frameNow));
        frameEvents = (frameEvents || []).concat(events);
      }
    }

    // 해설에 넘기는 판독 결과 사건(경기 사건이 아니라 화면이 만든다).
    function verdictEvent(ev) {
      return { type: 'varVerdict', t: ev.t, actor: ev.actor, target: ev.target, gap: ev.gap };
    }

    // ── VAR 판독 ──

    // 결승 직전 앞쪽 사람들의 위치·자세를 기록한다(다시 보기용, 경기 1.5초 분량).
    function recordTape() {
      if (!varEnabled || varShow || !race) return;
      const len = course.length;
      let front = -Infinity;
      for (const r of race.runners) if (r.p > front) front = r.p;
      if (front < len - VAR_RECORD_FROM) return;
      const top = race.runners.slice().sort((a, b) => b.p - a.p || a.id - b.id).slice(0, VAR_RECORD_PEOPLE);
      varTape.push({
        t: race.time,
        rs: top.map((r) => ({ id: r.id, p: r.p, lat: r.lat, state: r.state, speed: r.speed, finished: r.finished })),
      });
      while (varTape.length > 2 && varTape[1].t < race.time - VAR_RECORD) varTape.shift();
    }

    // var 사건이 나면 경기를 멈추고 VAR 연출을 시작한다.
    function beginVar(ev) {
      const a = race.runners[ev.actor];
      const b = race.runners[ev.target];
      if (!a || !b) return;
      recordTape(); // 2등이 들어온 장면까지
      varShow = {
        actor: ev.actor,
        target: ev.target,
        gap: ev.gap,
        t1: a.finishTime,
        t2: b.finishTime,
        elapsed: 0,
        stage: varStage(0),
        revealed: false,
        tape: varTape,
      };
      varTape = [];
      mode = 'var';
      showPanels();
      renderLive();
      dirty = true;
    }

    // 다시 보기 장면의 사람들(경기 시각 t): 1·2등은 정한 속력으로 결승선에 정확히 닿게, 나머지는 기록 사이를 잇는다.
    function tapeAt(t) {
      const tape = varShow.tape;
      const ids = new Set();
      for (const f of tape) for (const r of f.rs) ids.add(r.id);
      const out = [];
      for (const id of ids) {
        let before = null;
        let after = null;
        for (const f of tape) {
          const r = f.rs.find((x) => x.id === id);
          if (!r) continue;
          if (f.t <= t) before = { t: f.t, r };
          else if (!after) after = { t: f.t, r };
        }
        const base = before || after;
        if (!base) continue;
        let p = base.r.p;
        let lat = base.r.lat;
        if (before && after && after.t > before.t) {
          const k = (t - before.t) / (after.t - before.t);
          p = before.r.p + (after.r.p - before.r.p) * k;
          lat = before.r.lat + (after.r.lat - before.r.lat) * k;
        }
        const runner = race.runners[id];
        const duel = id === varShow.actor || id === varShow.target;
        let speed = base.r.speed;
        if (duel && runner && isNumber(runner.finishTime)) {
          // 결승 직전 기록에서 잰 속력으로 결승선에 닿는 순간을 맞춘다(가슴이 결승선에 닿는 순간 = 도착 시각).
          speed = duelSpeed(id) || speed || 1;
          p = course.length - (runner.finishTime - t) * speed;
        }
        out.push({
          id,
          bib: runner ? runner.bib : id + 1,
          name: runner ? runner.name : '',
          p,
          lat,
          speed,
          state: duel ? 'run' : base.r.state === 'finished' ? 'run' : base.r.state,
          finished: false,
          duel,
        });
      }
      return out;
    }

    // 기록에서 그 사람이 도착하기 전 평균 속력(m/초).
    function duelSpeed(id) {
      const pts = [];
      for (const f of varShow.tape) {
        const r = f.rs.find((x) => x.id === id);
        if (r && !r.finished) pts.push({ t: f.t, p: r.p });
      }
      if (pts.length >= 2) {
        const a = pts[0];
        const b = pts[pts.length - 1];
        if (b.t - a.t > 1e-6 && b.p > a.p) return (b.p - a.p) / (b.t - a.t);
      }
      const r = race.runners[id];
      return r && isNumber(r.speed) && r.speed > 0 ? r.speed : null;
    }

    // 그리기에 넘기는 VAR 장면.
    function varView() {
      const s = varShow;
      const stage = varStage(s.elapsed);
      const replayT = stage === 'badge' ? null : varReplayTime(s.elapsed, s.t1);
      const winner = race.runners[s.actor];
      return {
        stage,
        elapsed: s.elapsed,
        actor: s.actor,
        target: s.target,
        gap: s.gap,
        time: replayT,
        runners: replayT == null ? null : tapeAt(replayT),
        verdict: varVerdictText(winner, s.gap),
        stageLeft: varStageStart(stage) + varStageLength(stage) - s.elapsed,
      };
    }

    // VAR 단계 진행(화면 시간). 발표 때 1·2위 공개·팡파르·해설, 끝나면 경기를 이어 간다.
    function tickVar(dt) {
      const s = varShow;
      s.elapsed += dt;
      const stage = varStage(s.elapsed);
      if (stage !== s.stage) {
        s.stage = stage;
        dirty = true;
      }
      if ((stage === 'verdict' || stage === 'done') && !s.revealed) {
        s.revealed = true;
        sound.fanfare();
        const verdict = [verdictEvent({ t: race.time, actor: s.actor, target: s.target, gap: s.gap })];
        if (narration && speaker.enabled && speaker.available) addSpoken(narration.frame(verdict, snapshot(), frameNow));
        if (releaseHeld()) renderCaptions(); // 발표와 함께 1·2등 도착 자막
        renderLive();
      } else if (narration && speaker.enabled && speaker.available) {
        addSpoken(narration.frame([], snapshot(), frameNow)); // 기다리던 해설("VAR 판독에 들어갑니다!")을 이어 말한다
      }
      if (stage === 'done') {
        mode = 'racing';
        showPanels();
        renderLive();
      }
      render(dt);
    }

    // 화면 없이 건너뛸 때: 진행 중인 VAR 연출을 바로 끝낸다(발표 판·팡파르·해설 없이 결과만).
    function skipVar() {
      if (mode !== 'var' || !varShow) return;
      varShow.revealed = true;
      varShow.elapsed = VAR_TIME;
      varShow.stage = 'done';
      if (releaseHeld()) renderCaptions();
      mode = 'racing';
      showPanels();
    }

    function tick(dt) {
      if (mode === 'input' || mode === 'result' || paused) {
        if (dirty) render(0);
        return;
      }
      if (mode === 'var') {
        tickVar(dt);
        return;
      }
      if (mode === 'intro') {
        // 말하기가 끝나고 0.5초 쉬었거나, 소개 단계가 8초를 넘으면 카운트다운.
        introTime += dt;
        introQuiet = speaker.speaking ? 0 : introQuiet + dt;
        if (introQuiet >= INTRO_GAP - 1e-9 || introTime >= INTRO_MAX - 1e-9) beginCountdown();
        render(dt);
        return;
      }
      if (mode === 'countdown') {
        countdownLeft -= dt;
        if (countdownLeft <= 0) go();
        else tickCountdown();
        render(dt);
        return;
      }
      // 경기 중
      const events = race.done ? [] : race.step(dt); // 느린 장면 없음: 화면 시간 = 경기 시간
      const varEv = varEnabled && !varShow ? events.find((ev) => ev.type === 'var') : null;
      if (!varEv) recordTape();
      absorb(events, true);
      if (varEv) {
        // 2등이 들어온 순간: 경기를 멈추고 VAR 판독(이번 프레임 사건의 말풍선·해설은 그대로 낸다).
        beginVar(varEv);
        if (mode === 'var') {
          render(dt);
          return;
        }
      }
      if (race.done) {
        if (releaseHeld()) renderCaptions(); // 발표 없이 끝난 경기(안전장치)
        doneWait = (doneWait == null ? 0 : doneWait) + dt;
        if (doneWait >= RESULT_DELAY) {
          showResult(true);
          render(dt);
          return;
        }
      }
      liveTimer += dt;
      if (liveTimer >= LIVE_REFRESH) renderLive();
      render(dt);
    }

    function frame(now) {
      win.requestAnimationFrame(frame);
      const dt = lastFrame == null ? 0 : frameSeconds(now - lastFrame);
      lastFrame = now;
      if (isNumber(now)) frameNow = now / 1000;
      if (fitCanvas()) dirty = true;
      try {
        if (confirm) showConfirm(); // 3초가 지나면 원래 글로
        tick(dt);
      } catch (error) {
        if (win.console) win.console.error(error);
      }
    }

    // ── 버튼 ──

    function updateSoundButton() {
      el.sound.textContent = soundLabel(settings.sound);
      el.sound.setAttribute('aria-pressed', settings.sound ? 'true' : 'false');
    }

    function toggleSound() {
      settings = normalizeSettings(Object.assign({}, settings, { sound: !settings.sound }));
      sound.setEnabled(settings.sound);
      speaker.setEnabled(settings.sound); // 끄면 말하던 것도 멈춘다
      if (!settings.sound) stopNarration();
      saveSettings(storage, settings);
      updateSoundButton();
      if (!settings.sound && mode === 'intro') beginCountdown(); // 소개 중 소리 끔: 바로 카운트다운
    }

    // 입력 화면에서 추첨을 시작한다(버튼·Space·Enter). 시작했으면 true.
    function startFromInput() {
      if (mode !== 'input') return false;
      const info = describeInput(el.names.value);
      if (!info.canStart) return false;
      startRace(info.names, newSeed(win), false); // 시작 순간 새 시드: 미리 보기 대열과 다른 자리
      return true;
    }

    function fullscreenSupported() {
      return fullscreenAvailable(doc);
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
    el.start.addEventListener('click', startFromInput);
    el.stop.addEventListener('click', () => {
      if (!isRunning(mode)) return;
      if (pressConfirm('stop')) toInput();
    });
    el.again.addEventListener('click', () => {
      if (mode !== 'result' || !lastNames) return;
      if (pressConfirm('again')) startRace(lastNames, newSeed(win), false);
    });
    el.edit.addEventListener('click', () => {
      if (mode !== 'result') return;
      if (pressConfirm('edit')) toInput();
    });
    el.redraw.addEventListener('click', redraw);
    el.redrawLess.addEventListener('click', () => changeRedraw(-1));
    el.redrawMore.addEventListener('click', () => changeRedraw(1));
    el.importList.addEventListener('click', importList);
    // 다른 탭의 행운볼 화면이 명단을 바꾸면 가져오기 버튼을 다시 본다.
    if (typeof win.addEventListener === 'function') {
      win.addEventListener('storage', (event) => {
        if (!event || event.key == null || event.key === OTHER_KEY) updateImport();
      });
    }
    el.historyOpen.addEventListener('click', () => showHistory(0));
    el.historyPrev.addEventListener('click', () => showHistory(viewing - 1));
    el.historyNext.addEventListener('click', () => showHistory(viewing + 1));
    el.historyClose.addEventListener('click', closeHistory);
    el.sound.addEventListener('click', toggleSound);
    el.fullscreen.hidden = !fullscreenSupported();
    el.fullscreen.addEventListener('click', toggleFullscreen);
    if (typeof doc.addEventListener === 'function') {
      doc.addEventListener('fullscreenchange', updateFullscreenButton);
      doc.addEventListener('keydown', onKey);
      doc.addEventListener('visibilitychange', () => {
        if (doc.hidden) releaseWakeLock();
        else holdWakeLock();
      });
    }
    if (typeof win.addEventListener === 'function') {
      win.addEventListener('resize', () => {
        dirty = true;
        fitResult(el.result, el.resultList);
      });
    }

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

    // ── 점검 훅(미리 보기 스크립트와 테스트가 쓴다) ──
    return {
      // 입력칸을 채우고 시작한다. names는 배열이나 글. instant면 소개·카운트다운 없이 바로 출발. 시작했으면 true.
      // seed를 주면 그 시드로, 없으면 [추첨 시작]처럼 시작 순간 새 시드로 경기를 만든다.
      start(options) {
        const o = options || {};
        if (o.names != null) el.names.value = Array.isArray(o.names) ? o.names.join('\n') : String(o.names);
        onChange();
        const info = describeInput(el.names.value);
        if (!info.canStart) return false;
        // instant 시작은 VAR 연출 없이 결과만(var: true를 주면 instant여도 연출 — 화면 캡처용).
        startRace(info.names, isNumber(o.seed) ? Math.floor(o.seed) >>> 0 : newSeed(win), !!o.instant, o.var === true);
        return true;
      },
      // 화면 없이 seconds초(경기 시간)만큼 진행한다. 소개·카운트다운·VAR 연출 중이면 건너뛴다. 모두 도착하면 바로 결과 화면.
      fastForward(seconds) {
        go();
        skipVar();
        if (mode !== 'racing' || !race) return mode;
        let left = isNumber(seconds) && seconds > 0 ? seconds : 0;
        while (left > 1e-9 && !race.done) {
          const h = Math.min(left, FAST_CHUNK);
          absorb(race.step(h), false);
          left -= h;
        }
        if (race.done) showResult(false);
        else renderLive();
        render(0, true);
        return mode;
      },
      // 그 종류의 스포트라이트가 새로 시작될 때까지 화면 없이 진행하고 멈춘다. 못 찾으면 false.
      seekSpotlight(type) {
        go();
        skipVar();
        if (mode !== 'racing' || !race) return false;
        const before = race.spotlight();
        let found = false;
        while (!race.done) {
          absorb(race.step(Sim.DT), false);
          const s = race.spotlight();
          if (s && s !== before && s.type === type) {
            found = true;
            break;
          }
        }
        if (found) paused = true;
        renderLive();
        render(0, true);
        return found;
      },
      pause() {
        if (!isRunning(mode)) return false;
        paused = true;
        return true;
      },
      resume() {
        if (!paused) return false;
        paused = false;
        dirty = true;
        return true;
      },
      state() {
        return mode;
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
      // 당첨 연출 상태: 당첨 표시가 보이는지, 그린 1위 선수 id, 색종이 조각 수.
      celebration() {
        return {
          winner: !el.winner.hidden,
          id: winnerId,
          confetti: el.confetti.hidden ? 0 : (el.confetti.children || []).length,
        };
      },
      // {spotlight, camera, tags, inset, bubble, hehe, view, speaking} — view는 드론 화면 크기 {w, h}(약도 띠 제외), tags는 마지막으로 그린 이름표 배치,
      // inset은 작은 창 "현장 연결"이 떠 있으면 그 사각형(없으면 null), bubble은 말풍선 사각형과 문장(없으면 null),
      // hehe는 바나나 클로즈업 중 버린 사람의 작은 말풍선 "헤헤~" 사각형(없으면 null). 클로즈업이면 camera.mode가 'closeup'.
      // judge는 큰 화면에 그린 심판 {x, y, h(화면 키), top, mark, binoculars, look}(화면 밖이면 null).
      // var는 VAR 연출 중이면 {stage, actor, target, gap}(아니면 null), varView는 마지막으로 그린 VAR 장면의 배지·발표 판 사각형,
      // intro는 소개 단계 캔버스 자막 {x, y, w, h, lines, font}(없으면 null), time은 경기 시간(초).
      debug() {
        const last = renderer.last;
        return {
          var: mode === 'var' && varShow
            ? { stage: varStage(varShow.elapsed), actor: varShow.actor, target: varShow.target, gap: varShow.gap }
            : null,
          varView: last && last.var ? last.var : null,
          intro: last && last.intro ? last.intro : null,
          time: race ? race.time : 0,
          spotlight: race ? race.spotlight() : null,
          camera: renderer.camera,
          tags: last && Array.isArray(last.tags) ? last.tags : [],
          inset: last && last.inset ? last.inset : null,
          bubble: last && last.bubble ? last.bubble : null,
          hehe: last && last.hehe ? last.hehe : null,
          judge: last && last.judge ? last.judge : null,
          view: last ? { w: last.viewW, h: last.viewH } : null,
          speaking: speaker.speaking,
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
    MAX_FRAME_DT,
    COUNTDOWN,
    INTRO_MAX,
    INTRO_GAP,
    CAPTION_LINES,
    VAR_TIME,
    VAR_STAGES,
    VAR_REPLAY_RATE,
    INTRO_SOON,
    varStage,
    varStageStart,
    varReplayTime,
    varVerdictText,
    isRunning,
    defaultSettings,
    normalizeSettings,
    loadSettings,
    saveSettings,
    describeInput,
    frameSeconds,
    countdownLabel,
    formatTime,
    captionFor,
    kingsText,
    panelTitle,
    fullscreenAvailable,
    newSeed,
    commentarySeed,
    HISTORY_MAX,
    CONFIRM_MS,
    CONFIRM_MIN_MS,
    CONFIRM_TEXT,
    normalizeHistory,
    historyEntry,
    addHistory,
    formatWhen,
    rankLabel,
    confirmStep,
    pendingKey,
    FIT_MIN,
    NAME_FIT_MIN,
    fitLine,
    fitResult,
    labelButton,
    SOUND_ON_LABEL,
    SOUND_OFF_LABEL,
    soundLabel,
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
