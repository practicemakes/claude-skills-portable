#!/usr/bin/env python3
"""PostToolUse hook (Bash): press for batching after a run of solo, read-only Bash turns.

Why: CLAUDE.md says two shell commands neither of which reads the other's output go in one
block. It did not move behaviour: 86% of main-thread Bash calls 09-22..10-29 were the only tool
in their turn (33,249 of 38,493), worse than the 75% of the 2026-08-22 baseline, and in the 7
days to 10-29 those solo turns carried $493, half of all spend. Each one is a full-context
re-read for one result.

Most solo Bash turns are fine: a build, then a fix, then a build again reads its own output. So
this counts only the narrow case where batching is almost always free, a run of solo turns
whose commands are all read-only lookups (git status/log/diff/show, gh pr/run view and checks,
ls, cat, grep, head, sed -n, ...). When the trailing run reaches RUN (3) it adds one line of
context, and again at every multiple of RUN. It never denies.

Main thread only: inside a subagent, transcript_path is the parent's, so a subagent's own run
is not observable from here (see context-press.sh). Every press is appended to
~/.local/state/claude-skills/bash-batch-press.log (ts, session, run), so an audit can check
whether the solo share moved after it shipped.

Escape hatch: CLAUDE_BASH_BATCH_PRESS=off. Registered under PostToolUse, matcher "Bash"
(install.sh).
"""

import json
import os
import re
import sys
import time

RUN = 3
TAIL_BYTES = 400_000
LOG = os.path.expanduser('~/.local/state/claude-skills/bash-batch-press.log')
READ_ONLY = re.compile(
    r'^\s*(?:cd\s+\S+\s*(?:;|&&)\s*)?'
    r'(?:git\s+(?:status|log|diff|show|branch|remote|rev-parse|ls-files|blame)\b'
    r'|gh\s+(?:pr|run|issue|repo)\s+(?:view|list|checks|diff)\b|gh\s+api\b(?!.*-X\s*(?:POST|PATCH|PUT|DELETE))'
    r'|(?:ls|cat|grep|rg|head|tail|wc|find|jq|stat|file|tree|which|pwd|echo)\b'
    r'|sed\s+-n\b)')


def tool_turns(path):
    """The tool_use blocks of each assistant turn in the transcript tail, oldest first.

    Content blocks of one turn are written as separate lines sharing message.id."""
    size = os.path.getsize(path)
    with open(path, 'rb') as f:
        f.seek(max(0, size - TAIL_BYTES))
        lines = f.read().decode('utf-8', 'replace').splitlines()[1:]
    order, turns = [], {}
    for line in lines:
        try:
            e = json.loads(line)
        except Exception:
            continue
        if e.get('type') != 'assistant':
            continue
        msg = e.get('message') or {}
        mid = msg.get('id')
        uses = [c for c in msg.get('content') or [] if isinstance(c, dict) and c.get('type') == 'tool_use']
        if not mid or not uses:
            continue
        if mid not in turns:
            order.append(mid)
            turns[mid] = []
        turns[mid].extend(uses)
    return [turns[m] for m in order]


def trailing_run(turns):
    n = 0
    for uses in reversed(turns):
        if len(uses) != 1 or uses[0].get('name') != 'Bash':
            break
        if not READ_ONLY.match((uses[0].get('input') or {}).get('command') or ''):
            break
        n += 1
    return n


def main():
    if os.environ.get('CLAUDE_BASH_BATCH_PRESS') == 'off':
        return
    try:
        payload = json.load(sys.stdin)
    except Exception:
        return
    if payload.get('agent_id'):
        return
    path = payload.get('transcript_path') or ''
    try:
        run = trailing_run(tool_turns(path))
    except Exception:
        return
    if run < RUN or run % RUN:
        return
    try:
        os.makedirs(os.path.dirname(LOG), exist_ok=True)
        with open(LOG, 'a') as f:
            f.write(f"{int(time.time())}\t{payload.get('session_id', '')}\t{run}\n")
    except Exception:
        pass
    print(json.dumps({
        'hookSpecificOutput': {
            'hookEventName': 'PostToolUse',
            'additionalContext': (
                f'[hooks/bash-batch-press.py] The last {run} turns were each one read-only Bash '
                'lookup. Each solo turn re-reads the whole context for one result. If you already '
                'know the next lookups, and none needs this one\'s output, send them together in '
                'one block, or chain them with `;`. Ignore this if the next command depends on '
                'this result.'),
        }
    }))


if __name__ == '__main__':
    main()
