'use strict';
// The machine's load and bin/heavy's queue, for the header gauge and a row's
// building/queued badge. heavy keeps its slots in ~/.local/state/heavy: a
// slot's lock file holds its job's JSON while it runs (cleared on exit), and
// each waiter has a ticket under queue/<class>/. Node can't test an flock, so
// a holder counts while its pid is alive, which also covers a job that crashed
// before clearing its file. Memory pressure is a sysctl, read in the
// background at most every 5s so a build never waits on it.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');

// Mirrors DEFAULT_SLOTS in bin/heavy, which is what enforces them.
const DEFAULT_SLOTS = { device: 1, jvm: 2, js: 3, total: 4 };
const CLASSES = ['device', 'jvm', 'js', 'total'];
const STATE = process.env.HEAVY_STATE || path.join(os.homedir(), '.local', 'state', 'heavy');
const CONFIG = path.join(os.homedir(), '.config', 'heavy', 'slots.json');

const alive = (pid) => {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
};
const readJson = (file) => {
  try { return JSON.parse(fs.readFileSync(file, 'utf8') || 'null'); } catch { return null; }
};

function slots() {
  const out = { ...DEFAULT_SLOTS };
  const conf = readJson(CONFIG);
  if (conf && typeof conf === 'object') for (const k of CLASSES) if (Number(conf[k]) > 0) out[k] = Number(conf[k]);
  return out;
}

let pressure = { level: 1, at: 0, busy: false };
function memoryPressure() {
  if (!pressure.busy && Date.now() - pressure.at > 5000) {
    pressure.busy = true;
    execFile('sysctl', ['-n', 'kern.memorystatus_vm_pressure_level'], { timeout: 2000 }, (err, stdout) => {
      pressure = { level: Number(String(stdout).trim()) || pressure.level, at: Date.now(), busy: false };
    });
  }
  return pressure.level;
}

/** @returns {import('./types').Heavy} */
function heavyState() {
  const caps = slots();
  /** @type {any} */
  const classes = {};
  for (const cls of CLASSES) {
    const held = [];
    for (let i = 0; i < caps[cls]; i++) {
      const h = readJson(path.join(STATE, 'slots', `${cls}-${i}.lock`));
      if (h && h.pid && alive(h.pid)) held.push(h);
    }
    let waiting = [];
    try {
      waiting = fs.readdirSync(path.join(STATE, 'queue', cls)).sort()
        .map((f) => readJson(path.join(STATE, 'queue', cls, f))).filter((w) => w && w.pid && alive(w.pid));
    } catch { /* no queue yet */ }
    classes[cls] = { slots: caps[cls], held, waiting };
  }
  return { load: os.loadavg()[0], cores: os.cpus().length, pressure: memoryPressure(), classes };
}

// A row's job in the queue: the one it runs, else the one it waits on and how
// many are ahead. Its class's slot comes first, then the total one.
/** @returns {import('./types').Row['heavy']} */
function heavyOf(heavy, pane) {
  if (!pane) return null;
  const real = CLASSES.slice(0, 3);
  for (const cls of real) {
    const h = heavy.classes[cls].held.find((j) => j.pane === pane);
    if (h) {
      const waitingTotal = heavy.classes.total.waiting.findIndex((j) => j.pid === h.pid);
      if (waitingTotal >= 0) return { cls, state: 'waiting', since: h.since, ahead: waitingTotal, cmd: h.cmd };
      return { cls, state: 'running', since: h.since, ahead: 0, cmd: h.cmd };
    }
    const at = heavy.classes[cls].waiting.findIndex((j) => j.pane === pane);
    if (at >= 0) return { cls, state: 'waiting', since: heavy.classes[cls].waiting[at].since, ahead: at, cmd: heavy.classes[cls].waiting[at].cmd };
  }
  return null;
}

module.exports = { heavyState, heavyOf };
