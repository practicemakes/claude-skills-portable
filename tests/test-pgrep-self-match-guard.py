#!/usr/bin/env python3
"""Tests for hooks/pgrep-self-match-guard.py.

The deny cases are the two commands that failed on 2026-10-18. The allow cases are the fixes the
deny message tells you to use, so following that advice can never be denied in turn.

Run: python3 tests/test-pgrep-self-match-guard.py
"""

import json
import os
import subprocess
import sys

HOOK = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                    '..', 'hooks', 'pgrep-self-match-guard.py')

failures = []


def run(command, env=None, subagent=False):
    full_env = dict(os.environ)
    full_env.pop('CLAUDE_PGREP_GUARD', None)
    if env:
        full_env.update(env)
    payload = {'tool_name': 'Bash', 'tool_input': {'command': command}}
    if subagent:
        payload['agent_id'] = 'a1'
    p = subprocess.run([sys.executable, HOOK], input=json.dumps(payload),
                       capture_output=True, text=True, env=full_env)
    return not p.stdout.strip()


def check(name, command, want_allowed, **kw):
    if run(command, **kw) != want_allowed:
        failures.append(f"{name}: expected {'allow' if want_allowed else 'deny'}")


# --- deny: the two real failures, plus close variants
check('waiter over ssh',
      "ssh nas 'while pgrep -f \"rsync -a --info=progress2\" >/dev/null; do sleep 30; done'",
      False)
check('pkill over ssh', "ssh nas 'pkill -f \"while pgrep -f\" ; echo done'", False)
check('combined flags', "ssh -o X=1 host 'pgrep -af myjob'", False)
check('--full', "ssh host 'pkill --full worker.py'", False)
check('docker exec sh -c', "docker exec web sh -c 'pgrep -f gunicorn || start'", False)
check('kubectl exec', "kubectl exec pod -- sh -c 'pkill -f celery'", False)
check('subagent too', "ssh host 'pgrep -f job'", False, subagent=True)
check('option with arg before pattern', "ssh host 'pgrep -u root -f backup.sh'", False)

# --- allow: the fixes the message recommends
check('bracket trick', "ssh nas 'while pgrep -f \"[r]sync -a\" >/dev/null; do sleep 30; done'",
      True)
check('bracket unquoted', "ssh host 'pgrep -f [m]yjob'", True)
check('-x exact name', "ssh nas 'pgrep -x rsync'", True)
check('pid file', "ssh host 'kill -0 $(cat /tmp/x.pid)'", True)
check('heredoc stdin',
      "ssh nas 'bash -s' <<'EOF'\nwhile pgrep -f \"rsync -a\"; do sleep 30; done\nEOF", True)

# --- allow: local (macOS pgrep excludes ancestors), and prose
check('local pgrep -f', 'pgrep -f "rsync -a" && echo running', True)
check('pgrep before ssh', 'pgrep -f tunnel || ssh -fN host', True)
check('commit message prose',
      'git commit -m "guard: ssh host \'pgrep -f x\' self-matches"', True)
check('commit heredoc prose',
      "git commit -F- <<'EOF'\nssh nas 'pgrep -f x' hung\nEOF", True)
check('no -f', "ssh host 'pgrep rsync'", True)

# --- escape hatch
check('escape hatch', "ssh host 'pgrep -f job'", True, env={'CLAUDE_PGREP_GUARD': 'off'})

if failures:
    print('FAIL\n  ' + '\n  '.join(failures))
    sys.exit(1)
print('ok — all pgrep-self-match-guard cases pass')
