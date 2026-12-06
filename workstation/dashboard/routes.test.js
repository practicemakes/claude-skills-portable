'use strict';
// The request handler over fake dependencies: routing, the origin and JSON
// gates, and the handlers whose reach is a few stubbed calls (herdr, scale).
// Nothing here touches ~/.config or ~/.local/state.
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createRoutes, ACTIONS } = require('./routes');

const HOST = 'localhost:7420';
const ORIGIN = `http://${HOST}`;

// A board of one session on pane p1 and one orchestrator-less space.
function fixture(rows = [{ pane: 'p1', name: 'alpha', sessionId: 's1', cwd: '/work/a', status: 'idle', blank: true }]) {
  const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'walter-routes-'));
  const calls = { herdr: [], scale: [], looked: [], pins: [] };
  let cached = null;
  const state = { rows, spaces: [{ label: 'Alpha', cwds: ['/work/a'] }], stopped: [] };
  const ctx = {
    DIST: dist,
    allowedHosts: new Set([HOST]),
    originOk: (o) => o === ORIGIN,
    updateRoute: (res) => { res.writeHead(202, {}); res.end('{}'); },
    tooLong: (t) => (t.length > 50 ? 'too long' : null),
    herdr: async (args) => { calls.herdr.push(args); return ''; },
    scale: async (args) => { calls.scale.push(args); return { ok: true, name: 'new' }; },
    buildState: async () => { cached = state; return state; },
    snapshotNow: async () => ({ saved: 1 }),
    projects: async () => [],
    transcriptFor: () => null,
    shellKey: (r) => r.sessionId || r.pane,
    prTicketNow: async () => null,
    markLooked: (keys) => calls.looked.push(keys),
    setPin: (key, on) => calls.pins.push([key, on]),
    setPark: () => {},
    setDocPin: () => {},
    saveParkedOff: () => {},
    handingOff: new Map(),
    screens: new Map(),
    invalidate: () => { cached = null; },
    get cached() { return cached; },
    knownPanes: new Set(rows.map((r) => r.pane)),
    slotPanes: new Set(),
    lastRows: rows,
    handOffNews: [],
    parkedOff: [],
  };
  const routes = createRoutes(ctx);
  return { ctx, calls, dist, handle: routes.handle };
}

// Serves `handle` on an ephemeral port for one test.
async function serve(f, run) {
  const server = http.createServer(f.handle);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const call = (method, url, { body, headers = {} } = {}) => new Promise((resolve, reject) => {
    const req = http.request({ port, host: '127.0.0.1', method, path: url, headers: { host: HOST, ...headers } }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(text); } catch { /* not JSON */ }
        resolve({ status: res.statusCode, type: res.headers['content-type'], text, json });
      });
    });
    req.on('error', reject);
    req.end(body);
  });
  // A same-origin JSON write.
  const post = (url, obj) => call('POST', url, { body: JSON.stringify(obj), headers: { origin: ORIGIN, 'content-type': 'application/json' } });
  try { await run({ call, post }); } finally {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    fs.rmSync(f.dist, { recursive: true, force: true });
  }
}

test('a foreign Host header is refused before anything else', async () => {
  await serve(fixture(), async ({ call }) => {
    const r = await call('GET', '/api/state', { headers: { host: 'evil.example' } });
    assert.equal(r.status, 421);
    assert.deepEqual(r.json, { error: 'bad host' });
  });
});

test('static files come from dist; the root says so when nothing is built', async () => {
  const f = fixture();
  await serve(f, async ({ call }) => {
    assert.equal((await call('GET', '/')).status, 503);
    fs.writeFileSync(path.join(f.dist, 'index.html'), '<p>hi</p>');
    fs.writeFileSync(path.join(f.dist, 'a.js'), '1');
    fs.writeFileSync(path.join(f.dist, 'a.bin'), '1');
    const root = await call('GET', '/');
    assert.equal(root.status, 200);
    assert.equal(root.type, 'text/html; charset=utf-8');
    assert.equal(root.text, '<p>hi</p>');
    assert.equal((await call('GET', '/a.js')).type, 'text/javascript; charset=utf-8');
    assert.equal((await call('GET', '/a.bin')).status, 404, 'an unlisted type is not served');
    assert.equal((await call('GET', '/missing.js')).status, 404);
    assert.equal((await call('GET', '/..%2f..%2fetc/passwd')).status, 404);
  });
});

