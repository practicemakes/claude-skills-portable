'use strict';
// What a finished session changed, for review on the dashboard: its PR's diff,
// else its directory's changes since the default branch. Sessions do their
// work in worktrees they reach by path, so the pane's directory is only the
// fallback; the PR is where the work is. Parsing is pure and tested.

const { execFile } = require('node:child_process');

// A diff past this is a review for the PR page, not a dashboard pane.
const MAX_DIFF = 1024 * 1024;
const PR_URL = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/;

// `ok` lists exit codes that still mean success: `git diff --no-index` exits 1
// when the files differ, which for a new file they always do.
function run(cmd, args, ok = [0]) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: 20000, maxBuffer: 4 * MAX_DIFF }, (err, stdout, stderr) => {
      if (err && !ok.includes(/** @type {number} */ (err.code))) reject(new Error((stderr || err.message).trim()));
      else resolve(stdout);
    });
  });
}

// `git diff` leaves out files git doesn't track yet, which in a review are often
// the point. Diffed against nothing, read-only: no `add -N` into the index.
const MAX_NEW = 50;
async function untracked(cwd) {
  const files = (await run('git', ['-C', cwd, 'ls-files', '--others', '--exclude-standard', '-z'])).split('\0').filter(Boolean);
  const out = [];
  for (const f of files.slice(0, MAX_NEW)) out.push(await run('git', ['-C', cwd, 'diff', '--no-index', '--', '/dev/null', f], [0, 1]).catch(() => ''));
  return out.join('');
}

// Uncommitted changes included either way. On a branch: everything since it
// left the default branch. On the default branch itself (trunk repos, which
// may sit far ahead of origin): only the commits made since the session began,
// which is this session's work plus any sibling's in the same checkout.
async function localDiff(cwd, startedMs) {
  const git = async (...a) => (await run('git', ['-C', cwd, ...a])) + (a[0] === 'diff' ? await untracked(cwd) : '');
  const name = cwd.replace(/^.*\/IdeaProjects\//, '');
  const base = (await git('rev-parse', '--abbrev-ref', 'origin/HEAD').catch(() => 'origin/main\n')).trim();
  const branch = (await git('rev-parse', '--abbrev-ref', 'HEAD')).trim();
  if (branch !== base.replace(/^origin\//, '')) {
    const mb = (await git('merge-base', 'HEAD', base).catch(() => 'HEAD\n')).trim();
    return { source: `${name} ${branch} since ${base}`, text: await git('diff', mb) };
  }
  const since = startedMs ? new Date(startedMs).toISOString() : null;
  const oldest = since ? (await git('rev-list', `--since=${since}`, 'HEAD')).trim().split('\n').filter(Boolean).pop() : null;
  const from = oldest ? (await git('rev-parse', '--verify', '-q', `${oldest}^`).catch(() => '')).trim() : '';
  return from
    ? { source: `${name} since this session started`, text: await git('diff', from) }
    : { source: `${name}, uncommitted`, text: await git('diff', 'HEAD') };
}

async function diffFor(row) {
  const { source, text } = row.pr && PR_URL.test(row.pr.url)
    ? { source: `PR #${row.pr.number}`, text: await run('gh', ['pr', 'diff', row.pr.url]) }
    : await localDiff(row.cwd, row.started);
  const truncated = text.length > MAX_DIFF;
  // Cut at a file boundary so no file shows half its hunks.
  const cut = truncated ? text.lastIndexOf('\ndiff --git', MAX_DIFF) : -1;
  return { source, truncated, files: parseDiff(truncated ? text.slice(0, cut > 0 ? cut : MAX_DIFF) : text) };
}

const unquote = (p) => p.replace(/^"|"$/g, '');

function parseDiff(text) {
  const files = [];
  let file = null;
  let hunk = null;
  let oldNo = 0;
  let newNo = 0;
  for (const line of text.split('\n')) {
    if (line.startsWith('diff --git ')) {
      const m = line.match(/^diff --git "?a\/(.+?)"? "?b\/(.+?)"?$/);
      file = { path: m ? m[2] : line.slice(11), status: 'modified', binary: false, hunks: [] };
      files.push(file);
      hunk = null;
      continue;
    }
    if (!file) continue;
    if (!hunk) {
      if (line.startsWith('new file')) file.status = 'added';
      else if (line.startsWith('deleted file')) file.status = 'deleted';
      else if (line.startsWith('rename to ')) { file.status = 'renamed'; file.path = unquote(line.slice(10)); }
      else if (line.startsWith('Binary files')) file.binary = true;
      else if (line.startsWith('+++ b/')) file.path = unquote(line.slice(6));
    }
    const h = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (h) {
      oldNo = Number(h[1]);
      newNo = Number(h[2]);
      hunk = { header: line, lines: [] };
      file.hunks.push(hunk);
      continue;
    }
    if (!hunk) continue;
    const kind = line[0];
    if (kind === '+') hunk.lines.push({ kind, text: line.slice(1), new: newNo++ });
    else if (kind === '-') hunk.lines.push({ kind, text: line.slice(1), old: oldNo++ });
    else if (kind === ' ') hunk.lines.push({ kind, text: line.slice(1), old: oldNo++, new: newNo++ });
    // `\ No newline at end of file` and the trailing blank line carry no content.
  }
  return files;
}

module.exports = { diffFor, parseDiff, PR_URL };
