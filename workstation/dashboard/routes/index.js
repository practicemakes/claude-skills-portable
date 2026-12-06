'use strict';
// The request handler: Host check, static files, then a table of API routes.
// Each area lives in its own module; server.js holds the state they share and
// passes it in as `ctx`.

const fs = require('node:fs');
const path = require('node:path');
const shell = require('../shell');
const track = require('../track');
const { send, readJson } = require('../respond');

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };
// The writes under POST /api/<name>, handled by actions.js.
const ACTIONS = /^\/api\/(focus|keys|answer|prompt|spawn|scale|retire|clear|restart|stop|stop-blank|stop-fleet|swap-lander|close-slots|snapshot|restore|resume|rename|seen|pin|park|doc-pin|hand-off|parked-off)$/;
const KEY_RE = /^(?:[0-9]|enter|esc|escape|up|down|left|right|tab|shift\+tab|space|backspace)$/;

// A copy of ctx that also carries what an earlier module made. Prototype, not
// spread, so ctx's live getters (cached, parkedOff...) stay live.
const extend = (ctx, more) => Object.assign(Object.create(ctx), more);

// Builds every route module over ctx. Returns the handler for http.createServer
// and the pieces server.js starts or reuses.
function createRoutes(ctx) {
  const image = require('./image')(ctx);
  const fleet = require('./fleet')(ctx);
  const { paneRoute } = require('./pane')(extend(ctx, { ...image, KEY_RE }));
  const { act } = require('./actions')(extend(ctx, { fleet, paneRoute }));
  const events = require('./events')(ctx);
  const read = require('./read')(extend(ctx, { eventsRoute: events.eventsRoute }));

  // Same-origin JSON only, checked before the body is read; true when it replied.
  const refused = (req, res) => {
    if (!ctx.originOk(req.headers.origin)) { send(res, 403, { error: 'bad origin' }); return true; }
    if (!(req.headers['content-type'] || '').startsWith('application/json')) { send(res, 415, { error: 'json only' }); return true; }
    return false;
  };
  const POST = {
    '/api/image': (req, res, url) => image.imageRoute(req, res, url),
    '/api/shell-close': async (req, res) => {
      if (refused(req, res)) return;
      const body = await readJson(req).catch(() => null);
      return shell.close(body && body.key) ? send(res, 200, { ok: true }) : send(res, 404, { error: 'no such shell' });
    },
    '/api/update': (req, res) => {
      if (refused(req, res)) return;
      return ctx.updateRoute(res);
    },
    '/api/track': async (req, res) => send(res, track.record(await readJson(req).catch(() => null)) ? 204 : 400, {}),
  };

  async function handle(req, res) {
    // Rejecting foreign Host headers closes DNS rebinding.
    if (!ctx.allowedHosts.has(req.headers.host)) return send(res, 421, { error: 'bad host' });
    const url = new URL(req.url, `http://${req.headers.host}`);
    try {
      if (req.method === 'GET' && !url.pathname.startsWith('/api/')) {
        const file = path.join(ctx.DIST, url.pathname === '/' ? 'index.html' : url.pathname);
        const type = TYPES[path.extname(file)];
        if (type && file.startsWith(ctx.DIST + path.sep) && fs.existsSync(file)) return send(res, 200, fs.readFileSync(file), type);
        if (url.pathname === '/') return send(res, 503, 'dashboard not built: run yarn dashboard:build', 'text/plain; charset=utf-8');
      }
      const table = req.method === 'GET' ? read.routes : req.method === 'POST' ? POST : {};
      const handler = Object.hasOwn(table, url.pathname) && table[url.pathname];
      if (handler) return await handler(req, res, url);
      const m = url.pathname.match(ACTIONS);
      if (req.method === 'POST' && m) return await act(req, res, m[1]);
      send(res, 404, { error: 'not found' });
    } catch (e) {
      send(res, 500, { error: e.message });
    }
  }

  return { handle, image, fleet, events };
}

module.exports = { createRoutes, ACTIONS, TYPES };
