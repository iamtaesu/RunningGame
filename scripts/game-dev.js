'use strict';

// 로컬 서버: 첫 화면, 달리기 추첨(race/), 행운볼 추첨(pinball/), 달리기 게임(game/)과 /api/game/* 를 메모리 저장소로 함께 서비스한다.
//   node scripts/game-dev.js [포트]
// 서버를 끄면 기록은 사라진다. 화면 파일이 아직 없으면 404다.

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { createMemoryStore } = require('../api/_game/store.js');
const { sendJson } = require('../api/_game/http.js');

const ROOT = path.join(__dirname, '..');
const API = {
  room: require('../api/game/room.js'),
  join: require('../api/game/join.js'),
  sync: require('../api/game/sync.js'),
};

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function sendText(res, status, text) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(text);
}

// 첫 화면과 race/·pinball/·game/·common/(공유 캐릭터) 아래 파일만 내보낸다. 그 밖의 저장소 파일은 404다.
function serveStatic(req, res, pathname, root) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return sendText(res, 405, '지원하지 않는 요청 방식입니다');
  let relative;
  try {
    relative = decodeURIComponent(pathname);
  } catch (error) {
    return sendText(res, 400, '주소가 올바르지 않습니다');
  }
  if (['/game', '/race', '/pinball'].includes(relative)) {
    res.statusCode = 302;
    res.setHeader('Location', relative + '/');
    res.setHeader('Cache-Control', 'no-store');
    return res.end();
  }
  if (relative.endsWith('/')) relative += 'index.html';
  else if (!path.extname(relative)) relative += '.html'; // /game/screen → screen.html
  const bases = ['race', 'pinball', 'game', 'common'].map((dir) => path.join(root, dir) + path.sep);
  const file = path.join(root, relative);
  if (relative.includes('\0') || (relative !== '/index.html' && !bases.some((base) => file.startsWith(base)))) return sendText(res, 404, '없는 주소입니다');
  return fs.readFile(file, (error, data) => {
    if (error) return sendText(res, 404, '없는 주소입니다');
    res.statusCode = 200;
    res.setHeader('Content-Type', TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream');
    res.setHeader('Cache-Control', 'no-store');
    return res.end(req.method === 'HEAD' ? undefined : data);
  });
}

// 서버를 만든다(listen은 부르는 쪽이 한다).
//   now     시계 함수. 테스트·캡처 도구가 단계 시각을 조절할 때 넣는다.
//   store   저장소. 기본은 now를 쓰는 새 메모리 저장소. null이면 저장소가 없는 상태(503)를 재현한다.
//   random  난수 함수(선택). 방 코드·토큰을 고정하고 싶을 때 넣는다.
function createServer(options) {
  const given = options || {};
  const now = given.now || Date.now;
  const context = {
    store: Object.hasOwn(given, 'store') ? given.store : createMemoryStore({ now }),
    now,
    random: given.random,
  };
  const root = given.root || ROOT;
  const handlers = {};
  for (const name of Object.keys(API)) handlers[name] = API[name].with(context);

  const server = http.createServer((req, res) => {
    let pathname;
    try {
      pathname = new URL(req.url, 'http://localhost').pathname;
    } catch (error) {
      return sendText(res, 400, '주소가 올바르지 않습니다');
    }
    if (pathname.startsWith('/api/')) {
      const name = pathname.startsWith('/api/game/') ? pathname.slice('/api/game/'.length) : '';
      if (!Object.hasOwn(handlers, name)) return sendJson(res, 404, { error: '없는 주소입니다', now: now() });
      return handlers[name](req, res);
    }
    return serveStatic(req, res, pathname, root);
  });
  server.store = context.store;
  return server;
}

if (require.main === module) {
  const port = Number(process.argv[2]) || 3000;
  const server = createServer();
  server.listen(port, () => {
    console.log('로컬 서버(메모리 저장소): http://localhost:' + port + '/');
    console.log('추첨: /race/ 와 /pinball/   게임 휴대폰: /game/');
    console.log('전광판: /game/screen   봇: node scripts/game-bots.js --room 코드 --count 20 --port ' + port);
  });
}

module.exports = { createServer };
