'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { readFleets, depsFrom } = require('./fleetfile');

const row = (ticket, number, repo = 'o/be', prState = 'OPEN') => ({ ticket, pr: { repo, number, prState } });

test("a ticket's after maps to its PR's, by ticket key, within one repo", () => {
  const fleets = [{ epic: 'ACME-1', tickets: [{ key: 'ACME-2' }, { key: 'acme-3', after: ['ACME-2'], why: 'uses its API' }, { key: 'ACME-4', after: ['ACME-5', 'ACME-6'] }] }];
  const rows = [row('ACME-2', 10), row('ACME-3', 11), row('ACME-4', 12), row('ACME-5', 13, 'o/fe'), row('ACME-6', 14, 'o/be', 'MERGED')];
  const deps = depsFrom(fleets, rows);
  assert.deepEqual([...deps.get('o/be')], [[11, [{ number: 10, why: 'after ACME-2: uses its API' }]]]);
});

test('reads every fresh fleet file in its dir, skipping old, broken and foreign ones', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleets-'));
  fs.writeFileSync(path.join(dir, 'ACME-1.json'), JSON.stringify({ epic: 'ACME-1', tickets: [] }));
  fs.writeFileSync(path.join(dir, 'broken.json'), '{');
  fs.writeFileSync(path.join(dir, 'other.json'), '{"x":1}');
  const old = path.join(dir, 'ACME-0.json');
  fs.writeFileSync(old, JSON.stringify({ epic: 'ACME-0', tickets: [] }));
  const t = (Date.now() - 20 * 24 * 3600 * 1000) / 1000; fs.utimesSync(old, t, t);
  assert.deepEqual(readFleets(Date.now(), dir).map((f) => f.epic), ['ACME-1']);
  assert.deepEqual(readFleets(Date.now(), path.join(dir, 'none')), []);
});
