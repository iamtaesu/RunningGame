'use strict';

// 달리기 추첨 화면(race/app.js)을 브라우저 없이 돌려 보는 가짜 앱 하네스.
// 가짜 DOM·2D 문맥·localStorage·AudioContext·speechSynthesis를 한곳에 모은다.
// 테스트 파일이 아니므로 이름이 .test.js로 끝나지 않는다(node --test 글롭에 잡히지 않음).

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');

// 화면 스크립트가 쓰는 id(index.html을 읽지 않을 때).
const IDS = [
  'board', 'stage', 'countdown', 'names', 'count', 'errors', 'start', 'setup', 'live', 'live-list',
  'captions', 'stop', 'result', 'result-list', 'result-kings', 'again', 'edit', 'sound', 'fullscreen', 'panel-title',
];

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
    before() {},
    after() {},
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

// 그리기 호출을 모두 받아 주는 2D 문맥(글자 폭은 글자 수 × 8px). fillText 글은 texts에 남는다.
function fakeContext() {
  const texts = [];
  return new Proxy(
    { texts },
    {
      get: (target, key) => {
        if (key === 'measureText') return (text) => ({ width: String(text).length * 8 });
        if (key === 'fillText') return (text) => texts.push(String(text));
        if (key in target) return target[key];
        return () => {};
      },
      set: (target, key, value) => {
        target[key] = value;
        return true;
      },
    }
  );
}

// 가짜 AudioContext: 카운트다운 삑(880Hz 사각파)과 출발 총(140Hz 사인파, start 사건)을 센다. 시각은 clock(ms)을 따른다.
function fakeAudio(clock, beeps, guns) {
  return class FakeAudio {
    constructor() {
      this.sampleRate = 8000;
      this.destination = {};
      this.state = 'running';
    }
    get currentTime() {
      return clock.now / 1000;
    }
    createGain() {
      return node();
    }
    createOscillator() {
      const osc = node();
      let freq = 0;
      osc.frequency.setValueAtTime = (f) => {
        if (!freq) freq = f;
      };
      osc.start = () => {
        if (osc.type === 'square' && freq === 880) beeps.push(clock.now);
        if (osc.type === 'sine' && freq === 140) guns.push(clock.now);
      };
      return osc;
    }
    createBufferSource() {
      return node();
    }
    createBiquadFilter() {
      return node();
    }
    createBuffer(ch, len) {
      return { getChannelData: () => new Float32Array(len) };
    }
  };
  function node() {
    return {
      connect() {},
      start() {},
      stop() {},
      gain: { value: 0, setValueAtTime() {}, exponentialRampToValueAtTime() {} },
      frequency: { setValueAtTime() {}, exponentialRampToValueAtTime() {} },
    };
  }
}

// 호출만 기록하는 가짜 speechSynthesis. 말하는 중에 cancel 없이 또 말하면 겹침(overlaps)으로 센다. end()로 끝 알림을 낸다.
function fakeSynth(voices) {
  return {
    speaking: false,
    pending: false,
    spoken: [],
    cancels: 0,
    overlaps: 0,
    current: null,
    speak(u) {
      if (this.speaking) this.overlaps++;
      this.spoken.push(u);
      this.current = u;
      this.speaking = true;
    },
    cancel() {
      this.cancels++;
      const u = this.current;
      this.current = null;
      this.speaking = false;
      if (u && typeof u.onend === 'function') u.onend(); // 브라우저처럼 끊긴 문장의 끝 알림
    },
    getVoices() {
      return voices || [{ lang: 'ko-KR', name: 'ko' }];
    },
    end() {
      const u = this.current;
      this.current = null;
      this.speaking = false;
      if (u && typeof u.onend === 'function') u.onend();
    },
  };
}

class FakeUtterance {
  constructor(text) {
    this.text = text;
  }
}

// index.html의 id·버튼 글·hidden·태그를 그대로 읽어 가짜 요소를 만든다.
function elementsFromHtml() {
  const html = read('race/index.html');
  const labels = {};
  for (const m of html.matchAll(/<button[^>]*id="([^"]+)"[^>]*>([^<]*)<\/button>/g)) labels[m[1]] = m[2];
  const els = {};
  for (const m of html.matchAll(/id="([^"]+)"/g)) {
    const id = m[1];
    const tag = html.slice(html.lastIndexOf('<', m.index) + 1).match(/^[a-z0-9]+/)[0];
    els[id] = makeElement(id === 'board' ? 'canvas' : tag, id);
    if (labels[id] != null) els[id].textContent = labels[id];
    if (/\shidden[\s>]/.test(html.slice(m.index, html.indexOf('>', m.index) + 1))) els[id].hidden = true;
  }
  return { els, labels };
}

