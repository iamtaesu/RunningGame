'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Sim = require('../race/sim.js');
const App = require('../race/app.js');
const Course = require('../race/course.js');
const { openApp } = require('./fake-app.js');

const course = Course.createCourse();
const people = (n) => Array.from({ length: n }, (_, i) => '사람' + (i + 1));

function run(names, seed) {
  const race = Sim.createRace({ names, seed, course });
  const events = [];
  while (!race.done) events.push(...race.step(1));
  return { events, ranking: race.ranking() };
}

test('이름 읽기: 구분자, 이름*N, 같은 이름, 50명 상한, 2명 미만 막기', () => {
  assert.deepEqual(App.describeInput('1. 홍길동\n김철수*2, 홍길동').names, ['홍길동', '김철수', '김철수#2', '홍길동#2']);
  assert.equal(App.describeInput(people(55).join('\n')).names.length, 50);
  assert.equal(App.describeInput('홍길동').canStart, false);
  assert.equal(App.describeInput('홍길동, 김철수').canStart, true);
});

test('같은 이름과 시드면 같은 경기, 시드가 다르면 다른 경기', () => {
  assert.deepEqual(run(people(14), 7), run(people(14), 7));
  assert.notDeepEqual(run(people(14), 7).ranking, run(people(14), 8).ranking);
});

test('모든 경기: 전원 도착, 1·2등은 0.01~0.05초 차, 3등은 0.2초 이상 뒤, VAR 한 번, 뒤쪽 반칙 1번 이하', () => {
  for (const n of [2, 14, 50]) {
    for (let seed = 1; seed <= 30; seed += 1) {
      const label = n + '명 시드 ' + seed;
      const { events, ranking } = run(people(n), seed);
      assert.equal(ranking.length, n, label);
      assert.ok(ranking.every((r, i) => !r.forced && r.rank === i + 1), label);
      const gap = ranking[1].time - ranking[0].time;
      assert.ok(gap >= 0.01 && gap <= 0.05, label + ' 1·2등 차이 ' + gap);
      if (n > 2) assert.ok(ranking[2].time - ranking[1].time >= 0.2 - 1e-9, label + ' 3등');
      assert.equal(events.filter((e) => e.type === 'var').length, 1, label);
      assert.ok(events.filter((e) => e.back).length <= 1, label);
    }
  }
});

test('공정성: 10명 × 600경기에서 사람마다 1등 비율이 6~14%', () => {
  const wins = new Array(10).fill(0);
  for (let seed = 1; seed <= 600; seed += 1) wins[run(people(10), seed).ranking[0].id] += 1;
  for (const w of wins) assert.ok(w >= 36 && w <= 84, wins.join(' '));
});

test('화면: 시작부터 결과까지 이어지고, VAR 발표 전에는 1·2등 도착이 나오지 않는다', () => {
  const app = openApp({ html: true, perf: 'clock', seed: 1000 });
  app.els.names.value = people(14).join('\n');
  app.els.names.fire('input');
  app.els.start.fire('click');
  const seen = [];
  for (let i = 0; i < 1500 && app.hook.state() !== 'result'; i += 1) {
    app.frame(100);
    const state = app.hook.state();
    if (seen.at(-1) !== state) seen.push(state);
    if (state === 'var' && app.hook.debug().var.stage !== 'verdict') {
      assert.ok(!app.captions().some((line) => /[12]등 도착/.test(line)), app.captions().join(' / '));
    }
  }
  assert.deepEqual(seen, ['countdown', 'racing', 'var', 'racing', 'result']);
  assert.equal(JSON.parse(app.storage.data['race:v1']).history.length, 1, '결과를 저장한다');
});

test('화면: 두 번 눌러야 1등을 빼고 새 경기를 시작한다', () => {
  const app = openApp({ html: true, perf: 'clock', seed: 1000 });
  app.finish(people(5), 7);
  const winner = app.hook.ranking()[0].name;
  app.els.redraw.fire('click');
  assert.equal(app.hook.state(), 'result');
  app.wait(1000);
  app.els.redraw.fire('click');
  assert.notEqual(app.hook.state(), 'result');
  assert.deepEqual(app.els.names.value.split('\n'), people(5).filter((name) => name !== winner));
});

test('화면: 주사율이 높아도 달리는 사람이 떨리지 않는다(120Hz에서 매 장면 고르게 나아간다)', () => {
  const race = Sim.createRace({ names: people(8), seed: 7, course });
  race.step(10);
  const scene = race.view();
  let last = scene.runners.map((r) => r.p);
  for (let i = 0; i < 240; i += 1) {
    race.step(1 / 120);
    assert.equal(race.view(), scene, '언제나 같은 객체(바뀌면 카메라와 동작이 처음으로 돌아간다)');
    scene.runners.forEach((r, id) => {
      if (r.state === 'run' && !r.shortcut && r.speed > 4) assert.ok(r.p - last[id] > 0.02, id + '번이 멈칫함');
    });
    last = scene.runners.map((r) => r.p);
  }
});
