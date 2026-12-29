'use strict';

// 달리기 게임 저장소 두 가지: 메모리(테스트·로컬 서버)와 Upstash Redis REST(운영).
// 만료·HINCRBY·파이프라인이 필요해서 따로 둔다.
// 인터페이스는 같고 값은 모두 문자열이다. 모든 함수는 Promise를 돌려준다.
//   get(key) set(key, value, {ex}) setnx(key, value, {ex}) → 성공 여부
//   del(key) expire(key, seconds)
//   hget(key, field) hset(key, field, value) hdel(key, field) hgetall(key) → 객체
//   hincrby(key, field, n) → 정수
//   pipeline([[cmd, ...args], ...]) → 결과 배열(명령 이름은 Redis 그대로, 결과 모양은 위 함수와 같다)
//   stats() → {commands, roundtrips} 지금까지 실행한 명령 수와 왕복 수(파이프라인은 명령 여러 개, 왕복 1번)
// 원자 연산 세 개(동시 쓰기 안전). Upstash는 EVAL(명령 1개), 메모리는 JS로 같은 동작을 한 번에 한다.
//   casRoom(roomKey, verKey, expectVer, json, ttlS) → true | false
//     버전 키 값(없으면 0)이 expectVer일 때만 방을 쓰고 버전을 1 올린다(둘 다 만료 ttlS).
//   hsetExisting(key, field, value) → true | false   필드가 있을 때만 쓴다.
//   joinPlayer({playersKey, namesKey, token, name, json, max, ttlS}) → 'ok' | 'full' | 'name'
//     HLEN players < max이고 HSETNX names name token이 성공할 때만 HSET players token json(두 해시 만료 ttlS).

const TIMEOUT_MS = 1500;

// Upstash EVAL 스크립트(cjson을 쓰지 않는다). 키·인자 순서는 아래 Upstash 구현과 같다.
const SCRIPTS = {
  // KEYS: room, ver  ARGV: expectVer, json, ttlS
  casRoom: [
    "local v = tonumber(redis.call('GET', KEYS[2]) or '0') or 0",
    'if v ~= tonumber(ARGV[1]) then return 0 end',
    "redis.call('SET', KEYS[1], ARGV[2], 'EX', ARGV[3])",
    "redis.call('SET', KEYS[2], tostring(v + 1), 'EX', ARGV[3])",
    'return 1',
  ].join('\n'),
  // KEYS: hash  ARGV: field, value
  hsetExisting: [
    "if redis.call('HEXISTS', KEYS[1], ARGV[1]) == 0 then return 0 end",
    "redis.call('HSET', KEYS[1], ARGV[1], ARGV[2])",
    'return 1',
  ].join('\n'),
  // KEYS: players, names  ARGV: token, name, json, max, ttlS
  joinPlayer: [
    "if redis.call('HLEN', KEYS[1]) >= tonumber(ARGV[4]) then return 'full' end",
    "if redis.call('HSETNX', KEYS[2], ARGV[2], ARGV[1]) == 0 then return 'name' end",
    "redis.call('HSET', KEYS[1], ARGV[1], ARGV[3])",
    "redis.call('EXPIRE', KEYS[1], ARGV[5])",
    "redis.call('EXPIRE', KEYS[2], ARGV[5])",
    "return 'ok'",
  ].join('\n'),
};

function ttlOf(ttlS) {
  return Math.max(1, Math.floor(Number(ttlS) || 1));
}

function joinArgs(input) {
  const o = input || {};
  return {
    playersKey: String(o.playersKey),
    namesKey: String(o.namesKey),
    token: String(o.token),
    name: String(o.name),
    json: String(o.json),
    max: Math.floor(Number(o.max) || 0),
    ttlS: ttlOf(o.ttlS),
  };
}

function text(value) {
  return String(value);
}

function upper(name) {
  return String(name || '').toUpperCase();
}

// SET key value [NX] [EX s] 의 옵션 해석.
function setOptions(args) {
  const out = { nx: false, ex: null };
  for (let i = 0; i < args.length; i += 1) {
    const word = upper(args[i]);
    if (word === 'NX') out.nx = true;
    else if (word === 'EX') {
      out.ex = Number(args[i + 1]);
      i += 1;
    }
  }
  return out;
}

function setCommand(key, value, opts, nx) {
  const cmd = ['SET', key, text(value)];
  if (nx) cmd.push('NX');
  const ex = opts && opts.ex;
  if (ex) cmd.push('EX', Math.max(1, Math.floor(ex)));
  return cmd;
}

