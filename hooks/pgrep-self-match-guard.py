#!/usr/bin/env python3
"""PreToolUse hook (Bash): deny `pgrep -f` / `pkill -f` run through a remote shell, where the
pattern matches the shell that is running it.

Why: `-f` matches against every process's full command line, and Linux (procps) pgrep excludes only
itself. Under `ssh host '… pgrep -f "rsync -a" …'` the remote `bash -c` carries the pattern in its own
argv, so pgrep always finds it. In 2026-10-18 (research, Cinema disk4) this caused two failures. A
`while pgrep -f "rsync -a --info=progress2"; do sleep 30; done` waiter never exited, so the copy
finished at 16:45 with no notification and the user had to ask. Then `pkill -f "while pgrep -f"`,
sent to clean it up, killed its own ssh session. macOS (BSD) pgrep also excludes its ancestors, so
a local call through the Bash tool is safe, and this hook leaves local calls alone. Scope at the
time: 9 remote calls in 2,948 transcripts. It's rare, but when it fires the wait hangs or the kill
takes out its own session.

Denied (Bash only): `pgrep`/`pkill` with `-f`/`--full` that comes after `ssh`,
`docker|podman|kubectl|lxc exec` in the same command, and is part of the remote command's argv.

Allowed:
  * the bracket trick: `pgrep -f "[r]sync -a"` (the regex can't match its own text)
  * `pgrep -x rsync` (exact process name, never argv)
  * a script fed through a heredoc (`ssh host 'bash -s' <<'EOF' … EOF`). It arrives on stdin, so no
    argv carries the pattern.
  * prose: quoted text and heredocs in `git commit` / `gh pr|issue` calls

Applies to subagents too. Escape hatch: CLAUDE_PGREP_GUARD=off.
Registered in ~/.claude/settings.json under PreToolUse, matcher "Bash" (install.sh).
"""

import json
import os
import re
import sys

HEREDOC = re.compile(r'<<-?\s*[\'"]?(\w+)[\'"]?[^\n]*\n.*?\n\s*\1\b', re.S)
QUOTED = re.compile(r'"(?:[^"\\]|\\.)*"|\'[^\']*\'', re.S)
PROSE_CMD = re.compile(r'\bgit\s+commit\b|\bgh\s+(?:pr|issue|release)\b')
WRAPPER = re.compile(r'\bssh\b|\b(?:docker|podman|kubectl|lxc)\s+(?:compose\s+)?exec\b')
PG = re.compile(r'\b(?:pgrep|pkill)\b([^|;&\n]*)')
# options that take a separate argument, so the token after them is not the pattern
TAKES_ARG = {'-u', '-U', '-g', '-G', '-P', '-s', '-t', '-F', '-J', '-c', '--signal', '--uid',
             '--euid', '--group', '--parent', '--session', '--terminal', '--pidfile', '--ns'}


def self_matches(args):
    """True if `pgrep|pkill <args>` uses -f with a pattern that isn't bracket-escaped."""
    toks = args.split()
    full, pattern, i = False, None, 0
    while i < len(toks):
        t = toks[i]
        if t == '--full' or re.fullmatch(r'-[A-Za-z]*f[A-Za-z]*', t):
            full = True
        if t in TAKES_ARG:
            i += 2
            continue
        if t.startswith('-'):
            i += 1
            continue
        pattern = t
        break
    if not full or pattern is None:
        return False
    return not pattern.lstrip('\\"\'').startswith('[')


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
    if os.environ.get('CLAUDE_PGREP_GUARD') == 'off':
        return
    try:
        payload = json.load(sys.stdin)
    except Exception:
        return
    cmd = (payload.get('tool_input') or {}).get('command') or ''
    # A heredoc body is stdin, never argv, so it can't self-match.
    cmd = HEREDOC.sub(' ', cmd)
    if PROSE_CMD.search(cmd):
        cmd = QUOTED.sub("''", cmd)
    w = WRAPPER.search(cmd)
    if not w:
        return
    for m in PG.finditer(cmd, w.end()):
        if self_matches(m.group(1)):
            deny('[hooks/pgrep-self-match-guard.py] Denied: `pgrep -f`/`pkill -f` inside a remote '
                 'command matches the remote shell itself (Linux pgrep only excludes itself, and '
                 'the `bash -c` running it has the pattern in its argv). A `while pgrep -f` waiter '
                 'never exits, and a `pkill -f` kills its own session. Use one of: '
                 '`pgrep -x <procname>` (exact name), the bracket trick `pgrep -f "[r]sync -a"`, '
                 'a PID saved at launch (`cmd & echo $! > /tmp/x.pid`, then `kill -0 $(cat /tmp/x.pid)`), '
                 "or feed the script through a heredoc (`ssh host 'bash -s' <<'EOF'`). "
                 '(Escape hatch: CLAUDE_PGREP_GUARD=off.)')


if __name__ == '__main__':
    main()
