#!/usr/bin/env node
'use strict';
// Walter: ranks the Claude Code sessions in Herdr by what they need
// from you, and focuses or answers them. Plan: docs/plans/2026-09-29-triage-dashboard.md

const http = require('node:http');
const { createRoutes } = require('./routes');
const { send } = require('./respond');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile, spawn } = require('node:child_process');
const { PR_REF, predecessor, subagentPrs, withSubagentPrs, redetected, modelLabel, namedPeers, history, subagents, mcpServers, mcpSources, withSources, readTail, parseTranscript, countTurns, menuFromScreen, trustFromScreen, tailFromScreen, plainScreen, suggestionFromScreen, boxFromScreen, summarize, firstPromptIn, assignment, slug, promptArg, nameFromPrompt, cacheInfo, rank, matchSession, ciState, resumable, jiraMoves } = require('./triage');
const jira = require('./jira');
const docs = require('./docs');
const { PR_URL } = require('./diff');
const shell = require('./shell');
const { leadOf, tagsOf, succeedsOf, predecessors, statusNames, askOf, gateOf, laterOf, waitsOnLead, fleetOf, orchestrators, busyOf } = require('./fleet');
const { mergeOrder, placeLabel } = require('./mergeorder');
const { readFleets, depsFrom } = require('./fleetfile');
const { readLanders, liveLanders, landingOf, STARTS_LANDING } = require('./landers');
const { limiter, singleFlight } = require('./limit');
const { heavyState, heavyOf } = require('./heavy');

const HOST = '127.0.0.1';
const PORT = Number(process.env.DASHBOARD_PORT) || 7420;
const PROJECTS = path.join(os.homedir(), '.claude', 'projects');
const SESSIONS = path.join(os.homedir(), '.claude', 'sessions');
// The React page, built by `yarn dashboard:build` (Vite, from web/).
const DIST = path.join(__dirname, 'web', 'dist');
// A reply is pasted whole, as one argument to herdr, and macOS caps a command's
// arguments at 1MB (ARG_MAX), environment included. 900KB went through herdr
// in 0.6s; the old 100,000-character cap refused a long paste outright.
const MAX_PROMPT_BYTES = 900 * 1024;
const tooLong = (text) => {
  const n = Buffer.byteLength(text);
  return n > MAX_PROMPT_BYTES ? `${Math.ceil(n / 1024)}KB, over the ${MAX_PROMPT_BYTES / 1024}KB a reply can carry` : null;
};
const SPACES_SCRIPT = path.join(__dirname, '..', 'scripts', 'herdr-spaces.py');
// This machine's board if it has one, else the shipped example — the same
// fallback herdr-spaces.py applies. Checked per read so a config written by
// /gear is picked up without a restart.
const USER_TEMPLATE = path.join(os.homedir(), '.config', 'walter', 'spaces.toml');
const EXAMPLE_TEMPLATE = path.join(__dirname, '..', 'templates', 'spaces.example.toml');
const templatePath = () => (fs.existsSync(USER_TEMPLATE) ? USER_TEMPLATE : EXAMPLE_TEMPLATE);
// Mirrors SCALE_PANES_PER_SPACE in herdr-spaces.py, which is what enforces it.
const SPACE_CAP = 16;

// At most four herdr calls at once: a build reads one screen per quiet or
// blocked pane, and a loaded machine slows each, so uncapped they pile up.
const herdrSlot = limiter(4);
function herdr(args) {
  return herdrSlot(() => new Promise((resolve, reject) => {
    execFile('herdr', args, { timeout: 5000, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error((stderr || err.message).trim()));
      else resolve(stdout);
    });
  }));
}

// gh shares one queue, three at a time: a cold start (a restart, a new fleet)
// otherwise fires a lookup per PR, branch and repo at once. A rate-limit answer
// pauses every lookup for five minutes, each keeping its last answer. The
// callback always runs on a later tick, as execFile's does, so a cache entry
// marked busy is written before the answer that clears it.
const ghSlot = limiter(3);
const GH_PAUSE_MS = 5 * 60 * 1000;
let ghPausedUntil = 0;
function gh(args, opts, cb) {
  if (Date.now() < ghPausedUntil) return void setImmediate(cb, new Error('gh paused: rate limited'), '', '');
  ghSlot(() => new Promise((done) => {
    execFile('gh', args, opts, (err, stdout, stderr) => {
      if (err && /rate limit|HTTP 429|abuse detection/i.test(`${stderr} ${err.message}`)) ghPausedUntil = Date.now() + GH_PAUSE_MS;
      done(undefined);
      cb(err, stdout, stderr);
    });
  }));
}

// --spawn / --retire live in the builder so every caller hits the same caps.
// `--flag=value` keeps a value that starts with a dash from reading as a flag.
let scaleQueue = Promise.resolve();
function scale(args) {
  const run = () => new Promise((resolve) => {
    // A scale-up of several sessions boots them one after another, ~5s each.
    execFile('python3', [SPACES_SCRIPT, ...args, '--json'], { timeout: 300000 }, (err, stdout) => {
      try { resolve(JSON.parse(stdout.trim().split('\n').pop())); } catch { resolve({ error: (err && err.message) || 'no output' }); }
    });
  });
  // Serialised: two spawns into one space would race for the same slot and name.
  const p = scaleQueue.then(run);
  scaleQueue = p.catch(() => {});
  return p;
}

// Reboot insurance: the builder records the board's resumable sessions once a
// minute, one file per boot, and reports whether an earlier boot left any to
// restore. Read-only, so it skips the scale queue.
const SNAPSHOT_MS = 60 * 1000;
let reboot = null;
function snapshotNow() {
  return new Promise((resolve) => {
    execFile('python3', [SPACES_SCRIPT, '--snapshot'], { timeout: 30000 }, (err, stdout) => {
      try { reboot = { ...JSON.parse(stdout), checkedAt: Date.now() }; } catch { /* keep the last good one */ }
      resolve(reboot);
    });
  });
}

// The project list is the template, read through the builder so TOML parsing
// and {root} expansion live in one place. Re-read when the file changes.
let projectCache = { mtimeMs: -1, list: [] };
function projects() {
  let mtimeMs = 0;
  try { mtimeMs = fs.statSync(templatePath()).mtimeMs; } catch { return projectCache.list; }
  if (mtimeMs === projectCache.mtimeMs) return projectCache.list;
  return new Promise((resolve) => {
    execFile('python3', [SPACES_SCRIPT, '--projects'], { timeout: 10000 }, (err, stdout) => {
      try { projectCache = { mtimeMs, list: JSON.parse(stdout) }; } catch { /* keep the last good list */ }
      resolve(projectCache.list);
    });
  });
}

// session id -> transcript path. Misses re-scan: a new session's file appears
// after its first turn.
const transcriptPaths = new Map();
// The last state's rows, which outlive `cached` being dropped after an action.
let lastRows = [];
function transcriptFor(sessionId) {
  if (!sessionId) return null;
  const hit = transcriptPaths.get(sessionId);
  if (hit && fs.existsSync(hit)) return hit;
  let dirs = [];
  try { dirs = fs.readdirSync(PROJECTS); } catch { return null; }
  for (const d of dirs) {
    const p = path.join(PROJECTS, d, `${sessionId}.jsonl`);
    if (fs.existsSync(p)) { transcriptPaths.set(sessionId, p); return p; }
  }
  return null;
}