// 가짜 창에서 실제 화면 스크립트(common/kid.js, race/*.js)를 돌린다.
// options:
//   stored: localStorage에 처음부터 넣어 둘 값(새 memoryStorage를 만든다)
//   storage: 쓸 저장소 객체. 'denied'면 localStorage를 읽는 순간 던진다(사생활 보호 모드 등)
//   html: true면 index.html의 id·버튼 글·hidden으로 요소를 만든다(없으면 화면이 쓰는 id 목록)
//   perf: performance.now가 읽을 시계. 'tap'(프레임과 따로, 테스트가 누름 사이에만 늘린다) | 'clock'(프레임과 함께 흐름) | 없음(전역 없음)
//   audio: true면 가짜 AudioContext(삑·출발 총을 beeps·guns에 기록)
//   seed: 수를 주면 getRandomValues가 seed, seed+1, …을 준다(없으면 늘 424242)
//   synth: 가짜 speechSynthesis(FakeUtterance도 함께 넣는다)
//   fullscreen: true면 전체 화면을 쓸 수 있는 document
//   wakeLock: navigator.wakeLock 자리에 넣을 값
//   reduceMotion: true면 matchMedia가 움직임 줄이기를 참으로 답한다
//   document: 가짜 document에 더할 값(예: fullscreenEnabled, documentElement)
//   globals: 창에 더 넣을 값(예: performance)
// 돌려주는 것: els, labels, ctx, storage, confirms, clock, tap, beeps, guns, classes, doc, fullscreen, kidCalls,
//   created(Sim.createRace가 받은 {seed, race}), played(팡파르 횟수), hook(RaceApp)과 조작 함수들.
function openApp(options) {
  const o = options || {};
  let els;
  let labels = {};
  if (o.html) ({ els, labels } = elementsFromHtml());
  else {
    els = {};
    for (const id of IDS) els[id] = makeElement(id === 'board' ? 'canvas' : 'div', id);
  }
  const ctx = fakeContext();
  els.board.getContext = () => ctx;
  els.board.clientWidth = 1200;
  els.board.clientHeight = 700;
  // 당첨 표시 꼬마 선수 캔버스: 그리기 호출을 센다.
  const kidCalls = [];
  if (els['winner-kid']) {
    const kidCtx = new Proxy(
      {},
      {
        get: (target, key) => (key in target ? target[key] : (...args) => kidCalls.push(String(key))),
        set: (target, key, value) => {
          target[key] = value;
          return true;
        },
      }
    );
    els['winner-kid'].width = 120;
    els['winner-kid'].height = 120;
    els['winner-kid'].getContext = () => kidCtx;
  }

  const storage = o.storage || memoryStorage(o.stored);
  const frames = [];
  const confirms = [];
  const winListeners = {};
  const docListeners = {};
  const clock = { now: 0 }; // 프레임과 함께 흐르는 시계(ms). 가짜 AudioContext도 이 시계를 쓴다.
  const tap = { now: 0 }; // 프레임과 따로 도는 두 번 누르기 시계(ms)
  const perfClock = o.perf === 'tap' ? tap : clock;
  const beeps = [];
  const guns = [];
  const classes = new Set();
  const fullscreen = { requests: 0, exits: 0 };
  let nextSeed = typeof o.seed === 'number' ? o.seed : null;
  const body = makeElement('body');

  const doc = {
    hidden: false,
    body,
    documentElement: { classList: { toggle: (name, on) => (on ? classes.add(name) : classes.delete(name)) } },
    getElementById: (id) => els[id] || null,
    createElement: (tag) => makeElement(tag),
    addEventListener(type, fn) {
      (docListeners[type] || (docListeners[type] = [])).push(fn);
    },
  };
  if (o.fullscreen) {
    doc.fullscreenEnabled = true;
    doc.fullscreenElement = null;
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
  Object.assign(doc, o.document || {});

  const sandbox = {
    console,
    Uint32Array,
    Float32Array,
    Promise,
    crypto: {
      getRandomValues: (a) => {
        a[0] = nextSeed === null ? 424242 : nextSeed++;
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
    matchMedia: (q) => ({ matches: !!o.reduceMotion && /prefers-reduced-motion:\s*reduce/.test(q) }),
    navigator: o.wakeLock ? { wakeLock: o.wakeLock } : {},
    confirm: (message) => {
      confirms.push(message);
      return true;
    },
    document: doc,
  };
  if (o.perf) sandbox.performance = { now: () => perfClock.now };
  if (o.audio) sandbox.AudioContext = fakeAudio(clock, beeps, guns);
  if (o.synth) {
    sandbox.speechSynthesis = o.synth;
    sandbox.SpeechSynthesisUtterance = FakeUtterance;
  }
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
  // 공유 캐릭터(common/kid.js)는 HTML처럼 render.js보다 먼저 싣는다.
  vm.runInContext(read('common/kid.js'), sandbox, { filename: 'common/kid.js' });
  const created = [];
  const played = { fanfare: 0 };
  for (const file of ['course', 'sim', 'render', 'sound', 'commentary', 'app']) {
    if (file === 'app') {
      // 미리 보기·경기에 쓴 시드와 대열을 남긴다.
      const createRace = sandbox.RaceSim.createRace;
      sandbox.RaceSim.createRace = (opts) => {
        const race = createRace(opts);
        created.push({ seed: opts.seed, race });
        return race;
      };
      // 화면이 만든 효과음 객체의 팡파르 호출 횟수를 센다.
      const make = sandbox.RaceSound.createSound;
      sandbox.RaceSound = Object.assign({}, sandbox.RaceSound, {
        createSound(w) {
          const s = make(w);
          const fanfare = s.fanfare;
          s.fanfare = (...args) => {
            played.fanfare += 1;
            return fanfare.apply(s, args);
          };
          return s;
        },
      });
    }
    const name = 'race/' + file + '.js';
    vm.runInContext(read(name), sandbox, { filename: name });
  }

  let frameNow = 0;
  return {
    els,
    labels,
    ctx,
    storage,
    confirms,
    clock,
    tap,
    beeps,
    guns,
    classes,
    doc,
    fullscreen,
    kidCalls,
    created,
    played,
    hook: sandbox.RaceApp,
    // 다음 프레임을 ms 뒤에 실행한다(clock도 함께 흐른다).
    frame(ms) {
      frameNow += ms;
      clock.now += ms;
      const due = frames.splice(0);
      for (const fn of due) fn(frameNow);
    },
    // 0.1초 프레임을 n번.
    frames(n) {
      for (let i = 0; i < n; i++) this.frame(100);
    },
    // 두 번 누르기: 누르고 1초 뒤 한 번 더 누르고, 1초 더 보낸다. button은 요소나 id.
    press(button) {
      const el = typeof button === 'string' ? els[button] : button;
      el.fire('click');
      perfClock.now += 1000;
      el.fire('click');
      perfClock.now += 1000;
    },
    // 두 번 누르기 시계를 ms만큼 보낸다.
    wait(ms) {
      perfClock.now += ms;
    },
    // 경기를 끝까지 돌려 결과 판을 띄운다.
    finish(names, seed) {
      assert.equal(this.hook.start({ names, seed, instant: true }), true);
      assert.equal(this.hook.fastForward(200), 'result');
    },
    // 창에 message를 보낸다.
    message(event) {
      for (const fn of winListeners.message || []) fn(event);
    },
    // beforeunload가 걸려 있고 그 처리기가 나가기를 막는지.
    guarded() {
      const list = winListeners.beforeunload || [];
      if (!list.length) return false;
      const ev = { prevented: false, returnValue: undefined, preventDefault() { this.prevented = true; } };
      for (const fn of list) fn(ev);
      return ev.prevented;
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
    // 화면에 보이는 중계 자막(새 줄이 위).
    captions: () => els.captions.children.map((li) => li.textContent),
  };
}

module.exports = { openApp, makeElement, memoryStorage, fakeContext, fakeAudio, fakeSynth, FakeUtterance, read, ROOT };
