#!/usr/bin/env python3
"""Tests for hooks/agent-model-guard.py.

The deny cases are the dispatch shapes the 2026-10-29 audit counted (Explore with no model or a
reasonless sonnet, opus with no reason). The allow cases are the fixes the deny message names.

Run: python3 tests/test-agent-model-guard.py
"""

import json
import os
import subprocess
import sys

HOOK = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                    '..', 'hooks', 'agent-model-guard.py')

failures = []


def allowed(tool_input, env=None):
    full_env = dict(os.environ)
    full_env.pop('CLAUDE_AGENT_MODEL_GUARD', None)
    if env:
        full_env.update(env)
    payload = {'tool_name': 'Agent', 'tool_input': tool_input}
    p = subprocess.run([sys.executable, HOOK], input=json.dumps(payload),
                       capture_output=True, text=True, env=full_env)
    return not p.stdout.strip()


def check(name, tool_input, want_allowed, **kw):
    if allowed(tool_input, **kw) != want_allowed:
        failures.append(f"{name}: expected {'allow' if want_allowed else 'deny'}")


def agent(kind, model=None, desc='find callers'):
    d = {'subagent_type': kind, 'description': desc, 'prompt': 'p'}
    if model:
        d['model'] = model
    return d


# --- deny
check('explore, no model', agent('Explore'), False)
check('explore, sonnet without reason', agent('Explore', 'sonnet'), False)
check('explore, opus without reason', agent('Explore', 'opus'), False)
check('general-purpose, opus without reason', agent('general-purpose', 'opus', 'review diff'), False)
check('sonnet: prefix on an opus dispatch', agent('general-purpose', 'opus', 'sonnet: x'), False)
check('reason with nothing after it', agent('Explore', 'sonnet', 'sonnet:'), False)

# --- allow
check('explore, haiku', agent('Explore', 'haiku'), True)
check('explore, sonnet with reason', agent('Explore', 'sonnet', 'sonnet: judge dead code'), True)
check('explore, sonnet with reason, any case', agent('Explore', 'sonnet', 'Sonnet: judge'), True)
check('opus with reason', agent('general-purpose', 'opus', 'opus: security review'), True)
check('general-purpose, sonnet', agent('general-purpose', 'sonnet'), True)
check('general-purpose, no model', agent('general-purpose'), True)
check('fork, no model', agent('fork'), True)
check('escape hatch', agent('Explore'), True, env={'CLAUDE_AGENT_MODEL_GUARD': 'off'})

p = subprocess.run([sys.executable, HOOK], input='not json', capture_output=True, text=True)
if p.stdout.strip() or p.stderr.strip() or p.returncode:
    failures.append('malformed payload: expected silent exit 0')

if failures:
    print('\n'.join(failures))
    sys.exit(1)
print('agent-model-guard: all passed')