// Re-parse only when the file changed.
const parsed = new Map(); // path -> { mtimeMs, size, data }
function transcriptData(file) {
  if (!file) return null;
  let st;
  try { st = fs.statSync(file); } catch { return null; }
  const c = parsed.get(file);
  if (c && c.mtimeMs === st.mtimeMs && c.size === st.size) return c.data;
  const data = parseTranscript(readTail(file));
  // The tail can start after the prompt that pointed it at a PR ("iterate
  // .../pull/387"): a long session then lost its PR, CI and Merge button.
  if (data && !data.prRef) { const ref = [...(firstPrompt(file) || '').matchAll(PR_REF)].pop(); if (ref) data.prRef = Number(ref[1]); }
  parsed.set(file, { mtimeMs: st.mtimeMs, size: st.size, data });
  return data;
}

// A transcript's data with the PRs its subagents opened and, when it has no
// PR of its own, the one the transcript it replaced (a /clear or Restart in
// the same pane) had, up to three clears back. Not one it has since handed off,
// and not across a new ticket: a peer cleared and briefed onto ACME-121 kept
// its spawn name acme-120 through the clear, and took acme-120's merged PR
// into the Merged list with it (2026-10-19).
function prsOf(file, depth = 3) {
  const t = withSubagentPrs(transcriptData(file) || {}, subagentPrs(file));
  if (t.pr || !depth) return t;
  let prev = file && predecessor(file);
  const key = prev && keyIn(firstPrompt(file));
  const was = key && keyIn(firstPrompt(prev));
  if (was && was !== key) prev = null;
  const before = prev ? prsOf(prev, depth - 1) : null;
  if (!before || !before.pr || (t.handed || []).includes(before.pr.number)) return t;
  const prs = [...(t.prs || [])];
  for (const p of before.prs || []) if (!prs.some((x) => x.url === p.url) && !(t.handed || []).includes(p.number)) prs.push(p);
  return { ...t, pr: before.pr, prs };
}

// The first prompt never changes once written, so a hit is kept for good; a
// miss is retried only when the file has grown.
const HEAD_BYTES = 2 * 1024 * 1024;
// The brief file a first prompt points at ("Read ~/.claude/plans/x.md and
// follow it"), for leadOf: only under ~/.claude/plans, its head only.
const PLANS = path.join(os.homedir(), '.claude', 'plans');
const briefs = new Map(); // path -> { mtimeMs, text }
function briefOf(prompt) {
  const m = (prompt || '').match(/^\s*Read (\S+\.md)\b/i);
  if (!m) return null;
  const f = path.resolve(m[1].replace(/^~(?=\/)/, os.homedir()));
  if (!f.startsWith(PLANS + path.sep)) return null;
  try {
    const st = fs.statSync(f);
    const c = briefs.get(f);
    if (c && c.mtimeMs === st.mtimeMs) return c.text;
    const fd = fs.openSync(f, 'r');
    const buf = Buffer.alloc(Math.min(st.size, 8192));
    try { fs.readSync(fd, buf, 0, buf.length, 0); } finally { fs.closeSync(fd); }
    const text = buf.toString('utf8');
    briefs.set(f, { mtimeMs: st.mtimeMs, text });
    return text;
  } catch { return null; }
}

const firstPrompts = new Map(); // path -> { size, prompt }
function firstPrompt(file) {
  if (!file) return null;
  const c = firstPrompts.get(file);
  if (c && c.prompt) return c.prompt;
  let st;
  try { st = fs.statSync(file); } catch { return null; }
  if (c && c.size === st.size) return null;
  const fd = fs.openSync(file, 'r');
  let prompt = null;
  try {
    const buf = Buffer.alloc(Math.min(st.size, HEAD_BYTES));
    fs.readSync(fd, buf, 0, buf.length, 0);
    prompt = firstPromptIn(buf.toString('utf8'));
  } finally {
    fs.closeSync(fd);
  }
  firstPrompts.set(file, { size: st.size, prompt });
  return prompt;
}

// The turn count needs the whole transcript, which runs to tens of MB, so each
// file is counted once and then only what was appended since.
const turnCounts = new Map(); // path -> { offset, turns }
function turnsIn(file) {
  if (!file) return null;
  let st;
  try { st = fs.statSync(file); } catch { return null; }
  let c = turnCounts.get(file);
  if (!c || st.size < c.offset) c = { offset: 0, turns: 0 };
  if (st.size > c.offset) {
    const fd = fs.openSync(file, 'r');
    try {
      const buf = Buffer.alloc(st.size - c.offset);
      fs.readSync(fd, buf, 0, buf.length, c.offset);
      // A line still being written is counted on the next read, whole.
      const end = buf.lastIndexOf(0x0a) + 1;
      c = { offset: c.offset + end, turns: c.turns + countTurns(buf.subarray(0, end).toString('utf8')) };
    } finally {
      fs.closeSync(fd);
    }
  }
  turnCounts.set(file, c);
  return c.turns;
}

// Running Claude Code processes, from the record each keeps by pid. A file can
// outlive its process, so only pids that still exist count.
function liveSessions() {
  let files = [];
  try { files = fs.readdirSync(SESSIONS).filter((f) => /^\d+\.json$/.test(f)); } catch { return []; }
  const out = [];
  for (const f of files) {
    try {
      const s = JSON.parse(fs.readFileSync(path.join(SESSIONS, f), 'utf8'));
      process.kill(s.pid, 0);
      if (s.sessionId && s.cwd) out.push(s);
    } catch { /* gone, or unreadable */ }
  }
  return out;
}

// Status changes Herdr doesn't timestamp; for `working` we time from when we saw it.
const seen = new Map(); // pane -> { status, since }
const redetecting = new Map(); // pane -> triage.redetected's hold

// A done or idle pane's screen, read at most every SCREEN_TTL_MS: enough to
// catch a question Herdr missed without a read per pane every poll.
const SCREEN_TTL_MS = 10 * 1000;
// Read with its styles, which is how a suggestion shows: dim in the prompt box.
const screens = new Map(); // pane -> { at, screen, suggestion }
async function quietScreen(pane, now) {
  const hit = screens.get(pane);
  if (hit && now - hit.at < SCREEN_TTL_MS) return hit;
  const ansi = await herdr(['agent', 'read', pane, '--source', 'visible', '--lines', '60', '--format', 'ansi']).catch(() => null);
  const read = { at: now, screen: plainScreen(ansi), suggestion: suggestionFromScreen(ansi) };
  screens.set(pane, read);
  return read;
}
const firstSeen = new Map(); // pane -> ms, for sessions with no transcript yet

// When the session began, for a stable order: its transcript's birth (so a
// /clear starts over), else when this server first saw the pane.
function startedAt(file, pane, now) {
  if (!firstSeen.has(pane)) firstSeen.set(pane, now);
  if (file) try { return fs.statSync(file).birthtimeMs; } catch { /* moved or deleted */ }
  return firstSeen.get(pane);
}

// Every status change, so the dashboard's groups can be judged against how
// sessions actually move rather than guessed at.
// The reply above an open question, as hooks/question-tail.py saved it before
// the dialog opened. The transcript can hold that reply back until the answer
// and the screen keeps only its last 60 lines (11-18: a 2-page /refine reply
// showed as "…tickets"). Used only while the menu on screen is that question:
// every saved option label is among the menu's.
const QUESTIONS = path.join(os.homedir(), '.local', 'state', 'walter', 'questions');
function savedTail(sessionId, menu) {
  if (!sessionId) return null;
  try {
    const s = JSON.parse(fs.readFileSync(path.join(QUESTIONS, `${sessionId}.json`), 'utf8'));
    const labels = new Set(menu.options.map((o) => o.label.trim()));
    return s.text && s.options?.length && s.options.every((l) => labels.has(String(l).trim())) ? s.text : null;
  } catch { return null; }
}

