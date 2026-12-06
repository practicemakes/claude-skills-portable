'use strict';
// One line per dashboard click: what, where, and the session's status. The
// browser's tracker (web/src/track.js) sends them; clicks.js counts them.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { redact } = require('./redact');

const CLICKS_FILE = path.join(os.homedir(), '.config', 'walter', 'clicks.jsonl');
const field = (v) => (typeof v === 'string' && v.length <= 80 ? v : undefined);

/** @returns {boolean} whether the click was well-formed and kept */
function record(body, file = CLICKS_FILE) {
  // A label can be a link's text; blanked like a send's head (redact.js).
  const label = redact(field(body && body.label));
  const area = field(body && body.area);
  if (!label || !area) return false;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const phone = body.phone === true || undefined;
  fs.appendFileSync(file, `${JSON.stringify({ at: Date.now(), label, area, status: field(body.status), kind: field(body.kind), phone, row: rowOf(body.row) })}\n`, { mode: 0o600 });
  fs.chmodSync(file, 0o600);
  return true;
}

// A picked row's place and state (web/src/track.js), kept only as the plain
// fields it sends: short strings, finite numbers, true, and the per-section counts.
const ROW_STR = ['session', 'space', 'section', 'lead'];
const ROW_NUM = ['at', 'of', 'index', 'rows', 'idleMs', 'agents', 'bg', 'ctx', 'scrollY'];
const ROW_FLAG = ['cold', 'unseen', 'open', 'orchestrator'];
function rowOf(r) {
  if (!r || typeof r !== 'object') return undefined;
  const out = {};
  for (const k of ROW_STR) if (field(r[k])) out[k] = r[k];
  for (const k of ROW_NUM) if (Number.isFinite(r[k])) out[k] = r[k];
  for (const k of ROW_FLAG) if (r[k] === true) out[k] = true;
  if (r.head && typeof r.head === 'object' && field(r.head.session)) out.head = { session: r.head.session, unseen: r.head.unseen === true || undefined };
  if (r.seen && typeof r.seen === 'object') {
    const seen = Object.entries(r.seen).filter(([s, n]) => field(s) && Number.isFinite(n)).slice(0, 12);
    if (seen.length) out.seen = Object.fromEntries(seen);
  }
  return Object.keys(out).length ? out : undefined;
}

module.exports = { record, CLICKS_FILE };
