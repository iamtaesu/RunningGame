'use strict';

// 행운볼 추첨 화면(roulette/app.js)을 브라우저 없이 돌려 보는 가짜 앱 하네스.
// 가짜 DOM·2D 문맥·localStorage·Wake Lock을 한곳에 모은다.
// 테스트 파일이 아니므로 이름이 .test.js로 끝나지 않는다(node --test 글롭에 잡히지 않음).

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');

function memoryStorage(initial) {
  const data = Object.assign({}, initial || {});
  return {
    data,
    getItem: (key) => (Object.prototype.hasOwnProperty.call(data, key) ? data[key] : null),
    setItem: (key, value) => {
      data[key] = String(value);
    },
  };
}

function makeElement(tag, id) {
  const node = {
    tagName: String(tag).toUpperCase(),
    id: id || '',
    className: '',
    children: [],
    attrs: {},
    listeners: {},
    style: {},
    hidden: false,
    disabled: false,
    value: '',
    checked: false,
    clientWidth: 0,
    clientHeight: 0,
    setAttribute(name, value) {
      node.attrs[name] = String(value);
    },
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(node.attrs, name) ? node.attrs[name] : null;
    },
    addEventListener(type, fn) {
      (node.listeners[type] || (node.listeners[type] = [])).push(fn);
    },
    fire(type) {
      for (const fn of node.listeners[type] || []) fn({ type, target: node });
    },
    append(...items) {
      for (const item of items) node.children.push(typeof item === 'string' ? { text: item, children: [] } : item);
    },
    replaceChildren(...items) {
      node.children = [];
      node.append(...items);
    },
  };
  Object.defineProperty(node, 'textContent', {
    get: () => (function textOf(n) {
      return typeof n.text === 'string' ? n.text : n.children.map(textOf).join('');
    })(node),
    set: (value) => {
      node.children = [{ text: String(value), children: [] }];
    },
  });
  return node;
}

// 그리기 호출을 모두 받아 주는 2D 문맥.
function fakeContext() {
  return new Proxy(
    {},
    {
      get: (target, key) => (key in target ? target[key] : () => {}),
      set: (target, key, value) => {
        target[key] = value;
        return true;
      },
    }
  );
}

// 가짜 Wake Lock: 요청 기록, 받은 sentinel을 release로 놓을 수 있다.
function fakeWakeLock(refuse) {
  const log = [];
  const sentinels = [];
  return {
    log,
    sentinels,
    api: {
      request(type) {
        log.push(type);
        if (refuse) return Promise.reject(new Error('NotAllowedError'));
        const listeners = [];
        const sentinel = {
          released: false,
          addEventListener(name, fn) {
            if (name === 'release') listeners.push(fn);
          },
          release() {
            sentinel.released = true;
            for (const fn of listeners) fn();
            return Promise.resolve();
          },
        };
        sentinels.push(sentinel);
        return Promise.resolve(sentinel);
      },
    },
  };
}

// index.html의 id로 가짜 요소를 만든다(태그·버튼 글·hidden도 HTML에서). ids를 주면 그 id만 div로 만든다.
function makeElements(ids) {
  const labels = {};
  const els = {};
  if (ids) {
    for (const id of ids) els[id] = makeElement(id === 'board' ? 'canvas' : 'div', id);
    return { els, labels };
  }
  const html = read('roulette/index.html');
  for (const m of html.matchAll(/<button[^>]*id="([^"]+)"[^>]*>([^<]*)<\/button>/g)) labels[m[1]] = m[2];
  for (const m of html.matchAll(/id="([^"]+)"/g)) {
    const id = m[1];
    const tag = html.slice(html.lastIndexOf('<', m.index) + 1).match(/^[a-z0-9]+/)[0];
    els[id] = makeElement(id === 'board' ? 'canvas' : tag, id);
    if (labels[id] != null) els[id].textContent = labels[id];
    if (/\shidden[\s>]/.test(html.slice(m.index, html.indexOf('>', m.index) + 1))) els[id].hidden = true;
  }
  return { els, labels };
}

