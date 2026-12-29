'use strict';

// 달리기 게임 서버 함수 공통: 요청 본문 풀이, 저장소 선택, 오류 응답, no-store.
// 서버 함수는 route({GET: fn, POST: fn})로 만든다. fn은 ctx를 받아 응답 JSON을 돌려준다.
//   ctx.core    핵심 로직(api/_game/core.js)
//   ctx.query   주소의 ?값 (URLSearchParams)
//   ctx.body()  JSON 본문(객체)
// 로컬 서버와 테스트는 handler.with({store, now, random})로 저장소·시계·난수를 바꿔 쓴다.

const { createCore, GameError } = require('./core.js');
const { createStoreFromEnv } = require('./store.js');

const MAX_BODY_BYTES = 16 * 1024;

function fail(status, message) {
  throw new GameError(status, message);
}

function sendJson(res, status, data) {
  const text = JSON.stringify(data);
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(text);
}

function sendError(res, error, now) {
  const t = (now || Date.now)();
  if (error instanceof GameError) {
    // reason('room-gone' | 'not-member')이 있으면 그대로 내보낸다. 화면은 이 표지가 있는 404에서만 저장 값을 지운다.
    const body = { error: error.message, now: t };
    if (error.reason) body.reason = error.reason;
    sendJson(res, error.status, body);
    return;
  }
  console.error('[game]', error);
  sendJson(res, 500, { error: '서버에서 문제가 생겼습니다. 잠시 뒤 다시 시도해 주세요', now: t });
}

function readStream(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) tooLarge = true;
      else chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) reject(new GameError(413, '보낸 내용이 너무 큽니다'));
      else resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', reject);
  });
}

// JSON 본문을 객체로 푼다. Vercel은 req.body에 이미 풀어 주고(잘못된 JSON이면 읽을 때 예외), 로컬 서버는 직접 읽는다.
async function readBody(req) {
  let raw;
  if ('body' in req) {
    try {
      raw = req.body;
    } catch (error) {
      fail(400, '요청 형식이 올바르지 않습니다');
    }
  } else {
    raw = await readStream(req);
  }
  if (Buffer.isBuffer(raw)) raw = raw.toString('utf8');
  if (typeof raw === 'string') {
    if (Buffer.byteLength(raw) > MAX_BODY_BYTES) fail(413, '보낸 내용이 너무 큽니다');
    if (!raw.trim()) raw = {};
    else {
      try {
        raw = JSON.parse(raw);
      } catch (error) {
        fail(400, '요청 형식이 올바르지 않습니다');
      }
    }
  }
  if (raw == null) raw = {};
  if (typeof raw !== 'object' || Array.isArray(raw)) fail(400, '요청 형식이 올바르지 않습니다');
  return raw;
}

// 참가 요청의 nonce: 8~40자 영숫자면 그대로, 아니면 null(없는 것으로 본다).
function joinNonce(body) {
  const nonce = body && body.nonce;
  return typeof nonce === 'string' && /^[A-Za-z0-9]{8,40}$/.test(nonce) ? nonce : null;
}

function readQuery(req) {
  try {
    return new URL(req.url || '/', 'http://localhost').searchParams;
  } catch (error) {
    return new URLSearchParams();
  }
}

// 운영 기본값: 환경 변수의 Upstash 저장소와 서버 시계.
function envContext() {
  return { store: createStoreFromEnv(process.env), now: Date.now };
}

async function run(methods, context, req, res) {
  const now = context.now || Date.now;
  try {
    const fn = methods[req.method];
    if (!fn) {
      res.setHeader('Allow', Object.keys(methods).join(', '));
      fail(405, '지원하지 않는 요청 방식입니다');
    }
    if (!context.store) fail(503, '저장소가 설정되지 않았습니다');
    let body;
    const ctx = {
      req,
      core: createCore({ store: context.store, now, random: context.random }),
      query: readQuery(req),
      body: async () => {
        if (body === undefined) body = await readBody(req);
        return body;
      },
    };
    const data = await fn(ctx);
    if (data && typeof data === 'object' && data.now === undefined) data.now = now();
    sendJson(res, 200, data);
  } catch (error) {
    sendError(res, error, now);
  }
}

function route(methods) {
  const handler = (req, res) => run(methods, envContext(), req, res);
  handler.with = (context) => (req, res) => run(methods, context, req, res);
  return handler;
}

module.exports = { route, sendJson, sendError, readBody, fail, joinNonce };
