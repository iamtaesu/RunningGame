'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Maps = require('../roulette/maps.js');
const Race = require('../roulette/race.js');
const { openApp, memoryStorage } = require('./fake-roulette.js');

const people = (n) => Array.from({ length: n }, (_, i) => '사람' + (i + 1));

function run(map, direction, seed, dt) {
  const race = Race.createRace({ map, names: people(12), seed, direction });
  while (!race.done) race.update(dt);
  return race.ranking();
}

test('행운볼: 맵 3개에서 모두 도착하고, 같은 시드면 화면 간격이 달라도 결과가 같고, 꼴등 우선은 순위가 거꾸로다', () => {
  assert.equal(Maps.list.length, 3);
  for (const map of Maps.list) {
    const first = run(map, 'first', 3, 1 / 60);
    assert.equal(first.length, 12);
    assert.deepEqual(first, run(map, 'first', 3, 0.1), map.id);
    assert.deepEqual(run(map, 'last', 3, 1 / 60).map((r) => r.name), first.map((r) => r.name).reverse(), map.id);
  }
});

test('행운볼: 느린 장면이나 주사율이 높은 화면에서도 공이 끊기지 않게 그릴 자리를 잇는다', () => {
  const race = Race.createRace({ map: Maps.list[0], names: people(5), seed: 1, direction: 'first' });
  race.update(0.5);
  const ys = [0, 1, 2, 3, 4, 5].map(() => {
    race.update(1 / 240);
    return race.view().world.balls[0].y;
  });
  for (let i = 1; i < ys.length; i += 1) assert.ok(ys[i] !== ys[i - 1], ys.join(' '));
});

test('행운볼 화면: 추첨 결과를 저장하고, 두 번 눌러야 1등을 빼고 다시 한다', () => {
  const app = openApp({});
  app.finish({ names: people(4) });
  const winner = app.hook.ranking()[0].name;
  assert.equal(JSON.parse(app.storage.data['roulette:v1']).history.length, 1);
  app.els.redraw.fire('click');
  assert.equal(app.hook.state(), 'result');
  app.wait(1000);
  app.els.redraw.fire('click');
  assert.equal(app.hook.state(), 'racing');
  assert.deepEqual(app.els.names.value.split('\n'), people(4).filter((name) => name !== winner));
});

test('행운볼 화면: 달리기 추첨에 넣은 명단을 가져오고, 달리기 쪽 저장값은 바꾸지 않는다', () => {
  const saved = JSON.stringify({ text: '홍길동\n김철수' });
  const app = openApp({ storage: memoryStorage({ 'race:v1': saved }) });
  assert.equal(app.els['import-list'].hidden, false);
  app.els['import-list'].fire('click');
  assert.equal(app.els.names.value, '홍길동\n김철수');
  assert.equal(app.storage.data['race:v1'], saved);
});
