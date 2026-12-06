'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { readLanders, liveLanders, landingOf, STARTS_LANDING } = require('./landers');

const tagsOf = (r) => [r.peer, r.name].filter(Boolean);
const file = { repo: 'o/fe', name: 'fe-lander', queue: [{ pr: 533, state: 'asking' }, { pr: 534 }, { pr: 'x' }] };

test('reads each lander file in its dir, skipping broken and foreign ones', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'landers-'));
  fs.writeFileSync(path.join(dir, 'acme-web.json'), JSON.stringify(file));
  fs.writeFileSync(path.join(dir, 'broken.json'), '{');
  fs.writeFileSync(path.join(dir, 'other.json'), '{"repo":"o/be"}');
  assert.deepEqual(readLanders(Date.now(), dir).map((l) => l.repo), ['o/fe']);
  assert.deepEqual(readLanders(Date.now(), path.join(dir, 'none')), []);
});

test("a lander is live while a row answers to its file's name; its queue keeps PR entries only", () => {
  const row = { pane: 'p1', name: 'land-fe', peer: 'FE-Lander' };
  const live = liveLanders([file], [{ pane: 'p0', name: 'x' }, row], tagsOf);
  assert.equal(live.get('o/fe').row, row);
  assert.deepEqual(live.get('o/fe').queue.map((e) => e.pr), [533, 534]);
  assert.equal(liveLanders([file], [{ pane: 'p0', name: 'x' }], tagsOf).size, 0);
});

test('a queued PR reads its place, state and lander; others read nothing', () => {
  const live = liveLanders([file], [{ pane: 'p1', name: 'fe-lander' }], tagsOf);
  assert.deepEqual(landingOf(live, { repo: 'o/fe', number: 534 }), { pos: 2, of: 2, state: 'queued', lander: 'fe-lander', pane: 'p1' });
  assert.equal(landingOf(live, { repo: 'o/fe', number: 9 }), null);
  assert.equal(landingOf(live, { repo: 'o/be', number: 533 }), null);
  assert.equal(landingOf(live, null), null);
});

test('only a prompt that starts with /land starts one', () => {
  assert.ok(STARTS_LANDING.test('/land acme-web'));
  assert.ok(!STARTS_LANDING.test('/landing-page fix'));
  assert.ok(!STARTS_LANDING.test('please /land it'));
});
