'use strict';

// POST /api/game/join {code, name, nonce?} → {token, id, name, watch, now}
// nonce(8~40자 영숫자): 휴대폰이 참가 버튼을 누를 때 만들어 그 참가의 재시도마다 같은 값을 보낸다.

const { route, joinNonce } = require('../_game/http.js');

module.exports = route({
  POST: async (ctx) => {
    const body = await ctx.body();
    return ctx.core.join(body.code, body.name, joinNonce(body));
  },
});
