#!/usr/bin/env python3
"""Name a pane's Claude session after its work, and say what that work is.

  herdr-session-label.py PANE TICKET

Called by herdr-pane-metadata.sh when it is about to push, so it costs nothing
on a quiet pane. Prints one line, `topic<TAB>space<TAB>peer`, for the sidebar
tokens: the session's title when there is no ticket, else nothing; the space as
the last-resort placeholder when neither exists; and the session's peer name.

The peer name is what Claude Code calls the session when another session lists
its peers to message one (acme-df) — the folder plus two hex characters,
derived by Claude Code and unrelated to the Herdr name. Herdr never sees it, so
an orchestrator offering `acme-df` named nothing on screen. It is read
from the per-process record (~/.claude/sessions/<pid>.json) of the Claude Code
process this hook runs under.

On the way it fixes the two labels that made sessions hard to find:

- The agent name. Template and spawn names are counters (acme7, be1, cc1) and a
  `claude --resume` typed into a pane gets none, so the pane border said
  nothing. Such a session is renamed to its ticket key (acme-61) or, failing
  that, a slug of its title (herdr-one-session-per-project) — once, so the
  name doesn't drift with the title. A name this script gave is upgraded to
  the ticket when one arrives; a name anyone else gave is never touched.
- A stale `slot` pane label. --stop leaves it so --spawn can find the pane;
  only spawn cleared it, so a session resumed by hand ran under "slot".

The title is the terminal title, which Claude Code sets from the transcript's
ai-title; until it has one it reads "Claude Code", which names nothing.
"""

import json
import os
import pathlib
import re
import subprocess
import sys

CACHE = pathlib.Path(os.environ.get("TMPDIR", "/tmp")) / "herdr-pane-metadata"
SESSIONS = pathlib.Path.home() / ".claude" / "sessions"
NAME_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,31}$")
# acme7, be1, claude-control1, pair2-fe: a prefix and a counter, no topic.
COUNTER_RE = re.compile(r"^(?:[a-z][a-z-]*[a-z][0-9]+|pair[0-9]+-(?:be|fe))$")
DEFAULT_TITLES = {"", "claude code", "claude"}
TOPIC_MAX = 40


def meaningful(title):
    return (title or "").strip().lower() not in DEFAULT_TITLES


def slug(text, limit=32):
    # Herdr wants a letter first: 2026-04-05-stream-deck is stream-deck.
    s = re.sub(r"^[^a-z]+", "", re.sub(r"[^a-z0-9]+", "-", text.lower())).rstrip("-")
    if len(s) > limit:
        cut = s[:limit + 1]
        s = cut[:cut.rfind("-")] if "-" in cut else s[:limit]
    return s.strip("-")


def desired_name(name, ticket, title, ours):
    """The name to rename to, or None. `ours` is the name this script last gave."""
    want = ticket.lower() if ticket else (slug(title) if meaningful(title) else "")
    if not want or not NAME_RE.match(want) or want == name:
        return None
    if not name or COUNTER_RE.match(name):
        return want
    if name == ours and ticket:
        return want  # our title slug, now superseded by a ticket
    return None


def parent_of(pid):
    p = subprocess.run(["ps", "-o", "ppid=", "-p", str(pid)], capture_output=True, text=True, timeout=5)
    return int(p.stdout.strip() or 0)


def record_of(pid):
    try:
        return json.loads((SESSIONS / f"{pid}.json").read_text())
    except (OSError, ValueError):
        return None


def peer_name(pid, parent_of=parent_of, record_of=record_of, hops=8):
    """Claude Code's peer name for the session whose process is an ancestor of pid.

    The hook runs under the statusline, which runs under Claude Code, so the
    first ancestor with a session record is this pane's session — exact, where
    matching Herdr's session id would go stale on a dropped id.
    """
    for _ in range(hops):
        if pid <= 1:
            break
        rec = record_of(pid)
        if rec:
            return rec.get("name") or ""
        pid = parent_of(pid)
    return ""


def herdr(*args):
    p = subprocess.run(["herdr", *args], capture_output=True, text=True, timeout=10)
    if p.returncode != 0:
        raise RuntimeError(p.stderr.strip())
    return json.loads(p.stdout)["result"] if p.stdout.strip() else None


def main(pane, ticket):
    key = re.sub(r"[^A-Za-z0-9_-]", "_", pane)
    marker = CACHE / f"name-{key}"
    agent = herdr("agent", "get", pane)["agent"]
    title = agent.get("terminal_title_stripped") or ""
    name = agent.get("name") or ""

    mark = marker.read_text().strip() if marker.exists() else ""
    # The marker remembers the pane's name: one this script gave, or `=name`
    # for one someone else gave (a spawn's rmm-301, --name nw-orch). Herdr
    # drops a name when Claude cds into a subfolder (2026-10-16: nw-orch went
    # nameless 17s after a cd into server/firebase), so a nameless pane gets
    # the remembered name back. A bare `-` is the older mark, which kept no
    # name: it is forgotten, and the pane is named from its work like a new one.
    kept = mark[1:] if mark.startswith("=") else "" if mark == "-" else mark
    if not name and kept:
        try:
            herdr("agent", "rename", pane, kept)
            name = kept
        except RuntimeError:
            pass  # taken meanwhile: name it from its work below
    if not name and mark in ("-", f"={kept}"):
        mark = ""
    # A name given since (a Walter rename, or the older `-` mark's) is the one to keep.
    if mark and name and name != kept and not COUNTER_RE.match(name):
        mark = f"={name}"
        marker.write_text(mark)
    ours = "" if mark.startswith("=") or mark == "-" else mark
    if not mark or ticket:
        want = desired_name(name, ticket, title, ours)
        if want:
            for cand in [want] + [f"{want[:29]}-{i}" for i in range(2, 5)]:
                try:
                    herdr("agent", "rename", pane, cand)
                except RuntimeError:
                    continue  # taken; try the next suffix
                marker.write_text(cand)
                break
        elif not ours and name and not COUNTER_RE.match(name):
            marker.write_text(f"={name}")  # someone named it: keep it, and stop asking

    slot_checked = CACHE / f"slot-{key}"
    if not slot_checked.exists():
        pane_info = herdr("pane", "get", pane)["pane"]
        if pane_info.get("label") == "slot":
            herdr("pane", "rename", pane, "--clear")
        slot_checked.touch()

    topic = "" if ticket or not meaningful(title) else title
    if len(topic) > TOPIC_MAX:
        topic = topic[:TOPIC_MAX - 1].rstrip() + "…"
    space = ""
    if not ticket and not topic:
        ws = herdr("workspace", "get", agent["workspace_id"])
        space = ((ws or {}).get("workspace") or {}).get("label", "")
    try:
        peer = peer_name(os.getppid())
    except Exception:
        peer = ""
    print(f"{topic}\t{space}\t{peer}")


if __name__ == "__main__":
    try:
        CACHE.mkdir(parents=True, exist_ok=True)
        main(sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else "")
    except Exception:  # never fail a push over a label; the caller falls back
        pass
