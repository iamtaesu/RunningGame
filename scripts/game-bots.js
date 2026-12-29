'use strict';

// 가짜 참가자(봇) N명을 로컬 서버의 방에 붙인다. 사람이 로컬에서 전광판을 확인할 때 쓴다.
//   node scripts/game-dev.js 3000            (다른 터미널)
//   node scripts/game-bots.js --room 1234 --count 20 [--port 3000]
// 봇은 봇01, 봇02 … 이름으로 들어온다. 각 봇은 무작위 CPS(5~14)로 shared 물리를 돌리고,
// 장애물 게임에서는 장애물마다 70% 확률로 제때 점프한다. 동기화 주기는 휴대폰과 같다(C.POLL.player).
// 탈락하면 가끔 응원을 보낸다. Ctrl+C로 끝낸다.

const S = require('../game/shared.js');

const C = S.C;
const TICK_MS = 33;
const JUMP_RATE = 0.9; // 점프 버튼을 누르는 비율(누르면 넘는다). 누르는 거리는 0.3~5m 무작위라 일부만 퍼펙트

function parseArgs(argv) {
  const out = { room: '', count: 10, port: 3000, host: '127.0.0.1' };
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    const value = argv[i + 1];
    if (key === '--room') out.room = String(value || '');
    else if (key === '--count') out.count = Number(value);
    else if (key === '--port') out.port = Number(value);
    else if (key === '--host') out.host = String(value || '');
    else continue;
    i += 1;
  }
  return out;
}

function pollMs(phase) {
  const table = C.POLL.player;
  if (phase === 'COUNTDOWN' || phase === 'PLAYING') return table.play;
  if (phase === 'ROUND_RESULT') return table.result;
  if (phase === 'FINISHED') return table.done; // 휴대폰처럼 시상 화면에서는 10초마다만 확인한다
  return table.idle;
}

