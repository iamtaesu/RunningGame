'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createCore } = require('../api/_game/core.js');
const { createMemoryStore, createStoreFromEnv, createUpstashStore } = require('../api/_game/store.js');
const { createServer } = require('../scripts/game-dev.js');
const { C } = require('../game/shared.js');

function setup() {
  const clock = { t: 1e12 };
  const store = createMemoryStore({ now: () => clock.t });
  return { clock, core: createCore({ store, now: () => clock.t }) };
}

test('참가: 55명이 동시에 와도 50명까지, 같은 이름에는 번호', async () => {
  const { core } = setup();
  const room = await core.createRoom();
  const joined = await Promise.allSettled(Array.from({ length: 55 }, (_, i) => core.join(room.code, 'p' + i)));
  const ok = joined.filter((r) => r.status === 'fulfilled').map((r) => r.value.name);
  assert.equal(ok.length, 50);
  assert.ok(joined.filter((r) => r.status === 'rejected').every((r) => r.reason.status === 409));
  const other = await core.createRoom();
  const same = await Promise.all([1, 2, 3].map(() => core.join(other.code, '홍길동')));
  assert.deepEqual(same.map((p) => p.name).sort(), ['홍길동', '홍길동2', '홍길동3']);
});

test('본 게임 50명: 1R 16명 탈락, 2R 11명 탈락, 결승 뒤 끝난다', async () => {
  const { clock, core } = setup();
  const room = await core.createRoom();
  const players = [];
  for (let i = 0; i < 50; i += 1) players.push(await core.join(room.code, 'p' + i));
  const view = () => core.screenView(room.code, room.hostToken);
  await assert.rejects(core.hostAction(room.code, 'wrong', { action: 'start' }), { status: 403 });
  await core.hostAction(room.code, room.hostToken, { action: 'start' });
  for (const [runners, out] of [[50, 16], [34, 11], [23, 0]]) {
    clock.t += 10000;
    const live = await view();
    assert.equal(live.phase, 'PLAYING');
    assert.equal(live.rows.length, runners);
    for (let i = 0; i < 50; i += 1) {
      await core.sync(room.code, { token: players[i].token, runId: live.runId, d: 1 + i * 0.5, reachedAt: 5000, seq: 1 });
    }
    clock.t = live.endAt + C.GRACE_MS;
    const done = await view();
    assert.equal(done.result.rows.filter((r) => r.out).length, out);
    assert.equal(done.result.rows[0].name, 'p49', '가장 멀리 간 사람이 1위');
    if (!out) assert.equal(done.phase, 'FINISHED');
    clock.t += C.RESULT_MS;
    await view();
  }
});

test('저장소: 설정이 없으면 null, 있으면 인증 헤더로 명령을 보낸다', async () => {
  assert.equal(createStoreFromEnv({}), null);
  const calls = [];
  const fetch = async (url, init) => {
    calls.push([url, init.headers.Authorization, JSON.parse(init.body)]);
    return new Response(JSON.stringify({ result: 'v' }));
  };
  assert.equal(await createUpstashStore({ url: 'https://example.invalid', token: 't', fetch }).get('k'), 'v');
  assert.deepEqual(calls, [['https://example.invalid', 'Bearer t', ['GET', 'k']]]);
});

test('로컬 서버: 화면과 화면이 부르는 파일이 열리고, 방을 만들어 참가한다', async (t) => {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port;
  for (const page of ['/', '/race/', '/game/', '/game/screen', '/game/screen.html']) {
    const html = await (await fetch(base + page)).text();
    for (const [, file] of html.matchAll(/(?:src|href)="(\/[^"]*)"/g)) {
      assert.equal((await fetch(base + file)).status, 200, page + ' → ' + file);
    }
  }
  assert.equal((await fetch(base + '/package.json')).status, 404);
  const post = async (path, body) => {
    const res = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return res.json();
  };
  const room = await post('/api/game/room', { action: 'create' });
  const me = await post('/api/game/join', { code: room.code, name: '홍길동' });
  assert.equal(me.name, '홍길동');
  const board = await (await fetch(base + '/api/game/room?code=' + room.code)).json();
  assert.equal(board.total, 1);
});