test('unknown paths and mismatched methods are 404', async () => {
  await serve(fixture(), async ({ call }) => {
    for (const [method, url] of [['GET', '/api/nope'], ['POST', '/api/nope'], ['GET', '/api/focus'], ['POST', '/api/state'],
      ['DELETE', '/api/state'], ['PUT', '/api/focus'], ['GET', '/api/toString'], ['POST', '/api/constructor']]) {
      const r = await call(method, url);
      assert.equal(r.status, 404, `${method} ${url}`);
      assert.deepEqual(r.json, { error: 'not found' });
    }
  });
});

test('GET /api/state returns the board and the shells', async () => {
  await serve(fixture(), async ({ call }) => {
    const r = await call('GET', '/api/state');
    assert.equal(r.status, 200);
    assert.equal(r.json.rows[0].pane, 'p1');
    assert.deepEqual(r.json.shells, []);
  });
});

test('GET routes that name a pane say so when it is unknown', async () => {
  await serve(fixture(), async ({ call }) => {
    for (const url of ['/api/transcript?pane=zz', '/api/mcp?pane=zz', '/api/diff?pane=zz']) {
      const r = await call('GET', url);
      assert.equal(r.status, 404, url);
      assert.deepEqual(r.json, { error: 'unknown pane' });
    }
    assert.equal((await call('GET', '/api/screen?pane=zz')).status, 404);
    const known = await call('GET', '/api/transcript?pane=p1');
    assert.deepEqual(known.json, { error: 'no transcript yet' });
  });
});

test('GET /api/screen reads the pane through herdr', async () => {
  const f = fixture();
  f.ctx.herdr = async (args) => { f.calls.herdr.push(args); return 'screen text'; };
  // herdr is destructured once per module, so build the routes again over the new stub.
  const handle = createRoutes(f.ctx).handle;
  await serve({ ...f, handle }, async ({ call }) => {
    const r = await call('GET', '/api/screen?pane=p1&lines=5');
    assert.deepEqual(r.json, { text: 'screen text' });
    assert.deepEqual(f.calls.herdr[0], ['agent', 'read', 'p1', '--source', 'recent-unwrapped', '--lines', '20']);
  });
});

test('GET /api/docs and /api/doc answer; an unknown doc is 404', async () => {
  await serve(fixture(), async ({ call }) => {
    assert.ok(Array.isArray((await call('GET', '/api/docs')).json.docs));
    const r = await call('GET', '/api/doc?id=nope');
    assert.equal(r.status, 404);
  });
});

test('writes need the right origin and JSON before anything else', async () => {
  await serve(fixture(), async ({ call }) => {
    const bad = await call('POST', '/api/focus', { body: '{}', headers: { origin: 'http://evil.example', 'content-type': 'application/json' } });
    assert.equal(bad.status, 403);
    const none = await call('POST', '/api/focus', { body: '{}', headers: { 'content-type': 'application/json' } });
    assert.equal(none.status, 403);
    const form = await call('POST', '/api/focus', { body: 'a=b', headers: { origin: ORIGIN, 'content-type': 'text/plain' } });
    assert.equal(form.status, 415);
    assert.deepEqual(form.json, { error: 'json only' });
    assert.equal((await call('POST', '/api/shell-close', { body: '{}', headers: { 'content-type': 'application/json' } })).status, 403);
    assert.equal((await call('POST', '/api/update', { body: '{}', headers: { origin: ORIGIN, 'content-type': 'text/plain' } })).status, 415);
    assert.equal((await call('POST', '/api/image', { body: 'x', headers: { origin: 'http://evil.example', 'content-type': 'image/png' } })).status, 403);
  });
});

test('every action name in the route pattern reaches a handler', async () => {
  const names = ACTIONS.source.match(/\(([^)]*)\)/)[1].split('|');
  assert.equal(names.length, 24);
  await serve(fixture(), async ({ post }) => {
    for (const name of names) {
      const r = await post(`/api/${name}`, {});
      assert.notDeepEqual(r.json, { error: 'not found' }, name);
      assert.notEqual(r.status, 500, name);
    }
  });
});

test('pane actions: an unknown pane is 404, a missing pane 400', async () => {
  await serve(fixture(), async ({ post }) => {
    assert.deepEqual((await post('/api/focus', {})).json, { error: 'pane required' });
    const r = await post('/api/focus', { pane: 'zz' });
    assert.equal(r.status, 404);
    assert.deepEqual(r.json, { error: 'unknown pane' });
  });
});

test('focus jumps to the pane and zooms it', async () => {
  const f = fixture();
  await serve(f, async ({ post }) => {
    const r = await post('/api/focus', { pane: 'p1' });
    assert.deepEqual(r.json, { ok: true });
    assert.deepEqual(f.calls.herdr, [['agent', 'focus', 'p1'], ['pane', 'zoom', 'p1', '--on']]);
  });
});