// options: {room, count, port, host}
//   now     시계 함수(기본 Date.now). 가짜 시계 서버와 함께 쓰는 테스트가 넣는다.
//   random  난수 함수(기본 Math.random).
//   manual  true면 타이머를 걸지 않는다. 부르는 쪽이 tick()·syncAll()로 직접 돌린다(자동 시나리오 테스트용).
//   onCountdown(bot, runId, leadMs)  봇이 새 판의 카운트다운을 처음 받았을 때. leadMs = 출발까지 남은 시간(서버 시계).
function createBots(options) {
  const base = 'http://' + options.host + ':' + options.port;
  const clockNow = options.now || Date.now;
  const random = options.random || Math.random;
  const manual = !!options.manual;
  const rand = (min, max) => min + random() * (max - min);
  const bots = [];
  let stopped = false;
  let timer = null;

  async function post(path, body) {
    const sent = clockNow();
    const response = await fetch(base + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await response.json().catch(() => ({}));
    const got = clockNow();
    if (!response.ok) {
      const error = new Error(data.error || 'HTTP ' + response.status);
      error.status = response.status;
      throw error;
    }
    return { data, sent, got };
  }

  // 서버 시계와의 차이: 최근 5번 중 왕복이 가장 짧은 값.
  function noteClock(bot, res) {
    if (typeof res.data.now !== 'number') return;
    const rtt = res.got - res.sent;
    bot.clock.push({ rtt, offset: res.data.now - (res.sent + rtt / 2) });
    if (bot.clock.length > 5) bot.clock.shift();
    bot.offset = bot.clock.reduce((a, b) => (b.rtt < a.rtt ? b : a)).offset;
  }

  function serverNow(bot) {
    return clockNow() + bot.offset;
  }

  function running(bot) {
    const v = bot.view;
    return !!v && (v.phase === 'COUNTDOWN' || v.phase === 'PLAYING') && v.me && v.me.alive && !v.me.watch;
  }

  // 새 판이면 물리 상태를 만든다. 판 중간에 붙으면 서버의 내 거리부터 이어 달린다.
  function ensureRunner(bot) {
    const v = bot.view;
    if (bot.runner && bot.runId === v.runId) return;
    bot.runId = v.runId;
    bot.runner = S.createRunner(v.game, { seed: v.seed });
    bot.cps = rand(5, 14);
    bot.nextInputMs = rand(0, 1000 / bot.cps);
    bot.foot = 'left';
    bot.plans = new Map();
    bot.mudAt = 0;
    const d = (v.me && v.me.d) || 0;
    if (d > 0) {
      bot.runner.d = d;
      while (bot.runner.course[bot.runner.obsIdx] && bot.runner.course[bot.runner.obsIdx].at < d) bot.runner.obsIdx += 1;
    }
  }

  function tickBot(bot) {
    if (!running(bot)) return;
    const v = bot.view;
    const now = serverNow(bot);
    if (now < v.startAt) return;
    ensureRunner(bot);
    const r = bot.runner;
    const tMs = Math.min(now, v.endAt) - v.startAt;
    if (tMs <= r.t) return;
    const remainingMs = v.endAt - Math.min(now, v.endAt);
    const stepTo = (t) => {
      if (t > r.t) S.step(r, (t - r.t) / 1000, { tMs: t, remainingMs: v.endAt - v.startAt - t });
    };

    while (bot.nextInputMs <= tMs) {
      const at = bot.nextInputMs;
      stepTo(at);
      if (r.game === 'tap') S.input(r, 'tap', at);
      else {
        S.input(r, bot.foot, at);
        bot.foot = bot.foot === 'left' ? 'right' : 'left';
      }
      bot.nextInputMs += (1000 / bot.cps) * rand(0.8, 1.2);
    }
    stepTo(tMs);

    if (r.game === 'obstacle') {
      const mode = S.actionMode(r);
      if (mode === 'mud' && tMs - bot.mudAt >= 120) {
        bot.mudAt = tMs;
        S.input(r, 'action', tMs);
      } else if (mode === 'jump') {
        const ob = S.nextObstacle(r);
        if (!bot.plans.has(ob.at)) bot.plans.set(ob.at, random() < JUMP_RATE ? 0.3 + random() * 4.7 : -1);
        if (ob.dist <= bot.plans.get(ob.at)) S.input(r, 'action', tMs);
      }
    }
    if (remainingMs <= 0) S.step(r, 0, { tMs, remainingMs: 0 });
  }

  // 판마다 처음 받은 순간만 알린다(카운트다운을 처음부터 봤는지 확인용).
  function noteCountdown(bot, v) {
    if (!options.onCountdown || !v || (v.phase !== 'COUNTDOWN' && v.phase !== 'PLAYING') || typeof v.startAt !== 'number') return;
    if (bot.seenRun === v.runId) return;
    bot.seenRun = v.runId;
    options.onCountdown(bot, v.runId, v.startAt - (typeof v.now === 'number' ? v.now : serverNow(bot)));
  }

  async function syncBot(bot) {
    if (stopped || bot.gone) return;
    const body = { code: options.room, token: bot.token };
    if (running(bot) && bot.runner && bot.runId === bot.view.runId && serverNow(bot) >= bot.view.startAt) {
      bot.seq += 1;
      Object.assign(body, { runId: bot.runId, d: Math.round(bot.runner.d * 100) / 100, reachedAt: Math.round(bot.runner.reachedAt), seq: bot.seq });
    }
    const v = bot.view;
    if (v && v.mode === 'main' && v.me && (!v.me.alive || v.me.watch) && random() < 0.3) {
      body.cheer = { clap: Math.floor(rand(0, 3)), fire: Math.floor(rand(0, 2)), cheer: Math.floor(rand(0, 2)) };
    }
    let wait = pollMs(v ? v.phase : 'LOBBY');
    try {
      const res = await post('/api/game/sync', body);
      noteClock(bot, res);
      bot.view = res.data;
      bot.fails = 0;
      noteCountdown(bot, res.data);
      wait = pollMs(res.data.phase);
    } catch (error) {
      if (error.status === 404) {
        console.log(bot.name + ': 진행자가 내보냈거나 방이 끝났습니다');
        bot.gone = true;
        return;
      }
      bot.fails += 1;
      if (bot.fails === 1) console.log(bot.name + ': 연결이 불안정합니다(' + error.message + ')');
    }
    if (!stopped && !manual) bot.timer = setTimeout(() => syncBot(bot), wait);
  }

  async function start() {
    for (let i = 1; i <= options.count; i += 1) {
      const name = '봇' + String(i).padStart(2, '0');
      const res = await post('/api/game/join', { code: options.room, name });
      const bot = {
        name: res.data.name,
        token: res.data.token,
        id: res.data.id,
        view: null,
        runner: null,
        runId: null,
        seq: 0,
        clock: [],
        offset: 0,
        fails: 0,
        gone: false,
        timer: null,
      };
      noteClock(bot, res);
      bots.push(bot);
      if (manual) continue;
      // 처음 동기화는 조금씩 어긋나게 시작한다(모든 봇이 같은 순간에 보내지 않게).
      bot.timer = setTimeout(() => syncBot(bot), Math.floor(random() * C.POLL.player.play));
    }
    if (!manual) timer = setInterval(tick, TICK_MS);
    return bots;
  }

  // 모든 봇의 물리를 지금 시각까지 돌린다.
  function tick() {
    for (const bot of bots) if (!bot.gone) tickBot(bot);
  }

  // manual 모드: 모든 봇이 한 번씩 동기화한다.
  function syncAll() {
    return Promise.all(bots.map((bot) => syncBot(bot)));
  }

  function stop() {
    stopped = true;
    if (timer) clearInterval(timer);
    for (const bot of bots) clearTimeout(bot.timer);
  }

  return { start, stop, tick, syncAll, bots };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!/^\d{4}$/.test(opts.room) || !(opts.count >= 1 && opts.count <= C.MAX_PLAYERS) || !(opts.port > 0)) {
    console.error('사용법: node scripts/game-bots.js --room 1234 --count 20 [--port 3000]');
    console.error('count는 1~' + C.MAX_PLAYERS + '입니다.');
    process.exit(2);
  }
  // 판마다 모든 봇이 카운트다운을 받으면(또는 15초 뒤) 한 줄로 알린다.
  // 3·2·1이 시작되기 전(출발 3초 이상 전)에 받았으면 카운트다운을 처음부터 본 것이다.
  const runs = new Map();
  const report = (runId) => {
    const r = runs.get(runId);
    if (!r || r.done) return;
    r.done = true;
    clearTimeout(r.timer);
    const late = Math.min(...r.leads);
    const ok = late >= C.COUNTDOWN_MS - C.READY_MS;
    console.log('판 ' + runId + ': 봇 ' + r.leads.length + '명이 카운트다운을 받음 · 가장 늦은 봇은 출발 '
      + (late / 1000).toFixed(1) + '초 전 · ' + (ok ? '모두 처음부터 봄' : '일부는 3·2·1을 놓침'));
  };
  opts.onCountdown = (bot, runId, leadMs) => {
    if (!runs.has(runId)) runs.set(runId, { leads: [], timer: setTimeout(() => report(runId), 15000) });
    const r = runs.get(runId);
    r.leads.push(leadMs);
    if (r.leads.length >= fleet.bots.filter((b) => !b.gone).length) report(runId);
  };
  const fleet = createBots(opts);
  try {
    await fleet.start();
  } catch (error) {
    console.error('참가 실패: ' + error.message);
    fleet.stop();
    process.exit(1);
  }
  console.log('봇 ' + fleet.bots.length + '명이 방 ' + opts.room + '에 들어갔습니다. Ctrl+C로 끝냅니다.');
  process.on('SIGINT', () => {
    fleet.stop();
    process.exit(0);
  });
}

if (require.main === module) main();

module.exports = { createBots, parseArgs };
