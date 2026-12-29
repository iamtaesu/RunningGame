'use strict';

// POST /api/game/room {action: "create"}                 방 만들기 → {code, hostToken, now}
// GET  /api/game/room?code=&host=                        전광판 보기 → 순위판 전체 + isHost
// POST /api/game/room {code, hostToken, action, ...}     진행자 동작(game·practice·start·end·hold·reset·kick)

const { route } = require('../_game/http.js');

module.exports = route({
  GET: async (ctx) => ctx.core.screenView(ctx.query.get('code') || '', ctx.query.get('host') || ''),
  POST: async (ctx) => {
    const body = await ctx.body();
    if (body.action === 'create') return ctx.core.createRoom();
    return ctx.core.hostAction(body.code, body.hostToken, body);
  },
});