test('keys: only allowed keys, each sent apart', async () => {
  const f = fixture();
  await serve(f, async ({ post }) => {
    assert.equal((await post('/api/keys', { pane: 'p1', keys: ['rm -rf'] })).status, 400);
    assert.equal((await post('/api/keys', { pane: 'p1', keys: [] })).status, 400);
    assert.equal((await post('/api/keys', { pane: 'p1', keys: ['down', 'enter'] })).status, 200);
    assert.deepEqual(f.calls.herdr, [['agent', 'send-keys', 'p1', 'down'], ['agent', 'send-keys', 'p1', 'enter']]);
  });
});

test('prompt: text is required and capped', async () => {
  await serve(fixture(), async ({ post }) => {
    assert.deepEqual((await post('/api/prompt', { pane: 'p1', text: '  ' })).json, { error: 'text required' });
    const r = await post('/api/prompt', { pane: 'p1', text: 'x'.repeat(60) });
    assert.equal(r.status, 400);
    assert.deepEqual(r.json, { error: 'too long' });
  });
});

test('answer: types the option, the text, then the follow-up keys', async () => {
  const f = fixture();
  await serve(f, async ({ post }) => {
    assert.equal((await post('/api/answer', { pane: 'p1', n: 'x', text: 'hi' })).status, 400);
    const r = await post('/api/answer', { pane: 'p1', n: 3, text: ' use  the   second ' });
    assert.deepEqual(r.json, { ok: true });
    assert.deepEqual(f.calls.herdr, [['agent', 'send-keys', 'p1', '3'], ['pane', 'send-text', 'p1', 'use the second'], ['agent', 'send-keys', 'p1', 'enter']]);
  });
});

test('rename: validates, then names Claude Code and Herdr', async () => {
  const f = fixture();
  await serve(f, async ({ post }) => {
    assert.equal((await post('/api/rename', { pane: 'p1', name: '' })).status, 400);
    const r = await post('/api/rename', { pane: 'p1', name: 'New Name' });
    assert.equal(r.status, 200);
    assert.equal(r.json.ok, true);
    assert.deepEqual(f.calls.herdr[0], ['agent', 'prompt', 'p1', '/rename New Name']);
    assert.deepEqual(f.calls.herdr[1].slice(0, 3), ['agent', 'rename', 'p1']);
  });
});

test('stop goes to the builder', async () => {
  const f = fixture();
  await serve(f, async ({ post }) => {
    assert.equal((await post('/api/stop', { pane: 'p1' })).status, 200);
    assert.deepEqual(f.calls.scale, [['--stop=p1']]);
  });
});

test('spawn: unknown space 404, foreign directory 400, then one scale call', async () => {
  const f = fixture();
  await serve(f, async ({ post }) => {
    assert.equal((await post('/api/spawn', { space: 'Nope', cwd: '/work/a' })).status, 404);
    assert.equal((await post('/api/spawn', { space: 'Alpha', cwd: '/elsewhere' })).status, 400);
    assert.equal((await post('/api/spawn', { space: 'Alpha', cwd: '/work/a', prompt: 'x'.repeat(60) })).status, 400);
    const r = await post('/api/spawn', { space: 'Alpha', cwd: '/work/a', name: 'beta', prompt: 'do the thing' });
    assert.equal(r.status, 200);
    assert.deepEqual(f.calls.scale, [['--spawn=Alpha', '--cwd=/work/a', '--name=beta', '--prompt=do the thing']]);
  });
});

test('scale: the count must be an integer', async () => {
  const f = fixture();
  await serve(f, async ({ post }) => {
    assert.equal((await post('/api/scale', { space: 'Nope', to: 2 })).status, 404);
    assert.deepEqual((await post('/api/scale', { space: 'Alpha', to: 'two' })).json, { error: 'to must be an integer' });
    assert.equal((await post('/api/scale', { space: 'Alpha', to: 2 })).status, 200);
    assert.deepEqual(f.calls.scale, [['--scale=Alpha', '--to=2']]);
  });
});

test('stop-blank stops only the idle sessions that never got a prompt', async () => {
  const f = fixture([
    { pane: 'p1', name: 'blank', sessionId: 's1', status: 'idle', blank: true },
    { pane: 'p2', name: 'busy', sessionId: 's2', status: 'working' },
  ]);
  await serve(f, async ({ post }) => {
    const r = await post('/api/stop-blank', {});
    assert.deepEqual(r.json, { stopped: ['blank'], failed: [] });
    assert.deepEqual(f.calls.scale, [['--stop=p1']]);
  });
});

