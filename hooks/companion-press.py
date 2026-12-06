#!/usr/bin/env python3
"""Stop hook: when a turn ends by handing the user a command in a form they can't use, send it back
once to be rewritten as a companion-shell script.

Why: the user runs these commands in a Walter companion shell, often from a phone, and can't paste
output back from that pane. /iterate Step 14.2b asked for a `/tmp/<key>/run.sh` that saves its
output, but only for a post-release check after a denied prod read. Through 2026-10-26 the user
still had to ask for a runnable form at least nine times, in /iterate peers, orchestrators and
ad-hoc sessions: a token to create before merge (10-20), stage scripts given as `! cmd` lines
(10-16), a cutover (10-17), an interactive `firebase login --reauth` (10-26), and an orchestrator
that said "Still yours from earlier: the two publishTermsVersion commands" without giving them
(10-26). That's prose losing to momentum at the end of a turn, so this presses at the end of a turn.

Pressed (on the turn's last assistant text only; earlier text has scrolled away):
  bang     a `! cmd` line or inline `! cmd`, the session-local form the user doesn't want
  bare     a shell code block with commands for the user, and no `bash /tmp/<slug>/run.sh` line
  pointer  "the command is in …", "hasn't run yet", "yours from earlier" with no run line
  missing  a `bash /tmp/<slug>/run.sh` line whose script doesn't exist, or saves no out.txt
  buried   a run line that isn't in the message's last code block

Once per turn: on the re-stop `stop_hook_active` is set and this passes, so a false positive costs
one short turn. Escape hatch: CLAUDE_COMPANION_PRESS=off.
Registered in ~/.claude/settings.json under Stop (install.sh).
"""

import json
import os
import re
import sys

FENCE = re.compile(r'^```([\w+-]*)[^\n]*\n(.*?)^```', re.S | re.M)
SHELL_LANGS = {'', 'bash', 'sh', 'shell', 'zsh', 'console', 'terminal'}
RUN_LINE = re.compile(r'bash (/tmp/[A-Za-z0-9._-]+/run\.sh)')
BANG_LINE = re.compile(r'^\s*!\s*[A-Za-z./~]', re.M)
BANG_INLINE = re.compile(r'`!\s?[A-Za-z./~][^`\s]*\s+[^`]+`')  # a command with arguments, not `! cmd` named in prose
CMD_LINE = re.compile(
    r'^\s*(?:\$\s+)?(?:cd|export|heroku|gcloud|gsutil|firebase|gh|git|psql|pg_dump|node|npx|npm|'
    r'yarn|pnpm|curl|kubectl|aws|docker|python3?|stripe|op|jq|redis-cli|mysql|sqlite3|ssh|scp|'
    r'brew|make|\./\S+|[A-Z_][A-Z0-9_]*=\S*)(?:\s|$)', re.M)
FOR_USER = re.compile(r'\byou\b|\byour\b|\brun (?:this|these|it|them)\b|\bcompanion\b|'
                      r'\bside terminal\b|\byours\b', re.I)
POINTER = re.compile(
    r"\b(?:command|script|query)s?\b[^.\n]{0,40}\b(?:is|are|sits?|lives?) in\b|"
    r"\b(?:yours|owed|owe)\b[^.\n]{0,60}\b(?:command|script)s?\b|"
    r"out\.txt`?[^.\n]{0,30}\b(?:doesn't|does not) exist|\bout\.txt`?[^.\n]{0,30}\bnot (?:been )?run", re.I)
MARKER = '# companion-run:'

HOW = ('Write it with ~/.claude/bin/companion-run, which saves the output where you can read it:\n'
       "  companion-run <slug> '<what it checks>' <<'EOF'\n  <commands>\n  EOF\n"
       'Use `interactive <cmd>` in the body for a login or prompt, and `secret VAR` for a '
       'passphrase or token. End your message with the line it prints, `bash /tmp/<slug>/run.sh`, '
       'as the last code block (with every other script still owed), then ask with AskUserQuestion '
       '(`Ran it` / `Skip`) and read the result with `companion-run --read <slug>`. '
       'If none of this is a command for the user to run, end the turn again unchanged.')


def final_text(payload):
    text = payload.get('last_assistant_message')
    if isinstance(text, str) and text.strip():
        return text
    path = payload.get('transcript_path') or ''
    try:
        with open(path, 'rb') as f:
            f.seek(0, 2)
            f.seek(max(0, f.tell() - 2_000_000))
            lines = f.read().decode('utf-8', 'ignore').splitlines()
    except OSError:
        return ''
    for line in reversed(lines):
        try:
            d = json.loads(line)
        except ValueError:
            continue
        if d.get('type') == 'user':
            content = (d.get('message') or {}).get('content')
            if isinstance(content, str) or any(
                    isinstance(c, dict) and c.get('type') == 'text' for c in content or []):
                return ''  # a real prompt with no assistant text after it
            continue
        if d.get('type') != 'assistant':
            continue
        parts = [c.get('text', '') for c in (d.get('message') or {}).get('content') or []
                 if isinstance(c, dict) and c.get('type') == 'text']
        if any(p.strip() for p in parts):
            return '\n'.join(parts)
    return ''


def problems(text):
    found = []
    fences = [(lang.lower(), body) for lang, body in FENCE.findall(text)]
    shell = [body for lang, body in fences if lang in SHELL_LANGS]
    runs = RUN_LINE.findall(text)

    if any(BANG_LINE.search(b) for b in shell) or BANG_INLINE.search(text):
        found.append('a `! cmd` line — the user runs commands in a companion shell, not here')
    elif not runs:
        bare = [b for b in shell if any('companion-run' not in m.group(0)
                                        for m in CMD_LINE.finditer(b))]
        if bare and FOR_USER.search(text):
            found.append('commands for the user with nothing that saves their output for you')
        elif POINTER.search(text):
            found.append('a pointer to a command the user still owes, instead of the command')
    for path in runs:
        try:
            with open(path) as f:
                head = f.read(400)
        except OSError:
            found.append(f'`bash {path}`, but that script does not exist')
            continue
        if MARKER not in head and 'out.txt' not in head:
            found.append(f'`{path}` saves no out.txt you can read back')
    if runs and fences and not RUN_LINE.search(fences[-1][1]):
        found.append('the run line is mid-message; it scrolls away, so make it the last code block')
    return found


def main():
    if os.environ.get('CLAUDE_COMPANION_PRESS') == 'off':
        return
    try:
        payload = json.load(sys.stdin)
    except ValueError:
        return
    if payload.get('stop_hook_active'):
        return
    found = problems(final_text(payload))
    if not found:
        return
    print(json.dumps({
        'decision': 'block',
        'reason': '[hooks/companion-press.py] Your message ends with ' + '; and '.join(found)
                  + '. ' + HOW + ' (Escape hatch: CLAUDE_COMPANION_PRESS=off.)',
    }))


if __name__ == '__main__':
    main()
