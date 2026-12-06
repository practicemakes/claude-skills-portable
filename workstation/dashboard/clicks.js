#!/usr/bin/env node
'use strict';
// The dashboard's controls by use: `npm run clicks [days]` (default 14).
// Read off clicks.jsonl, which the server appends one line per click to. Phone
// clicks are flagged from 2026-10-11 on; before that the icon labels (…✓, send) tell.
const fs = require('node:fs');
const { CLICKS_FILE } = require('./track');

const days = Number(process.argv[2]) || 14;
const since = Date.now() - days * 86400000;
let lines = [];
try { lines = fs.readFileSync(CLICKS_FILE, 'utf8').split('\n').filter(Boolean); } catch { /* none yet */ }
// One name per control, so a renamed button's history counts with it. Labels
// came off the text on screen until data-track pinned them: "Clear" on a desk,
// "clear" from an icon's title, "Shell ●" while one ran. Before 10-11 a <Labels>
// button logged every state at once ("ClearClearing…Confirm"), so which of
// its two clicks it was is lost: it counts as "<name>, either click".
// "…✓" is a phone's icon end button logging the same way, its ending unknown.
const ALIASES = { image: 'attach an image', 'shell ●': 'shell', 'clear n named here': 'clear named', '…✓': 'an ending (phone icon), either click' };
function canon(label) {
  const both = label.match(/^(.+?)[A-Z]\w*ing…(?:Confirm.*)$/);
  const l = (both ? both[1] : label).toLowerCase();
  const name = ALIASES[l] || l;
  return both ? `${name}, either click` : name;
}

const counts = new Map();
let total = 0;
for (const line of lines) {
  let c;
  try { c = JSON.parse(line); } catch { continue; }
  if (c.at < since) continue;
  total++;
  const key = `${c.area}\t${canon(c.label)}`;
  const k = counts.get(key) || { n: 0, phone: 0, status: new Map() };
  k.n++;
  if (c.phone) k.phone++;
  if (c.status) k.status.set(c.status, (k.status.get(c.status) || 0) + 1);
  counts.set(key, k);
}
// Session picks, from 2026-10-17 on: where in the list each opened row sat, and
// how long it had waited — the list's order judged by what gets picked from it.
// An act between two picks (a send, an answer, a Stop or Merge) means the first
// was worked, not passed over looking for the second.
const ACTS = new Set(['send', 'stop', 'merge', 'merge peers', 'park', 'park head', 'use suggestion']);
const isAct = (c) => !/newline/.test(c.label) && (c.area === 'menu' || ACTS.has(c.label) || /enter$|send$|^quick option/.test(c.label));
const picks = [];
const acts = [];
for (const line of lines) {
  let c;
  try { c = JSON.parse(line); } catch { continue; }
  if (c.at >= since && c.label === 'open session' && c.row) picks.push(c);
  else if (c.at >= since && isAct(c)) acts.push(c.at);
}
if (picks.length) {
  const tally = (f) => { const m = new Map(); for (const p of picks) { const k = f(p); m.set(k, (m.get(k) || 0) + 1); } return [...m].sort((a, b) => b[1] - a[1]); };
  /** @type {[number, string][]} */
  const AGE = [[5, '<5m'], [30, '5–30m'], [120, '30m–2h'], [480, '2–8h'], [1440, '8–24h'], [Infinity, '>1d']];
  const age = (ms) => (ms == null ? '?' : AGE.find(([m]) => ms / 60000 < m)[1]);
  const show = (title, rows) => console.log(`  ${title}: ${rows.map(([k, n]) => `${k} ${n}`).join(', ')}`);
  console.log(`${picks.length} session picks with their place in the list`);
  show('by section', tally((p) => p.row.section || '?'));
  show('place in section', tally((p) => (p.row.at == null ? '?' : p.row.at >= 5 ? '6th+' : `#${p.row.at + 1}`)));
  show('place in list', tally((p) => (p.row.index == null ? '?' : p.row.index >= 10 ? '11th+' : `#${p.row.index + 1}`)));
  show('waiting', tally((p) => age(p.row.idleMs)));
  show('flags', tally((p) => ['cold', 'unseen', 'agents', 'bg'].filter((f) => p.row[f]).join('+') || 'none'));
  // Picks under 60s apart are one hunt; a long hunt is a list that didn't put the next item where it was looked for.
  const bursts = new Map();
  let run = 0;
  picks.forEach((p, i) => {
    run = i && p.at - picks[i - 1].at < 60000 ? run + 1 : 1;
    if (i === picks.length - 1 || picks[i + 1].at - p.at >= 60000) { const k = run >= 4 ? '4+' : String(run); bursts.set(k, (bursts.get(k) || 0) + 1); }
  });
  show('picks per hunt (<60s apart)', [...bursts].sort());
  // The same, but an act between two picks ends the hunt.
  const acted = (a, b) => acts.some((t) => t > a && t < b);
  const hunts = new Map();
  run = 0;
  picks.forEach((p, i) => {
    const joins = (q, r) => r.at - q.at < 60000 && !acted(q.at, r.at);
    run = i && joins(picks[i - 1], p) ? run + 1 : 1;
    if (i === picks.length - 1 || !joins(p, picks[i + 1])) { const k = run >= 4 ? '4+' : String(run); hunts.set(k, (hunts.get(k) || 0) + 1); }
  });
  show('picks per hunt, an act between ending it', [...hunts].sort());
}
console.log(`${total} clicks in ${days}d, ${counts.size} controls — ${CLICKS_FILE}`);
for (const [key, k] of [...counts].sort((a, b) => b[1].n - a[1].n)) {
  const [ar, label] = key.split('\t');
  const st = [...k.status].map(([s, n]) => `${s} ${n}`).concat(k.phone ? [`phone ${k.phone}`] : []).join(', ');
  console.log(`${String(k.n).padStart(5)}  ${ar.padEnd(13)} ${label}${st ? `  (${st})` : ''}`);
}
