#!/usr/bin/env python3
"""Tests for hooks/bash-batch-press.py, over synthetic transcripts.

Run: python3 tests/test-bash-batch-press.py
"""

import json
import os
import subprocess
import sys
import tempfile

HOOK = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                    '..', 'hooks', 'bash-batch-press.py')

failures = []
tmp = tempfile.mkdtemp()


def transcript(turns):
    """turns: list of lists of (tool_name, command). Each block is its own line, as Claude Code
    writes them, sharing the turn's message.id."""
    path = os.path.join(tmp, f't{len(os.listdir(tmp))}.jsonl')
    with open(path, 'w') as f:
        f.write(json.dumps({'type': 'user', 'message': {'content': 'hi'}}) + '\n')
        for i, uses in enumerate(turns):
            for name, cmd in uses:
                block = {'type': 'tool_use', 'name': name, 'input': {'command': cmd}}
                f.write(json.dumps({'type': 'assistant',
                                    'message': {'id': f'm{i}', 'content': [block]}}) + '\n')
            f.write(json.dumps({'type': 'user', 'message': {'content': [{'type': 'tool_result'}]}}) + '\n')
    return path


def pressed(turns, env=None, subagent=False):
    full_env = dict(os.environ)
    full_env.pop('CLAUDE_BASH_BATCH_PRESS', None)
    full_env['HOME'] = tmp
    if env:
        full_env.update(env)
    payload = {'tool_name': 'Bash', 'session_id': 's', 'transcript_path': transcript(turns)}
    if subagent:
        payload['agent_id'] = 'a1'
    p = subprocess.run([sys.executable, HOOK], input=json.dumps(payload),
                       capture_output=True, text=True, env=full_env)
    return bool(p.stdout.strip())


def check(name, turns, want, **kw):
    if pressed(turns, **kw) != want:
        failures.append(f"{name}: expected {'press' if want else 'silence'}")


solo = lambda cmd: [('Bash', cmd)]
reads = [solo('git status'), solo('gh pr view 12'), solo('cd repo && git log -3')]

check('three solo read-only lookups', reads, True)
check('six solo read-only lookups', reads + reads, True)
check('four: not a multiple of the run', reads + [solo('ls')], False)
check('two solo lookups', reads[:2], False)
check('a build breaks the run', [reads[0], solo('npm test'), reads[1], reads[2]], False)
check('a batched turn breaks the run', [[('Bash', 'git status'), ('Bash', 'git diff')]] + reads[:2], False)
check('a Read breaks the run', [reads[0], [('Read', '')], reads[1], reads[2]], False)
check('gh api POST is not read-only', reads[:2] + [solo('gh api -X POST repos/x/y/issues')], False)
check('subagent exempt', reads, False, subagent=True)
check('escape hatch', reads, False, env={'CLAUDE_BASH_BATCH_PRESS': 'off'})

log = os.path.join(tmp, '.local/state/claude-skills/bash-batch-press.log')
if not os.path.exists(log) or len(open(log).read().splitlines()) != 2:
    failures.append('log: expected one line per press (2)')

p = subprocess.run([sys.executable, HOOK], input='not json', capture_output=True, text=True)
if p.stdout.strip() or p.stderr.strip() or p.returncode:
    failures.append('malformed payload: expected silent exit 0')

if failures:
    print('\n'.join(failures))
    sys.exit(1)
print('bash-batch-press: all passed')
