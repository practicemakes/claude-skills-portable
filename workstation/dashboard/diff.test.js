'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { parseDiff, PR_URL } = require('./diff');

test('numbers each side of a hunk and keeps file status', () => {
  const files = parseDiff([
    'diff --git a/src/a.js b/src/a.js',
    'index 1..2 100644',
    '--- a/src/a.js',
    '+++ b/src/a.js',
    '@@ -10,3 +10,3 @@ function f() {',
    ' keep',
    '-old',
    '+new',
    '\\ No newline at end of file',
    'diff --git a/b.txt b/b.txt',
    'new file mode 100644',
    '--- /dev/null',
    '+++ b/b.txt',
    '@@ -0,0 +1 @@',
    '+hi',
    'diff --git a/img.png b/img.png',
    'Binary files a/img.png and b/img.png differ',
    '',
  ].join('\n'));
  assert.deepEqual(files.map((f) => [f.path, f.status, f.binary]),
    [['src/a.js', 'modified', false], ['b.txt', 'added', false], ['img.png', 'modified', true]]);
  assert.deepEqual(files[0].hunks[0].lines, [
    { kind: ' ', text: 'keep', old: 10, new: 10 },
    { kind: '-', text: 'old', old: 11 },
    { kind: '+', text: 'new', new: 11 },
  ]);
  assert.deepEqual(files[1].hunks[0].lines, [{ kind: '+', text: 'hi', new: 1 }]);
});

test('a deleted file keeps its old path; a rename takes the new one', () => {
  const files = parseDiff([
    'diff --git a/gone.js b/gone.js',
    'deleted file mode 100644',
    '--- a/gone.js',
    '+++ /dev/null',
    '@@ -1 +0,0 @@',
    '-bye',
    'diff --git a/old name.js b/new name.js',
    'similarity index 100%',
    'rename from old name.js',
    'rename to new name.js',
  ].join('\n'));
  assert.deepEqual(files.map((f) => [f.path, f.status]), [['gone.js', 'deleted'], ['new name.js', 'renamed']]);
});

test('only GitHub PR URLs reach gh', () => {
  assert.ok(PR_URL.test('https://github.com/acme/app/pull/42'));
  assert.ok(!PR_URL.test('--repo=x'));
  assert.ok(!PR_URL.test('https://github.com/acme/app/pull/42/files'));
});
