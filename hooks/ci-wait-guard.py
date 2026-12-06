#!/usr/bin/env python3
"""PreToolUse hook (Bash): deny hand-rolled CI waits and point at bin/ci-wait.

Why a gate and not prose: 2026-09-06..27 transcripts held 318 hand-rolled CI poll loops against
2 uses of `gh pr checks --watch`, and the loops are what hung. Their match conditions rarely fired
early, so each ran its full fixed ceiling (15 min typical) while CI had long finished, and the user
re-prompted "still waiting?" before the background-task notification ever arrived. Separately,
`timeout 900 gh run watch …` exited 127 instantly: macOS ships no `timeout`, so the "wait" was a
no-op. Every one of those shapes is a model re-deriving a waiter per session; bin/ci-wait is
the one waiter, and this hook makes it the only one.

Denied (Bash only):
  * a loop that sleeps AND reads check/run state  (`sleep` + `gh pr checks|gh run view|list|
    statusCheckRollup`)                            -- the hang itself
  * `gh pr checks … --watch`                       -- exits early when no checks registered yet
  * `timeout`/`gtimeout` wrapping a `gh` call      -- 127 on macOS, a silent no-op wait

Not denied: one-shot `gh pr checks` snapshots, `gh run watch` (it exits on its own, and deploy
runs have no PR for ci-wait to follow), and review-comment polls (a different wait; iterate
Step 9 owns it).

Applies to subagents too -- they hung the same way -- but tells them to wait in the foreground,
since a subagent that ends its turn with a background task has no one guaranteed to wake it.

Escape hatch: CLAUDE_CI_WAIT_GUARD=off.
Registered in ~/.claude/settings.json under PreToolUse, matcher "Bash".
"""

import json
import os
import re
import sys

CI_WAIT = os.path.expanduser('~/.claude/bin/ci-wait')

SLEEP = re.compile(r'\bsleep\b')
CHECK_STATE = re.compile(r'\bgh\s+pr\s+checks\b|\bgh\s+run\s+(?:view|list)\b|statusCheckRollup')
CHECKS_WATCH = re.compile(r'\bgh\s+pr\s+checks\b[^|;&]*--watch\b')
TIMEOUT_GH = re.compile(r'\bg?timeout\s+(?:-\S+\s+)*\d+\S*\s+gh\b')
HEREDOC = re.compile(r'<<-?\s*[\'"]?(\w+)[\'"]?[^\n]*\n.*?\n\s*\1\b', re.S)
QUOTED = re.compile(r'"(?:[^"\\]|\\.)*"|\'[^\']*\'', re.S)


def deny(reason):
    print(json.dumps({
        'hookSpecificOutput': {
            'hookEventName': 'PreToolUse',
            'permissionDecision': 'deny',
            'permissionDecisionReason': reason,
        }
    }))
    sys.exit(0)


def main():
    if os.environ.get('CLAUDE_CI_WAIT_GUARD') == 'off':
        return
    try:
        payload = json.load(sys.stdin)
    except Exception:
        return
    cmd = (payload.get('tool_input') or {}).get('command') or ''
    # Match code, not prose: a commit message or PR body that *describes* a poll loop is not
    # one (the first live false positive was this hook's own commit message).
    cmd = HEREDOC.sub(' ', cmd)
    cmd = QUOTED.sub("''", cmd)

    if TIMEOUT_GH.search(cmd):
        why = '`timeout` does not exist on macOS, so this exits 127 at once and waits for nothing.'
    elif CHECKS_WATCH.search(cmd):
        why = '`gh pr checks --watch` exits early when no checks have registered yet.'
    elif SLEEP.search(cmd) and CHECK_STATE.search(cmd):
        why = ('hand-rolled CI poll loops run their whole ceiling instead of exiting when CI '
               'finishes -- that is the "still waiting?" hang.')
    else:
        return

    if payload.get('agent_id') or payload.get('agent_type'):
        how = (f'You are a subagent: run `{CI_WAIT} <pr> --max 9` in the FOREGROUND with Bash '
               'timeout 600000, and re-run it on exit 124. Do not background it -- nothing '
               'guarantees you get woken after your turn ends.')
    else:
        how = (f'Run `{CI_WAIT} <pr>` with Bash run_in_background: true, then END YOUR TURN '
               'without polling. It exits the moment CI is decided (0 green, 1 red with the '
               'failing check + link, 3 no checks, 4 PR closed, 124 --max hit) and the harness '
               're-invokes you with its one-line summary.')
    deny(f'[hooks/ci-wait-guard.py] Denied: {why} {how} '
         '(Escape hatch for a genuinely different wait: CLAUDE_CI_WAIT_GUARD=off.)')


if __name__ == '__main__':
    main()