const TRANSITIONS = path.join(os.homedir(), '.local', 'state', 'walter', 'transitions.jsonl');
function logTransition(entry) {
  fs.appendFile(TRANSITIONS, `${JSON.stringify(entry)}\n`, () => {});
}

// When each session was last looked at — opened in Walter, or its Herdr pane
// focused — so a finished one you haven't read can say so. On disk, so a
// phone and the desk agree. With no file yet, everything counts as seen.
const LOOKED = path.join(os.homedir(), '.local', 'state', 'walter', 'looked.json');
const LOOKED_KEEP_MS = 30 * 24 * 60 * 60 * 1000;
let looked = null; // session key -> ms
let lookedSeeded = true;
try { looked = JSON.parse(fs.readFileSync(LOOKED, 'utf8')); } catch { looked = {}; lookedSeeded = false; }
let lastFocusedPane = null;
function markLooked(keys, at) {
  for (const k of keys) looked[k] = at;
  for (const [k, t] of Object.entries(looked)) if (at - t > LOOKED_KEEP_MS) delete looked[k];
  fs.mkdirSync(path.dirname(LOOKED), { recursive: true });
  fs.writeFile(LOOKED, JSON.stringify(looked), () => {});
}

// Pinned sessions sit above the groups. An orchestrator pins itself; a pin or
// unpin set here wins over that, and is kept per session, so it holds through
// a Restart (same session) but not a Clear (a new one). On disk, like looked.
const PINS = path.join(os.homedir(), '.local', 'state', 'walter', 'pins.json');
let pins = {}; // session key -> true (pinned) | false (unpinned)
try { pins = JSON.parse(fs.readFileSync(PINS, 'utf8')); } catch { pins = {}; }
function setPin(key, on) {
  pins[key] = on;
  fs.mkdirSync(path.dirname(PINS), { recursive: true });
  fs.writeFile(PINS, JSON.stringify(pins), () => {});
}
// Parked sessions: ones you mean to get to, but not next. They leave the groups
// (and the tab's counts) for a Parked section under them, until you unpark
// them. Kept per session like pins; a park unpins, and an orchestrator parked
// stays parked. Value: when it was parked.
const PARKS = path.join(os.homedir(), '.local', 'state', 'walter', 'parks.json');
let parks = {}; // session key -> ms parked
try { parks = JSON.parse(fs.readFileSync(PARKS, 'utf8')); } catch { parks = {}; }
function setPark(key, on) {
  if (on) parks[key] = Date.now(); else delete parks[key];
  fs.mkdirSync(path.dirname(PARKS), { recursive: true });
  fs.writeFile(PARKS, JSON.stringify(parks), () => {});
}
// Sessions Hand off is landing (handOffRoute, below).
const handingOff = new Map(); // pane -> { at, name }
let handOffNews = []; // { at, name, ok, note }, the last half hour's, for the page to say; auto-unparks too
// Parked sessions handed off: once a parked session's handoff lands and it is
// stopped, it stays in Parked as one of these until you Continue it (a fresh
// session reading the handoff), Resume it (its whole transcript), or drop it.
// Apart from the Stopped list, which forgets after 3 days and 8 sessions.
const PARKED_OFF = path.join(os.homedir(), '.local', 'state', 'walter', 'parked-off.json');
let parkedOff = []; // { session, name, title, space, cwd, handoff (doc id), at }
try { parkedOff = JSON.parse(fs.readFileSync(PARKED_OFF, 'utf8')); } catch { parkedOff = []; }
function saveParkedOff() {
  fs.mkdirSync(path.dirname(PARKED_OFF), { recursive: true });
  fs.writeFile(PARKED_OFF, JSON.stringify(parkedOff), () => {});
}
// Pinned plans, handoffs and repo docs, by id, in the order pinned. They lead
// the Pinned section with the sessions, so a doc you keep going back to is
// one click away without opening the Plans & handoffs list.
const DOC_PINS = path.join(os.homedir(), '.local', 'state', 'walter', 'doc-pins.json');
let docPins = [];
try { docPins = JSON.parse(fs.readFileSync(DOC_PINS, 'utf8')); } catch { docPins = []; }
function setDocPin(id, on) {
  docPins = docPins.filter((x) => x !== id);
  if (on) docPins.push(id);
  fs.mkdirSync(path.dirname(DOC_PINS), { recursive: true });
  fs.writeFile(DOC_PINS, JSON.stringify(docPins), () => {});
}

let knownPanes = new Set();
let slotPanes = new Set();
let cached = null;

// Plan usage as /usage shows it, saved by hooks/statusline-tap.sh from the
// statusline input of whichever session rendered last.
// The model a new session starts on, as settings.json names it: an alias
// (opus[1m]) or an id. A row is off it when its family's initial differs.
const SETTINGS = path.join(os.homedir(), '.claude', 'settings.json');
function defaultModel() {
  try {
    const name = JSON.parse(fs.readFileSync(SETTINGS, 'utf8')).model;
    if (typeof name !== 'string' || !name) return null;
    const initial = (name.startsWith('claude-') ? modelLabel(name) : name)[0].toUpperCase();
    return { name, initial };
  } catch { return null; }
}

const USAGE_FILE = path.join(os.homedir(), '.local', 'state', 'walter', 'usage.json');
function readUsage() {
  try { return JSON.parse(fs.readFileSync(USAGE_FILE, 'utf8')); } catch { return null; }
}

// Whether this claude-skills clone is behind the repo it came from, as
// bin/claude-skills-update reports it. `--status` is local git only, so it runs
// every minute; `--check` fetches, and the script throttles that to hourly.
const UPDATE_BIN = path.join(__dirname, '..', '..', 'bin', 'claude-skills-update');
const RETIRED_LOG = path.join(os.homedir(), '.local', 'state', 'walter', 'retired.jsonl');
function retiredLog() {
  try {
    return readTail(RETIRED_LOG, 64 * 1024).split('\n').flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
  } catch { return []; }
}
const UPDATE_LOG = path.join(os.homedir(), '.local', 'state', 'walter', 'update.log');
let skills = null;
let updating = 0;
function skillsStatus(flag) {
  if (!fs.existsSync(UPDATE_BIN)) return;
  execFile(UPDATE_BIN, [flag], { timeout: 30000 }, (err, stdout) => {
    if (!err) try { skills = JSON.parse(stdout); } catch { /* keep the last one */ }
  });
}
skillsStatus('--check');
setInterval(() => skillsStatus('--status'), 60 * 1000);
setInterval(() => skillsStatus('--check'), 60 * 60 * 1000);

