'use strict';
const test = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const shell = require('./shell');

// Real login shells in PTYs, reaped against a moving clock.
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const MIN = 60 * 1000;

test('reap follows a pane to its new session and closes an idle orphan after the grace', async () => {
  const at = Date.now();
  shell._open('old', os.tmpdir(), { pane: 'p1', name: 'n', space: 's' });
  await wait(1500); // to its prompt
  shell.reap(new Map([['p1', 'new']]), at);
  assert.deepStrictEqual(shell.list().map((s) => [s.key, s.ended]), [['new', false]]);
  shell.reap(new Map(), at);
  assert.strictEqual(shell.list()[0].ended, true);
  shell.reap(new Map(), at + MIN);
  assert.strictEqual(shell.list().length, 1, 'kept inside the grace');
  assert.strictEqual(shell.list()[0].running, null);
  shell.reap(new Map(), at + 3 * MIN);
  await wait(500);
  assert.strictEqual(shell.list().length, 0);
});

test('an orphan running something is kept', async () => {
  const at = Date.now();
  const running = () => shell.list().filter((x) => x.key === 'busy').map((x) => x.running)[0];
  const until = async (want) => { for (let i = 0; i < 40 && running() !== want; i++) await wait(250); };
  const s = shell._open('busy', os.tmpdir(), { pane: 'p2', name: 'n', space: 's' });
  await until(null);
  s.term.write('sleep 30\r');
  await until('sleep');
  shell.reap(new Map(), at);
  shell.reap(new Map(), at + 3 * MIN);
  assert.strictEqual(shell.list()[0].running, 'sleep');
  shell.close('busy');
});

test('restart kills a hung shell and starts a fresh one under the same key', async () => {
  const running = () => shell.list().filter((x) => x.key === 'hung').map((x) => x.running);
  // Its rc files run things on the way up, so wait on what it runs, not a clock.
  const until = async (want) => { for (let i = 0; i < 40 && running()[0] !== want; i++) await wait(250); };
  const s = shell._open('hung', os.tmpdir(), { pane: 'p3', name: 'n', space: 's' });
  try {
    await until(null);
    s.term.write('sleep 300\r');
    await until('sleep');
    assert.deepStrictEqual(running(), ['sleep']);
    const sent = [];
    const page = { send: (d) => sent.push(d), close: () => {} };
    s.clients.add(page);
    const n = shell._restart(s);
    assert.notStrictEqual(n.term.pid, s.term.pid);
    assert.strictEqual(page.shell, n, 'the page moves to the new shell');
    assert.ok(n.clients.has(page) && !s.clients.size);
    assert.strictEqual(sent[0], '\x1bc');
    await wait(500);
    await until(null);
    assert.deepStrictEqual(running(), [null], 'one shell, at its prompt');
  } finally { shell.close('hung'); }
});

test('close takes down what the shell was running, even a job that ignores HUP', async () => {
  const running = () => shell.list().filter((x) => x.key === 'build').map((x) => x.running);
  const until = async (want) => { for (let i = 0; i < 40 && running()[0] !== want; i++) await wait(250); };
  const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  const s = shell._open('build', os.tmpdir(), { pane: 'p4', name: 'n', space: 's' });
  await until(null);
  // A build that shrugs off the hangup, as an npm exec -> expo -> xcodebuild chain can.
  s.term.write(`perl -e '$SIG{HUP}="IGNORE"; print "pid=$$\\n"; sleep 300'\r`);
  let pid;
  for (let i = 0; i < 40 && !pid; i++) { await wait(250); pid = Number((/pid=(\d+)/.exec(s.out) || [])[1]); }
  assert.ok(pid && alive(pid), 'the job is running');
  shell.close('build');
  for (let i = 0; i < 40 && alive(pid); i++) await wait(250);
  assert.ok(!alive(pid), 'the job went with its shell');
});
