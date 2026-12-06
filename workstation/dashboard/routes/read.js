'use strict';
// GET /api/*: what the page reads.

const fs = require('node:fs');
const path = require('node:path');
const { history, mcpServers, mcpSources, withSources } = require('../triage');
const jira = require('../jira');
const docs = require('../docs');
const { diffFor } = require('../diff');
const shell = require('../shell');
const { send } = require('../respond');

module.exports = (ctx) => {
  const { buildState, herdr, projects, transcriptFor, shellKey, eventsRoute } = ctx;

  async function stateRoute(req, res) {
    const st = await buildState();
    shell.reap(new Map(st.rows.map((r) => [r.pane, shellKey(r)])));
    return send(res, 200, { ...st, shells: shell.list() });
  }

  async function jiraRoute(res, force) {
    try {
      send(res, 200, await jira.tickets(await projects(), { force }));
    } catch (e) {
      send(res, 502, { error: e.message });
    }
  }

  async function docRoute(req, res, url) {
    // A plan or handoff by id, or a markdown file in a directory a session works in.
    const id = url.searchParams.get('id') || '';
    let doc = docs.read(id);
    if (!doc && /^(?:\/|~\/)/.test(id)) {
      const st = await buildState();
      doc = docs.readPath(id, [...st.spaces.flatMap((s) => s.cwds), ...st.rows.map((r) => r.cwd).filter(Boolean)]);
    }
    return doc ? send(res, 200, doc) : send(res, 404, { error: 'no such markdown file in a project' });
  }

  async function fileRoute(req, res, url) {
    // An svg, png, pdf or html file in a directory a session works in, as
    // itself: the first of the candidate paths that is one; with `info`, its
    // path and type, for the viewer. A page or svg runs sandboxed, its own
    // origin, so its scripts can't act as Walter (a PDF can't be: Chrome's
    // viewer won't load in a sandbox).
    const st = await buildState();
    const roots = [...st.spaces.flatMap((s) => s.cwds), ...st.rows.map((r) => r.cwd).filter(Boolean)];
    const f = url.searchParams.getAll('path').map((p) => docs.filePath(p, roots)).find(Boolean);
    if (!f) return send(res, 404, { error: 'no such svg, png, pdf or html file in a project' });
    if (url.searchParams.has('info')) return send(res, 200, f);
    res.writeHead(200, { 'Content-Type': f.type, 'Content-Length': f.size, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
      ...(/^(?:text\/html|image\/svg)/.test(f.type) && { 'Content-Security-Policy': 'sandbox allow-scripts allow-popups' }) });
    return fs.createReadStream(f.path).pipe(res);
  }

  async function transcriptRoute(req, res, url) {
    const row = (await buildState()).rows.find((r) => r.pane === url.searchParams.get('pane'));
    const file = row && transcriptFor(row.sessionId);
    if (!file) return send(res, 404, { error: row ? 'no transcript yet' : 'unknown pane' });
    const num = (k) => (url.searchParams.has(k) ? Number(url.searchParams.get(k)) : undefined);
    // One of its subagents' own transcript, by the id the row lists.
    const agent = url.searchParams.get('agent');
    if (agent != null) {
      if (!row.agents.some((a) => a.id === agent)) return send(res, 404, { error: 'unknown subagent' });
      const sub = path.join(file.replace(/\.jsonl$/, ''), 'subagents', `agent-${agent}.jsonl`);
      return send(res, 200, history(sub, { before: num('before'), from: num('from'), sidechain: true }));
    }
    return send(res, 200, history(file, { before: num('before'), from: num('from') }));
  }

  async function mcpRoute(req, res, url) {
    const row = (await buildState()).rows.find((r) => r.pane === url.searchParams.get('pane'));
    const file = row && transcriptFor(row.sessionId);
    if (!file) return send(res, 404, { error: row ? 'no transcript yet' : 'unknown pane' });
    return send(res, 200, withSources(mcpServers(file), mcpSources(row.cwd)));
  }

  // The pane as it looks now, what the transcript can't show: a reply being
  // written, a menu, a spinner. Unwrapped, so the browser wraps it to fit.
  async function screenRoute(req, res, url) {
    const pane = url.searchParams.get('pane');
    if (!ctx.knownPanes.has(pane)) await buildState().catch(() => {});
    if (!ctx.knownPanes.has(pane)) return send(res, 404, { error: 'unknown pane' });
    const lines = String(Math.min(Math.max(Number(url.searchParams.get('lines')) || 300, 20), 2000));
    // Herdr can't scroll back a blocked pane (its menu holds the alternate
    // screen), so a blocked one shows what is visible — read so at once, not
    // after a refused try each poll while its question is on screen.
    const blocked = ctx.lastRows.find((r) => r.pane === pane)?.status === 'blocked';
    if (blocked) return herdr(['agent', 'read', pane, '--source', 'visible', '--lines', lines])
      .then((text) => send(res, 200, { text }), (e) => send(res, 502, { error: e.message }));
    return herdr(['agent', 'read', pane, '--source', 'recent-unwrapped', '--lines', lines])
      .catch((e) => (/agent_not_idle/.test(e.message) ? herdr(['agent', 'read', pane, '--source', 'visible', '--lines', lines]) : Promise.reject(e)))
      .then((text) => send(res, 200, { text }), (e) => send(res, 502, { error: e.message }));
  }

  async function diffRoute(req, res, url) {
    const row = (await buildState()).rows.find((r) => r.pane === url.searchParams.get('pane'));
    if (!row) return send(res, 404, { error: 'unknown pane' });
    if (!row.pr && !row.cwd) return send(res, 404, { error: 'no PR and no directory to diff' });
    return diffFor(row).then((d) => send(res, 200, d), (e) => send(res, 502, { error: e.message }));
  }

  const routes = {
    '/api/state': stateRoute,
    '/api/events': eventsRoute,
    '/api/jira': (req, res, url) => jiraRoute(res, url.searchParams.has('refresh')),
    '/api/docs': (req, res) => send(res, 200, { docs: docs.list() }),
    '/api/doc': docRoute,
    '/api/file': fileRoute,
    '/api/transcript': transcriptRoute,
    '/api/mcp': mcpRoute,
    '/api/screen': screenRoute,
    '/api/diff': diffRoute,
  };

  return { routes };
};
