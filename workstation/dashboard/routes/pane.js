'use strict';
// Actions on one pane: close it, focus it, press keys, send a reply, answer a menu, rename.

const { slug } = require('../triage');
const { needsLeadIn, LEAD_IN, recordSend } = require('../sends');
const shell = require('../shell');
const { send } = require('../respond');

module.exports = (ctx) => {
  const { buildState, scale, herdr, tooLong, shellKey, screens, KEY_RE, settleAttachments, IMAGES } = ctx;

  async function paneRoute(res, route, body) {
    if (!body || typeof body.pane !== 'string') return send(res, 400, { error: 'pane required' });
    const known = () => ctx.knownPanes.has(body.pane) || (route === 'retire' && ctx.slotPanes.has(body.pane));
    if (!known()) await buildState().catch(() => {});
    // A slot is a bare shell: closing it is the only action that makes sense there.
    if (!known()) return send(res, 404, { error: 'unknown pane' });

    if (route === 'retire' || route === 'clear' || route === 'restart' || route === 'stop') {
      // A session ended or cleared takes its shell with it: a shell is for
      // one-offs, and a session that needs something kept running has its own
      // background shells. A restart keeps it (shell.reap): same work, a fresh process.
      if (route !== 'restart') {
        const row = (await buildState()).rows.find((r) => r.pane === body.pane);
        if (row) shell.close(shellKey(row));
      }
      // A restart takes the reply box with it (Row.jsx): sent once the new
      // session is up, as a spawn's prompt is. The builder's restart returns
      // only once the agent is interactive, so it goes straight in.
      const prompt = route === 'restart' && typeof body.prompt === 'string' ? body.prompt.trim() : '';
      if (tooLong(prompt)) return send(res, 400, { error: `prompt ${tooLong(prompt)}` });
      const out = await scale([`--${route}=${body.pane}`]);
      if (!out.error && prompt) {
        try {
          const a = JSON.parse(await herdr(['agent', 'get', body.pane])).result.agent;
          if (a.agent_status === 'blocked') throw new Error('it is waiting on a startup question; answer it, then send the prompt');
          if (needsLeadIn(prompt)) await herdr(['pane', 'send-text', body.pane, LEAD_IN]);
          await herdr(['agent', 'prompt', body.pane, prompt]);
          recordSend({ text: prompt, pane: body.pane, session: a.agent_session?.value, leadIn: needsLeadIn(prompt), pasted: body.pasted === true });
          out.sent = true;
        } catch (e) {
          out.error = `restarted, but the prompt wasn't sent: ${e.message}`;
        }
      }
      ctx.invalidate();
      return send(res, out.error ? 409 : 200, out);
    }

    let args;
    let sendLog = null;
    if (route === 'focus') {
      args = ['agent', 'focus', body.pane];
    } else if (route === 'keys') {
      const keys = Array.isArray(body.keys) ? body.keys : [];
      if (!keys.length || keys.length > 10 || !keys.every((k) => typeof k === 'string' && KEY_RE.test(k))) {
        return send(res, 400, { error: 'keys not allowed' });
      }
      // One key per send, apart: Claude Code's trust prompt drops a burst
      // whole — `down enter` in one send-keys left it on "No, exit" (seen live
      // on research1, 2.1.299), where a lone ↓ moves it.
      args = keys.map((k) => ['agent', 'send-keys', body.pane, k]);
    } else if (route === 'prompt') {
      const text = typeof body.text === 'string' ? body.text.trim() : '';
      if (!text) return send(res, 400, { error: 'text required' });
      if (tooLong(text)) return send(res, 400, { error: tooLong(text) });
      args = ['agent', 'prompt', body.pane, text];
      // `agent prompt` pastes, and Claude Code folds a long paste into a
      // <pasted_content> block the model won't take orders from (seen live: it
      // asked whether the ask was meant). A typed lead-in puts the paste inside
      // your own message. Typing can't carry the text itself: a newline is Enter.
      const leadIn = needsLeadIn(text);
      if (leadIn) {
        try {
          const a = JSON.parse(await herdr(['agent', 'get', body.pane])).result.agent;
          if (a.agent_status === 'blocked') return send(res, 409, { error: 'session is waiting on a prompt' });
          await herdr(['pane', 'send-text', body.pane, LEAD_IN]);
        } catch (e) {
          return send(res, 502, { error: e.message });
        }
      }
      // Logged once it's sent; `npm run sends` says how each one landed.
      sendLog = { text, pane: body.pane, session: ctx.lastRows.find((r) => r.pane === body.pane)?.sessionId, leadIn, pasted: body.pasted === true };
    } else if (route === 'answer') {
      // A menu's "Type something": its digit opens the text field, the text is
      // typed in (one line: a newline there is Enter), and Enter answers. Apart,
      // so Claude Code has drawn the field before the text lands in it. A
      // multi-select sends `keys` instead: there a digit only toggles a box and
      // the cursor stays put, so ↑/↓ walk it onto the field. Its `after` is ↓
      // then Enter: the text ticks the field and Enter on it would untick it, so
      // ↓ leaves it for the in-list Submit, where Enter moves on to the next
      // question or the review (→ does nothing there, seen live).
      const n = String(body.n);
      const text = typeof body.text === 'string' ? body.text.replace(/\s+/g, ' ').trim() : '';
      const keys = body.keys == null ? [n] : body.keys;
      const after = body.after == null ? ['enter'] : body.after;
      if (!/^[0-9]$/.test(n) || !text) return send(res, 400, { error: 'option and text required' });
      const ok = (ks) => Array.isArray(ks) && ks.length <= 10 && ks.every((k) => typeof k === 'string' && KEY_RE.test(k));
      if (!ok(keys) || !ok(after)) return send(res, 400, { error: 'keys not allowed' });
      if (tooLong(text)) return send(res, 400, { error: tooLong(text) });
      const pause = () => new Promise((r) => setTimeout(r, 200));
      try {
        if (keys.length) {
          await herdr(['agent', 'send-keys', body.pane, ...keys]);
          await pause();
        }
        await herdr(['pane', 'send-text', body.pane, text]);
        if (after.length) {
          await pause();
          await herdr(['agent', 'send-keys', body.pane, ...after]);
        }
        ctx.invalidate();
        return send(res, 200, { ok: true });
      } catch (e) {
        return send(res, 502, { error: e.message });
      }
    } else if (route === 'rename') {
      // One name, two places: Claude Code's title by its own /rename (kept across
      // resume), and Herdr's agent name as its slug. The label hook leaves a name
      // it didn't give alone, so neither drifts back.
      const name = typeof body.name === 'string' ? body.name.replace(/\s+/g, ' ').trim() : '';
      const s = slug(name);
      if (!name || name.length > 80 || !s) return send(res, 400, { error: 'name required, up to 80 characters' });
      try {
        await herdr(['agent', 'prompt', body.pane, `/rename ${name}`]);
        await herdr(['agent', 'rename', body.pane, s]);
        ctx.invalidate();
        return send(res, 200, { ok: true, slug: s });
      } catch (e) {
        return send(res, 502, { error: e.message });
      }
    } else {
      return send(res, 404, { error: 'no such action' });
    }

    try {
      if (route === 'keys') {
        for (const [i, step] of args.entries()) {
          if (i) await new Promise((r) => setTimeout(r, 150));
          await herdr(step);
        }
      } else {
        await herdr(args);
      }
      if (route === 'prompt' && new RegExp(`${IMAGES}/\\S+\\.(png|jpe?g|gif|webp)\\b`).test(body.text)) await settleAttachments(body.pane);
      if (sendLog) recordSend(sendLog);
      // A reply takes the suggestion's place; don't offer it again from the cache.
      if (route === 'prompt') screens.delete(body.pane);
      // The dashboard is the overview, so a jump fills the window with one pane.
      if (route === 'focus' && body.zoom !== false) await herdr(['pane', 'zoom', body.pane, '--on']);
      ctx.invalidate();
      send(res, 200, { ok: true });
    } catch (e) {
      send(res, 502, { error: e.message });
    }
  }

  return { paneRoute };
};
