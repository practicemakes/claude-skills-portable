'use strict';
// POST /api/<action>: the writes. Same-origin JSON only; they drive agents with repo access.

const docs = require('../docs');
const { fleetOf } = require('../fleet');
const { send, readJson } = require('../respond');

module.exports = (ctx) => {
  const { originOk, shellKey, markLooked, setPin, setPark, setDocPin, fleet, paneRoute } = ctx;

  async function act(req, res, route) {
    // Writes drive agents with repo access: same-origin JSON only.
    if (!originOk(req.headers.origin)) return send(res, 403, { error: 'bad origin' });
    if (!(req.headers['content-type'] || '').startsWith('application/json')) return send(res, 415, { error: 'json only' });

    const body = await readJson(req).catch(() => null);
    const fleetRoute = body && fleet.routes[route];
    if (fleetRoute) return fleetRoute(res, body);
    if (body && route === 'seen') {
      const r = (ctx.cached?.rows || []).find((x) => x.pane === body.pane);
      if (!r) return send(res, 404, { error: 'unknown pane' });
      markLooked([shellKey(r)], Date.now());
      return send(res, 200, { ok: true });
    }
    if (body && route === 'pin') {
      const r = (ctx.cached?.rows || []).find((x) => x.pane === body.pane);
      if (!r) return send(res, 404, { error: 'unknown pane' });
      setPin(shellKey(r), !!body.pinned);
      if (body.pinned) for (const x of [r, ...(r.orchestrator ? fleetOf(r, ctx.cached.rows) : [])]) setPark(shellKey(x), false);
      ctx.invalidate();
      return send(res, 200, { ok: true });
    }
    // Parking an orchestrator parks its fleet, and unparking brings it back.
    if (body && route === 'park') {
      const r = (ctx.cached?.rows || []).find((x) => x.pane === body.pane);
      if (!r) return send(res, 404, { error: 'unknown pane' });
      for (const x of [r, ...(r.orchestrator ? fleetOf(r, ctx.cached.rows) : [])]) setPark(shellKey(x), !!body.parked);
      ctx.invalidate();
      return send(res, 200, { ok: true });
    }
    if (body && route === 'doc-pin') {
      // Only what the doc viewer opens: a plan or handoff, or a repo's markdown.
      const id = body.id;
      const roots = [...(ctx.cached?.spaces || []).flatMap((s) => s.cwds), ...(ctx.cached?.rows || []).map((r) => r.cwd).filter(Boolean)];
      // Unpinning needs no check: it only takes an id out.
      if (body.pinned && (typeof id !== 'string' || !(docs.read(id) || (id.startsWith('/') && docs.readPath(id, roots)?.id === id)))) return send(res, 400, { error: 'not a doc' });
      setDocPin(id, !!body.pinned);
      ctx.invalidate();
      return send(res, 200, { ok: true });
    }
    return paneRoute(res, route, body);
  }

  return { act };
};