// The custom slash commands installed in ~/.claude/commands, for the + session
// and More menus: Walter's reply box has no / completion of its own. Each one's
// note is its first prose line after the heading; re-read when the dir changes.
const COMMANDS_DIR = path.join(os.homedir(), '.claude', 'commands');
let commandsCache = { mtimeMs: -1, list: [] };
const PINNED = ['/iterate', '/nw-iterate', '/acme-iterate', '/handoffs'];
function installedCommands() {
  let st;
  try { st = fs.statSync(COMMANDS_DIR); } catch { return []; }
  if (st.mtimeMs === commandsCache.mtimeMs) return commandsCache.list;
  const list = [];
  for (const f of fs.readdirSync(COMMANDS_DIR).filter((f) => f.endsWith('.md')).sort()) {
    let note = '';
    try {
      const lines = fs.readFileSync(path.join(COMMANDS_DIR, f), 'utf8').split('\n', 40);
      note = (lines.find((l) => l.trim() && !/^(#|---|>|\w+:\s)/.test(l.trim())) || '').replace(/[*`]/g, '').trim();
    } catch { /* a broken link: list it without a note */ }
    list.push({ name: `/${f.slice(0, -3)}`, note: note.length > 120 ? `${note.slice(0, 117)}…` : note });
  }
  // The ones typed most (a strict 30-day count, 2026-10-11: the iterates and
  // /handoffs, nothing else past /clear) lead; the rest stay alphabetical.
  const rank = (c) => { const i = PINNED.indexOf(c.name); return i < 0 ? PINNED.length : i; };
  list.sort((a, b) => rank(a) - rank(b));
  commandsCache = { mtimeMs: st.mtimeMs, list };
  return list;
}

// Detached, because an update that touches Walter re-runs its installer, which
// restarts this server; the update has to outlive the process that started it.
function updateRoute(res) {
  if (!fs.existsSync(UPDATE_BIN)) return send(res, 404, { error: 'no claude-skills-update in this clone' });
  if (Date.now() - updating < 5 * 60 * 1000) return send(res, 409, { error: 'an update is already running' });
  updating = Date.now();
  fs.mkdirSync(path.dirname(UPDATE_LOG), { recursive: true });
  const log = fs.openSync(UPDATE_LOG, 'w');
  const child = spawn(UPDATE_BIN, [], { detached: true, stdio: ['ignore', log, log] });
  child.on('exit', () => { updating = 0; skillsStatus('--status'); });
  child.unref();
  fs.closeSync(log);
  return send(res, 202, { ok: true, log: UPDATE_LOG });
}

// CI per PR, refreshed in the background so a slow `gh` never holds up the
// board: a row shows the last verdict, at most a minute old once fetched.
const CI_MS = 60 * 1000;
const ciCache = new Map(); // url -> { at, state, busy }
function ciFor(pr) {
  if (!pr || !PR_URL.test(pr.url)) return null;
  const c = ciCache.get(pr.url) || { at: 0, state: null, busy: false };
  if (!c.busy && Date.now() - c.at > CI_MS) {
    c.busy = true;
    // gh exits non-zero while checks fail or run, with the JSON still on stdout.
    gh(['pr', 'checks', pr.url, '--json', 'bucket'], { timeout: 20000 }, (err, stdout) => {
      let state = c.state;
      try { state = ciState(JSON.parse(stdout)); } catch { if (/no checks/i.test(String(err && err.message))) state = null; }
      ciCache.set(pr.url, { at: Date.now(), state, busy: false });
    });
  }
  ciCache.set(pr.url, c);
  return c.state;
}

// A repo's open PRs and their bases, for the order they merge in
// (mergeorder.js): every open PR, not only Walter's, since another
// developer's PR can be the one a stack sits on. One gh call
// per repo, in the background like CI.
const OPEN_MS = 2 * 60 * 1000;
const openCache = new Map(); // repo -> { at, prs, busy }
function openPrs(repo) {
  const c = openCache.get(repo) || { at: 0, prs: [], busy: false };
  if (!c.busy && Date.now() - c.at > OPEN_MS) {
    c.busy = true;
    gh(['pr', 'list', '--repo', repo, '--state', 'open', '--limit', '100', '--json', 'number,headRefName,baseRefName,isDraft'],
      { timeout: 30000, maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => {
        let prs = c.prs;
        try { prs = JSON.parse(stdout); } catch { /* keep the last answer */ }
        openCache.set(repo, { at: Date.now(), prs, busy: false });
      });
  }
  openCache.set(repo, c);
  return c.prs;
}
// Each row's PR's place in its repo's merge order. A PR a row has seen merge
// leaves the order at once, not on the next list a minute on. A fleet file's
// dependencies between tickets are hard edges in it (fleetfile.js). A repo
// with a live lander has its order in the lander's queue instead (landers.js):
// a PR there reads its place in it, and nothing is guessed from files.
function withMergeOrder(rows, live) {
  const done = new Set(rows.filter((r) => r.pr && r.pr.prState !== 'OPEN' && r.pr.prState).map((r) => `${r.pr.repo}#${r.pr.number}`));
  const deps = depsFrom(readFleets(), rows);
  const orders = new Map();
  for (const r of rows) {
    const repo = r.pr && r.pr.prState === 'OPEN' && r.pr.repo;
    r.landing = repo ? landingOf(live, r.pr) : null;
    if (repo && live.has(repo)) { r.mergeOrder = null; continue; }
    if (repo && !orders.has(repo)) orders.set(repo, mergeOrder(openPrs(repo).filter((p) => !done.has(`${repo}#${p.number}`)), deps.get(repo)));
    const place = repo && orders.get(repo).get(r.pr.number);
    r.mergeOrder = place ? { ...place, label: placeLabel(place) } : null;
  }
}

// The PR a session works: the one it opened (its pr-link), else one a prompt
// pointed it at, looked up with gh in its directory. The PR's branch or title
// names the ticket when the statusline doesn't. Cached like CI: a lookup runs
// in the background, and the row fills in on a later poll.
const PR_MS = 10 * 60 * 1000;
const PR_FIELDS = 'number,url,headRefName,title,state,mergeStateStatus,isDraft';
const prCache = new Map(); // `${cwd}#${n}`, `${cwd}@${branch}` or url -> { at, info, busy }
// `target` is a PR for gh pr view, or { branch } for the newest PR from it.
function prLookup(key, target, cwd) {
  const c = prCache.get(key) || { at: 0, info: null, busy: false };
  // A merged PR stays merged: no more lookups for it. An open one with CI
  // green is about to be merged, so it is looked at every minute: the Merge
  // button goes once the merge lands, not ten minutes on.
  const green = c.info && c.info.state === 'OPEN' && (ciCache.get(c.info.url) || {}).state === 'pass';
  if (!c.busy && Date.now() - c.at > (green ? CI_MS : PR_MS) && !(c.info && c.info.state === 'MERGED')) {
    c.busy = true;
    const args = typeof target === 'string' ? ['pr', 'view', target, '--json', PR_FIELDS]
      : target.ticket ? ['pr', 'list', '--search', target.ticket, '--state', 'all', '--limit', '10', '--json', PR_FIELDS]
      : ['pr', 'list', '--head', target.branch, '--state', 'all', '--limit', '1', '--json', PR_FIELDS];
    gh(args, { timeout: 20000, cwd: cwd || undefined }, (err, stdout) => {
      let info = c.info;
      try {
        let got = JSON.parse(stdout);
        if (target.ticket) got = got.filter((p) => ticketBranch(target.ticket).test(p.headRefName || ''));
        info = Array.isArray(got) ? got[0] || null : got;
      } catch { /* keep the last answer */ }
      prCache.set(key, { at: Date.now(), info, busy: false });
    });
  }
  prCache.set(key, c);
  return c.info;
}
/** @returns {import('./types').Row['pr']} */
// Next to a pr-link, the branch it works on is the surest: a session given a
// PR checks out its branch, and one that opened a PR another way still sits on
// it. A trunk branch has no PR of its own; a handed-off PR is the peer's.
const TRUNK = new Set(['main', 'master', 'develop', 'trunk', 'HEAD']);
function prFor(t, cwd) {
  if (t.pr) return { ...t.pr, ...pick(prLookup(t.pr.url, t.pr.url, cwd)) };
  const dir = t.gitCwd || cwd;
  const byBranch = t.branch && dir && !TRUNK.has(t.branch) && prLookup(`${dir}@${t.branch}`, { branch: t.branch }, dir);
  const info = byBranch && !(t.handed || []).includes(byBranch.number) ? byBranch
    : t.prRef && cwd ? prLookup(`${cwd}#${t.prRef}`, String(t.prRef), cwd) : null;
  return prRow(info);
}
// A branch /iterate names for a ticket: ACME-1016 or ACME-1016-sports-…, not ACME-10160.
const ticketBranch = (key) => new RegExp(`^${key}(?![0-9])`, 'i');
// Short of all that, a ticket's own PR: a session briefed with only a key that
// sits in the main checkout and cd's into the PR's worktree has no branch,
// pr-link or PR number to go on (ACME-1016's #574 on 11-26, ready with no link).
function ticketPr(ticket, cwd) {
  return ticket && cwd ? prRow(prLookup(`${cwd}~${ticket}`, { ticket }, cwd)) : null;
}
function prRow(info) {
  if (!info) return null;
  const repo = (info.url.match(/github\.com\/([^/]+\/[^/]+)\/pull/) || [])[1] || '';
  return { number: info.number, url: info.url, repo, ...pick(info) };
}
// The session's other PRs still open — a backend and frontend pair opened a
// minute apart, both live — each with its own CI. Merged and closed ones
// drop off, so an orchestrator's nine sequential PRs show as the one in play.
function morePrs(t, cwd, main) {
  return (t.prs || []).filter((p) => !main || p.url !== main.url)
    .filter((p) => (prLookup(p.url, p.url, cwd) || {}).state === 'OPEN')
    .map((p) => ({ number: p.number, url: p.url, repo: p.repo, ci: ciFor(p) }));
}
// mergeState is GitHub's: DIRTY is a conflict. BLOCKED is left alone, as a
// required review is the go-ahead you give by merging.
// Settled, its PR open and green, not a draft and without conflicts.
const readyToMerge = (r) => (r.status === 'idle' || r.status === 'done') && !!r.pr && r.pr.prState === 'OPEN'
  && r.ci === 'pass' && !r.pr.draft && r.pr.mergeState !== 'DIRTY';
const pick = (info) => (info ? { head: info.headRefName, prTitle: info.title, prState: info.state, mergeState: info.mergeStateStatus, draft: info.isDraft } : {});
const keyIn = (text) => {
  const m = text && text.match(/\b([A-Za-z][A-Za-z0-9]+-\d+)\b/);
  return m ? m[1].toUpperCase() : null;
};
const ticketOf = (pr) => pr && keyIn(`${pr.head || ''} ${pr.prTitle || ''}`);

// Every open tab polls this. Callers that overlap share one build: the 1s
// cache only fills when a build finishes, and a build slowed by a loaded
// machine used to have the next polls each start another on top of it.
const buildOnce = singleFlight(build);
function buildState() {
  if (cached && Date.now() - cached.at < 1000) return Promise.resolve(cached);
  return buildOnce();
}
async function build() {
  const snap = JSON.parse(await herdr(['api', 'snapshot'])).result.snapshot;
  const now = Date.now();
  const spaces = new Map((snap.workspaces || []).map((w) => [w.workspace_id, w.label]));
  const agents = (snap.agents || []).filter((a) => a.agent === 'claude');
  const claimed = new Set(agents.map((a) => a.agent_session && a.agent_session.value).filter(Boolean));
  const live = liveSessions();
  const unclaimed = agents.some((a) => !(a.agent_session && a.agent_session.value))
    ? live.filter((s) => !claimed.has(s.sessionId)) : [];
  // Claude Code's own name for each session (acme-df), the one an
  // orchestrating session is offered when it lists peers. Herdr doesn't know it.
  const peers = new Map(live.map((s) => [s.sessionId, s.name]));
  const titleOf = (id) => (transcriptData(transcriptFor(id)) || {}).title;

  const rows = await Promise.all(agents.map(async (a) => {
    const sessionId = (a.agent_session && a.agent_session.value) || matchSession(a, unclaimed, titleOf);
    const file = transcriptFor(sessionId);
    const t = prsOf(file);
    // Herdr reports a just-booted pane as `done`; nothing to review until a turn ran.
    const fresh = !t.lastAssistantAt;
    let status = fresh && a.agent_status === 'done' ? 'idle' : a.agent_status || 'unknown';
    // Herdr can call a pane done while a question sits on it (seen live: an
    // AskUserQuestion asked in a turn a subagent's hand-back woke), and the
    // transcript has no word of it until it's answered. The screen does.
    // A picker (/model, /config) is a menu too, and Herdr leaves it `idle`.
    const quiet = status === 'done' || status === 'idle' ? await quietScreen(a.pane_id, now) : null;
    if (quiet && menuFromScreen(quiet.screen)) status = 'blocked';
    const prev = seen.get(a.pane_id);
    // Through Herdr re-detecting its agent, a finished pane stays Ready for review.
    const re = redetected(redetecting.get(a.pane_id) || null, { status, prev: prev && prev.status, focused: snap.focused_pane_id === a.pane_id, session: sessionId || null, now });
    status = re.status;
    if (re.hold) redetecting.set(a.pane_id, re.hold); else redetecting.delete(a.pane_id);
    if (!prev || prev.status !== status) seen.set(a.pane_id, { status, since: now });
    if (prev && prev.status !== status) {
      logTransition({ at: now, pane: a.pane_id, name: a.name, space: spaces.get(a.workspace_id) || '', from: prev.status, to: status,
        blank: !!sessionId && fresh && !t.lastPrompt, idleMs: now - prev.since, ctx: t.ctx ?? null });
    }

    const tokens = a.tokens || {};
    const ctxToken = tokens.ctx_red || tokens.ctx_yellow || tokens.ctx_green || null;
    const lastAt = t.lastAssistantAt ? Date.parse(t.lastAssistantAt) : null;

    /** @type {import('./types').Row} */
    const row = {
      pane: a.pane_id,
      name: a.name || a.pane_id,
      space: spaces.get(a.workspace_id) || tokens.space || '',
      status,
      fresh,
      // Nothing to lose: a known session that was never sent a prompt. An
      // unresolved id reads as fresh too, but may be a long session — not blank.
      blank: !!sessionId && fresh && !t.lastPrompt,
      focused: !!a.focused,
      sessionId,
      peer: (a.tokens || {}).peer || peers.get(sessionId) || null,
      title: t.title || a.terminal_title_stripped || '',
      customTitle: t.customTitle || null,
      ticket: tokens.ticket || ticketOf(prFor(t, a.cwd)),
      worktreeTicket: !!tokens.ticket,
      ticketUrl: null, // set once the spaces' Jira projects are known
      ctx: t.ctx,
      turns: turnsIn(file),
      model: modelLabel(t.model),
      agents: subagents(file, now),
      ctxBand: tokens.ctx_red ? 'red' : tokens.ctx_yellow ? 'yellow' : tokens.ctx_green ? 'green' : null,
      ctxToken,
      pr: prFor(t, a.cwd),
      ci: ciFor(prFor(t, a.cwd)),
      morePrs: morePrs(t, a.cwd, prFor(t, a.cwd)),
      // A shell killed with its process sends no notification: past 6h, it's gone.
      background: (t.background || []).filter((b) => !b.at || now - Date.parse(b.at) < 6 * 3600 * 1000),
      cwd: a.cwd || null,
      lastText: t.lastText || null,
      lastPrompt: t.lastPrompt || null,
      queueAt: t.queueAt || null,
      promptAt: t.promptAt || null,
      directPromptAt: t.directPromptAt || null,
      pending: status === 'blocked' ? t.pending || null : null,
      since: status === 'working' ? seen.get(a.pane_id).since : lastAt ?? seen.get(a.pane_id).since,
      started: startedAt(file, a.pane_id, now),
      cache: cacheInfo(t.lastAssistantAt, t.ctx, now),
      screen: null,
      menu: null,
      trust: null,
      tail: null,
      suggestion: status === 'blocked' ? null : quiet?.suggestion ?? null,
      named: null, // set once every row exists — it names other rows
    };
    // The rendered prompt is the ground truth for which key does what.
    if (status === 'blocked') {
      row.screen = await herdr(['agent', 'read', a.pane_id, '--source', 'visible', '--lines', '60'])
        .catch(() => null);
      row.menu = menuFromScreen(row.screen);
      row.trust = row.menu ? null : trustFromScreen(row.screen);
      // A question the transcript doesn't have yet: neither has the reply above it.
      row.tail = row.menu && row.pending?.kind !== 'question' ? savedTail(sessionId, row.menu) ?? tailFromScreen(row.screen) : null;
    }
    row.summary = summarize(row);
    row.firstPrompt = firstPrompt(file);
    row.brief = briefOf(row.firstPrompt);
    row.assignment = assignment(row);
    return row;
  }));

  for (const r of rows) r.named = namedPeers(r.lastText, rows, r.pane);
  for (const r of rows) r.moves = jiraMoves(r.lastText);
  knownPanes = new Set(agents.map((a) => a.pane_id));
  for (const p of seen.keys()) if (!knownPanes.has(p)) seen.delete(p);
  for (const p of firstSeen.keys()) if (!knownPanes.has(p)) firstSeen.delete(p);
  const proj = await projects();
  // A space can start sessions in any directory its sessions already use, plus
  // the template's `dirs` — for pm that is both repos, which is the point of
  // one combined space. Stopped panes (label "slot", no agent) are refilled by a
  // spawn in the same directory before the space splits; see --stop.
  const agentPanes = new Set((snap.agents || []).map((a) => a.pane_id));
  const slots = (snap.panes || []).filter((p) => p.label === 'slot' && !agentPanes.has(p.pane_id));
  slotPanes = new Set(slots.map((p) => p.pane_id));
  // Template order first (that is the project list), then anything only the board has.
  const labels = [...new Set([...proj.map((p) => p.label), ...(snap.workspaces || []).map((w) => w.label)])];
  const spaceInfo = labels.map((label) => {
    const w = (snap.workspaces || []).find((x) => x.label === label);
    const p = proj.find((x) => x.label === label);
    const wid = w && w.workspace_id;
    // A full space also fills an unlabelled shell with no agent (an exited
    // session, a pane Herdr restored), if the builder finds it idle at a prompt.
    const panes = (snap.tabs || []).filter((t) => t.workspace_id === wid).reduce((n, t) => n + t.pane_count, 0);
    const bare = panes < SPACE_CAP ? [] : (snap.panes || []).filter((x) => x.workspace_id === wid && !x.label && !agentPanes.has(x.pane_id));
    const mine = [...slots.filter((s) => s.workspace_id === wid), ...bare];
    const live = agents.filter((a) => a.workspace_id === wid);
    return {
      label,
      open: !!w,
      project: !!p,
      sessions: live.length,
      panes,
      slotCwds: [...new Set(mine.map((s) => s.cwd))],
      cap: SPACE_CAP,
      cwds: [...new Set([...(p ? p.dirs : []), ...[...live, ...mine].map((a) => a.cwd)])],
      presets: (p && p.presets) || [],
      dirs: (p && p.dirs) || [],
      lander: !!(p && p.lander),
      jira: p && p.jira ? p.jira.project : null,
    };
  }).filter((s) => s.cwds.length);
  const jiraKeys = new Set(spaceInfo.map((s) => s.jira && s.jira.toUpperCase()).filter(Boolean));
  const jiraCfg = jira.config();
  const ticketFromPr = new WeakSet(); // rows whose only ticket is their PR's
  for (const r of rows) {
    // Short of a worktree's key, the one the session is titled by beats its
    // PR's: an orchestrator titled for an epic touches its stories' PRs. Only
    // a Jira project's key, so "pass-16 rerun" isn't read as one.
    const titled = keyIn(r.customTitle || r.title);
    if (!r.worktreeTicket && titled && jiraKeys.has(titled.split('-')[0])) r.ticket = titled;
    else if (!r.worktreeTicket && r.ticket) ticketFromPr.add(r);
    delete r.worktreeTicket;
    r.ticketUrl = jira.ticketUrl(r.ticket, jiraKeys, jiraCfg);
    if (!r.pr && r.ticket) {
      r.pr = ticketPr(r.ticket, r.cwd);
      if (r.pr) { r.ci = ciFor(r.pr); r.morePrs = r.morePrs.filter((p) => p.url !== r.pr.url); }
    }
  }
  const model = defaultModel();
  for (const r of rows) r.modelOff = !!(model && r.model && r.model[0] !== model.initial);
  // Moving to a pane in Herdr counts as looking; staying on one doesn't, since
  // Herdr keeps a focused pane while you're off in another window.
  if (!lookedSeeded) { markLooked(rows.map(shellKey), now); lookedSeeded = true; }
  if (snap.focused_pane_id !== lastFocusedPane) {
    lastFocusedPane = snap.focused_pane_id;
    const f = rows.find((r) => r.pane === lastFocusedPane);
    if (f) markLooked([shellKey(f)], now);
  }
  for (const r of rows) { r.looked = looked[shellKey(r)]; r.unseen = r.status === 'done' && r.since > (r.looked ?? 0); }
  const landers = liveLanders(readLanders(), rows, tagsOf);
  withMergeOrder(rows, landers);
  // A lander holds a repo's merges, not a fleet: never an orchestrator, however
  // its replies read.
  const landerOf = new Map([...landers].map(([repo, l]) => [l.row.pane, repo]));
  for (const r of rows) if (!landerOf.has(r.pane) && STARTS_LANDING.test(r.firstPrompt || '')) landerOf.set(r.pane, null);
  const leads = orchestrators(rows);
  for (const p of landerOf.keys()) leads.delete(p);
  // A peer's lead: the live orchestrator its brief names. Peer names come
  // round again once a session ends, so a brief naming one that's gone is no
  // one's (its lead stopped) unless another orchestrator took it over; an
  // orchestrator of its own stands on its own.
  const byPeer = new Map(rows.filter((r) => leads.has(r.pane)).flatMap((r) => tagsOf(r).map((t) => [t, r])));
  // A brief whose lead is gone: the orchestrator that took it over, which
  // lists it in its status lines (a refired one adopts peers by message).
  const adopted = new Map(rows.filter((r) => leads.has(r.pane)).flatMap((l) => [...statusNames(l)].map((n) => [n, l])));
  // Or the one whose first prompt says it succeeds the lead the brief names,
  // and whoever succeeds that one. A successor wins over its predecessor even
  // while the old pane is still up: on 10-27 acme-web-90 handed ACME-621
  // to acme-621-orch and went idle, and its three peers stayed under it,
  // leaving the new orchestrator with none.
  const successors = new Map(rows.filter((r) => leads.has(r.pane) && succeedsOf(r)).map((l) => [succeedsOf(l), l]));
  const successorOf = (name) => {
    let s;
    for (let n = name?.toLowerCase(), seen = new Set(); n && successors.has(n) && !seen.has(n);) {
      seen.add(n);
      s = successors.get(n);
      n = tagsOf(s).map((t) => t.toLowerCase()).find((t) => successors.has(t));
    }
    return s;
  };
  // A lander is no one's peer either, though an orchestrator's status lines
  // name it: folded under one, its own queue folded with it out of sight.
  for (const r of rows) {
    const l = !leads.has(r.pane) && !landerOf.has(r.pane) && (successorOf(leadOf(r)) || byPeer.get(leadOf(r))
      || tagsOf(r).map((t) => adopted.get(t.toLowerCase())).find(Boolean));
    // Named as its row shows it (topicOf), not by its peer name.
    r.lead = l ? { pane: l.pane, name: l.assignment || l.name, session: l.sessionId } : undefined;
  }
  // Read for leads only: the list needn't carry each peer's brief.
  for (const r of rows) delete r.brief;
  for (const r of rows) {
    r.orchestrator = leads.has(r.pane);
    // An orchestrator is its epic: its ticket, not its stories' PRs. Any PR
    // it came by (one it opened, one from before a /clear, a subagent's) is a
    // story's, and so is a ticket read off that PR's branch. Its peers' ready
    // PRs still reach it, as Merge peers.
    // A lander likewise: every PR it touches is a queued story's.
    if (landerOf.has(r.pane)) {
      const repo = landerOf.get(r.pane);
      r.lander = { repo, queued: repo ? landers.get(repo).queue.length : 0 };
    }
    if (r.orchestrator || r.lander) {
      r.pr = null; r.morePrs = []; r.ci = null; r.landing = null;
      if (ticketFromPr.has(r)) { r.ticket = null; r.ticketUrl = null; }
    }
    // A prompt after the park, yours or an orchestrator's, is new work: it
    // unparks, and says so. A background task reporting back isn't a prompt
    // (triage.js promptAt), and a Hand off's own /handoffs create is skipped.
    // An orchestrator's peers report back by message, the tail of its own
    // work, so only a prompt sent to it straight unparks one; and a parked
    // fleet's peers hear from it by message, so the same holds for them. An
    // orchestrator unparked brings its fleet back with it.
    const parkedAt = parks[shellKey(r)];
    const leadRow = r.lead && rows.find((x) => x.pane === r.lead.pane);
    const promptAt = r.orchestrator || (leadRow && parks[shellKey(leadRow)]) ? r.directPromptAt : r.promptAt;
    if (parkedAt && promptAt && Date.parse(promptAt) > parkedAt && !handingOff.has(r.pane)) {
      const fleet = r.orchestrator ? fleetOf(r, rows).filter((p) => parks[shellKey(p)]) : [];
      for (const x of [r, ...fleet]) setPark(shellKey(x), false);
      handOffNews.push({ at: now, name: r.name, ok: true, note: `got a new prompt, so it is out of Parked${fleet.length ? `, with its ${fleet.length} peer${fleet.length > 1 ? 's' : ''}` : ''}` });
    }
  }
  for (const r of rows) {
    r.parked = parks[shellKey(r)];
    r.handingOff = handingOff.has(r.pane) || undefined;
    // Only a pin you set: an orchestrator isn't pinned by default, it leads
    // the queue it's in instead (format.js order).
    r.pinned = !r.parked && !!pins[shellKey(r)];
  }
  // A settled orchestrator or peer asking you something leads Needs you, its
  // ask as its gist; a settled peer whose next step is its lead's waits on it
  // (format.js groupOf).
  const byPane = new Map(rows.map((r) => [r.pane, r]));
  for (const r of rows) {
    const settled = r.status === 'done' || r.status === 'idle';
    r.asks = settled && (r.orchestrator || r.lead || r.lander) ? askOf(r.lastText) : null;
    r.later = settled && r.orchestrator && !r.asks ? laterOf(r.lastText) : null;
    if (r.asks || r.later) r.summary = r.asks || r.later;
    const lead = r.lead && byPane.get(r.lead.pane);
    r.awaitsLead = settled && !!lead && waitsOnLead(r.lastText, tagsOf(lead));
    // A PR in a live lander's queue is the lander's to land: its session
    // waits on it, out of Ready, until the lander hands it back (returned).
    // Its lead stays its lead, so Stop fleet and the merge gate don't move.
    r.awaitsLander = !!r.landing && r.landing.state !== 'returned' || undefined;
  }
  // An orchestrator's fleet, for Stop fleet and Hand off fleet: how many peers
  // it leads, and who in it is too busy to end yet.
  for (const r of rows) {
    const peers = r.orchestrator ? fleetOf(r, rows) : [];
    r.fleet = peers.length ? {
      peers: peers.length, busy: [r, ...peers].filter((x) => busyOf(x, handingOff)).map((x) => x.assignment || x.name),
      working: peers.filter((x) => x.status === 'working' || (x.agents || []).some((a) => a.running)).length,
    } : undefined;
  }
  // The merge gate is the orchestrator's: the peers' PRs its ask says to merge
  // (gateOf), of those GitHub would take as a peer's own Merge button reads
  // them, are offered on its row too. Not every mergeable peer: one awaiting
  // a final review isn't at the gate until the ask names it.
  for (const r of rows) {
    if (!r.orchestrator || !tagsOf(r).length) continue;
    const gate = new Set(gateOf(r.asks));
    // Its peers by brief, and the ones it took over (succeeded or adopted): on
    // 11-28 acme-1019-orch5 asked 'say "merge #622"' for a peer briefed by an
    // earlier orchestrator, and its row offered no Merge.
    r.peerMerges = rows.filter((p) => p !== r && (tagsOf(r).includes(/** @type {string} */ (leadOf(p))) || p.lead?.pane === r.pane) && readyToMerge(p) && !p.landing && gate.has(p.pr.number))
      .map((p) => ({ number: p.pr.number, name: p.name })).sort((a, b) => a.number - b.number);
  }
  // A peer whose PR its settled, asking lead offers to merge folds under the
  // lead (format.js groupOf): the go-ahead is the lead's row. Where it sat was
  // up to its own last reply: "say `merge #N`" filed it in Needs you, "Next:
  // the orchestrator relays it" folded it, anything else left it in Ready.
  for (const r of rows) {
    if (!r.orchestrator || !r.asks) continue;
    // The PRs its ask puts at the gate, offered or not yet ("merge #629" while CI runs).
    const offered = new Set(gateOf(r.asks));
    for (const p of fleetOf(r, rows)) if (p.pr && offered.has(p.pr.number)) p.mergesViaLead = true;
  }
  // A lander's one Merge: the PR at the front of its queue, once it asks for
  // the go-ahead (land.md Step 2) and has settled to hear it. Its queued PRs'
  // own rows offer none (Row.jsx), so a repo's merges are all here.
  for (const r of rows) {
    if (!r.lander?.repo || !(r.status === 'done' || r.status === 'idle')) continue;
    const head = landers.get(r.lander.repo).queue.find((e) => e.state !== 'returned');
    if (head?.state === 'asking') r.peerMerges = [{ number: head.pr, name: head.ticket || `#${head.pr}` }];
  }
  ensureLanders(rows, spaceInfo, landers, leads, now);
  closeSucceeded(rows, landers, leads, now);
  const heavy = heavyState();
  for (const r of rows) r.heavy = heavyOf(heavy, r.pane);
  /** @type {import('./types').State} */
  const state = { at: now, heavy, focusedPane: snap.focused_pane_id, defaultModel: model?.name ?? null, rows: rank(rows), spaces: spaceInfo, usage: readUsage(), skills: skills && { ...skills, updating: !!updating }, reboot, commands: installedCommands(),
    pinnedDocs: docPins.map((id) => docs.info(id)).filter(Boolean),
    parkedOff: parkedOff.map((e) => ({ ...e, doc: docs.info(e.handoff) })),
    handOffNews: (handOffNews = handOffNews.filter((n) => now - n.at < 30 * 60 * 1000)),
    stopped: resumable(retiredLog(), rows.map((r) => r.sessionId), spaceInfo, now),
    slots: slots.map((p) => ({ pane: p.pane_id, space: spaces.get(p.workspace_id), cwd: p.cwd })) };
  cached = state;
  lastRows = state.rows;
  return cached;
}

// A space with `lander = true` gets a lander (/land, landers.js) once two or
// more live orchestrators touch its repo: from the space, or through a peer
// in it or a peer's PR there. On 10-27/28 three did on acme-web, each
// ordering only its own gate, and it took 26 catch-ups for 27 merges. One
// spawn per space per 10 minutes, so a lander that dies is replaced and one
// that won't start isn't retried in a loop. None is stopped from here: when
// the orchestrators go, it idles with an empty queue.
const LANDER_RETRY_MS = 10 * 60 * 1000;
const landerSpawnAt = new Map(); // space label -> ms
function ensureLanders(rows, spaces, landers, leads, now) {
  for (const sp of spaces) {
    const dir = sp.lander && sp.dirs[0];
    if (!dir) continue;
    const name = path.basename(dir);
    const here = (repo) => !!repo && repo.split('/').pop() === name;
    if ([...landers.keys()].some(here) || rows.some((r) => STARTS_LANDING.test(r.firstPrompt || '') && r.cwd === dir)) continue;
    const touching = rows.filter((o) => leads.has(o.pane)
      && [o, ...fleetOf(o, rows)].some((r) => r.space === sp.label || here(r.pr?.repo) || (r.morePrs || []).some((m) => here(m.repo))));
    if (touching.length < 2 || now - (landerSpawnAt.get(sp.label) || 0) < LANDER_RETRY_MS) continue;
    landerSpawnAt.set(sp.label, now);
    scale([`--spawn=${sp.label}`, `--cwd=${dir}`, `--name=${name}-lander`, `--prompt=/land ${name}`]).then((out) => {
      handOffNews.push({ at: Date.now(), name: `${name}-lander`, ok: !out.error,
        note: out.error ? `didn't start (${out.error}); Walter tries again in 10 minutes` : `started: ${touching.map((o) => o.assignment || o.name).join(', ')} all touch ${name}` });
      cached = null;
    });
  }
}

// A lander or orchestrator a successor has taken over from is closed here,
// once it settles (fleet.js predecessors): the old one used to sit idle beside
// its successor until you stopped it. A lander's successor is the live one
// once the state file names it; an orchestrator says "Succeeded by <new>" after
// its broadcast. Stopped, it stays resumable; a stop that fails is retried
// in 10 minutes, not every tick.
const closeTried = new Map(); // pane -> ms
function closeSucceeded(rows, landers, leads, now) {
  const live = new Set([...landers.values()].map((l) => l.row.pane));
  for (const { row, by, kind } of predecessors(rows, live, leads)) {
    if (busyOf(row, handingOff) || now - (closeTried.get(row.pane) || 0) < LANDER_RETRY_MS) continue;
    closeTried.set(row.pane, now);
    shell.close(shellKey(row));
    scale([`--stop=${row.pane}`]).then((out) => {
      handOffNews.push({ at: Date.now(), name: row.name, ok: !out.error,
        note: out.error ? `succeeded by ${by.name}, but the stop failed (${out.error}); Walter tries again in 10 minutes` : `${kind} succeeded by ${by.name}, so stopped; it stays resumable` });
      if (!out.error) closeTried.delete(row.pane);
      cached = null;
    });
  }
}

// A session's shell is its conversation's; a row with none yet has its pane.
const shellKey = (r) => r.sessionId || r.pane;

// --- HTTP -------------------------------------------------------------------

// WALTER_HOSTS adds names that front this port, e.g. the tailnet name that
// `tailscale serve` proxies from — reachable only by your own devices.
const ALLOWED_HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`,
  ...(process.env.WALTER_HOSTS || '').split(',').map((h) => h.trim()).filter(Boolean)]);
const originOk = (origin) => !!origin && ALLOWED_HOSTS.has(origin.replace(/^https?:\/\//, ''));

// The ticket a PR's branch or title names, if it is in a space's Jira project
// (a title can carry a look-alike); null when gh can't say in time.
function prTicketNow(n, cwd, spaces) {
  const keys = new Set(spaces.map((s) => s.jira && s.jira.toUpperCase()).filter(Boolean));
  return new Promise((resolve) => {
    gh(['pr', 'view', String(n), '--json', 'number,url,headRefName,title'], { timeout: 8000, cwd }, (err, stdout) => {
      let info = null;
      try { info = JSON.parse(stdout); } catch { return resolve(null); }
      prCache.set(`${cwd}#${n}`, { at: Date.now(), info, busy: false });
      const t = ticketOf(pick(info));
      resolve(t && keys.has(t.split('-')[0]) ? t : null);
    });
  });
}

