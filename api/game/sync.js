'use strict';

// POST /api/game/sync {code, token, runId?, d?, reachedAt?, seq?, cheer?}
//   → {now, phase, ..., me, top5, near, cutoff, result}. 토큰을 모르면 404 "이 방의 참가자가 아닙니다…"(reason: not-member).

const { route } = require('../_game/http.js');

module.exports = route({
  POST: async (ctx) => {
    const body = await ctx.body();
    return ctx.core.sync(body.code, body);
  },
});
