'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { limiter, singleFlight } = require('./limit');

const later = () => { let resolve; const p = new Promise((r) => { resolve = r; }); return { p, resolve }; };

test('limiter runs at most n at once, the rest in order', async () => {
  const run = limiter(2);
  const gates = [later(), later(), later()];
  const started = [];
  const done = gates.map((g, i) => run(() => { started.push(i); return g.p.then(() => i); }));
  await new Promise((r) => setImmediate(r));
  assert.deepStrictEqual(started, [0, 1]);
  assert.deepStrictEqual(run.stats(), { active: 2, waiting: 1 });
  gates[0].resolve();
  await done[0];
  await new Promise((r) => setImmediate(r));
  assert.deepStrictEqual(started, [0, 1, 2]);
  gates[1].resolve(); gates[2].resolve();
  assert.deepStrictEqual(await Promise.all(done), [0, 1, 2]);
  assert.deepStrictEqual(run.stats(), { active: 0, waiting: 0 });
});

test('limiter frees the slot when a call throws', async () => {
  const run = limiter(1);
  await assert.rejects(run(() => { throw new Error('boom'); }), /boom/);
  assert.strictEqual(await run(() => 7), 7);
});

test('singleFlight shares one run between overlapping callers', async () => {
  let runs = 0;
  const g = later();
  const once = singleFlight(() => { runs++; return g.p; });
  const a = once(); const b = once();
  g.resolve('state');
  assert.deepStrictEqual(await Promise.all([a, b]), ['state', 'state']);
  assert.strictEqual(runs, 1);
  await once();
  assert.strictEqual(runs, 2);
});