test('stop-fleet and hand-off refuse a pane that leads no fleet', async () => {
  await serve(fixture(), async ({ post }) => {
    assert.equal((await post('/api/stop-fleet', { pane: 'p1' })).status, 404);
    assert.equal((await post('/api/hand-off', { fleet: 'p1' })).status, 404);
  });
});

test('seen marks a pane looked at, and 404s one the board does not hold', async () => {
  const f = fixture();
  await serve(f, async ({ post, call }) => {
    assert.equal((await post('/api/seen', { pane: 'p1' })).status, 404, 'nothing cached yet');
    await call('GET', '/api/state');
    assert.equal((await post('/api/seen', { pane: 'p1' })).status, 200);
    assert.deepEqual(f.calls.looked.map((k) => k[0]), ['s1']);
  });
});

test('pin records the key; park and pin of an unknown pane are 404', async () => {
  const f = fixture();
  await serve(f, async ({ post, call }) => {
    await call('GET', '/api/state');
    assert.equal((await post('/api/pin', { pane: 'zz' })).status, 404);
    assert.equal((await post('/api/park', { pane: 'zz' })).status, 404);
    assert.equal((await post('/api/pin', { pane: 'p1', pinned: true })).status, 200);
    assert.deepEqual(f.calls.pins, [['s1', true]]);
  });
});

test('parked-off, resume and snapshot answer', async () => {
  await serve(fixture(), async ({ post }) => {
    assert.equal((await post('/api/parked-off', { session: 'x', act: 'drop' })).status, 404);
    assert.equal((await post('/api/resume', { session: 'x' })).status, 404);
    assert.deepEqual((await post('/api/snapshot', {})).json, { saved: 1 });
  });
});

test('shell-close, track and image reject what they cannot use', async () => {
  await serve(fixture(), async ({ post, call }) => {
    assert.equal((await post('/api/shell-close', { key: 'none' })).status, 404);
    assert.equal((await post('/api/track', null)).status, 400);
    const img = await call('POST', '/api/image', { body: 'x', headers: { origin: ORIGIN, 'content-type': 'application/x-evil' } });
    assert.equal(img.status, 415);
  });
});

test('swap-lander spawns a successor beside a live lander, once', async () => {
  const lander = { pane: 'p1', name: 'fe-lander', peer: 'fe-lander', space: 'Alpha', cwd: '/work/fe', status: 'idle', lander: { repo: 'o/fe', queued: 2 }, firstPrompt: '/land fe' };
  const f = fixture([lander, { pane: 'p2', name: 'alpha', cwd: '/work/a', status: 'idle' }]);
  await serve(f, async ({ post }) => {
    assert.equal((await post('/api/swap-lander', { pane: 'p2' })).status, 404);
    assert.equal((await post('/api/swap-lander', { pane: 'p1' })).status, 200);
    assert.deepEqual(f.calls.scale, [['--spawn=Alpha', '--cwd=/work/fe', '--name=fe-lander-2', '--prompt=/land fe. You succeed lander fe-lander.']]);
  });
  const f2 = fixture([lander, { pane: 'p3', name: 'fe-lander-2', status: 'working', firstPrompt: '/land fe. You succeed lander fe-lander.' }]);
  await serve(f2, async ({ post }) => {
    assert.equal((await post('/api/swap-lander', { pane: 'p1' })).status, 409);
    assert.deepEqual(f2.calls.scale, []);
  });
});

test('restart takes the box: none restarts only, too long is refused first, a failed send says it restarted', async () => {
  const f = fixture([{ pane: 'p1', name: 'alpha', sessionId: 's1', cwd: '/work/a', status: 'idle' }]);
  await serve(f, async ({ post }) => {
    assert.equal((await post('/api/restart', { pane: 'p1' })).status, 200);
    assert.deepEqual(f.calls.herdr, []);
    assert.equal((await post('/api/restart', { pane: 'p1', prompt: 'x'.repeat(60) })).status, 400);
    assert.equal(f.calls.scale.length, 1);
    // The fixture's herdr can't say what's in the pane, so the send fails after the restart.
    const r = await post('/api/restart', { pane: 'p1', prompt: '/refine ACME-9' });
    assert.equal(r.status, 409);
    assert.match(r.json.error, /^restarted, but the prompt wasn't sent/);
    assert.deepEqual(f.calls.scale, [['--restart=p1'], ['--restart=p1']]);
  });
});
