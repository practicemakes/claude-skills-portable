#!/usr/bin/env python3
"""Tests for hooks/companion-press.py and bin/companion-run.

The press cases are trimmed from the messages the user had to answer with "give me the command for
the companion shell" (2026-10-16, 10-20, 10-26). The pass cases are what the press asks for, so
following it can never be pressed in turn, plus messages with code blocks that aren't for the user.

Run: python3 tests/test-companion-press.py
"""

import json
import os
import subprocess
import sys

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
HOOK = os.path.join(ROOT, 'hooks', 'companion-press.py')
TOOL = os.path.join(ROOT, 'bin', 'companion-run')
F = '```'

failures = []


def pressed(text, **extra):
    env = dict(os.environ)
    env.pop('CLAUDE_COMPANION_PRESS', None)
    payload = {'last_assistant_message': text, **extra}
    p = subprocess.run([sys.executable, HOOK], input=json.dumps(payload),
                       capture_output=True, text=True, env=env)
    return bool(p.stdout.strip())


def check(name, text, want, **extra):
    if pressed(text, **extra) != want:
        failures.append(f"{name}: expected {'press' if want else 'pass'}")


# A real companion-run script, so the run-line cases point at something that exists.
subprocess.run([TOOL, 'test-companion-press', 'fixture'], input='echo hi\n',
               capture_output=True, text=True, check=True)
os.makedirs('/tmp/test-companion-hand', exist_ok=True)
with open('/tmp/test-companion-hand/run.sh', 'w') as f:
    f.write('#!/usr/bin/env bash\necho hi\n')
GOOD = 'bash /tmp/test-companion-press/run.sh'

# --- press: the real misses
check('bang lines (10-16)',
      f"**RMM-311 on stage:**\n{F}\n! cd server/firebase && node scripts/census.mjs\n{F}\n"
      "It should report 0 accruing.", True)
check('bare token setup (10-20)',
      "Before the first scheduled run you need to create a read-only Heroku token:\n"
      f"{F}\nheroku authorizations:create --scope read\ngh secret set TOKEN -R o/r\n{F}\n\n"
      "Next: clear this session", True)
check('interactive login, bare (10-26)',
      f"**To continue,** run this in your side terminal; it's interactive:\n{F}\n"
      f"cd server/firebase && firebase login --reauth\n{F}\n\nThen tell me it's done.", True)
check('pointer to PR body (10-26 orchestrator)',
      "2. **The prod census.** The command is in PR #1403's \"Before release\" section.\n"
      f"{F}\nKEY      peer     PR     state\nRMM-294  rmm-294  #1403  merged\n{F}\n"
      "Still yours from earlier: the two `publishTermsVersion` commands.\n\nClear: rmm-294", True)
check('out.txt pointer (10-26 peer)',
      "- **The prod duplicate count.** It hasn't run yet; `/tmp/ACME-123/out.txt` still doesn't "
      "exist.\n\nTell me which fixes to apply.", True)
check('inline bang', "Run `! gh auth login` and tell me when it's done.", True)
check('run line to a missing script', f"{F}\nbash /tmp/test-companion-nope/run.sh\n{F}", True)
check('script that saves nothing', f"{F}\nbash /tmp/test-companion-hand/run.sh\n{F}", True)
check('run line buried mid-message',
      f"Run in a companion shell:\n{F}\n{GOOD}\n{F}\n{F}\nKEY  PR\nA-1  #2\n{F}", True)

# --- pass: what the press asks for, and code that isn't for the user
check('compliant end', f"Prod count is owed.\n\nRun in a companion shell:\n{F}\n{GOOD}\n{F}\n\n"
      "Next: I'll read the output when you pick Ran it.", False)
check('orchestrator table only',
      f"{F}\nKEY      peer     PR     state\nRMM-305  rmm-305  #1402  review\n{F}\n\n"
      "Waiting on: rmm-305", False)
check('kotlin snippet', f"The fix:\n{F}kotlin\nval x = repo.findAll()\n{F}\nYou can see it in #418.",
      False)
check('commands I ran, no "you"',
      f"Ran the suite:\n{F}\n./gradlew test\n{F}\nAll 412 passed.", False)
check('a test that hasn\'t run', "Card token read-back hasn't been run against real Stripe, so you "
      "should smoke-test it on DEV.", False)
check('owed table row', "| ACME-124 | be#373 | merged; post-deploy items still owed |", False)
check('reported a read result', "I read `/tmp/ACME-123/out.txt`: 0 duplicates. EXIT=0.", False)
check('naming the form in prose', 'Commands come as companion-run scripts, not `! cmd` lines.', False)
check('prose bang then another span',
      'It ends with a `! cmd`, bare commands, or a pointer.\n- `companion-run --read` checks it.', False)
check('no text', '', False)
check('re-stop passes', f"{F}\n! gh auth login\n{F}", False, stop_hook_active=True)

env = dict(os.environ, CLAUDE_COMPANION_PRESS='off')
p = subprocess.run([sys.executable, HOOK], input=json.dumps(
    {'last_assistant_message': f"{F}\n! gh auth login\n{F}"}), capture_output=True, text=True, env=env)
if p.stdout.strip():
    failures.append('escape hatch: expected pass')

# --- the transcript fallback when the payload has no last_assistant_message
tpath = '/tmp/test-companion-press/transcript.jsonl'
with open(tpath, 'w') as f:
    for d in ({'type': 'user', 'message': {'content': 'do it'}},
              {'type': 'assistant', 'message': {'content': [
                  {'type': 'text', 'text': f"You need to run:\n{F}\nheroku login\n{F}"}]}},
              {'type': 'assistant', 'message': {'content': [{'type': 'tool_use', 'name': 'X'}]}}):
        f.write(json.dumps(d) + '\n')
p = subprocess.run([sys.executable, HOOK], input=json.dumps({'transcript_path': tpath}),
                   capture_output=True, text=True)
if not p.stdout.strip():
    failures.append('transcript fallback: expected press')

# --- companion-run: settles, reads back, keeps secrets out of out.txt
r = subprocess.run(['bash', '/tmp/test-companion-press/run.sh'], capture_output=True, text=True)
rd = subprocess.run([TOOL, '--read', 'test-companion-press'], capture_output=True, text=True)
if rd.returncode != 0 or '+ echo hi' not in rd.stdout or not rd.stdout.rstrip().endswith('EXIT=0'):
    failures.append(f'companion-run read: rc={rd.returncode} out={rd.stdout!r}')
subprocess.run([TOOL, 'test-companion-press', 'rewritten'], input='false\necho unreached\n',
               capture_output=True, text=True, check=True)
rd = subprocess.run([TOOL, '--read', 'test-companion-press'], capture_output=True, text=True)
if rd.returncode != 1:
    failures.append(f'companion-run: rewrite should leave nothing to read, rc={rd.returncode}')
subprocess.run(['bash', '/tmp/test-companion-press/run.sh'], capture_output=True, text=True)
out = open('/tmp/test-companion-press/out.txt').read()
if 'unreached' in out or not out.rstrip().endswith('EXIT=1'):
    failures.append(f'companion-run: should stop at the first failure, got {out!r}')

subprocess.run(['rm', '-rf', '/tmp/test-companion-press', '/tmp/test-companion-hand'])
if failures:
    print('FAIL\n  ' + '\n  '.join(failures))
    sys.exit(1)
print('ok')