// 명령별 결과를 같은 모양으로 맞춘다(메모리·Upstash 공통).
function normalize(cmd, result) {
  const name = upper(cmd[0]);
  switch (name) {
    case 'GET':
    case 'HGET':
      return result == null ? null : text(result);
    case 'SET':
      if (setOptions(cmd.slice(3)).nx) return result === 'OK' || result === true;
      return result;
    case 'HGETALL': {
      const out = {};
      if (Array.isArray(result)) {
        for (let i = 0; i + 1 < result.length; i += 2) out[result[i]] = text(result[i + 1]);
      } else if (result && typeof result === 'object') {
        for (const field of Object.keys(result)) out[field] = text(result[field]);
      }
      return out;
    }
    case 'HINCRBY':
    case 'HLEN':
    case 'HEXISTS':
    case 'HSETNX':
    case 'DEL':
    case 'EXPIRE':
    case 'HSET':
    case 'HDEL':
      return Number(result) || 0;
    default:
      return result;
  }
}

// 두 구현이 공유하는 편의 함수. run(cmds) → 정규화된 결과 배열(왕복 1번).
function wrap(run, counter) {
  async function one(cmd) {
    return (await run([cmd]))[0];
  }
  return {
    get: (key) => one(['GET', key]),
    set: (key, value, opts) => one(setCommand(key, value, opts, false)).then(() => undefined),
    setnx: (key, value, opts) => one(setCommand(key, value, opts, true)),
    del: (key) => one(['DEL', key]),
    expire: (key, seconds) => one(['EXPIRE', key, Math.max(1, Math.floor(seconds))]),
    hget: (key, field) => one(['HGET', key, field]),
    hset: (key, field, value) => one(['HSET', key, field, text(value)]),
    hdel: (key, field) => one(['HDEL', key, field]),
    hgetall: (key) => one(['HGETALL', key]),
    hincrby: (key, field, n) => one(['HINCRBY', key, field, Math.trunc(Number(n) || 0)]),
    pipeline: (cmds) => (cmds && cmds.length ? run(cmds) : Promise.resolve([])),
    stats: () => ({ commands: counter.commands, roundtrips: counter.roundtrips }),
  };
}

