#!/usr/bin/env python3
"""Tests for bin/verify-run and hooks/verify-gate.py, in throwaway repos under a throwaway HOME.

Run: python3 tests/test-verify-gate.py
"""

import json
import os
import subprocess
import sys
import tempfile

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
HOOK = os.path.join(ROOT, 'hooks', 'verify-gate.py')
RUNNER = os.path.join(ROOT, 'bin', 'verify-run')

failures = []
scratch = tempfile.mkdtemp()
home = os.path.join(scratch, 'home')
os.makedirs(os.path.join(home, '.claude'))
ENV = dict(os.environ, HOME=home, GIT_CONFIG_GLOBAL='/dev/null', GIT_AUTHOR_NAME='t',
           GIT_AUTHOR_EMAIL='t@t', GIT_COMMITTER_NAME='t', GIT_COMMITTER_EMAIL='t@t')
ENV.pop('CLAUDE_VERIFY_GATE', None)


def sh(args, cwd):
    subprocess.run(args, cwd=cwd, env=ENV, check=True, capture_output=True)


def write(repo, name, content):
    path = os.path.join(repo, name)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, 'w') as handle:
        handle.write(content)


def make_repo(name, slug, commands, commit_config=True):
    repo = os.path.join(scratch, name)
    os.makedirs(repo)
    sh(['git', 'init', '-q', '-b', 'main'], repo)
    sh(['git', 'remote', 'add', 'origin', f'git@github.com:{slug}.git'], repo)
    write(repo, 'a.txt', 'one\n')
    if commands is not None:
        body = 'verify:\n  ' + slug + ':\n' + ''.join(f'    - {c}\n' for c in commands)
        write(repo, '.claude/iterate.config.md', '# config\n' + body + 'other: 1\n')
    if not commit_config:
        write(repo, '.git/info/exclude', '.claude/\n')
    sh(['git', 'add', '-A'], repo)
    sh(['git', 'commit', '-qm', 'init'], repo)
    return repo


def verify(repo):
    return subprocess.run([sys.executable, RUNNER], cwd=repo, env=ENV, capture_output=True,
                          text=True)


def commit(repo, message='c'):
    sh(['git', 'add', '-A'], repo)
    sh(['git', 'commit', '-qm', message], repo)


def allowed(command, cwd, env=None, subagent=False):
    payload = {'tool_name': 'Bash', 'tool_input': {'command': command}, 'cwd': cwd}
    if subagent:
        payload['agent_id'] = 'a1'
    p = subprocess.run([sys.executable, HOOK], input=json.dumps(payload), capture_output=True,
                       text=True, env=dict(ENV, **(env or {})))
    return not p.stdout.strip()


def expect(name, actual, wanted):
    if actual != wanted:
        failures.append(f'{name}: got {actual!r}, wanted {wanted!r}')


PR = 'gh pr create --title x --body y'

repo = make_repo('app', 'acme/app', ['true'])
expect('no stamp denies', allowed(PR, repo), False)
expect('draft is gated too', allowed('gh pr create --draft', repo), False)
expect('--help is not gated', allowed('gh pr create --help', repo), True)
expect('--dry-run is not gated', allowed(PR + ' --dry-run', repo), True)
expect('other commands pass', allowed('git status', repo), True)
expect('described in a quoted message', allowed('git commit -m "gh pr create"', repo), True)
expect('described in a heredoc',
       allowed("git commit -F- <<'EOF'\ngh pr create\nEOF", repo), True)
expect('off switch', allowed(PR, repo, env={'CLAUDE_VERIFY_GATE': 'off'}), True)
expect('a different --repo is not gated', allowed(PR + ' -R acme/other', repo), True)
expect('the same --repo is gated', allowed(PR + ' --repo acme/app', repo), False)

expect('verify passes', verify(repo).returncode, 0)
expect('clean tree verified allows', allowed(PR, repo), True)
expect('subagent allowed too', allowed(PR, repo, subagent=True), True)

write(repo, 'a.txt', 'two\n')
write(repo, 'new.txt', 'untracked\n')
expect('verify before commit passes', verify(repo).returncode, 0)
commit(repo)
expect('verify before commit still matches after it', allowed(PR, repo), True)

write(repo, 'a.txt', 'three\n')
commit(repo)
expect('edit after verify denies', allowed(PR, repo), False)

outside = os.path.join(scratch, 'home')
expect('cd into the repo is followed', allowed(f'cd {repo} && {PR}', outside), False)
expect('cd is followed when quoted', allowed(f'cd "{repo}" && {PR}', outside), False)
expect('skip prefix allows', allowed(f'VERIFY_GATE_SKIP="flaky infra" {PR}', repo), True)
with open(os.path.join(home, '.claude', 'verify-gate.log')) as handle:
    expect('skip reason logged', 'flaky infra' in handle.read(), True)
expect('skip named only in the body does not bypass',
       allowed('gh pr create --body "VERIFY_GATE_SKIP=x gh pr create"', repo), False)

failing = make_repo('failing', 'acme/failing', ['true', 'echo boom-output; exit 7', 'touch ran'])
result = verify(failing)
expect('failing verify exits 1', result.returncode, 1)
expect('failure shows the tail', 'boom-output' in result.stdout, True)
expect('stops at the first failure', os.path.exists(os.path.join(failing, 'ran')), False)
expect('failed verify stays denied', allowed(PR, failing), False)

mutating = make_repo('mutating', 'acme/mutating', ['echo x >> a.txt'])
expect('tree-changing verify exits 3', verify(mutating).returncode, 3)
expect('tree-changing verify is not stamped', allowed(PR, mutating), False)

plain = make_repo('plain', 'acme/plain', None)
expect('no config is not gated', allowed(PR, plain), True)
expect('no config has nothing to run', verify(plain).returncode, 2)
expect('non-repo directory fails open', allowed(PR, outside), True)

parsed = make_repo('parsed', 'acme/parsed', [
    'cd sub && echo ok > /dev/null || true   # trailing comment',
    'test "$(pwd)" = "$(git rev-parse --show-toplevel)"',
])
expect('comments stripped, each command starts at the top', verify(parsed).returncode, 0)

main_checkout = make_repo('wt-main', 'acme/wt', ['true'], commit_config=False)
worktree = os.path.join(scratch, 'wt-branch')
sh(['git', 'worktree', 'add', '-q', '-b', 'feature', worktree], main_checkout)
expect('worktree uses the main checkout config', allowed(PR, worktree), False)
expect('worktree verify passes', verify(worktree).returncode, 0)
expect('worktree verified allows', allowed(PR, worktree), True)

if failures:
    print('\n'.join(failures))
    sys.exit(1)
print('ok')
