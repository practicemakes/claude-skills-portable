// A shell per session, owned by Walter rather than herdr: for what a session
// asks you to run yourself (a login, a password prompt) that `!` can't answer.
// The PTY outlives the page: closing the pane or reloading detaches, and the
// next open replays what it printed since. It ends when its shell exits, or
// when its session has ended and it has sat at a bare prompt for GRACE (reap).
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const pty = require('node-pty');
const { WebSocketServer } = require('ws');

const KEEP = 256 * 1024; // output replayed to a page that attaches late
const GRACE = 2 * 60 * 1000; // a restart's gap between sessions is 10-30s
const shells = new Map(); // key -> { term, out, clients, meta }

// meta is the session as it was last seen: { pane, name, space }, so the list
// can still say whose a shell was after the session has gone.
function open(key, cwd, meta) {
  const have = shells.get(key);
  if (have) { have.meta = meta; return have; }
  const shell = process.env.SHELL || '/bin/zsh';
  const term = pty.spawn(shell, ['-l'], {
    name: 'xterm-256color', cols: 100, rows: 24, cwd,
    env: { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor' },
  });
  const s = { term, out: '', clients: new Set(), meta, cwd, started: Date.now(), sh: path.basename(shell), orphaned: 0 };
  term.onData((d) => {
    s.out = (s.out + d).slice(-KEEP);
    for (const ws of s.clients) ws.send(d);
  });
  term.onExit(() => {
    for (const [k, v] of shells) if (v === s) shells.delete(k);
    for (const ws of s.clients) { ws.send('\r\n[shell exited]\r\n'); ws.close(); }
  });
  shells.set(key, s);
  return s;
}

// A hung shell, or one stuck in what it runs, is killed outright and a fresh
// one takes its key, directory and size. Every page watching it moves across,
// its screen cleared, rather than being dropped to reconnect. SIGKILL, since a
// hang may not hear a HUP; the kernel still HUPs what it was running.
function restart(s) {
  const key = [...shells].find(([, v]) => v === s)?.[0];
  if (!key) return null;
  shells.delete(key);
  const watching = [...s.clients];
  s.clients.clear();
  s.term.kill('SIGKILL');
  const n = open(key, s.cwd, s.meta);
  n.started = s.started;
  if (s.size) { n.size = s.size; n.term.resize(...s.size); }
  for (const ws of watching) { ws.shell = n; n.clients.add(ws); ws.send('\x1bc'); }
  return n;
}

// Frames from the page are JSON: {d: keystrokes}, {r: [cols, rows]} or
// {restart: true}. ws.shell, not a closure, so a restart can move the page.
function attach(ws, s) {
  ws.shell = s;
  s.clients.add(ws);
  if (s.out) ws.send(s.out);
  ws.on('message', (raw) => {
    let m;
    try { m = JSON.parse(String(raw)); } catch { return; }
    const at = ws.shell;
    if (typeof m.d === 'string') at.term.write(m.d);
    else if (Array.isArray(m.r)) {
      at.size = m.r.map((n) => Math.max(2, Math.min(500, n | 0)));
      at.term.resize(...at.size);
    } else if (m.restart) restart(at);
  });
  ws.on('close', () => ws.shell.clients.delete(ws));
}

// What the shell runs in the foreground; its own name when it sits at a prompt.
const busy = (s) => { const fg = s.term.process; return fg && fg !== s.sh ? fg : null; };

const list = () => [...shells].map(([key, s]) => ({
  key, cwd: s.cwd, started: s.started, attached: s.clients.size, ended: !!s.orphaned, running: busy(s), ...s.meta,
}));

// Every process below pid, found by walking ppid links.
function descendants(pid) {
  let out;
  try { out = execFileSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8' }); } catch { return []; }
  const kids = new Map();
  for (const line of out.trim().split('\n')) {
    const [p, pp] = line.trim().split(/\s+/).map(Number);
    if (!kids.has(pp)) kids.set(pp, []);
    kids.get(pp).push(p);
  }
  const all = [];
  for (const stack = [pid]; stack.length;) for (const c of kids.get(stack.pop()) || []) { all.push(c); stack.push(c); }
  return all;
}

const signal = (pid, sig) => { try { process.kill(pid, sig); return true; } catch { return false; } };

// Closing a shell takes down what it runs. A HUP to the shell alone left a
// device build (npm exec -> expo -> xcodebuild) running with its heavy slot
// after its session was stopped. So the tree, taken before the shell goes,
// gets a TERM (xcodebuild cancels cleanly, heavy passes it on), and whatever
// is still up KILLSWAIT later gets a KILL.
const KILLSWAIT = 5000;
function close(key) {
  const s = shells.get(key);
  if (!s) return false;
  const tree = descendants(s.term.pid);
  s.term.kill('SIGHUP');
  for (const pid of tree) signal(pid, 'SIGTERM');
  if (tree.length) setTimeout(() => { for (const pid of tree) signal(pid, 'SIGKILL'); }, KILLSWAIT).unref();
  return true;
}

// A clear or restart gives the pane a new conversation; the shell follows it
// there rather than staying with the old one, which nothing can reach.
function adopt(pane, key, liveKeys) {
  if (shells.has(key)) return;
  for (const [k, s] of shells) {
    if (s.meta.pane === pane && !liveKeys.has(k)) { shells.delete(k); shells.set(key, s); return; }
  }
}

// Called with every live session's pane -> key. A shell follows its pane to
// the session there now (a restart or a clear is a new key); one whose session
// is gone is closed once it has sat GRACE at a bare prompt, unwatched. One still
// running something (a login, a tail) is left for the Shells list to show.
function reap(live, now = Date.now()) {
  for (const [k, s] of [...shells]) {
    const key = live.get(s.meta.pane);
    if (key === k || (key && !shells.has(key))) {
      if (key !== k) { shells.delete(k); shells.set(key, s); }
      s.orphaned = 0;
      continue;
    }
    s.orphaned ||= now;
    if (now - s.orphaned >= GRACE && !s.clients.size && !busy(s)) close(k);
  }
}

// A shell is the whole machine, so the upgrade takes the same gate as Walter's
// writes (whose `!` already runs commands): our own Host and Origin, which
// WALTER_HOSTS widens to the tailnet. `?pane=` opens or attaches to that
// session's shell, via `resolve(pane)` -> { key, cwd, meta } or null; `?key=`
// attaches to a running one, which is how a shell outlives its session.
function mount(server, { allowedHosts, originOk, resolve }) {
  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', async (req, socket, head) => {
    const url = new URL(req.url, 'http://x');
    const refuse = (code) => { socket.end(`HTTP/1.1 ${code}\r\n\r\n`); };
    if (url.pathname !== '/api/shell') return refuse('404 Not Found');
    if (!allowedHosts.has(req.headers.host) || !originOk(req.headers.origin)) return refuse('403 Forbidden');
    const key = url.searchParams.get('key');
    const at = key ? null : await resolve(url.searchParams.get('pane')).catch(() => null);
    const s = key ? shells.get(key) : at && open(at.key, at.cwd || os.homedir(), at.meta);
    if (!s) return refuse('404 Not Found');
    wss.handleUpgrade(req, socket, head, (ws) => attach(ws, s));
  });
  process.on('exit', () => { for (const s of shells.values()) s.term.kill(); });
}

module.exports = { mount, list, close, adopt, reap, _open: open, _restart: restart };
