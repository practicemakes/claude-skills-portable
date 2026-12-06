'use strict';
// Plans (~/.claude/plans/*.md, and one folder down: plans/plex/*.md) and handoffs (~/.claude/handoffs/<project>/*.md),
// listed and read for the dashboard's markdown viewer. Read-only; a doc is
// addressed by its path under ~/.claude, and nothing outside those two folders
// can be read.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(os.homedir(), '.claude');
// plans/archive/<KEY>/ holds an epic's evidence — review passes, drafts — which
// its plan links by path (/plans §Keeping a plan readable). Readable, never listed.
// Any other folder under plans/ is a group of plans, listed under its name.
const ID_RE = /^(?:plans\/(?:archive\/[^/]+\/|[^/]+\/)?[^/]+|handoffs\/[^/]+\/[^/]+)\.md$/;
const MAX_BYTES = 2 * 1024 * 1024;

// `key: value` lines between leading `---` fences; the body is what follows.
function frontmatter(text) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!m) return { meta: {}, body: text };
  const meta = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([\w-]+):\s*(.*)$/);
    if (kv) meta[kv[1]] = kv[2].trim();
  }
  return { meta, body: text.slice(m[0].length) };
}

const heading = (body) => (body.match(/^#\s+(.+)$/m) || [])[1];

// Titles come from the first 4KB: frontmatter and the first heading sit there.
function head(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(4096);
    return buf.subarray(0, fs.readSync(fd, buf, 0, buf.length, 0)).toString('utf8');
  } finally {
    fs.closeSync(fd);
  }
}

function entry(root, id, kind, project) {
  const file = path.join(root, id);
  try {
    const st = fs.statSync(file);
    if (!st.isFile()) return null;
    const { meta, body } = frontmatter(head(file));
    const name = path.basename(id, '.md');
    // A plan goes by its file name: short, unique, and what sessions cite it by.
    // Its heading is often a sentence, kept for hover and search.
    const h = heading(body) || null;
    return { id, kind, project, name, title: kind === 'plan' ? name : meta.task || h || name, heading: h, status: meta.status || null, mtime: st.mtimeMs };
  } catch { return null; }
}

const mdFiles = (dir) => { try { return fs.readdirSync(dir).filter((f) => f.endsWith('.md')); } catch { return []; } };
const subdirs = (dir) => { try { return fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch { return []; } };

// Newest first.
function list(root = ROOT) {
  const out = [];
  for (const f of mdFiles(path.join(root, 'plans'))) out.push(entry(root, `plans/${f}`, 'plan', null));
  for (const d of subdirs(path.join(root, 'plans')).filter((d) => d !== 'archive')) {
    for (const f of mdFiles(path.join(root, 'plans', d))) out.push(entry(root, `plans/${d}/${f}`, 'plan', d));
  }
  for (const p of subdirs(path.join(root, 'handoffs'))) {
    for (const f of mdFiles(path.join(root, 'handoffs', p))) out.push(entry(root, `handoffs/${p}/${f}`, 'handoff', p));
  }
  return out.filter(Boolean).sort((a, b) => b.mtime - a.mtime);
}

// One doc's list entry by id, for a pinned doc while the list is shut. A
// repo's own markdown (an absolute path) is kind 'doc'; null once it's gone.
function info(id, root = ROOT) {
  if (typeof id !== 'string') return null;
  if (id.startsWith('/')) return /\.md$/i.test(id) ? entry('/', id, 'doc', null) : null;
  if (!ID_RE.test(id) || id.split('/').some((s) => s === '..' || s === '.')) return null;
  const parts = id.split('/');
  if (parts[0] === 'handoffs') return entry(root, id, 'handoff', parts[1]);
  return entry(root, id, 'plan', parts.length === 3 && parts[1] !== 'archive' ? parts[1] : null);
}

// null for anything that isn't a plan or handoff, including symlinks out.
function read(id, root = ROOT) {
  if (typeof id !== 'string' || !ID_RE.test(id) || id.split('/').some((s) => s === '..' || s === '.')) return null;
  try {
    const file = fs.realpathSync(path.join(root, id));
    const base = fs.realpathSync(path.join(root, id.split('/')[0]));
    if (!file.startsWith(base + path.sep)) return null;
    const st = fs.statSync(file);
    if (!st.isFile() || st.size > MAX_BYTES) return null;
    const { meta, body } = frontmatter(fs.readFileSync(file, 'utf8'));
    return { id, path: file, meta, body, mtime: st.mtimeMs };
  } catch { return null; }
}

const inside = (file, roots) => roots.some((r) => {
  try { const base = fs.realpathSync(r); return file.startsWith(base + path.sep); } catch { return false; }
});

// A markdown file a session names by path: absolute, or ~/ for home. Read only
// if it resolves (symlinks followed) inside one of `roots`, the directories
// Walter's sessions work in; a plan or handoff path reads as the doc it is.
function readPath(p, roots, root = ROOT, home = os.homedir()) {
  if (typeof p !== 'string' || !/\.md$/i.test(p)) return null;
  const abs = path.resolve(p.startsWith('~/') ? path.join(home, p.slice(2)) : p);
  if (!path.isAbsolute(p) && !p.startsWith('~/')) return null;
  try {
    const file = fs.realpathSync(abs);
    const claude = fs.realpathSync(root);
    if (file.startsWith(claude + path.sep)) return read(path.relative(claude, file).split(path.sep).join('/'), root);
    if (!inside(file, roots)) return null;
    const st = fs.statSync(file);
    if (!st.isFile() || st.size > MAX_BYTES) return null;
    const { meta, body } = frontmatter(fs.readFileSync(file, 'utf8'));
    return { id: file, path: file, meta, body, mtime: st.mtimeMs };
  } catch { return null; }
}

// A picture, PDF or page a session names by path (a mockup, a render, a
// research note's chart), opened as itself in a tab: its real path and type,
// on the same rule as readPath. null for anything else.
const FILE_TYPES = { svg: 'image/svg+xml', png: 'image/png', pdf: 'application/pdf', html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8' };
function filePath(p, roots, home = os.homedir()) {
  const type = typeof p === 'string' && FILE_TYPES[(p.match(/\.(\w+)$/) || [])[1]?.toLowerCase()];
  if (!type || (!path.isAbsolute(p) && !p.startsWith('~/'))) return null;
  try {
    const file = fs.realpathSync(path.resolve(p.startsWith('~/') ? path.join(home, p.slice(2)) : p));
    const st = fs.statSync(file);
    return inside(file, roots) && st.isFile() ? { path: file, type, size: st.size } : null;
  } catch { return null; }
}

module.exports = { list, info, read, readPath, filePath, frontmatter };
