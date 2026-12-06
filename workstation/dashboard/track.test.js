'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { record } = require('./track');

test('record: keeps a well-formed click, drops the rest', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'clicks-')), 'c.jsonl');
  assert.equal(record({ label: 'Go to pane', area: 'actions', status: 'idle' }, file), true);
  assert.equal(record({ label: 'x'.repeat(81), area: 'actions' }, file), false);
  assert.equal(record({ area: 'actions' }, file), false);
  assert.equal(record({ label: 'clear', area: 'actions', phone: true }, file), true);
  const [line, phone, ...rest] = fs.readFileSync(file, 'utf8').trim().split('\n');
  assert.equal(rest.length, 0);
  assert.deepEqual({ ...JSON.parse(line), at: 0 }, { at: 0, label: 'Go to pane', area: 'actions', status: 'idle' });
  assert.equal(JSON.parse(phone).phone, true);
});

test('record: keeps a click\'s kind', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'clicks-')), 'c.jsonl');
  record({ label: 'copy', area: 'conversation', kind: 'command' }, file);
  record({ label: 'option N', area: 'menu', kind: { not: 'a string' } }, file);
  const [copy, option] = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(copy.kind, 'command');
  assert.equal(option.kind, undefined);
});

test('record: keeps a picked row\'s plain fields, drops the rest', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'clicks-')), 'c.jsonl');
  record({ label: 'open session', area: 'list', status: 'done', row: {
    session: 'abc', section: 'ready for review', at: 2, of: 5, idleMs: 9000, cold: true, unseen: 'yes', ctx: NaN,
    seen: { 'needs you': 1, 'ready for review': 5, [{}]: 'x' }, evil: { x: 1 }, head: { session: 'top', unseen: true, x: 1 },
  } }, file);
  record({ label: 'clear', area: 'actions', row: 'nope' }, file);
  const [picked, plain] = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(picked.row, { session: 'abc', section: 'ready for review', at: 2, of: 5, idleMs: 9000, cold: true, head: { session: 'top', unseen: true }, seen: { 'needs you': 1, 'ready for review': 5 } });
  assert.equal(plain.row, undefined);
});
