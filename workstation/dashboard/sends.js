#!/usr/bin/env node
'use strict';
// What became of each reply Walter sent: `npm run sends [days]` (default 7).
// The server appends one line per send to sends.jsonl — its kind (a /command,
// a ! shell line, multiline or long text, short text) and whether it got the
// typed lead-in — and this finds the message in the session's transcript to
// say how it landed. The ones flagged are the failures the lead-in and the
// command buttons exist to prevent: a paste folded into <pasted_content> with
// no lead-in, a /command Claude Code didn't run as one, a reply the session
// questioned instead of acting on, and a send that never showed up.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { redact } = require('./redact');

const SENDS_FILE = path.join(os.homedir(), '.config', 'walter', 'sends.jsonl');
const PROJECTS = path.join(os.homedir(), '.claude', 'projects');
// The server's rule for the lead-in, kept beside the kinds it decides.
const LEAD_IN = 'Typed in Walter, act on it: ';
// A /command is one word; `/Users/…/shot.png what's this` is text that leads with a path.
const isCommand = (text) => /^\/[^\s/]+(\s|$)/.test(text);
const needsLeadIn = (text) => !isCommand(text) && !text.startsWith('!') && (text.length > 200 || text.includes('\n'));

/** @param {string} text */
function kindOf(text) {
  if (isCommand(text)) return 'command';
  if (text.startsWith('!')) return 'shell';
  if (text.includes('\n')) return 'multiline';
  return text.length > 200 ? 'long' : 'short';
}

/** One line per send; never throws into the request that sent it. */
// `pasted`: the reply held a paste. Its text is never logged, only its size;
// a typed one keeps its first 80 characters, secrets blanked. The file is
// yours alone (0600).
function recordSend({ text, pane, session, leadIn, pasted }, file = SENDS_FILE) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const kind = kindOf(text);
    const entry = { at: Date.now(), pane, session: session || undefined, kind, leadIn: leadIn || undefined,
      command: kind === 'command' ? text.split(/\s/)[0] : undefined,
      chars: text.length, lines: text.split('\n').length, pasted: pasted || undefined, head: pasted ? undefined : redact(text.slice(0, 80)) };
    fs.appendFileSync(file, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
    fs.chmodSync(file, 0o600);
  } catch { /* monitoring only */ }
}

const flat = (s) => s.replace(/\s+/g, ' ').trim();
const textOf = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((x) => x.text || '').join(' ') : '');
// A session that read the reply as someone else's text says so in its next turn.
const QUESTIONED = /did you (mean|intend|want)|(was|is) (this|that) (meant|intended)|pasted (content|text|block)|should I (act|proceed) on/i;

/**
 * How a send landed, given the transcript's entries from around its time.
 * @param {{ at: number, kind: string, command?: string, leadIn?: boolean, head: string }} s
 * @param {any[]} entries parsed transcript lines
 * @returns {string} ran | plain | folded | questioned | not a command | not seen
 */
function landing(s, entries) {
  if (!s.head) return 'not logged'; // a paste: nothing kept to look for
  // A reply typed mid-turn is folded into that turn: a queued_command, no user line.
  entries = entries.map((o) => (o.type === 'attachment' && o.attachment && o.attachment.type === 'queued_command'
    ? { type: 'user', timestamp: o.timestamp, message: { content: o.attachment.prompt } } : o));
  const want = flat(s.kind === 'shell' ? s.head.slice(1) : s.head).slice(0, 40);
  const i = entries.findIndex((o) => {
    if (o.type !== 'user' || !o.timestamp || Date.parse(o.timestamp) < s.at - 5000 || Date.parse(o.timestamp) > s.at + 15 * 60000) return false;
    const c = flat(textOf(o.message && o.message.content));
    if (s.kind === 'command') return c.includes(`<command-name>${s.command}</command-name>`) || c.startsWith(want);
    return c.includes(want);
  });
  if (i < 0) return 'not seen';
  const c = textOf(entries[i].message.content);
  if (s.kind === 'command') return c.includes('<command-name>') ? 'ran' : 'not a command';
  if (s.kind === 'shell') return c.includes('<bash-input>') ? 'ran' : 'plain';
  const reply = entries.slice(i + 1).find((o) => o.type === 'assistant' && textOf(o.message && o.message.content).trim());
  if (reply && QUESTIONED.test(textOf(reply.message.content))) return 'questioned';
  return c.includes('<pasted_content') ? 'folded' : 'plain';
}

// Folded is fine behind the lead-in: the typed part makes the paste yours.
const bad = (s, how) => how === 'not seen' || how === 'questioned' || how === 'not a command' || (how === 'folded' && !s.leadIn);

function transcript(session, cache) {
  if (!session) return [];
  if (cache.has(session)) return cache.get(session);
  let entries = [];
  try {
    for (const d of fs.readdirSync(PROJECTS)) {
      const p = path.join(PROJECTS, d, `${session}.jsonl`);
      if (!fs.existsSync(p)) continue;
      entries = fs.readFileSync(p, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return {}; } });
      break;
    }
  } catch { /* no projects dir */ }
  cache.set(session, entries);
  return entries;
}

function report(days, file = SENDS_FILE) {
  const since = Date.now() - days * 86400000;
  let sends = [];
  try { sends = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((s) => s.at >= since); } catch { /* none yet */ }
  const cache = new Map();
  const counts = new Map();
  const flagged = [];
  for (const s of sends) {
    // Too recent to judge: the session may still be mid-turn.
    const how = Date.now() - s.at < 2 * 60000 ? 'pending' : landing(s, transcript(s.session, cache));
    const key = `${s.kind}${s.leadIn ? ' +lead-in' : ''}\t${how}`;
    counts.set(key, (counts.get(key) || 0) + 1);
    if (bad(s, how)) flagged.push({ s, how });
  }
  console.log(`${sends.length} sends in ${days}d, ${flagged.length} flagged — ${file}`);
  for (const [key, n] of [...counts].sort((a, b) => b[1] - a[1])) {
    const [kind, how] = key.split('\t');
    console.log(`${String(n).padStart(5)}  ${kind.padEnd(20)} ${how}`);
  }
  for (const { s, how } of flagged) {
    console.log(`  ⚠ ${new Date(s.at).toISOString().slice(0, 16)} ${how.padEnd(13)} ${s.session ? s.session.slice(0, 8) : 'no session'}  ${flat(s.head || '').slice(0, 60)}`);
  }
}

if (require.main === module) report(Number(process.argv[2]) || 7);

module.exports = { recordSend, kindOf, landing, needsLeadIn, LEAD_IN, SENDS_FILE };
