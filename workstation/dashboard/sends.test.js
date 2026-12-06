'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { recordSend, kindOf, landing, needsLeadIn } = require('./sends');

const at = Date.parse('2026-10-11T22:00:00Z');
const user = (content, dt = 1000) => ({ type: 'user', timestamp: new Date(at + dt).toISOString(), message: { content } });
const said = (text) => ({ type: 'assistant', message: { content: [{ type: 'text', text }] } });

test('kindOf and the lead-in rule agree', () => {
  assert.equal(kindOf('/iterate 12'), 'command');
  assert.equal(kindOf('!ls'), 'shell');
  assert.equal(kindOf('a\nb'), 'multiline');
  assert.equal(kindOf('x'.repeat(201)), 'long');
  assert.equal(kindOf('ok'), 'short');
  assert.equal(kindOf('/Users/me/shot.png what is this'), 'short');
  assert.equal(needsLeadIn('a\nb'), true);
  assert.equal(needsLeadIn('/iterate\nx'), false);
  assert.equal(needsLeadIn('ok'), false);
});

test('recordSend: one line with kind, command and lead-in', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sends-')), 's.jsonl');
  recordSend({ text: '/iterate 1278', pane: 'w1:p2', session: 'abc', leadIn: false }, file);
  const s = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual({ ...s, at: 0 }, { at: 0, pane: 'w1:p2', session: 'abc', kind: 'command', command: '/iterate', chars: 13, lines: 1, head: '/iterate 1278' });
});

test('landing: commands, shell, folds and questions', () => {
  const cmd = { at, kind: 'command', command: '/iterate', head: '/iterate 12' };
  assert.equal(landing(cmd, [user('<command-name>/iterate</command-name><command-args>12</command-args>')]), 'ran');
  assert.equal(landing({ ...cmd, command: '/handoff', head: '/handoff' }, [user('/handoff')]), 'not a command');
  assert.equal(landing(cmd, [user('<command-name>/iterate</command-name>', 20 * 60000)]), 'not seen');
  const folded = { type: 'attachment', timestamp: new Date(at).toISOString(), attachment: { type: 'queued_command', prompt: "it's a cors issue" } };
  assert.equal(landing({ at, kind: 'short', head: "it's a cors issue" }, [folded]), 'plain');
  assert.equal(landing({ at, kind: 'shell', head: '!git status' }, [user('<bash-input>git status</bash-input>')]), 'ran');
  const long = { at, kind: 'multiline', leadIn: true, head: 'fix the bundle\nand the rest' };
  assert.equal(landing(long, [user('Typed in Walter, act on it: \n\n<pasted_content id="1">\nfix the bundle\nand the rest\n</pasted_content>')]), 'folded');
  assert.equal(landing(long, [user('Typed in Walter, act on it: fix the bundle and the rest'), said('Done.')]), 'plain');
  assert.equal(landing(long, [user('<pasted_content id="1">fix the bundle and the rest</pasted_content>'), said('Did you mean for me to act on this?')]), 'questioned');
});

test('recordSend: a paste keeps no text, a typed secret is blanked, and the file is yours alone', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sends-')), 's.jsonl');
  recordSend({ text: 'sk-live-abcdefghijklmnopqrstuvwxyz', pane: 'w1:p1', pasted: true }, file);
  recordSend({ text: '! export API_KEY=hunter2hunter2', pane: 'w1:p1' }, file);
  const [paste, typed] = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(paste.head, undefined);
  assert.equal(paste.pasted, true);
  assert.equal(paste.chars, 34);
  assert.equal(typed.head, '! export API_KEY=•••');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(landing(paste, []), 'not logged');
});