function createMemoryStore(options) {
  const clock = (options && options.now) || Date.now;
  const values = new Map(); // key → 문자열 또는 Map(해시)
  const expires = new Map(); // key → 만료 시각(ms)
  const counter = { commands: 0, roundtrips: 0 };

  function live(key) {
    const at = expires.get(key);
    if (at != null && clock() >= at) {
      values.delete(key);
      expires.delete(key);
    }
    return values.has(key);
  }

  function hash(key, create) {
    const found = live(key) ? values.get(key) : null;
    if (found instanceof Map) return found;
    if (found != null) throw new Error('WRONGTYPE: ' + key);
    if (!create) return null;
    const made = new Map();
    values.set(key, made);
    return made;
  }

  function exec(cmd) {
    const name = upper(cmd[0]);
    const key = String(cmd[1]);
    switch (name) {
      case 'GET': {
        if (!live(key)) return null;
        const v = values.get(key);
        if (v instanceof Map) throw new Error('WRONGTYPE: ' + key);
        return v;
      }
      case 'SET': {
        const opts = setOptions(cmd.slice(3));
        if (opts.nx && live(key)) return null;
        values.set(key, text(cmd[2]));
        if (opts.ex) expires.set(key, clock() + opts.ex * 1000);
        else expires.delete(key);
        return 'OK';
      }
      case 'DEL': {
        const had = live(key);
        values.delete(key);
        expires.delete(key);
        return had ? 1 : 0;
      }
      case 'EXPIRE': {
        if (!live(key)) return 0;
        expires.set(key, clock() + Number(cmd[2]) * 1000);
        return 1;
      }
      case 'HGET': {
        const h = hash(key, false);
        return h && h.has(String(cmd[2])) ? h.get(String(cmd[2])) : null;
      }
      case 'HSET': {
        const h = hash(key, true);
        let added = 0;
        for (let i = 2; i + 1 < cmd.length; i += 2) {
          if (!h.has(String(cmd[i]))) added += 1;
          h.set(String(cmd[i]), text(cmd[i + 1]));
        }
        return added;
      }
      case 'HDEL': {
        const h = hash(key, false);
        if (!h) return 0;
        let removed = 0;
        for (let i = 2; i < cmd.length; i += 1) if (h.delete(String(cmd[i]))) removed += 1;
        if (!h.size) {
          values.delete(key);
          expires.delete(key);
        }
        return removed;
      }
      case 'HGETALL': {
        const h = hash(key, false);
        return h ? Object.fromEntries(h) : {};
      }
      case 'HLEN': {
        const h = hash(key, false);
        return h ? h.size : 0;
      }
      case 'HEXISTS': {
        const h = hash(key, false);
        return h && h.has(String(cmd[2])) ? 1 : 0;
      }
      case 'HSETNX': {
        const h = hash(key, true);
        if (h.has(String(cmd[2]))) return 0;
        h.set(String(cmd[2]), text(cmd[3]));
        return 1;
      }
      case 'HINCRBY': {
        const h = hash(key, true);
        const field = String(cmd[2]);
        const next = (Number(h.get(field)) || 0) + Math.trunc(Number(cmd[3]) || 0);
        h.set(field, text(next));
        return next;
      }
      default:
        throw new Error('모르는 명령: ' + name);
    }
  }

  async function run(cmds) {
    counter.roundtrips += 1;
    counter.commands += cmds.length;
    return cmds.map((cmd) => normalize(cmd, exec(cmd)));
  }

  // 원자 연산: 명령 1개·왕복 1번으로 세고, 중간에 다른 요청이 끼지 않게 한 번에(동기로) 처리한다.
  function atomic(fn) {
    counter.roundtrips += 1;
    counter.commands += 1;
    return Promise.resolve().then(fn);
  }

  function casRoom(roomKey, verKey, expectVer, json, ttlS) {
    return atomic(() => {
      const v = Number(exec(['GET', String(verKey)])) || 0;
      if (v !== (Number(expectVer) || 0)) return false;
      exec(['SET', String(roomKey), text(json), 'EX', ttlOf(ttlS)]);
      exec(['SET', String(verKey), text(v + 1), 'EX', ttlOf(ttlS)]);
      return true;
    });
  }

  function hsetExisting(key, field, value) {
    return atomic(() => {
      if (!exec(['HEXISTS', String(key), String(field)])) return false;
      exec(['HSET', String(key), String(field), text(value)]);
      return true;
    });
  }

  function joinPlayer(input) {
    const a = joinArgs(input);
    return atomic(() => {
      if (exec(['HLEN', a.playersKey]) >= a.max) return 'full';
      if (!exec(['HSETNX', a.namesKey, a.name, a.token])) return 'name';
      exec(['HSET', a.playersKey, a.token, a.json]);
      exec(['EXPIRE', a.playersKey, a.ttlS]);
      exec(['EXPIRE', a.namesKey, a.ttlS]);
      return 'ok';
    });
  }

  // 메모리 저장소 전용(테스트용): prefix로 시작하는 살아 있는 키 중 만료가 없는 키 목록. 명령 수에 세지 않는다.
  function keysWithoutExpiry(prefix) {
    const p = String(prefix || '');
    return [...values.keys()].filter((key) => key.startsWith(p) && live(key) && !expires.has(key)).sort();
  }

  return Object.assign(wrap(run, counter), { casRoom, hsetExisting, joinPlayer, keysWithoutExpiry });
}

