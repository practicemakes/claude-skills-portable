'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const docs = require('./docs');

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-'));
  fs.mkdirSync(path.join(root, 'plans'));
  fs.mkdirSync(path.join(root, 'handoffs', 'proj'), { recursive: true });
  fs.writeFileSync(path.join(root, 'plans', 'ACME-1-thing.md'), '# The thing\n\nbody\n');
  fs.writeFileSync(path.join(root, 'plans', 'notes.txt'), 'not markdown');
  fs.mkdirSync(path.join(root, 'plans', 'archive', 'ACME-1'), { recursive: true });
  fs.writeFileSync(path.join(root, 'plans', 'archive', 'ACME-1', 'pass2.md'), '# Pass 2\n');
  fs.writeFileSync(path.join(root, 'handoffs', 'proj', '2026-10-01-x.md'), '---\nstatus: open\ntask: Do X\n---\n\n## Goal\n');
  fs.mkdirSync(path.join(root, 'plans', 'plex'), { recursive: true });
  fs.writeFileSync(path.join(root, 'plans', 'plex', '4k.md'), '# 4K list\n');
  fs.writeFileSync(path.join(root, 'secret.md'), 'nope');
  return root;
}

test('lists plans and handoffs with titles and status', () => {
  const root = fixture();
  const out = docs.list(root);
  assert.deepStrictEqual(out.map((d) => d.id).sort(), ['handoffs/proj/2026-10-01-x.md', 'plans/ACME-1-thing.md', 'plans/plex/4k.md']);
  assert.strictEqual(out.find((d) => d.id === 'plans/plex/4k.md').project, 'plex');
  assert.strictEqual(docs.read('plans/plex/4k.md', root).body.trim(), '# 4K list');
  const h = out.find((d) => d.kind === 'handoff');
  assert.strictEqual(h.title, 'Do X');
  assert.strictEqual(h.status, 'open');
  assert.strictEqual(h.project, 'proj');
  const plan = out.find((d) => d.id === 'plans/ACME-1-thing.md');
  assert.strictEqual(plan.title, 'ACME-1-thing');
  assert.strictEqual(plan.heading, 'The thing');
});

test('reads a doc split into frontmatter and body', () => {
  const d = docs.read('handoffs/proj/2026-10-01-x.md', fixture());
  assert.strictEqual(d.meta.status, 'open');
  assert.strictEqual(d.body.trim(), '## Goal');
});

test('an epic archive file reads by id and by full path, but is never listed', () => {
  const root = fixture();
  assert.strictEqual(docs.read('plans/archive/ACME-1/pass2.md', root).body.trim(), '# Pass 2');
  assert.strictEqual(docs.readPath(path.join(root, 'plans', 'archive', 'ACME-1', 'pass2.md'), [], root, root).id, 'plans/archive/ACME-1/pass2.md');
  assert.ok(!docs.list(root).some((d) => d.id.includes('archive')));
});

test('refuses anything outside plans and handoffs', () => {
  const root = fixture();
  fs.symlinkSync(path.join(root, 'secret.md'), path.join(root, 'plans', 'link.md'));
  for (const id of ['secret.md', '../secret.md', 'plans/../secret.md', 'handoffs/../secret.md', 'plans/notes.txt', 'plans/link.md', 'handoffs/proj/../../secret.md', 'plans/archive/../../secret.md', 'plans/other/ACME-1/pass2.md', 'plans/archive/a/b/c.md', null]) {
    assert.strictEqual(docs.read(id, root), null, String(id));
  }
});

test('a markdown path reads only inside a project directory', () => {
  const root = fixture();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'home-'));
  const repo = path.join(home, 'repo');
  fs.mkdirSync(path.join(repo, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'docs', 'a.md'), '---\nstatus: draft\n---\n# A\n');
  fs.writeFileSync(path.join(repo, 'notes.txt'), 'x');
  fs.writeFileSync(path.join(home, 'outside.md'), 'nope');
  fs.symlinkSync(path.join(home, 'outside.md'), path.join(repo, 'link.md'));
  const real = fs.realpathSync(path.join(repo, 'docs', 'a.md'));
  const d = docs.readPath(path.join(repo, 'docs', 'a.md'), [repo], root, home);
  assert.strictEqual(d.id, real);
  assert.strictEqual(d.meta.status, 'draft');
  assert.strictEqual(docs.readPath('~/repo/docs/a.md', [repo], root, home).id, real);
  assert.strictEqual(docs.readPath(path.join(repo, 'docs', '..', 'docs', 'a.md'), [repo], root, home).id, real);
  for (const p of [path.join(home, 'outside.md'), path.join(repo, 'link.md'), path.join(repo, 'notes.txt'), path.join(repo, '..', 'outside.md'), 'docs/a.md', path.join(repo, 'missing.md')]) {
    assert.strictEqual(docs.readPath(p, [repo], root, home), null, p);
  }
  // A plan by its full path is the plan, whichever roots.
  assert.strictEqual(docs.readPath(path.join(root, 'plans', 'ACME-1-thing.md'), [], root, home).id, 'plans/ACME-1-thing.md');
  assert.strictEqual(docs.readPath(path.join(root, 'secret.md'), [], root, home), null);
});

test('a picture, pdf or page reads as itself only inside a project directory', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'home-'));
  const repo = path.join(home, 'repo');
  fs.mkdirSync(path.join(repo, 'notes'), { recursive: true });
  for (const f of ['a.svg', 'b.PNG', 'c.pdf', 'd.html', 'e.md']) fs.writeFileSync(path.join(repo, 'notes', f), 'x');
  fs.writeFileSync(path.join(home, 'outside.png'), 'x');
  fs.symlinkSync(path.join(home, 'outside.png'), path.join(repo, 'link.png'));
  const real = (f) => fs.realpathSync(path.join(repo, 'notes', f));
  assert.deepStrictEqual(docs.filePath(path.join(repo, 'notes', 'a.svg'), [repo], home), { path: real('a.svg'), type: 'image/svg+xml', size: 1 });
  assert.strictEqual(docs.filePath('~/repo/notes/b.PNG', [repo], home).type, 'image/png');
  assert.strictEqual(docs.filePath(path.join(repo, 'notes', 'c.pdf'), [repo], home).type, 'application/pdf');
  assert.match(docs.filePath(path.join(repo, 'notes', 'd.html'), [repo], home).type, /^text\/html/);
  for (const p of [path.join(repo, 'notes', 'e.md'), path.join(home, 'outside.png'), path.join(repo, 'link.png'), 'notes/a.svg', path.join(repo, 'missing.png')]) {
    assert.strictEqual(docs.filePath(p, [repo], home), null, p);
  }
});

test('a pinned id gets its list entry, a repo doc its own, and a gone one nothing', () => {
  const root = fixture();
  for (const id of ['plans/plex/4k.md', 'handoffs/proj/2026-10-01-x.md']) {
    assert.deepStrictEqual(docs.info(id, root), docs.list(root).find((d) => d.id === id));
  }
  const repo = path.join(root, 'secret.md');
  assert.deepStrictEqual({ ...docs.info(repo, root), mtime: 0 }, { id: repo, kind: 'doc', project: null, name: 'secret', title: 'secret', heading: null, status: null, mtime: 0 });
  assert.strictEqual(docs.info('plans/gone.md', root), null);
  assert.strictEqual(docs.info('plans/../secret.md', root), null);
  assert.strictEqual(docs.info(path.join(root, 'plans', 'notes.txt'), root), null);
});