// What the route modules (routes/) share with the polling loop above: the
// board's state, read live through getters, and the helpers that act on it.
const ctx = {
  DIST,
  allowedHosts: ALLOWED_HOSTS,
  originOk,
  updateRoute,
  tooLong,
  herdr,
  scale,
  buildState,
  snapshotNow,
  projects,
  transcriptFor,
  shellKey,
  prTicketNow,
  markLooked,
  setPin,
  setPark,
  setDocPin,
  saveParkedOff,
  handingOff,
  screens,
  invalidate: () => { cached = null; },
  get cached() { return cached; },
  get knownPanes() { return knownPanes; },
  get slotPanes() { return slotPanes; },
  get lastRows() { return lastRows; },
  get handOffNews() { return handOffNews; },
  get parkedOff() { return parkedOff; },
  set parkedOff(v) { parkedOff = v; },
};
const routes = createRoutes(ctx);
routes.image.pruneImages();
setInterval(routes.image.pruneImages, 60 * 60 * 1000);

const server = http.createServer(routes.handle);

snapshotNow();
setInterval(snapshotNow, SNAPSHOT_MS);

shell.mount(server, {
  allowedHosts: ALLOWED_HOSTS,
  originOk,
  resolve: async (pane) => {
    const { rows } = await buildState();
    const row = rows.find((r) => r.pane === pane);
    if (!row) return null;
    shell.adopt(pane, shellKey(row), new Set(rows.map(shellKey)));
    return { key: shellKey(row), cwd: row.cwd, meta: { pane, name: row.assignment || row.name, space: row.space } };
  },
});

server.listen(PORT, HOST, () => {
  console.log(`walter on http://localhost:${PORT}`);
});
