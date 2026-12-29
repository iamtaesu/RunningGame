// 행운볼 추첨 효과음: Web Audio로 그 자리에서 합성한다(소리 파일 없음).
// 범퍼 "통", 폭탄 "펑"(잡음), 튕김판 "뿅", 도착 "딩", 끝 팡파르. 같은 소리가 짧은 시간에 몰리면 개수를 제한한다.
// 브라우저가 오디오를 허용하면 항상 효과음을 낸다.
// 브라우저(window.RouletteSound)와 Node 테스트(require)가 같은 파일을 쓴다.
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RouletteSound = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // 종류별로 window초 안에 max번까지만 낸다.
  const LIMITS = {
    bump: { window: 0.25, max: 3 },
    explode: { window: 0.4, max: 2 },
    launch: { window: 0.4, max: 1 },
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

  // win: AudioContext를 가진 창(없으면 소리 없이 조용히 동작한다).
  function createSound(win) {
    let ctx = null;
    let master = null;
    let noise = null;
    let failed = false;
    let observer = null;
    let lastStatus = null;
    const allow = createLimiter(LIMITS);

    function status() {
      if (failed || (ctx && ctx.state === 'closed')) return 'unsupported';
      return ctx && ctx.state === 'running' ? 'ready' : 'blocked';
    }

    function report() {
      const next = status();
      if (next === lastStatus) return;
      lastStatus = next;
      if (observer) observer(next);
    }

    // 처음 열 때와 사용자 입력 때 브라우저에 오디오 시작을 요청한다.
    function unlock() {
      if (failed) return false;
      if (!ctx) {
        const AC = win && (win.AudioContext || win.webkitAudioContext);
        if (!AC) {
          failed = true;
          report();
          return false;
        }
        try {
          ctx = new AC();
          master = ctx.createGain();
          master.gain.value = MASTER_VOLUME;
          master.connect(ctx.destination);
          if (typeof ctx.addEventListener === 'function') ctx.addEventListener('statechange', report);
          else ctx.onstatechange = report;
        } catch (error) {
          ctx = null;
          master = null;
          failed = true;
          report();
          return false;
        }
      }
      if (ctx.state !== 'running' && ctx.state !== 'closed' && typeof ctx.resume === 'function') {
        try {
          const p = ctx.resume();
          if (p && typeof p.then === 'function') p.then(report, report);
        } catch (error) {
          // 다음 사용자 입력에서 다시 시도한다.
        }
      }
      report();
      return status() === 'ready';
    }

    // 상태가 바뀌면 화면에 재생 안내를 표시하거나 숨긴다.
    function prepare(onChange) {
      observer = onChange;
      lastStatus = null;
      return unlock();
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
      const length = Math.floor(ctx.sampleRate * 0.7);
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

    const SYNTH = {
      bump(t) {
        tone(240, 110, t, 0.12, 'sine', 0.5);
      },
      // 튕김판 "뿅": 낮은 소리에서 확 올라간다.
      launch(t) {
        tone(160, 900, t, 0.28, 'triangle', 0.7);
      },
      explode(t) {
        const src = ctx.createBufferSource();
        src.buffer = noiseBuffer();
        const filter = ctx.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.setValueAtTime(2000, t);
        filter.frequency.exponentialRampToValueAtTime(150, t + 0.6);
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.9, t);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.65);
        src.connect(filter);
        filter.connect(g);
        g.connect(master);
        src.start(t);
        src.stop(t + 0.7);
        tone(95, 40, t, 0.4, 'sine', 0.8);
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

    // kind: 'bump' | 'explode' | 'launch' | 'finish' | 'fanfare'. 실제로 냈으면 true.
    function play(kind) {
      if (status() !== 'ready' || !master || !SYNTH[kind]) return false;
      const now = ctx.currentTime;
      if (!allow(kind, now)) return false;
      try {
        SYNTH[kind](now);
      } catch (error) {
        return false;
      }
      return true;
    }

    // 경기 이벤트(race.update의 결과)에 맞는 소리를 낸다.
    function handle(events) {
      if (!Array.isArray(events)) return;
      for (const ev of events) {
        if (!ev) continue;
        if (ev.type === 'bump') play('bump');
        else if (ev.type === 'explode') play('explode');
        else if (ev.type === 'launch') play('launch');
        else if (ev.type === 'finish') play('finish');
      }
    }

    return {
      unlock,
      prepare,
      status,
      play,
      handle,
      fanfare: () => play('fanfare'),
    };
  }

  return { LIMITS, createLimiter, createSound };
});
