'use strict';
// /land's state files: one per repo, the queue of PRs past review that its
// lander takes to main one at a time (commands/land.md). A repo whose lander
// is live has its merges in one place: the lander's row carries the one Merge,
// and its queued PRs' rows say where they stand instead of offering their own.
//   { "repo": "o/fe", "name": "<lander peer name>", "queue": [{ "pr": 533,
//     "ticket": "ACME-638", "peer": "...", "state": "queued" }], "merged": [...] }
// `queue` is in landing order; `state` is queued | catching-up | ci | asking | returned.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const LANDERS = path.join(os.homedir(), '.local', 'state', 'walter', 'landers');
// The lander rewrites its file at every step, so a short cache.
const READ_MS = 5 * 1000;
let cache = { at: 0, landers: /** @type {any[]} */ ([]) };

function readLanders(now = Date.now(), dir = LANDERS) {
  if (dir === LANDERS && now - cache.at < READ_MS) return cache.landers;
  const landers = [];
  let names = [];
  try { names = fs.readdirSync(dir).filter((n) => n.endsWith('.json')); } catch { /* none yet */ }
  for (const n of names) {
    try {
      const l = JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8'));
      if (typeof l?.repo === 'string' && typeof l?.name === 'string' && Array.isArray(l.queue)) landers.push(l);
    } catch { /* half-written: the next read has it */ }
  }
  if (dir === LANDERS) cache = { at: now, landers };
  return landers;
}

// A session started as one (`/land <repo>`), whether or not its file names it yet.
const STARTS_LANDING = /^\s*\/land\b/i;

/**
 * The live landers by repo: a file whose `name` is a live row's peer tag or
 * pane name. A file naming a session that's gone lands nothing: its PRs go
 * back to their own rows' Merge until a successor takes the file.
 * @param {any[]} landers @param {any[]} rows @param {(r: any) => string[]} tagsOf
 * @returns {Map<string, { row: any, queue: any[] }>}
 */
function liveLanders(landers, rows, tagsOf) {
  const out = new Map();
  for (const l of landers) {
    const name = l.name.toLowerCase();
    // Mid-succession the file already names the successor (-f10) while the
    // live lander is still its predecessor (-f9): fall back to a live row of
    // the same lander line, so its PRs stay with it rather than scattering to
    // their own rows' Merge for the window (11-19).
    const line = name.replace(/-f?\d+$/, '');
    const row = rows.find((r) => tagsOf(r).some((t) => t.toLowerCase() === name))
      || (line !== name && rows.find((r) => tagsOf(r).some((t) => t.toLowerCase().startsWith(`${line}-`))));
    if (row && !out.has(l.repo)) out.set(l.repo, { row, queue: l.queue.filter((e) => Number.isInteger(e?.pr)) });
  }
  return out;
}

/**
 * Where an open PR stands in its repo's live lander's queue, if it's in one.
 * @param {Map<string, { row: any, queue: any[] }>} live @param {{ repo: string, number: number } | null | undefined} pr
 * @returns {{ pos: number, of: number, state: string, lander: string, pane: string } | null}
 */
function landingOf(live, pr) {
  const l = pr && live.get(pr.repo);
  const i = l ? l.queue.findIndex((e) => e.pr === pr.number) : -1;
  if (i < 0) return null;
  return { pos: i + 1, of: l.queue.length, state: String(l.queue[i].state || 'queued'), lander: l.row.assignment || l.row.name, pane: l.row.pane };
}

module.exports = { readLanders, liveLanders, landingOf, STARTS_LANDING, LANDERS };
