#!/usr/bin/env python3
"""PreToolUse hook (Bash): deny `gh pr create` until the repo's `verify` passed on this exact code.

Why a gate and not prose: /iterate's verify step was instructions only, and on the busiest repo
measured, 23% of the last 40 merged PRs had a failed CI job (2026-11-08). The hook only asks
bin/verify-run whether HEAD's tree has a stamp; running the commands is that script's job.

Allowed without a stamp: a repo with no `verify` in its iterate config, `--help`/`--dry-run`,
`--repo` naming a different repo than the checkout, and any failure inside the gate itself, because
a broken gate must not stop every PR. Those failures are logged, as is every decision, to
~/.claude/verify-gate.log, so skips can be audited.

A session can't set this hook's environment from its command, so the per-PR override is a visible
prefix instead: VERIFY_GATE_SKIP="<reason>" gh pr create ...   (the reason is logged)

Escape hatch for the whole hook: CLAUDE_VERIFY_GATE=off.
Registered in ~/.claude/settings.json under PreToolUse, matcher "Bash".
"""

import json
import os
import re
import subprocess
import sys
import time

VERIFY_RUN = os.path.join(os.path.dirname(os.path.dirname(os.path.realpath(__file__))),
                          'bin', 'verify-run')

HEREDOC = re.compile(r'<<-?\s*[\'"]?(\w+)[\'"]?[^\n]*\n.*?\n\s*\1\b', re.S)
QUOTED = re.compile(r'"(?:[^"\\]|\\.)*"|\'[^\']*\'', re.S)
PR_CREATE = re.compile(r'(?:^|[\s;&|(])gh\s+pr\s+create\b([^;&|\n]*)')
SKIP = re.compile(r'\bVERIFY_GATE_SKIP=(\S+)\s+gh\s+pr\s+create\b')
CD = re.compile(r'(?:^|[;&]\s*)cd\s+("[^"]+"|\'[^\']+\'|[^\s;&]+)\s*(?:&&|;)')
REPO_FLAG = re.compile(r'(?:^|\s)(?:-R|--repo)[=\s]+(\S+)')


def log(decision, cwd, detail=''):
    try:
        with open(os.path.expanduser('~/.claude/verify-gate.log'), 'a') as handle:
            handle.write(json.dumps({'at': int(time.time()), 'decision': decision, 'cwd': cwd,
                                     'detail': detail}) + '\n')
    except OSError:
        pass


def deny(reason):
    print(json.dumps({
        'hookSpecificOutput': {
            'hookEventName': 'PreToolUse',
            'permissionDecision': 'deny',
            'permissionDecisionReason': reason,
        }
    }))
    sys.exit(0)


def masked(text):
    """Blank out quoted text at equal length, so offsets still line up with the original."""
    return QUOTED.sub(lambda match: 'Q' * len(match.group()), text)


def target_dir(command, position, cwd):
    """The directory `gh` would run in, following the last `cd` before it."""
    directory = cwd
    for match in CD.finditer(command[:position]):
        path = os.path.expanduser(match.group(1).strip('"\''))
        directory = os.path.normpath(os.path.join(directory, path))
    return directory


def expected_repo(flags):
    match = REPO_FLAG.search(flags)
    if not match:
        return None
    return '/'.join(match.group(1).removesuffix('.git').rstrip('/').split('/')[-2:])


def main():
    if os.environ.get('CLAUDE_VERIFY_GATE') == 'off':
        return
    try:
        payload = json.load(sys.stdin)
    except Exception:
        return
    command = HEREDOC.sub(' ', (payload.get('tool_input') or {}).get('command') or '')
    code = masked(command)
    found = PR_CREATE.search(code)
    if not found:
        return
    flags = found.group(1)
    if re.search(r'--help\b|--dry-run\b', flags):
        return

    cwd = payload.get('cwd') or os.getcwd()
    directory = target_dir(command, found.start(), cwd)

    # Matched on the masked text, so the prefix counts only as code and never inside a PR body.
    skip = SKIP.search(code)
    if skip:
        log('skip', directory, command[skip.start(1):skip.end(1)].strip('"\''))
        return

    arguments = [VERIFY_RUN, '--check', '--dir', directory]
    repo = expected_repo(flags)
    if repo:
        arguments += ['--repo', repo]
    try:
        result = subprocess.run(arguments, capture_output=True, text=True, timeout=30)
    except Exception as error:
        log('error', directory, str(error))
        return
    status = result.stdout.strip()
    if result.returncode != 10:
        log('error' if result.returncode or status.startswith('error') else 'allow', directory,
            status or result.stderr.strip())
        return

    log('deny', directory, status)
    if payload.get('agent_id') or payload.get('agent_type'):
        how = 'Run it in the foreground with Bash timeout 600000.'
    else:
        how = 'Use Bash run_in_background: true if the suite is slow.'
    deny(f'[hooks/verify-gate.py] Denied: `verify` has not passed on exactly the code in HEAD '
         f'({status}). Run `{os.path.expanduser("~/.claude/bin/verify-run")}` from the repo, then '
         f'retry. {how} It hashes the files, so it can run before or after the commit, but '
         'any edit afterwards, or a stray untracked file when it ran, means running it again. '
         'If verify is broken for a reason unrelated to this PR, prefix the command with '
         'VERIFY_GATE_SKIP="<reason>" and state that reason in the PR body.')


if __name__ == '__main__':
    main()
