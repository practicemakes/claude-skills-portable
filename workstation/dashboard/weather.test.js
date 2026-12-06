'use strict';
const test = require('node:test');
const assert = require('node:assert');

// web/src is ESM; node loads it by import.
const load = () => import('./web/src/weather.mjs');
const rows = (cold, warm) => [
  ...Array(cold).fill({ cache: { expiresAt: 1, cold: true } }),
  ...Array(warm).fill({ cache: { expiresAt: 1, cold: false } }),
  { cache: { expiresAt: null, cold: false } }, // blank: never replied, not counted
];

test('easter matches known dates', async () => {
  const { easter } = await load();
  assert.deepEqual([2024, 2025, 2026, 2027].map((y) => easter(y).toDateString()),
    ['Sun Mar 31 2024', 'Sun Apr 20 2025', 'Sun Apr 05 2026', 'Sun Mar 28 2027']);
});

test('holidays by date', async () => {
  const { weatherFor } = await load();
  const at = (s) => weatherFor(new Date(`${s}T12:00:00`), [])?.key ?? null;
  assert.equal(at('2026-10-13'), null);
  assert.equal(at('2026-10-25'), 'halloween');
  assert.equal(at('2026-11-01'), null);
  assert.equal(at('2026-04-01'), 'aprilfools');
  assert.equal(at('2026-04-03'), 'easter');
  assert.equal(at('2026-11-26'), 'thanksgiving'); // the fourth Thursday
  assert.equal(at('2026-11-29'), 'thanksgiving');
  assert.equal(at('2026-12-31'), 'newyear');
  assert.equal(at('2026-12-20'), 'christmas');
});

test('snow when 80%+ of replied sessions are cold, three at least', async () => {
  const { weatherFor } = await load();
  const d = new Date('2026-10-13T12:00:00');
  assert.equal(weatherFor(d, rows(4, 1))?.key, 'cold');
  assert.equal(weatherFor(d, rows(3, 1)), null);
  assert.equal(weatherFor(d, rows(2, 0)), null);
  // A holiday is its own weather.
  assert.equal(weatherFor(new Date('2026-12-25T12:00:00'), rows(5, 0))?.key, 'christmas');
  assert.equal(weatherFor(d, [], 'easter')?.key, 'easter');
});
