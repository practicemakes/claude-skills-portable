#!/usr/bin/env python3
"""PreToolUse hook (Agent): deny a dispatch whose model breaks the routing rule in CLAUDE.md.

Why: the rule is "every Explore passes model: haiku; Sonnet on an Explore, or an explicit Opus,
carries a one-clause reason in the description ("sonnet: ..." / "opus: ...")". It is stated in
the global CLAUDE.md and did not hold: 100 of 327 Explore dispatches 09-22..10-29 skipped haiku,
77 of 198 (39%) after the Opus fix of 10-13, and 38 in the last 7 days, none with a reason. The
Opus half did stick (Opus subagent spend fell from $344 in 09-22..10-12 to about $4 after), so
this enforces the half that didn't and keeps the Opus half from drifting back.

Denied (Agent only; fork is exempt, since it ignores the model):
  * subagent_type Explore with no model (it inherits this thread's, usually Opus)
  * subagent_type Explore with model sonnet and no "sonnet:" reason in the description
  * any model opus with no "opus:" reason in the description

Applies to subagents too. Escape hatch: CLAUDE_AGENT_MODEL_GUARD=off.
Registered in ~/.claude/settings.json under PreToolUse, matcher "Agent" (install.sh).
"""

import json
import os
import re
import sys


def deny(reason):
    print(json.dumps({
        'hookSpecificOutput': {
            'hookEventName': 'PreToolUse',
            'permissionDecision': 'deny',
            'permissionDecisionReason': reason,
        }
    }))
    sys.exit(0)


def has_reason(description, tier):
    return re.match(rf'\s*{tier}\s*:\s*\S', description or '', re.I) is not None


def main():
    if os.environ.get('CLAUDE_AGENT_MODEL_GUARD') == 'off':
        return
    try:
        payload = json.load(sys.stdin)
    except Exception:
        return
    inp = payload.get('tool_input') or {}
    kind = (inp.get('subagent_type') or '').strip()
    model = (inp.get('model') or '').strip().lower()
    desc = inp.get('description') or ''
    if kind == 'fork':
        return
    tag = '[hooks/agent-model-guard.py] Denied: '
    tail = (' Re-dispatch with the fix; the rule is in the global CLAUDE.md ("Match the subagent\'s '
            'model to the task"). (Escape hatch: CLAUDE_AGENT_MODEL_GUARD=off.)')
    if model == 'opus' and not has_reason(desc, 'opus'):
        deny(tag + 'model "opus" needs a one-clause reason at the start of the description, '
             'e.g. "opus: security review of the auth change". With no reason, use sonnet.' + tail)
    if kind == 'Explore':
        if not model:
            deny(tag + 'an Explore dispatch with no model inherits this thread\'s (usually Opus). '
                 'Pass model: "haiku".' + tail)
        if model == 'sonnet' and not has_reason(desc, 'sonnet'):
            deny(tag + 'Sonnet on an Explore is an override and needs a reason at the start of the '
                 'description, e.g. "sonnet: judge which call sites are dead". With no reason, '
                 'pass model: "haiku".' + tail)


if __name__ == '__main__':
    main()
