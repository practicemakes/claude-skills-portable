'use strict';
// /orchestrate's fleet file (its Step 4): an epic's tickets in the order they
// go, and the dependencies PR data can't show ("ACME-504 uses ACME-503's
// upload API": no shared file, no stack, yet one can't merge first). Merge
// order (mergeorder.js) works the rest out from files and branches; a fleet
// file only adds these. One JSON file per epic, rewritten by its orchestrator
// whenever the ledger's order changes:
//   { "epic": "ACME-499", "lead": "acme-be1", "tickets": [{ "key": "ACME-503" },
//     { "key": "ACME-504", "after": ["ACME-503"], "why": "uses ACME-503's upload API" }] }
// The order itself is for step 3's spawn-next; this pass reads only `after`.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const FLEETS = path.join(os.homedir(), '.local', 'state', 'walter', 'fleets');
// A file outlives its fleet; one untouched for a fortnight is an epic done.
const KEEP_MS = 14 * 24 * 3600 * 1000;
const READ_MS = 30 * 1000;
let cache = { at: 0, fleets: /** @type {any[]} */ ([]) };

function readFleets(now = Date.now(), dir = FLEETS) {
  if (dir === FLEETS && now - cache.at < READ_MS) return cache.fleets;
  const fleets = [];
  let names = [];
  try { names = fs.readdirSync(dir).filter((n) => n.endsWith('.json')); } catch { /* none yet */ }
  for (const n of names) {
    try {
      const f = path.join(dir, n);
      if (now - fs.statSync(f).mtimeMs > KEEP_MS) continue;
      const fleet = JSON.parse(fs.readFileSync(f, 'utf8'));
      if (Array.isArray(fleet?.tickets)) fleets.push(fleet);
    } catch { /* half-written or not ours: skip it */ }
  }
  if (dir === FLEETS) cache = { at: now, fleets };
  return fleets;
}

/**
 * Each repo's dependencies by PR, from the rows that hold each ticket's open PR.
 * A ticket with no open PR yet has nothing to order.
 * @param {any[]} fleets @param {{ ticket?: string | null, pr?: { repo: string, number: number, prState?: string } | null }[]} rows
 * @returns {Map<string, Map<number, { number: number, why: string }[]>>} repo -> PR -> the PRs it merges after
 */
function depsFrom(fleets, rows) {
  const prOf = new Map();
  for (const r of rows) if (r.ticket && r.pr?.prState === 'OPEN' && !prOf.has(r.ticket.toUpperCase())) prOf.set(r.ticket.toUpperCase(), r.pr);
  const out = new Map();
  for (const f of fleets) {
    for (const t of f.tickets) {
      const p = typeof t?.key === 'string' && prOf.get(t.key.toUpperCase());
      if (!p) continue;
      for (const a of Array.isArray(t.after) ? t.after : []) {
        const q = typeof a === 'string' && prOf.get(a.toUpperCase());
        if (!q || q.repo !== p.repo || q.number === p.number) continue;
        if (!out.has(p.repo)) out.set(p.repo, new Map());
        const m = out.get(p.repo);
        if (!m.has(p.number)) m.set(p.number, []);
        m.get(p.number).push({ number: q.number, why: `after ${a.toUpperCase()}${t.why ? `: ${t.why}` : ''}` });
      }
    }
  }
  return out;
}

module.exports = { readFleets, depsFrom, FLEETS };
