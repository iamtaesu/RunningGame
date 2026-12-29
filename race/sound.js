// 달리기 추첨 효과음: Web Audio로 그 자리에서 합성한다(소리 파일 없음).
// 카운트다운 "삑", 출발 총 "탕", 부스터 "슝", 넘어짐 "꽈당"(잡음+낮은 음), 바나나 미끄러짐 "삐융",
// 호루라기, 도착 "딩", 끝 팡파르. 같은 소리가 짧은 시간에 몰리면 개수를 제한한다.
// 응원 함성(잡음)은 해설을 가리므로 내지 않는다.
// unlock()(추첨 시작 버튼)을 부르기 전과 꺼 둔 동안에는 소리를 내지 않는다.
// 음성 해설: speechLine(큰 사건 → 말풍선 문장), pickVoice(목소리 고르기), createSpeaker(speechSynthesis로 한 번에 하나씩).
// 브라우저(window.RaceSound)와 Node 테스트(require)가 같은 파일을 쓴다.
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RaceSound = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // 종류별로 window초 안에 max번까지만 낸다.
  const LIMITS = {
    beep: { window: 0.3, max: 1 },
    gun: { window: 1, max: 1 },
    boost: { window: 0.4, max: 2 },
    fall: { window: 0.4, max: 2 },
    slip: { window: 0.5, max: 1 },
    whistle: { window: 1, max: 1 },
    finish: { window: 0.3, max: 3 },
    fanfare: { window: 2, max: 1 },
  };
  const MASTER_VOLUME = 0.45;

  // allow(kind, now) → 이번 소리를 내도 되면 true(그리고 기록한다).
  function createLimiter(limits) {
    const rules = limits || LIMITS;
    const recent = {};
    return function allow(kind, now) {
      const rule = rules[kind];
      if (!rule || typeof now !== 'number' || !Number.isFinite(now)) return false;
      const list = recent[kind] || (recent[kind] = []);
      while (list.length && now - list[0] >= rule.window) list.shift();
      if (list.length >= rule.max) return false;
      list.push(now);
      return true;
    };
  }

  // 경기 사건 하나 → 낼 소리 종류(없으면 null).
  function soundFor(ev) {
    if (!ev || typeof ev.type !== 'string') return null;
    switch (ev.type) {
      case 'start':
        return 'gun';
      case 'boost':
        return 'boost';
      case 'trip':
      case 'stumble':
      case 'slip':
      case 'fall':
        return 'fall';
      case 'puddle':
        return ev.fell === false ? null : 'fall';
      case 'bananaSlip':
        return 'slip';
      case 'shortcut':
        return ev.result === 'caught' ? 'whistle' : null;
      case 'finish':
        return 'finish';
      default:
        return null;
    }
  }

  // win: AudioContext를 가진 창(없으면 소리 없이 조용히 동작한다).
  function createSound(win) {
    let ctx = null;
    let master = null;
    let noise = null;
    let enabled = true;
    let unlocked = false;
    const allow = createLimiter(LIMITS);

    // 사용자가 누른 뒤에 부른다. 소리 장치를 만들거나 깨운다.
    function unlock() {
      unlocked = true;
      if (!ctx) {
        const AC = win && (win.AudioContext || win.webkitAudioContext);
        if (!AC) return false;
        try {
          ctx = new AC();
          master = ctx.createGain();
          master.gain.value = MASTER_VOLUME;
          master.connect(ctx.destination);
        } catch (error) {
          ctx = null;
          master = null;
          return false;
        }
      }
      if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
        const p = ctx.resume();
        if (p && typeof p.catch === 'function') p.catch(() => {});
      }
      return true;
    }

    function setEnabled(on) {
      enabled = !!on;
    }

    function tone(freq, freqEnd, t, dur, type, vol) {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, t);
      if (freqEnd) osc.frequency.exponentialRampToValueAtTime(freqEnd, t + dur);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(vol, t + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      osc.connect(g);
      g.connect(master);
      osc.start(t);
      osc.stop(t + dur + 0.05);
    }

    // 잡음 버퍼(한 번만 만든다). 고정된 간단한 난수열을 쓴다.
    function noiseBuffer() {
      if (noise) return noise;
      const length = Math.floor(ctx.sampleRate * 1.2);
      noise = ctx.createBuffer(1, length, ctx.sampleRate);
      const data = noise.getChannelData(0);
      let s = 0x2545f491;
      for (let i = 0; i < length; i++) {
        s ^= s << 13;
        s ^= s >>> 17;
        s ^= s << 5;
        data[i] = ((s >>> 0) / 4294967296) * 2 - 1;
      }
      return noise;
    }

    // 잡음 한 번: 필터 종류·주파수(시작→끝)·길이·크기.
    function burst(t, filterType, f0, f1, dur, vol) {
      const src = ctx.createBufferSource();
      src.buffer = noiseBuffer();
      const filter = ctx.createBiquadFilter();
      filter.type = filterType;
      filter.frequency.setValueAtTime(f0, t);
      filter.frequency.exponentialRampToValueAtTime(f1, t + dur);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(vol, t + Math.min(0.05, dur / 4));
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      src.connect(filter);
      filter.connect(g);
      g.connect(master);
      src.start(t);
      src.stop(t + dur + 0.05);
    }

    const SYNTH = {
      beep(t) {
        tone(880, 0, t, 0.16, 'square', 0.22);
      },
      gun(t) {
        burst(t, 'lowpass', 4000, 300, 0.35, 0.95);
        tone(140, 50, t, 0.25, 'sine', 0.6);
      },
      boost(t) {
        burst(t, 'bandpass', 600, 3200, 0.45, 0.5);
        tone(300, 900, t, 0.35, 'sawtooth', 0.08);
      },
      fall(t) {
        burst(t, 'lowpass', 1200, 120, 0.3, 0.7);
        tone(110, 55, t, 0.28, 'sine', 0.7);
      },
      slip(t) {
        tone(500, 1800, t, 0.22, 'sine', 0.3);
        tone(1800, 300, t + 0.22, 0.3, 'sine', 0.25);
      },
      whistle(t) {
        tone(2350, 0, t, 0.18, 'square', 0.12);
        tone(2350, 0, t + 0.24, 0.45, 'square', 0.12);
      },
      finish(t) {
        tone(1318.5, 0, t, 0.5, 'sine', 0.3);
        tone(2637, 0, t, 0.3, 'sine', 0.1);
      },
      fanfare(t) {
        const notes = [523.25, 659.25, 783.99, 1046.5];
        notes.forEach((f, i) => tone(f, 0, t + i * 0.14, i === notes.length - 1 ? 0.7 : 0.18, 'triangle', 0.32));
      },
    };

    // kind: LIMITS의 종류. 실제로 냈으면 true.
    function play(kind) {
      if (!enabled || !unlocked || !ctx || !master || !SYNTH[kind]) return false;
      const now = ctx.currentTime;
      if (!allow(kind, now)) return false;
      try {
        SYNTH[kind](now);
      } catch (error) {
        return false;
      }
      return true;
    }

    // 경기 사건(race.step의 결과)에 맞는 소리를 낸다.
    function handle(events) {
      if (!Array.isArray(events)) return;
      for (const ev of events) {
        const kind = soundFor(ev);
        if (kind) play(kind);
      }
    }

    return {
      unlock,
      setEnabled,
      play,
      handle,
      beep: () => play('beep'),
      fanfare: () => play('fanfare'),
      get enabled() {
        return enabled;
      },
      get unlocked() {
        return unlocked;
      },
    };
  }

  // ── 음성 해설 ───────────────────────────────────────────────

  const SPEECH_LANG = 'ko-KR';
  const RATE_MIN = 1.05;
  const RATE_SPAN = 0.35;
  const PITCH = 1; // 높낮이는 1로 고정(올리면 크롬에서 중간에 목소리가 바뀌는 일이 있었다)
  // onend가 오지 않을 때: 글자 수 × 0.12초 ÷ 빠르기 + 2초가 지나면 끝난 것으로 본다.
  const FALLBACK_PER_CHAR = 0.12;
  // 화면 글은 그대로 두고 읽을 때만 바꾸는 낱말. 약어 VAR을 "바"로 읽지 않게 한 글자씩 읽는다.
  const SPOKEN_WORDS = Object.freeze([[/VAR/g, '브이에이알']]);

  // 해설 문장 → 음성 합성에 넘길 글(순수 함수).
  function spokenText(text) {
    let out = String(text == null ? '' : text);
    for (const [from, to] of SPOKEN_WORDS) out = out.replace(from, to);
    return out;
  }
  const FALLBACK_EXTRA = 2;
  // 기다리는 자리가 하나뿐일 때 어느 문장을 남길지(클수록 중요). 역전은 말하는 중이면 버린다.
  const SPEECH_PRIORITY = { overtake: 0, pull: 1, trip: 1, bananaSlip: 1, shortcut: 1, var: 2, finish: 3, varVerdict: 4 };

  function isFiniteNumber(v) {
    return typeof v === 'number' && Number.isFinite(v);
  }

  // 카운트다운 목소리: 같은 목소리를 높고 빠르게("쓰리! 투! 원!"). say의 opts.rate·pitch로 넘긴다.
  const COUNT_RATE = 1.4;
  const COUNT_PITCH = 1.35;

  // 카운트다운 숫자 → 외칠 말(3 "쓰리!", 2 "투!", 1 "원!", 그 밖 빈 글).
  function countdownLine(n) {
    if (n === 3) return '쓰리!';
    if (n === 2) return '투!';
    if (n === 1) return '원!';
    return '';
  }

  function clamp(v, lo, hi) {
    return Math.min(hi, Math.max(lo, v));
  }

  // 빠르기 = 1.05 + 0.35 × 흥분도(0~1로 자른 뒤). 흥분도가 없으면 0.
  function speechRate(excitement) {
    const e = isFiniteNumber(excitement) ? Math.min(1, Math.max(0, excitement)) : 0;
    return RATE_MIN + RATE_SPAN * e;
  }

  // 이름 끝 글자에 받침이 있으면 true(조사 이/가, 을/를 고르기). 한글이 아니면 숫자만 읽는 소리로 보고 나머지는 받침 없음.
  function hasFinal(name) {
    const chars = Array.from(String(name == null ? '' : name).trim());
    const last = chars.length ? chars[chars.length - 1] : '';
    const code = last ? last.codePointAt(0) : 0;
    if (code >= 0xac00 && code <= 0xd7a3) return (code - 0xac00) % 28 !== 0;
    if (/[0-9]/.test(last)) return '013678'.includes(last); // 영·일·삼·육·칠·팔
    return false;
  }

  function nameOf(runners, id) {
    const r = runners && id != null ? runners[id] : null;
    return r ? String(r.name) : null;
  }

  // 큰 사건이면 말풍선으로 쓸 문장, 아니면 null(순수 함수). 이름은 문자열로만 다룬다.
  // 큰 사건: 잡아당기기·발 걸기·바나나 껍질 넘어짐·지름길 걸림·지름길 성공·역전·1등 도착.
  // 1등 도착은 1·2등이 근소한 차라 이름 없이 "거의 동시에 들어옵니다!". VAR 판독은 그리기가 배지·발표 판으로 보여 주고
  // 말풍선은 띄우지 않는다(음성 해설은 commentary.js가 "VAR 판독에 들어갑니다!"·"VAR 판독 결과, 1등은 ○○!"를 말한다).
  function speechLine(event, runners) {
    const e = event || {};
    const a = nameOf(runners, e.actor);
    const b = nameOf(runners, e.target);
    switch (e.type) {
      case 'trip':
        if (a == null || b == null) return null;
        return a + (hasFinal(a) ? '이 ' : '가 ') + b + ' 발을 걸었다!';
      case 'pull':
        if (a == null || b == null) return null;
        return a + (hasFinal(a) ? '이 ' : '가 ') + b + (hasFinal(b) ? '을' : '를') + ' 잡아당긴다!';
      case 'bananaSlip':
        if (b == null) return null;
        if (a == null || e.actor === e.target) return b + ', 자기 바나나 껍질에 꽈당!';
        return b + ', ' + a + '의 바나나 껍질에 꽈당!';
      case 'shortcut':
        if (a == null) return null;
        if (e.result === 'caught') return a + ', 지름길 쓰다 심판에게 딱 걸렸다!';
        if (e.result === 'success') return a + ', 몰래 지름길 성공!';
        return null;
      case 'overtake':
        return a == null ? null : '역전! 선두는 ' + a + '!';
      case 'finish':
        return e.rank === 1 && a != null ? ALMOST_LINE : null;
      default:
        return null;
    }
  }

  // 지름길에서 심판에게 걸린 사람이 하는 말(말풍선). 음성 해설은 speechLine 문장을 그대로 말한다.
  const SORRY_LINE = '미안합니다!!';
  // 1등 도착 말풍선.
  const ALMOST_LINE = '거의 동시에 들어옵니다!';

  // 말풍선 문장(순수 함수): 지름길 걸림이면 그 사람이 하는 말 "미안합니다!!", 나머지는 speechLine과 같다.
  function bubbleLine(event, runners) {
    const e = event || {};
    if (e.type === 'shortcut' && e.result === 'caught') return nameOf(runners, e.actor) == null ? null : SORRY_LINE;
    return speechLine(event, runners);
  }

  function isKorean(v) {
    return !!v && typeof v.lang === 'string' && /^ko(?:[-_]|$)/i.test(v.lang);
  }

  function nameHas(v, re) {
    return !!v && typeof v.name === 'string' && re.test(v.name);
  }

  // 기기 안에서 만드는 목소리(localService === true). 원격 목소리는 문장이 브라우저 회사 서버로 갈 수 있다.
  function isLocal(v) {
    return !!v && v.localService === true;
  }

  // 한 묶음 안의 순서: "Chrome OS" 한국어(그중 "한국어 1") → "InJoon"/"인준" → "Natural"·"Online" 한국어
  // → "Google" 한국어 → 아무 한국어 → 없으면 null.
  function pickIn(list) {
    const ko = list.filter(isKorean);
    const chromeOs = ko.filter((v) => nameHas(v, /Chrome OS/i));
    if (chromeOs.length) return chromeOs.find((v) => nameHas(v, /한국어\s*1(?!\d)/)) || chromeOs[0];
    return (
      list.find((v) => nameHas(v, /InJoon|인준/i)) ||
      ko.find((v) => nameHas(v, /Natural|Online/i)) ||
      ko.find((v) => nameHas(v, /Google/i)) ||
      ko[0] ||
      null
    );
  }

  // 목소리 고르기(순수 함수): 내장 한국어 목소리(localService === true)를 먼저 고르고, 내장 한국어가 없을 때만
  // 원격 목소리. 각 묶음 안의 순서는 pickIn. 한국어가 없으면 null(그때는 lang만 ko-KR).
  // opts.localOnly면 내장 목소리만(원격 목소리가 말하다 오류가 난 뒤) — 내장 한국어가 없으면 null.
  function pickVoice(voices, opts) {
    const list = Array.isArray(voices) ? voices.filter((v) => v && typeof v === 'object') : [];
    const local = pickIn(list.filter(isLocal));
    if (local) return local;
    if (opts && opts.localOnly) return null;
    return pickIn(list.filter((v) => !isLocal(v)));
  }

  function defaultClock() {
    if (typeof performance !== 'undefined' && performance && typeof performance.now === 'function') {
      return performance.now() / 1000; // eslint-disable-line no-undef
    }
    return Date.now() / 1000;
  }

  // 브라우저 내장 음성(speechSynthesis)으로 한 번에 하나씩 말한다.
  // opts: {synth(없으면 전역 speechSynthesis), Utterance(없으면 전역 SpeechSynthesisUtterance), enabled,
  //        clock(초를 돌려주는 함수, onend가 안 올 때 끝내기에 쓴다)}.
  // 문장마다 빠르기 speechRate(excitement), 높낮이 1(say의 opts.rate·pitch를 주면 그 값), pickVoice로 고른 목소리(이름으로 기억).
  // 말하는 utterance는 끝날 때까지 잡아 둔다(크롬에서 중간에 버려져 onend가 안 오는 문제 방지).
  // synth가 없으면(Node, 지원하지 않는 브라우저) 아무것도 하지 않는다.
  function createSpeaker(options) {
    const o = options || {};
    const synth =
      o.synth !== undefined
        ? o.synth
        : typeof speechSynthesis !== 'undefined'
          ? speechSynthesis // eslint-disable-line no-undef
          : null;
    const Utter =
      o.Utterance !== undefined
        ? o.Utterance
        : typeof SpeechSynthesisUtterance !== 'undefined'
          ? SpeechSynthesisUtterance // eslint-disable-line no-undef
          : null;
    const clock = typeof o.clock === 'function' ? o.clock : defaultClock;
    const usable = !!(synth && typeof synth.speak === 'function');
    let enabled = o.enabled === undefined ? true : !!o.enabled;
    let current = null; // 지금 말하는 {text, kind, priority, excitement, utter, deadline}
    let pending = null; // 기다리는 하나
    let voiceName = null; // 고른 목소리 이름
    let localOnly = false; // 원격 목소리가 말하다 오류가 난 뒤: 내장 목소리만(없으면 무음)
    const held = new Set(); // 끝날 때까지 잡아 두는 utterance

    function now() {
      try {
        const t = clock();
        return isFiniteNumber(t) ? t : 0;
      } catch (error) {
        return 0;
      }
    }

    function voices() {
      try {
        const list = typeof synth.getVoices === 'function' ? synth.getVoices() : [];
        return Array.isArray(list) ? list : list ? Array.from(list) : [];
      } catch (error) {
        return [];
      }
    }

    // 기억한 이름의 목소리. 목록에 없으면 다시 고른다.
    function currentVoice() {
      const list = voices();
      if (voiceName != null) {
        const same = list.find((v) => v && v.name === voiceName);
        if (same && (!localOnly || isLocal(same))) return same;
      }
      const v = pickVoice(list, { localOnly });
      voiceName = v ? v.name : null;
      return v;
    }

    // 목록이 늦게 채워지면(voiceschanged) 다시 고른다.
    function onVoicesChanged() {
      const v = pickVoice(voices(), { localOnly });
      voiceName = v ? v.name : null;
    }

    // 내장 목소리만 쓰기로 했는데 내장 한국어 목소리가 없으면 말하지 않는다.
    function silent() {
      return localOnly && !pickVoice(voices(), { localOnly: true });
    }

    // 말하는 도중 오류(끊음·취소가 아닌 것)가 났고 그 목소리가 내장이 아니면 다음부터 내장 목소리만 쓴다
    // (와이파이가 끊겨 원격 목소리가 안 나오는 경우).
    function onSpeakError(utter, event) {
      const code = event && typeof event.error === 'string' ? event.error : '';
      if (code === 'interrupted' || code === 'canceled') return;
      if (isLocal(utter && utter.voice)) return;
      localOnly = true;
      const v = pickVoice(voices(), { localOnly: true });
      voiceName = v ? v.name : null;
    }
    if (usable) {
      try {
        if (typeof synth.addEventListener === 'function') synth.addEventListener('voiceschanged', onVoicesChanged);
        else synth.onvoiceschanged = onVoicesChanged;
      } catch (error) {
        // 조용히 무시
      }
    }

    // 끝 알림을 놓쳤어도 synth가 조용하거나 정해진 시간이 지났으면 끝난 것으로 보고 다음 문장으로 넘어간다.
    function busy() {
      if (!current) return false;
      if ((synth.speaking === false && !synth.pending) || now() >= current.deadline) finish(current);
      return !!current;
    }

    function release(item) {
      if (item && item.utter) held.delete(item.utter);
    }

    function finish(item) {
      release(item);
      if (current !== item) return;
      current = null;
      if (pending && enabled) {
        const next = pending;
        pending = null;
        start(next);
      }
    }

    function start(item) {
      let utter;
      try {
        utter = Utter ? new Utter(spokenText(item.text)) : { text: spokenText(item.text) };
      } catch (error) {
        utter = { text: spokenText(item.text) };
      }
      const rate = item.rate != null ? item.rate : speechRate(item.excitement);
      utter.text = spokenText(item.text);
      utter.lang = SPEECH_LANG;
      utter.rate = rate;
      utter.pitch = item.pitch != null ? item.pitch : PITCH;
      const voice = currentVoice();
      if (voice) utter.voice = voice;
      item.utter = utter;
      item.deadline = now() + (Array.from(item.text).length * FALLBACK_PER_CHAR) / rate + FALLBACK_EXTRA;
      utter.onend = () => finish(item);
      utter.onerror = (event) => {
        onSpeakError(utter, event);
        finish(item);
      };
      held.add(utter);
      current = item;
      try {
        synth.speak(utter);
      } catch (error) {
        held.delete(utter);
        current = null;
        return false;
      }
      return true;
    }

    // 지금 말하는 것을 끊는다(기다리던 것은 남긴다). cancel이 부르는 onend가 다음 문장을 시작하지 않도록 먼저 비운다.
    function cut() {
      const old = current;
      current = null;
      release(old);
      if (typeof synth.cancel === 'function') {
        try {
          synth.cancel();
        } catch (error) {
          // 조용히 무시
        }
      }
    }

    // 문장 하나를 말한다. opts: {priority('big'|'event'|'status'), excitement(0~1), interrupt(지금 것을 끊고 바로),
    //   rate(빠르기, 0.5~2로 자름, 없으면 speechRate(excitement)), pitch(높낮이, 0~2로 자름, 없으면 PITCH)}.
    // → 'speak'(바로) | 'wait'(기다림) | 'drop'(버림) | 'off'(끔·장치 없음·빈 문장)
    // 끊지 않으면: 말하는 중의 역전은 버리고, 나머지는 하나만 기다린다(더 중요한 문장이 자리를 차지).
    function say(text, kind, opts) {
      if (!usable || !enabled || typeof text !== 'string' || !text || silent()) return 'off';
      const p = opts || {};
      const item = {
        text,
        kind: kind || '',
        priority: typeof p.priority === 'string' ? p.priority : 'big',
        excitement: isFiniteNumber(p.excitement) ? p.excitement : 0,
        rate: isFiniteNumber(p.rate) ? clamp(p.rate, 0.5, 2) : null,
        pitch: isFiniteNumber(p.pitch) ? clamp(p.pitch, 0, 2) : null,
      };
      if (busy()) {
        if (p.interrupt) cut();
        else {
          if (item.kind === 'overtake') return 'drop';
          const pri = (k) => (SPEECH_PRIORITY[k] == null ? 1 : SPEECH_PRIORITY[k]);
          if (pending && pri(pending.kind) > pri(item.kind)) return 'drop';
          pending = item;
          return 'wait';
        }
      }
      return start(item) ? 'speak' : 'off';
    }

    // 말하던 것과 기다리던 것을 모두 멈춘다(그만하기·결과 화면·소리 끔).
    function cancel() {
      pending = null;
      if (!usable) return;
      cut();
      held.clear();
    }

    function setEnabled(on) {
      enabled = !!on;
      if (!enabled) cancel();
    }

    return {
      say,
      cancel,
      setEnabled,
      get enabled() {
        return enabled;
      },
      // 장치가 있고, 원격 목소리 오류 뒤 내장 목소리가 없어 무음이 된 것이 아니면 true
      get available() {
        return usable && !silent();
      },
      // 원격 목소리 오류 뒤 내장 목소리만 쓰는 중이면 true
      get localOnly() {
        return localOnly;
      },
      get speaking() {
        return usable ? busy() : false;
      },
      // 지금 말하는 문장의 priority(조용하면 null)
      get priority() {
        return usable && busy() ? current.priority : null;
      },
      get current() {
        return usable && busy() ? current.text : null;
      },
      get pending() {
        return pending ? pending.text : null;
      },
      get voiceName() {
        return voiceName;
      },
    };
  }

  return {
    LIMITS,
    createLimiter,
    soundFor,
    createSound,
    speechLine,
    bubbleLine,
    SORRY_LINE,
    ALMOST_LINE,
    speechRate,
    spokenText,
    pickVoice,
    createSpeaker,
    hasFinal,
    SPEECH_LANG,
    PITCH,
    COUNT_RATE,
    COUNT_PITCH,
    countdownLine,
  };
});