// Upstash Redis REST: POST url 에 명령 하나(JSON 배열) → {result}|{error},
// POST url/pipeline 에 명령 배열 → [{result}|{error}, ...]. 요청 하나를 1.5초 안에 못 받으면 오류.
function createUpstashStore(options) {
  const { url, token } = options || {};
  const fetchImpl = (options && options.fetch) || globalThis.fetch;
  const timeoutMs = (options && options.timeoutMs) || TIMEOUT_MS;
  if (!url || !token) throw new Error('Upstash 주소와 토큰이 필요합니다');
  if (typeof fetchImpl !== 'function') throw new Error('fetch가 필요합니다');
  const endpoint = String(url).replace(/\/+$/, '');
  const counter = { commands: 0, roundtrips: 0 };

  async function post(target, payload) {
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    let timer = null;
    const timeout = new Promise((resolve, reject) => {
      timer = setTimeout(() => {
        if (controller) controller.abort();
        reject(new Error('저장소 요청 시간 초과'));
      }, timeoutMs);
    });
    try {
      return await Promise.race([
        (async () => {
          const response = await fetchImpl(target, {
            method: 'POST',
            headers: {
              Authorization: 'Bearer ' + token,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify(payload),
            signal: controller ? controller.signal : undefined,
          });
          let body = null;
          try {
            body = await response.json();
          } catch (error) {
            body = null;
          }
          if (!response.ok || body == null || (!Array.isArray(body) && body.error)) {
            const reason = (body && body.error) || 'HTTP ' + response.status;
            const error = new Error('저장소 요청 실패: ' + reason);
            // 저장소가 오류 응답을 돌려준 경우(시간 초과·연결 실패가 아님). EVAL 대체 경로가 이 표지를 본다.
            if (body && body.error) error.reply = true;
            throw error;
          }
          return body;
        })(),
        timeout,
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  async function run(cmds) {
    const payload = cmds.map((cmd) => cmd.map((part) => text(part)));
    counter.roundtrips += 1;
    counter.commands += cmds.length;
    if (cmds.length === 1) {
      const body = await post(endpoint, payload[0]);
      return [normalize(cmds[0], body.result)];
    }
    const body = await post(endpoint + '/pipeline', payload);
    if (!Array.isArray(body) || body.length !== cmds.length) {
      throw new Error('저장소 요청 실패: 파이프라인 응답 형식');
    }
    return body.map((item, i) => {
      if (!item || item.error) throw new Error('저장소 요청 실패: ' + ((item && item.error) || '빈 응답'));
      return normalize(cmds[i], item.result);
    });
  }

  async function one(cmd) {
    return (await run([cmd]))[0];
  }

  // EVAL 한 번(명령 1개). 스크립트 오류 응답이면 로그를 남기고 fallback(같은 동작을 비원자적으로)을 한다.
  // 시간 초과·연결 실패는 그대로 오류다.
  async function evalOr(name, keys, args, fallback) {
    const cmd = ['EVAL', SCRIPTS[name], keys.length, ...keys, ...args];
    try {
      return await one(cmd);
    } catch (error) {
      if (!error || !error.reply) throw error;
      console.error('[game] ' + name + ' 스크립트 오류, 비원자적 쓰기로 대신합니다: ' + error.message);
      return fallback();
    }
  }

  function casRoom(roomKey, verKey, expectVer, json, ttlS) {
    const ttl = ttlOf(ttlS);
    const expect = Number(expectVer) || 0;
    return evalOr('casRoom', [roomKey, verKey], [expect, json, ttl], async () => {
      const v = Number(await one(['GET', verKey])) || 0;
      if (v !== expect) return false;
      await run([
        ['SET', roomKey, text(json), 'EX', ttl],
        ['SET', verKey, text(v + 1), 'EX', ttl],
      ]);
      return true;
    }).then((r) => r === true || Number(r) === 1);
  }

  function hsetExisting(key, field, value) {
    return evalOr('hsetExisting', [key], [field, value], async () => {
      if (!(await one(['HEXISTS', key, field]))) return false;
      await one(['HSET', key, field, text(value)]);
      return true;
    }).then((r) => r === true || Number(r) === 1);
  }

  function joinPlayer(input) {
    const a = joinArgs(input);
    return evalOr('joinPlayer', [a.playersKey, a.namesKey], [a.token, a.name, a.json, a.max, a.ttlS], async () => {
      if ((await one(['HLEN', a.playersKey])) >= a.max) return 'full';
      if (!(await one(['HSETNX', a.namesKey, a.name, a.token]))) return 'name';
      await run([
        ['HSET', a.playersKey, a.token, a.json],
        ['EXPIRE', a.playersKey, a.ttlS],
        ['EXPIRE', a.namesKey, a.ttlS],
      ]);
      return 'ok';
    }).then((r) => String(r));
  }

  return Object.assign(wrap(run, counter), { casRoom, hsetExisting, joinPlayer });
}

// 환경 변수에서 Upstash 저장소를 만든다. 설정이 없으면 null(API가 503으로 답한다).
function createStoreFromEnv(env, fetchImpl) {
  const source = env || {};
  const url = source.KV_REST_API_URL || source.UPSTASH_REDIS_REST_URL;
  const token = source.KV_REST_API_TOKEN || source.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return null;
  return createUpstashStore({ url, token, fetch: fetchImpl });
}

module.exports = { createMemoryStore, createUpstashStore, createStoreFromEnv, SCRIPTS };
