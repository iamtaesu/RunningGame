// 달리기 게임 소리: Web Audio로 합성한 효과음과 브라우저 내장 음성(ko-KR) 카운트다운.
// 소리 파일을 쓰지 않는다. 오디오 객체는 처음 소리를 낼 때 만든다(Node에서 불러와도 오류 없음).
// 브라우저는 사용자가 한 번 클릭한 뒤에만 소리를 허락하므로 화면은 클릭(사용자 동작) 처리 안에서 unlock()을 부른다.
// unlock()은 그 자리에서 AudioContext를 만들거나 멈춘 것을 다시 시작한다. 그 전에는 isUnlocked()가 false다.
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = factory(null);
  else root.GameSound = factory(root);
})(typeof self !== 'undefined' ? self : this, function (win) {
  'use strict';

  const WORDS = { 3: '쓰리', 2: '투', 1: '원' };
  const POP_GAP_MS = 120; // 응원 소리를 너무 자주 내지 않는다
  // 총소리는 소음과 낮은 음을 겹친다. 둘의 최고 음량 합이 1을 넘지 않게 한다(찢어지는 소리 방지).
  const LEVELS = Object.freeze({ gunNoise: 0.6, gunTone: 0.3 });

  let unlocked = false;
  let ctx = null;
  let lastPop = 0;
  let timers = [];
  let voices = []; // 미리 불러 둔 음성 목록(voiceschanged 때 갱신)
  let voiceHooked = false;

  function makeContext() {
    if (!ctx) {
      const Ctor = win.AudioContext || win.webkitAudioContext;
      if (!Ctor) return null;
      try {
        ctx = new Ctor();
      } catch (error) {
        return null;
      }
    }
    if (ctx.state === 'suspended' && ctx.resume) {
      try {
        const p = ctx.resume();
        if (p && p.catch) p.catch(function () {});
      } catch (error) {
        // 무시
      }
    }
    return ctx;
  }

  function audio() {
    if (!win || !unlocked) return null;
    return makeContext();
  }

  // 짧은 음 하나. type: 'sine'|'square'|'triangle'|'sawtooth'
  function tone(freq, ms, opts) {
    const a = audio();
    if (!a) return;
    const o = opts || {};
    const t0 = a.currentTime + (o.delay || 0);
    const osc = a.createOscillator();
    const gain = a.createGain();
    osc.type = o.type || 'sine';
    osc.frequency.setValueAtTime(freq, t0);
    if (o.to) osc.frequency.exponentialRampToValueAtTime(o.to, t0 + ms / 1000);
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(o.volume || 0.25, t0 + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + ms / 1000);
    osc.connect(gain).connect(a.destination);
    osc.start(t0);
    osc.stop(t0 + ms / 1000 + 0.02);
  }

  // 흰 소음을 짧게 터뜨린다(총소리).
  function noise(ms, volume) {
    const a = audio();
    if (!a) return;
    const len = Math.max(1, Math.floor((a.sampleRate * ms) / 1000));
    const buffer = a.createBuffer(1, len, a.sampleRate);
    const data = buffer.getChannelData(0);
    let seed = 12345;
    for (let i = 0; i < len; i += 1) {
      seed = (seed * 1103515245 + 12345) >>> 0;
      data[i] = ((seed / 4294967296) * 2 - 1) * Math.pow(1 - i / len, 3);
    }
    const src = a.createBufferSource();
    const gain = a.createGain();
    src.buffer = buffer;
    gain.gain.value = volume || 0.6;
    src.connect(gain).connect(a.destination);
    src.start();
  }

  // 음성 목록을 미리 부른다. 브라우저는 목록을 늦게 채우므로 voiceschanged 때 다시 읽는다. 화면은 처음에 한 번 부른다.
  function loadVoices() {
    const synth = win && win.speechSynthesis;
    if (!synth || !synth.getVoices) return voices;
    try {
      const list = synth.getVoices();
      if (list && list.length) voices = Array.prototype.slice.call(list);
    } catch (error) {
      // 무시
    }
    return voices;
  }

  function preloadVoices() {
    const synth = win && win.speechSynthesis;
    if (!synth) return 0;
    loadVoices();
    if (!voiceHooked) {
      voiceHooked = true;
      if (typeof synth.addEventListener === 'function') synth.addEventListener('voiceschanged', loadVoices);
      else if ('onvoiceschanged' in synth) synth.onvoiceschanged = loadVoices;
    }
    return voices.length;
  }

  function koreanVoice() {
    const synth = win && win.speechSynthesis;
    if (!synth || !win.SpeechSynthesisUtterance) return null;
    if (!voices.length) loadVoices();
    return voices.find((v) => /^ko/i.test(v.lang || '')) || (voices.length ? null : undefined);
  }

  // 음성으로 말한다. 한국어 음성이 없으면 false(삐 소리로 대신한다).
  function speak(text) {
    if (!win || !unlocked) return false;
    const voice = koreanVoice();
    if (voice === null) return false;
    try {
      const u = new win.SpeechSynthesisUtterance(text);
      u.lang = 'ko-KR';
      if (voice) u.voice = voice;
      u.rate = 1.1;
      win.speechSynthesis.speak(u);
      return true;
    } catch (error) {
      return false;
    }
  }

  function clearTimers() {
    for (const t of timers) clearTimeout(t);
    timers = [];
  }

  // 클릭·키 입력 처리 안에서 부른다. 오디오를 만들거나 다시 시작하고, 이 뒤부터 소리를 낸다.
  function unlock() {
    const a = win ? makeContext() : null;
    loadVoices();
    // 브라우저가 아직 멈춘 상태라면 준비 안내를 계속 보인다.
    if (!a || a.state === 'running') unlocked = true;
    return unlocked;
  }

  // 브라우저가 이미 오디오를 허용한 경우에는 화면 입력 없이 준비한다.
  function prepare(onReady) {
    if (!win) return false;
    const a = makeContext();
    if (!a) return false;
    function ready() {
      if (a.state !== 'running') return;
      if (typeof a.removeEventListener === 'function') a.removeEventListener('statechange', ready);
      if (unlocked) return;
      unlocked = true;
      loadVoices();
      if (onReady) onReady();
    }
    if (a.state === 'running') ready();
    else if (typeof a.addEventListener === 'function') a.addEventListener('statechange', ready);
    return unlocked;
  }

  function isUnlocked() {
    return unlocked;
  }

  // 예약된 소리(타이머)와 말하는 중·대기 중인 음성을 모두 취소한다(리셋·강제 종료·단계 변경).
  function cancel() {
    clearTimers();
    if (win && win.speechSynthesis) {
      try {
        win.speechSynthesis.cancel();
      } catch (error) {
        // 무시
      }
    }
  }

  // 숫자 하나(3·2·1)를 지금 말한다. 음성이 없으면 삐 소리. 화면은 카운트다운 숫자가 바뀌는 순간 부른다.
  function say(n) {
    const word = WORDS[Math.max(1, Math.min(3, Math.floor(n || 1)))];
    if (!speak(word)) tone(660, 160, { type: 'square', volume: 0.2 });
  }

  // from(기본 3)부터 1까지 1초 간격으로 "쓰리", "투", "원"을 말한다(타이머 예약. 화면은 say를 쓴다).
  function countdown(from) {
    clearTimers();
    const start = Math.max(1, Math.min(3, Math.floor(from || 3)));
    for (let n = start, i = 0; n >= 1; n -= 1, i += 1) {
      const k = n;
      if (i === 0) say(k);
      else if (typeof setTimeout === 'function') timers.push(setTimeout(() => say(k), i * 1000));
    }
  }

  function gun() {
    noise(320, LEVELS.gunNoise);
    tone(180, 200, { type: 'sawtooth', to: 60, volume: LEVELS.gunTone });
  }

  // 마지막 5초 초재기.
  function tick() {
    tone(1200, 60, { type: 'square', volume: 0.12 });
  }

  // 피버 타임 시작: 올라가는 소리와 "피버 타임!" 목소리.
  function fever() {
    [440, 554, 659, 880, 1109].forEach((f, i) => tone(f, 110, { type: 'square', delay: i * 0.07, volume: 0.14 }));
    if (typeof setTimeout === 'function') timers.push(setTimeout(() => speak('피버 타임!'), 380));
  }

  // 판 끝(endAt) 호루라기: 짧게 한 번, 길게 한 번. 높은 음을 빠르게 떨어 호루라기처럼 들리게 한다.
  function finish() {
    const a = audio();
    if (!a) return;
    [[0, 0.16], [0.22, 0.55]].forEach(function (part) {
      const t0 = a.currentTime + part[0];
      const t1 = t0 + part[1];
      const osc = a.createOscillator();
      const lfo = a.createOscillator();
      const depth = a.createGain();
      const gain = a.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(2850, t0);
      lfo.type = 'square';
      lfo.frequency.setValueAtTime(34, t0);
      depth.gain.setValueAtTime(90, t0);
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.exponentialRampToValueAtTime(0.22, t0 + 0.02);
      gain.gain.setValueAtTime(0.22, t1 - 0.05);
      gain.gain.exponentialRampToValueAtTime(0.0001, t1);
      lfo.connect(depth).connect(osc.frequency);
      osc.connect(gain).connect(a.destination);
      osc.start(t0);
      lfo.start(t0);
      osc.stop(t1 + 0.02);
      lfo.stop(t1 + 0.02);
    });
  }

  // 라운드 결과·시상.
  function fanfare() {
    const notes = [523, 659, 784, 1047];
    notes.forEach((f, i) => tone(f, i === notes.length - 1 ? 520 : 160, { type: 'triangle', delay: i * 0.14, volume: 0.22 }));
  }

  // 응원 이모지.
  function pop() {
    const t = Date.now();
    if (t - lastPop < POP_GAP_MS) return;
    lastPop = t;
    tone(880, 70, { type: 'sine', to: 1400, volume: 0.08 });
  }

  return { LEVELS, unlock, prepare, isUnlocked, cancel, preloadVoices, say, countdown, gun, tick, fever, finish, fanfare, pop };
});
