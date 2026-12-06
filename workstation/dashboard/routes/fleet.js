'use strict';
// Routes that start, stop and hand off sessions: spawn, scale, resume, the bulk
// stops and the handoff watcher.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { promptArg, nameFromPrompt } = require('../triage');
const { recordSend, needsLeadIn, LEAD_IN } = require('../sends');
const shell = require('../shell');
const { fleetOf, busyOf, succeedsLanderOf } = require('../fleet');
const { send } = require('../respond');

module.exports = (ctx) => {
  const { buildState, scale, herdr, tooLong, prTicketNow, handingOff, saveParkedOff, setPark, snapshotNow, shellKey } = ctx;

  async function spawnRoute(res, body) {
    const st = await buildState();
    const sp = st.spaces.find((s) => s.label === body.space);
    if (!sp) return send(res, 404, { error: 'unknown space' });
    if (!sp.cwds.includes(body.cwd)) return send(res, 400, { error: 'directory not used in this space' });
    const args = [`--spawn=${sp.label}`, `--cwd=${body.cwd}`];
    const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
    if (tooLong(prompt)) return send(res, 400, { error: `prompt ${tooLong(prompt)}` });
    // A PR number names the spawn for the PR's ticket: one gh call, a few
    // seconds against a boot of 10–30.
    const arg = !body.name && promptArg(prompt);
    const prTicket = arg && arg.pr != null ? await prTicketNow(arg.pr, body.cwd, st.spaces) : null;
    const name = body.name ? String(body.name) : nameFromPrompt(prompt, new Set(st.rows.map((r) => r.name)), () => prTicket);
    if (name) args.push(`--name=${name}`);
    // herdr won't put a newline or tab in claude's argv ("cannot be encoded
    // safely for the target shell"), so a prompt with one goes in once the
    // session is up, as a reply does: pasted, behind the lead-in.
    const later = /[\n\r\t]/.test(prompt);
    if (prompt && !later) args.push(`--prompt=${prompt}`);
    const out = await scale(args);
    if (!out.error && later) {
      try {
        // Up but on its trust prompt: a paste there would answer the menu.
        const a = JSON.parse(await herdr(['agent', 'get', out.pane])).result.agent;
        if (a.agent_status === 'blocked') throw new Error('it is waiting on a startup question; answer it, then send the prompt');
        if (needsLeadIn(prompt)) await herdr(['pane', 'send-text', out.pane, LEAD_IN]);
        await herdr(['agent', 'prompt', out.pane, prompt]);
        recordSend({ text: prompt, pane: out.pane, session: a.agent_session?.value, leadIn: needsLeadIn(prompt), pasted: body.pasted === true });
      } catch (e) {
        out.error = `${out.name} started, but its prompt wasn't sent: ${e.message}`;
      }
    }
    ctx.invalidate();
    return send(res, out.error ? 409 : 200, out);
  }

  // The plane page (web/public/go.html) resends a queued spawn until it hears
  // back: on a link that drops, a request can land and its answer not. One id
  // spawns once; a resend gets the first answer, or 202 while it's booting. On
  // disk for a week, so a resend across a server restart still finds it.
  const SPAWN_IDS = path.join(os.homedir(), '.local', 'state', 'walter', 'spawn-ids.json');
  let spawnIds = {}; // id -> { at, code, text }
  try { spawnIds = JSON.parse(fs.readFileSync(SPAWN_IDS, 'utf8')); } catch { spawnIds = {}; }
  const spawnsBooting = new Set();
  async function spawnOnce(res, body) {
    const id = String(body.id).slice(0, 100);
    const seen = spawnIds[id];
    if (seen) return send(res, seen.code, seen.text, 'application/json; charset=utf-8');
    if (spawnsBooting.has(id)) return send(res, 202, { pending: true });
    spawnsBooting.add(id);
    try {
      let code = 500;
      let text = '';
      await spawnRoute({ writeHead: (c) => { code = c; }, end: (t) => { text = t; } }, body);
      const week = Date.now() - 7 * 86400e3;
      for (const [k, v] of Object.entries(spawnIds)) if (v.at < week) delete spawnIds[k];
      spawnIds[id] = { at: Date.now(), code, text };
      fs.mkdirSync(path.dirname(SPAWN_IDS), { recursive: true });
      fs.writeFile(SPAWN_IDS, JSON.stringify(spawnIds), () => {});
      return send(res, code, text, 'application/json; charset=utf-8');
    } finally {
      spawnsBooting.delete(id);
    }
  }

  // Autoscale one project to a session count; the builder clamps it to [0, 16]
  // and only ever stops idle sessions.
  async function scaleRoute(res, body) {
    const st = await buildState();
    const sp = st.spaces.find((s) => s.label === body.space);
    if (!sp) return send(res, 404, { error: 'unknown space' });
    const to = Number(body.to);
    if (!Number.isInteger(to)) return send(res, 400, { error: 'to must be an integer' });
    const out = await scale([`--scale=${sp.label}`, `--to=${to}`]);
    ctx.invalidate();
    return send(res, out.error ? 409 : 200, out);
  }

  // Stop every idle session that never got a prompt. Not cold ones: a cold cache
  // says nothing about whether the work is wrapped up, and the bulk stop once
  // took an orchestrator mid-epic. Those are a per-row decision.
  // One at a time, re-reading the board before each, so a session that got a
  // prompt since the click is left alone.
  let stoppingBlank = false;
  const isBlank = (r) => r.status === 'idle' && r.blank;
  async function stopBlankRoute(res) {
    if (stoppingBlank) return send(res, 409, { error: 'already stopping blank sessions' });
    stoppingBlank = true;
    const stopped = [];
    const failed = [];
    try {
      ctx.invalidate();
      const targets = (await buildState()).rows.filter(isBlank).map((r) => r.pane);
      for (const pane of targets) {
        ctx.invalidate();
        const r = (await buildState()).rows.find((x) => x.pane === pane);
        if (!r || !isBlank(r)) continue;
        const out = await scale([`--stop=${pane}`]);
        if (out.error) failed.push({ name: r.name, error: out.error });
        else stopped.push(r.name);
      }
    } finally {
      stoppingBlank = false;
      ctx.invalidate();
    }
    send(res, 200, { stopped, failed });
  }

  // Stop an orchestrator and its fleet, or none of them while any is busy. Its
  // peers are listed before anything stops, since a peer's lead is only live
  // while the orchestrator runs; then the orchestrator stops, so it starts no
  // more, then each peer. One gone busy since is skipped and reported.
  // The orchestrator then its peers; null if it isn't one with peers.
  const fleetMembers = (pane, rows) => {
    const lead = rows.find((r) => r.pane === pane);
    return lead?.orchestrator && lead.fleet ? [lead, ...fleetOf(lead, rows)] : null;
  };
  const busyRefusal = (members) => {
    const busy = members.filter((r) => busyOf(r, handingOff)).map((r) => r.name);
    return busy.length ? `${busy.join(', ')} ${busy.length > 1 ? 'are' : 'is'} busy; end the fleet once ${busy.length > 1 ? 'they settle' : 'it settles'}` : '';
  };
  let stoppingFleet = false;
  async function stopFleetRoute(res, body) {
    if (stoppingFleet) return send(res, 409, { error: 'already stopping a fleet' });
    ctx.invalidate();
    const members = fleetMembers(body.pane, (await buildState()).rows);
    if (!members) return send(res, 404, { error: 'not an orchestrator with peers' });
    const refusal = busyRefusal(members);
    if (refusal) return send(res, 409, { error: refusal });
    stoppingFleet = true;
    const stopped = [];
    const failed = [];
    const skipped = [];
    try {
      for (const { pane, name } of members) {
        ctx.invalidate();
        const r = (await buildState()).rows.find((x) => x.pane === pane);
        if (!r) continue;
        if (busyOf(r, handingOff)) { skipped.push(name); continue; }
        shell.close(shellKey(r));
        const out = await scale([`--stop=${pane}`]);
        if (out.error) failed.push({ name, error: out.error });
        else stopped.push(name);
      }
    } finally {
      stoppingFleet = false;
      ctx.invalidate();
    }
    send(res, 200, { stopped, failed, skipped });
  }


  // Hand off sessions, then stop them: each the page names gets
  // /handoffs create, all at once, and is stopped only once it has settled again
  // with a reply naming a handoff file written since. One that doesn't land in
  // HANDOFF_WAIT_MS, or stops to ask something, is left running and reported.
  // Each must be stale (format.js's staleOf), or parked when the Parked heading
  // asked (`parked`), checked again here, so a session that got a prompt or was
  // pinned since the click is left alone. A parked one lands in ctx.parkedOff.
  // `fleet` names an orchestrator instead: it and its peers are handed off,
  // stale or not, or none of them while any is busy.
  const STALE_MS = 8 * 3600 * 1000;
  const HANDOFF_WAIT_MS = 10 * 60 * 1000;
  const HANDOFF_PATH = /(?:~|\/Users\/[^/\s]+)\/\.claude\/handoffs\/[\w.-]+\/[\w.-]+\.md/g;
  // format.js's canHandOff and staleOf: settled, with nothing out; stale is that, read, and 8h+ untouched.
  const canHandOff = (r) => (r.status === 'done' || r.status === 'idle') && !r.blank && !r.pinned && !(r.orchestrator && !r.parked)
    && !(r.agents || []).some((a) => a.running) && !(r.background || []).length;
  const isStale = (r, now) => canHandOff(r) && !r.unseen && now - r.since > STALE_MS;
  async function handOffRoute(res, body) {
    let panes = Array.isArray(body.panes) ? body.panes.filter((p) => typeof p === 'string') : [];
    ctx.invalidate();
    const now = Date.now();
    const rows = (await buildState()).rows;
    const members = typeof body.fleet === 'string' && fleetMembers(body.fleet, rows);
    if (body.fleet != null) {
      if (!members) return send(res, 404, { error: 'not an orchestrator with peers' });
      const refusal = busyRefusal(members);
      if (refusal) return send(res, 409, { error: refusal });
      panes = members.map((r) => r.pane);
    }
    const started = [];
    const failed = [];
    for (const pane of panes) {
      const r = rows.find((x) => x.pane === pane);
      const may = members ? !r?.blank : r && (isStale(r, now) || (body.parked && r.parked && canHandOff(r)));
      if (!r || handingOff.has(pane) || !may) continue;
      try {
        await herdr(['agent', 'prompt', pane, '/handoffs create']);
        handingOff.set(pane, { at: Date.now(), name: r.name, parked: !!r.parked, session: r.sessionId,
          title: r.assignment || r.title || r.name, space: r.space, cwd: r.cwd });
        started.push(r.name);
      } catch (e) {
        failed.push({ name: r.name, error: e.message });
      }
    }
    ctx.invalidate();
    send(res, 200, { started, failed });
    if (started.length) watchHandOffs();
  }
  let watching = false;
  async function watchHandOffs() {
    if (watching) return;
    watching = true;
    const note = (name, ok, text) => ctx.handOffNews.push({ at: Date.now(), name, ok, note: text });
    try {
      while (handingOff.size) {
        await new Promise((r) => setTimeout(r, 15000));
        ctx.invalidate();
        let rows;
        try { rows = (await buildState()).rows; } catch { continue; }
        for (const [pane, job] of handingOff) {
          const r = rows.find((x) => x.pane === pane);
          if (!r) { handingOff.delete(pane); note(job.name, false, 'gone before its handoff landed'); continue; }
          const written = r.since > job.at && (r.status === 'done' || r.status === 'idle')
            && [...(r.lastText || '').matchAll(HANDOFF_PATH)].map((m) => m[0].replace(/^~/, os.homedir()))
              .find((f) => { try { return fs.statSync(f).mtimeMs > job.at; } catch { return false; } });
          if (written) {
            handingOff.delete(pane);
            const out = await scale([`--stop=${pane}`]);
            if (!out.error && job.parked && job.session) {
              ctx.parkedOff = ctx.parkedOff.filter((e) => e.session !== job.session).concat({ session: job.session, name: job.name, title: job.title,
                space: job.space, cwd: job.cwd, handoff: path.relative(path.join(os.homedir(), '.claude'), written), at: Date.now() });
              saveParkedOff();
              setPark(job.session, false);
            }
            note(job.name, !out.error, out.error ? `handed off, but the stop failed: ${out.error}` : `handed off to ${path.basename(written)} and stopped`);
          } else if (r.status === 'blocked' || Date.now() - job.at > HANDOFF_WAIT_MS) {
            handingOff.delete(pane);
            note(job.name, false, r.status === 'blocked' ? 'its handoff stopped to ask you something; left running' : 'no handoff file after 10m; left running');
          }
        }
      }
    } finally {
      watching = false;
      ctx.invalidate();
    }
  }

  // Swap a lander for a fresh one: spawned beside it, in its space and repo,
  // as /land Step 5 spawns a successor. The successor takes the state file and
  // the old one is closed once it settles (server.js closeSucceeded), so a
  // lander heavy with context needn't wait for its own 150k line.
  async function swapLanderRoute(res, body) {
    ctx.invalidate();
    const rows = (await buildState()).rows;
    const r = rows.find((x) => x.pane === body.pane);
    if (!r?.lander?.repo || !r.cwd || !r.space) return send(res, 404, { error: 'not a live lander' });
    const was = r.peer || r.name;
    const next = rows.find((x) => succeedsLanderOf(x) === was.toLowerCase());
    if (next) return send(res, 409, { error: `${next.name} is already taking over from it` });
    const repo = path.basename(r.cwd);
    const names = new Set(rows.map((x) => x.name));
    let name = `${repo}-lander`;
    for (let i = 2; names.has(name); i++) name = `${repo}-lander-${i}`;
    const out = await scale([`--spawn=${r.space}`, `--cwd=${r.cwd}`, `--name=${name}`, `--prompt=/land ${repo}. You succeed lander ${was}.`]);
    if (!out.error) ctx.handOffNews.push({ at: Date.now(), name: r.name, ok: true, note: `swapping for ${out.name || name}; this one stops once it has the queue` });
    ctx.invalidate();
    return send(res, out.error ? 409 : 200, out);
  }

  // Close the stopped slots the page asked for, one at a time, skipping any pane
  // that is no longer a slot (a spawn may have filled it since the click).
  let closingSlots = false;
  async function closeSlotsRoute(res, body) {
    if (closingSlots) return send(res, 409, { error: 'already closing slots' });
    const panes = Array.isArray(body.panes) ? body.panes.filter((p) => typeof p === 'string') : [];
    closingSlots = true;
    const closed = [];
    const failed = [];
    try {
      for (const pane of panes) {
        ctx.invalidate();
        await buildState();
        if (!ctx.slotPanes.has(pane)) continue;
        const out = await scale([`--retire=${pane}`]);
        if (out.error) failed.push({ name: pane, error: out.error });
        else closed.push(pane);
      }
    } finally {
      closingSlots = false;
      ctx.invalidate();
    }
    send(res, 200, { closed, failed });
  }

  // A handed-off parked session back: Continue spawns one on its handoff,
  // Resume its own transcript; either, or drop, takes it out of Parked.
  async function parkedOffRoute(res, body) {
    const e = ctx.parkedOff.find((x) => x.session === body.session);
    if (!e) return send(res, 404, { error: 'not a handed-off parked session' });
    const drop = () => { ctx.parkedOff = ctx.parkedOff.filter((x) => x !== e); saveParkedOff(); ctx.invalidate(); };
    if (body.act === 'drop') { drop(); return send(res, 200, { ok: true }); }
    if (body.act !== 'continue' && body.act !== 'resume') return send(res, 400, { error: 'act: continue, resume or drop' });
    const st = await buildState();
    const args = [`--spawn=${e.space}`, `--cwd=${e.cwd}`];
    const slug = path.basename(e.handoff, '.md').replace(/^\d{4}-\d{2}-\d{2}-/, '');
    args.push(body.act === 'resume' ? `--resume=${e.session}` : `--prompt=/handoffs continue ${slug}`);
    if (e.name && !st.rows.some((r) => r.name === e.name)) args.push(`--name=${e.name}`);
    const out = await scale(args);
    if (!out.error) drop();
    ctx.invalidate();
    return send(res, out.error ? 409 : 200, out);
  }

  async function resumeRoute(res, body) {
    // Only a conversation the board offers: the id goes to claude's argv.
    const st = await buildState();
    const s = (st.stopped || []).find((x) => x.session === body.session);
    if (!s) return send(res, 404, { error: 'not a stopped session' });
    const args = [`--spawn=${s.space}`, `--cwd=${s.cwd}`, `--resume=${s.session}`];
    if (s.name && !st.rows.some((r) => r.name === s.name)) args.push(`--name=${s.name}`);
    const out = await scale(args);
    ctx.invalidate();
    return send(res, out.error ? 409 : 200, out);
  }

  async function snapshotRoute(res) {
    return send(res, 200, await snapshotNow());
  }

  async function restoreRoute(res, body) {
    const out = await scale(['--restore']);
    ctx.invalidate();
    await snapshotNow();
    return send(res, out.error ? 409 : 200, out);
  }

  // The body-carrying routes `act` hands over once origin and JSON are checked.
  const routes = {
    spawn: (res, body) => (body.id ? spawnOnce(res, body) : spawnRoute(res, body)),
    'stop-blank': (res) => stopBlankRoute(res),
    'hand-off': handOffRoute,
    'stop-fleet': stopFleetRoute,
    'swap-lander': swapLanderRoute,
    'parked-off': parkedOffRoute,
    'close-slots': closeSlotsRoute,
    scale: scaleRoute,
    resume: resumeRoute,
    snapshot: snapshotRoute,
    restore: restoreRoute,
  };

  return { routes, watchHandOffs };
};