// 화면을 띄운다. opts:
//   storage      localStorage로 쓸 객체(없으면 빈 memoryStorage). 'denied'면 읽는 순간 던지는 창.
//   ids          index.html 대신 이 id만 만든다.
//   names        finish()의 기본 명단.
//   fullscreen   true면 문서에 전체 화면 API를 둔다.
//   wakeLock     navigator.wakeLock(fakeWakeLock().api).
//   reduceMotion true면 prefers-reduced-motion: reduce.
//   seedStart    숫자면 crypto가 이 값부터 하나씩 늘려 준다(없으면 늘 424242).
//   syncClock    true면 frame(ms)이 두 번 누르기 시계도 함께 보낸다.
function openApp(opts) {
  const o = opts || {};
  const { els, labels } = makeElements(o.ids);
  const ctx = fakeContext();
  els.board.getContext = () => ctx;
  els.board.clientWidth = 900;
  els.board.clientHeight = 600;
  els.map.value = 'random';
  const body = makeElement('body');
  const frames = [];
  const confirms = [];
  const docListeners = {};
  const winListeners = {};
  const fullscreen = { requests: 0, exits: 0 };
  const clock = { now: 0 }; // 두 번 누르기용 시계(ms)
  let seed = typeof o.seedStart === 'number' ? o.seedStart : null;
  const doc = {
    hidden: false,
    body,
    fullscreenElement: null,
    documentElement: {},
    getElementById: (id) => els[id] || null,
    createElement: (tag) => makeElement(tag),
    addEventListener(type, fn) {
      (docListeners[type] || (docListeners[type] = [])).push(fn);
    },
  };
  if (o.fullscreen) {
    doc.documentElement.requestFullscreen = () => {
      fullscreen.requests += 1;
      doc.fullscreenElement = doc.documentElement;
      return Promise.resolve();
    };
    doc.exitFullscreen = () => {
      fullscreen.exits += 1;
      doc.fullscreenElement = null;
      return Promise.resolve();
    };
  }
  const storage = o.storage === undefined ? memoryStorage() : o.storage;
  const sandbox = {
    console,
    Uint32Array,
    Float32Array,
    Promise,
    performance: { now: () => clock.now },
    crypto: {
      getRandomValues: (a) => {
        a[0] = seed === null ? 424242 : seed++;
        return a;
      },
    },
    devicePixelRatio: 1,
    requestAnimationFrame: (fn) => frames.push(fn),
    setTimeout: () => 1,
    clearTimeout: () => {},
    addEventListener(type, fn) {
      (winListeners[type] || (winListeners[type] = [])).push(fn);
    },
    removeEventListener(type, fn) {
      winListeners[type] = (winListeners[type] || []).filter((f) => f !== fn);
    },
    confirm: (message) => {
      confirms.push(message);
      return true;
    },
    matchMedia: (q) => ({ matches: !!o.reduceMotion && /prefers-reduced-motion:\s*reduce/.test(q) }),
    navigator: o.wakeLock ? { wakeLock: o.wakeLock } : {},
    document: doc,
  };
  Object.defineProperty(sandbox, 'localStorage', {
    get() {
      if (storage === 'denied') throw new Error('저장소 접근 거부');
      return storage;
    },
  });
  Object.assign(sandbox, o.globals || {});
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  vm.createContext(sandbox);
  for (const file of ['engine', 'maps', 'race', 'render', 'sound', 'app']) {
    const name = 'roulette/' + file + '.js';
    vm.runInContext(read(name), sandbox, { filename: name });
  }
  let frameNow = 0;
  return {
    els,
    labels,
    doc,
    fullscreen,
    confirms,
    clock,
    storage,
    hook: sandbox.RouletteApp,
    docEvent(type) {
      for (const fn of docListeners[type] || []) fn({ type });
    },
    // 다음 프레임을 ms 뒤에 실행한다.
    frame(ms) {
      frameNow += ms;
      if (o.syncClock) clock.now += ms;
      const due = frames.splice(0);
      for (const fn of due) fn(frameNow);
    },
    // 시계를 ms만큼 보낸다(두 번 누르기 간격).
    wait(ms) {
      clock.now += ms;
    },
    // 두 번 누르기(1초 간격)
    press(id) {
      els[id].fire('click');
      clock.now += 1000;
      els[id].fire('click');
      clock.now += 1000;
    },
    // keydown을 문서에 보낸다. 막았으면 true.
    key(key, code, target) {
      const ev = { type: 'keydown', key, code, target: target || body, prevented: false, preventDefault() { this.prevented = true; } };
      for (const fn of docListeners.keydown || []) fn(ev);
      return ev.prevented;
    },
    // 탭 보임(true)·숨김(false)을 바꾸고 visibilitychange를 보낸다.
    visibility(visible) {
      doc.hidden = !visible;
      for (const fn of docListeners.visibilitychange || []) fn({ type: 'visibilitychange' });
    },
    // beforeunload가 걸려 있고 그 처리기가 나가기를 막는지.
    guarded() {
      const list = winListeners.beforeunload || [];
      if (!list.length) return false;
      const ev = { prevented: false, returnValue: undefined, preventDefault() { this.prevented = true; } };
      for (const fn of list) fn(ev);
      return ev.prevented;
    },
    // 경기를 끝까지 돌려 결과 판을 띄운다. f: {names, seed, direction}
    finish(f) {
      const g = f || {};
      const names = g.names || o.names;
      const started = this.hook.start({ names, mapId: 'bumper-forest', direction: g.direction || 'first', seed: g.seed == null ? 7 : g.seed });
      assert.equal(started, true);
      assert.equal(this.hook.fastForward(400), 'result');
    },
  };
}

module.exports = { read, memoryStorage, makeElement, fakeContext, fakeWakeLock, openApp };
