#!/usr/bin/env python3
"""Walter — build Herdr spaces from a TOML template.

Replaces the hand-rolled shell launcher. A template describes spaces, tabs and
panes; this walks it and issues the matching `herdr` calls, reading every id
back out of the JSON responses rather than predicting them.

  ./scripts/herdr-spaces.py                          # ~/.config/walter/spaces.toml
  ./scripts/herdr-spaces.py --space pm               # just one space
  ./scripts/herdr-spaces.py --no-agents              # layout only
  ./scripts/herdr-spaces.py --ticket NW-471        # full-stack ticket space
  ./scripts/herdr-spaces.py --template mine.toml
  ./scripts/herdr-spaces.py --dry-run                # print the plan, touch nothing
  ./scripts/herdr-spaces.py --spawn acme --name acme-231 --prompt "/acme-iterate ACME-231"
  ./scripts/herdr-spaces.py --retire w4:pE           # close one session's pane
  ./scripts/herdr-spaces.py --clear w4:pE            # fresh context, same pane
  ./scripts/herdr-spaces.py --clear w4:pE --prompt "/acme-iterate ACME-231"  # ... and brief it
  ./scripts/herdr-spaces.py --restart w4:pE          # exit and restart Claude in the pane
  ./scripts/herdr-spaces.py --stop w4:pE             # exit Claude cleanly, then close its pane
  ./scripts/herdr-spaces.py --scale acme --to 3       # autoscale one project's sessions
  ./scripts/herdr-spaces.py --scale pm --by -1       # ... or relative to now
  ./scripts/herdr-spaces.py --status --json          # every project: sessions, idle, cap
  ./scripts/herdr-spaces.py --seed                   # one session in every project with none
  ./scripts/herdr-spaces.py --projects --json        # the project list from the template
  ./scripts/herdr-spaces.py --snapshot               # record live sessions, for --restore after a reboot
  ./scripts/herdr-spaces.py --restore                # resume the last boot's sessions

Building must run inside a Herdr pane; --spawn, --scale, --status and the
per-session actions only need the Herdr socket, so the dashboard and
orchestrating agents can call them.
"""

import argparse
import contextlib
import datetime
import fcntl
import glob
import itertools
import json
import math
import os
import pathlib
import re
import shlex
import subprocess
import sys
import time
import tomllib

REPO = pathlib.Path(__file__).resolve().parent.parent
# This machine's board lives outside the repo, so the repo ships only an example
# and /gear can write the real one. Mirrored by templatePath() in dashboard/server.js.
USER_TEMPLATE = pathlib.Path.home() / ".config" / "walter" / "spaces.toml"
EXAMPLE_TEMPLATE = REPO / "templates" / "spaces.example.toml"
DEFAULT_TEMPLATE = USER_TEMPLATE if USER_TEMPLATE.exists() else EXAMPLE_TEMPLATE
STATE = pathlib.Path.home() / ".local" / "state" / "walter"
RETIRED_LOG = STATE / "retired.jsonl"
BOARD_LOCK = STATE / "board.lock"
SNAPSHOTS = STATE / "snapshots"
CLAUDE_PROJECTS = pathlib.Path.home() / ".claude" / "projects"

# Beyond this a tab stops being readable; the fix is another tab, not a
# narrower split. Enforced rather than merely documented.
MAX_PANES_PER_TAB = 6

# Sessions added on a live board (--spawn) fill tabs to 4 and spaces to 16:
# a 2x2 grid is the widest a pane gets before Claude Code's output wraps.
# Enforced here so every caller (the dashboard, an orchestrating agent, a
# person) gets the same ceiling. The ceiling is panes, not tabs: on a window
# too short for a 2x2 (MIN_PANE_ROWS) a tab holds 2, so 16 takes 8 tabs. Past
# SCALE_TABS_PER_SPACE an idle shell is reused before another tab opens.
SCALE_PANES_PER_TAB = 4
SCALE_PANES_PER_SPACE = 16
SCALE_TABS_PER_SPACE = SCALE_PANES_PER_SPACE // SCALE_PANES_PER_TAB

# The smallest pane --spawn will make. While Claude Code is blocked on a prompt
# it is on the alternate screen, and Herdr can read only what is visible
# (`agent read --source recent*` refuses a blocked pane), so the pane's height
# is all the dashboard gets for the menu, its question and the reply above it.
# Live prompts measured 16-25 rows from the rule above the question to the
# bottom (11-19), so 28 keeps the largest whole. Below 80 columns Claude Code's
# output wraps hard enough that the menu's labels break across lines.
# Enforced only when a pane is made: shrinking the window afterwards shrinks
# every pane with it, and Herdr has no floor to hold.
MIN_PANE_ROWS = 28
MIN_PANE_COLS = 80

# --scale never takes a project below one running session: the template seeds
# each project with one, and that one is the project's front door. Stopping the
# last is still a deliberate --stop.
SCALE_MIN_SESSIONS = 0
# Herdr's rule (invalid_agent_name): a lowercase letter, then letters, digits, - or _.
AGENT_NAME_RE = re.compile(r"^[a-z][a-z0-9_-]{0,31}$")

# --stop used to leave a pane at a shell under this label, for --spawn to fill
# in the same directory before it split. They were closed by hand instead
# (retired.jsonl: 81 stops, 41 retires of a pane with no agent left), and a split costs nothing against
# a 10-30s boot, so --stop now closes the pane. --spawn still fills a labelled
# pane it finds, so slots left from before drain on their own. The label is the
# opt-in: an unlabelled shell may be running a dev server, so it is never taken.
SLOT_LABEL = "slot"

# A pane exists before its shell has drawn a prompt, and `agent start` rejects a
# pane that is not "an available shell" with agent_pane_busy. That window is
# short but real — a freshly split pane fails immediately, every time. Poll
# instead of sleeping a fixed guess. A shell whose init is slow (nvm in a repo
# with an .nvmrc) took longer than 12s on 2026-10-18, so the wait is 30s.
PANE_READY_TRIES = 60
PANE_READY_DELAY = 0.5
CLEAR_TIMEOUT = 10  # seconds for a typed /clear to show as a new session id
SUBAGENT_LIVE_SECS = 30  # a subagent transcript written this recently means one is still running


class HerdrError(RuntimeError):
    pass


def herdr(*args, timeout=60):
    """Run a herdr command and return result JSON (or None for silent ok)."""
    p = subprocess.run(["herdr", *args], capture_output=True, text=True, timeout=timeout)
    if p.returncode != 0:
        raise HerdrError((p.stderr or p.stdout).strip() or f"herdr {' '.join(args)} failed")
    out = p.stdout.strip()
    return json.loads(out)["result"] if out else None


# ---------------------------------------------------------------------------
# Layout
# ---------------------------------------------------------------------------

def grid_shape(n):
    """Columns for n panes. Row-major reading order: across, then down."""
    if n <= 2:
        return n, 1
    cols = 2 if n <= 4 else 3
    return cols, math.ceil(n / cols)


def build_tab_panes(root_pane, cwds, dry):
    """Split root_pane into len(cwds) panes and return them in reading order.

    `--ratio R` is the fraction the ORIGINAL pane keeps, not the fraction the
    new pane gets. Splitting the rightmost column at 1/k, 1/(k-1), ... 1/2
    leaves k even columns; the same series down each column gives even rows.
    """
    n = len(cwds)
    if n == 1:
        return [root_pane]
    cols, rows = grid_shape(n)

    def split(pane, direction, ratio, cwd):
        if dry:
            return f"<{direction[0]}{ratio:.2f}>"
        r = herdr("pane", "split", "--pane", pane, "--direction", direction,
                  "--ratio", f"{ratio:.4f}", "--cwd", cwd, "--no-focus")
        return r["pane"]["pane_id"]

    # Columns first, splitting the rightmost each time.
    col_tops = [root_pane]
    for i in range(1, cols):
        # cwd here is provisional; the pane that ends up at this slot gets its
        # own cwd assigned below, so use the slot's intended cwd directly.
        idx = i  # row 0, column i
        col_tops.append(split(col_tops[-1], "right", 1 / (cols - i + 1), cwds[idx]))

    # Then rows down each column.
    grid = {}
    for c in range(cols):
        rows_here = sum(1 for r in range(rows) if r * cols + c < n)
        grid[(0, c)] = col_tops[c]
        cur = col_tops[c]
        for r in range(1, rows_here):
            cur = split(cur, "down", 1 / (rows_here - r + 1), cwds[r * cols + c])
            grid[(r, c)] = cur

    return [grid[(i // cols, i % cols)] for i in range(n)]


# ---------------------------------------------------------------------------
# Build
# ---------------------------------------------------------------------------

def existing_labels():
    return {w.get("label") for w in herdr("workspace", "list")["workspaces"]}


def workspace_id(label):
    for w in herdr("workspace", "list")["workspaces"]:
        if w.get("label") == label:
            return w["workspace_id"]
    raise HerdrError(f"workspace {label!r} vanished mid-build")


def start_agent(name, pane, kind, dry, agent_args=()):
    if dry:
        print(f"        agent {name} ({kind})", flush=True)
        return True

    last = None
    for attempt in range(PANE_READY_TRIES):
        try:
            # Once the pane is ready this blocks until the agent is interactive,
            # so sequential calls also spread the MCP cold starts out.
            herdr("agent", "start", name, "--kind", kind, "--pane", pane,
                  *(["--", *agent_args] if agent_args else []), timeout=90)
            print(f"        {name}", flush=True)
            return True
        except subprocess.TimeoutExpired as e:
            last = e
            break
        except HerdrError as e:
            last = e
            # Only a not-yet-ready shell is worth retrying. Anything else (bad
            # name, unknown kind, agent already there) will not fix itself.
            if "agent_pane_busy" not in str(e):
                # A first prompt submitted at boot keeps the agent working, so it
                # never reads as ready for input and the readiness wait times out.
                # If herdr sees an agent in the pane, it started.
                if agent_args and _agent_in(pane):
                    print(f"        {name} (busy with its first prompt)", flush=True)
                    return True
                # Claude is up but stopped on a startup question; on a folder
                # it hasn't run in, that's the trust prompt. It started, and
                # Walter shows the question as a blocked row to answer.
                agent = "agent_not_ready" in str(e) and _agent_in(pane)
                if agent:
                    why = ("first Claude launch in this folder: accept the trust prompt"
                           if not trusted(agent.get("cwd") or "") else "answer its startup prompt")
                    print(f"        {name} (waiting in {pane}: {why}, there or in Walter)", flush=True)
                    return True
                break
            time.sleep(PANE_READY_DELAY)

    waited = PANE_READY_TRIES * PANE_READY_DELAY
    detail = str(last)
    if "agent_pane_busy" in detail:
        detail = f"pane never reached a shell prompt within {waited:.0f}s"
    print(f"        WARN: {name} did not come up in {pane} ({detail}); left at a shell",
          file=sys.stderr, flush=True)
    # Why, for the callers' errors: stderr never reaches Walter.
    start_agent.why = detail
    return False


start_agent.why = ''


def build_space(spec, vars_, agents, dry):
    label = spec["label"]
    tabs = spec.get("tab", [])
    if not tabs:
        raise HerdrError(f"space {label!r} has no tabs")

    for t in tabs:
        if len(t["panes"]) > MAX_PANES_PER_TAB:
            raise HerdrError(
                f"{label}/{t['name']}: {len(t['panes'])} panes exceeds the "
                f"{MAX_PANES_PER_TAB}-pane cap. Split it into another tab — "
                f"fan-out belongs in tabs, not in narrower splits.")

    def expand(p):
        return os.path.expanduser(p.format(**vars_))

    started = 0
    first_cwd = expand(tabs[0]["panes"][0]["cwd"])
    print(f"  {label}", flush=True)

    if dry:
        ws, root = "<ws>", "<root>"
    else:
        r = herdr("workspace", "create", "--label", label, "--cwd", first_cwd, "--no-focus")
        root = r["root_pane"]["pane_id"]
        ws = workspace_id(label)

    for i, tab in enumerate(tabs):
        cwds = [expand(p["cwd"]) for p in tab["panes"]]
        print(f"    [{tab['name']}] {len(cwds)} pane(s)", flush=True)
        if i == 0:
            tab_root = root
            if not dry:
                herdr("tab", "rename", ws + ":t1", tab["name"])
        elif dry:
            tab_root = "<tabroot>"
        else:
            tab_root = herdr("tab", "create", "--workspace", ws, "--cwd", cwds[0],
                             "--label", tab["name"], "--no-focus")["root_pane"]["pane_id"]

        panes = build_tab_panes(tab_root, cwds, dry)
        if not dry and len(panes) > 1:
            # The template's layout is the user's to choose, so a short window
            # is reported rather than reshaped (see MIN_PANE_ROWS).
            rects = [p["rect"] for p in herdr("pane", "layout", "--pane", tab_root)["layout"]["panes"]]
            if (small := min(rects, key=lambda r: r["height"]))["height"] < MIN_PANE_ROWS:
                print(f"    warning: [{tab['name']}] panes are {small['height']} rows, under "
                      f"{MIN_PANE_ROWS}; a blocked prompt's question may not fit. "
                      f"A taller window, or fewer panes in this tab, fixes it.", flush=True)
        if agents:
            for pane, spec_p in zip(panes, tab["panes"]):
                if spec_p.get("agent"):
                    started += start_agent(spec_p["agent"], pane,
                                           spec_p.get("kind", "claude"), dry)
    return started


# ---------------------------------------------------------------------------
# Ticket spaces
# ---------------------------------------------------------------------------

def space_dirs(spec, vars_):
    """A space's `dirs` plus its seed pane cwds, expanded, in order, deduped."""
    seeds = [p["cwd"] for t in spec.get("tab", []) for p in t["panes"]]
    dirs = [os.path.expanduser(d.format(**vars_)) for d in [*spec.get("dirs", []), *seeds]]
    return list(dict.fromkeys(dirs))


def ticket_repos(key, tpl):
    """The repos a ticket's worktrees live in: the dirs of the space whose
    `jira.project` is the key's prefix."""
    prefix = key.split("-")[0].upper()
    spec = next((s for s in tpl.get("space", [])
                 if (s.get("jira") or {}).get("project", "").upper() == prefix), None)
    if not spec:
        raise HerdrError(f"no space has jira.project = {prefix!r}; can't tell which repos {key} is in")
    return space_dirs(spec, tpl.get("vars", {}))


def build_ticket(key, tpl, agents, dry):
    """Open a ticket's existing worktrees, across its project's repos, into one space.

    Only ever *opens*. Creating a worktree mutates the repo and belongs to the
    /worktree skill; a missing side prints the command and does not run it.
    """
    repos = ticket_repos(key, tpl)
    # Agent names drop the prefix the repos share: northwind-api -> nw-471-backend.
    names = [os.path.basename(r) for r in repos]
    shared = os.path.commonprefix(names) if len(names) > 1 else ""
    shared = shared[:shared.rfind("-") + 1]
    found = []
    for path, name in zip(repos, names):
        p = subprocess.run(["git", "-C", path, "worktree", "list", "--porcelain"],
                           capture_output=True, text=True)
        wt = next((l.split(None, 1)[1] for l in p.stdout.splitlines()
                   if l.startswith("worktree ")
                   and f"/{key.lower()}-" in l.lower() + "-"), None)
        if wt:
            found.append((name[len(shared):], wt))
            print(f"  {name} -> {wt}")
        else:
            print(f"  no {name} worktree for {key} — to create one:")
            print(f"      git -C {path} worktree add "
                  f"{path}-worktrees/{key}-<slug> -b {key}-<slug>")

    if not found:
        raise HerdrError(f"no worktrees found for {key}; nothing to open")

    spec = {
        "label": key,
        "tab": [{"name": key.lower(),
                 "panes": [{"cwd": wt, "agent": f"{key.lower()}-{short}"}
                           for short, wt in found]}],
    }
    return build_space(spec, tpl.get("vars", {}), agents, dry)


# ---------------------------------------------------------------------------
# Scaling — add or remove one session on a live board
# ---------------------------------------------------------------------------

def snapshot():
    return herdr("api", "snapshot")["snapshot"]


def _agent_in(pane):
    """The pane was at a shell before the start, so any agent in it is ours (the
    session-label hook may already have renamed it). Returns that agent."""
    try:
        return next((a for a in snapshot()["agents"] if a["pane_id"] == pane), None)
    except HerdrError:
        return None


def trusted(cwd):
    """Whether Claude Code has been trusted in cwd or a folder above it. Until
    it has, its first launch there stops at "Do you trust the files in this
    folder?", which Herdr reports as blocked during startup."""
    try:
        projects = json.loads(pathlib.Path("~/.claude.json").expanduser().read_text()).get("projects", {})
    except (OSError, ValueError):
        return True  # can't tell; don't claim a prompt that may not be there
    p = pathlib.Path(cwd).expanduser().resolve()
    return any(projects.get(str(d), {}).get("hasTrustDialogAccepted") for d in (p, *p.parents))


def pick_split(panes):
    """The (pane_id, direction) to halve, or None when no half would reach
    MIN_PANE_ROWS x MIN_PANE_COLS.

    Biggest pane first, along its visually longer side: terminal cells are
    about twice as tall as wide, so a pane is "wide" when its width is at least
    twice its height. 1 -> 2 cols -> 2x2, and a hole left by --retire is
    refilled from whichever neighbour grew into it. When the longer side's
    halves would be too small, the other side is tried, then the next pane.
    """
    fits = {"down": lambda r: r["height"] // 2 >= MIN_PANE_ROWS and r["width"] >= MIN_PANE_COLS,
            "right": lambda r: r["width"] // 2 >= MIN_PANE_COLS and r["height"] >= MIN_PANE_ROWS}
    for p in sorted(panes, key=lambda p: p["rect"]["width"] * p["rect"]["height"], reverse=True):
        r = p["rect"]
        longer = "right" if r["width"] >= 2 * r["height"] else "down"
        for direction in (longer, "down" if longer == "right" else "right"):
            if fits[direction](r):
                return p["pane_id"], direction
    return None


def split_largest(snap, tab_id, cwd):
    """Split a pane in the tab (see pick_split); None when the tab has no room."""
    member = next(p["pane_id"] for p in snap["panes"] if p["tab_id"] == tab_id)
    picked = pick_split(herdr("pane", "layout", "--pane", member)["layout"]["panes"])
    if not picked:
        return None
    pane, direction = picked
    return herdr("pane", "split", "--pane", pane, "--direction", direction,
                 "--ratio", "0.5", "--cwd", cwd, "--no-focus")["pane"]["pane_id"]


def launch_args(title, prompt, resume):
    """claude's arguments for a spawn. The first prompt goes in as an argument,
    submitted at boot: typing it in afterwards (`agent prompt`) could leave it
    unsent in the input box. A caller's name is also Claude Code's, by --name,
    so the peer address other sessions message and the /resume list say
    rmm-266 like the pane does, not the derived northwind-13. A counter names
    nothing, and a resumed conversation keeps the name it had."""
    named = ("--name", title) if title and not resume else ()
    return (("--resume", resume) if resume else ()) + named + (("--", prompt) if prompt else ())


# `agent start` types its command into the pane's shell, and a macOS tty takes
# 1024 bytes on one input line (MAX_CANON): the rest is dropped, newline with it,
# so an over-long prompt leaves the shell inside an open quote and claude never
# starts (10-29: a 995-character brief cut at exactly 1024). Measured as herdr
# quotes it, one byte kept for the newline.
MAX_TYPED_LINE = 1023


def typed_line_too_long(kind, agent_args):
    n = len(" ".join([kind, *map(shlex.quote, agent_args)]).encode())
    return (f"the launch command is {n} bytes, over the {MAX_TYPED_LINE} a shell line takes; "
            "put a long brief in a file and prompt with its path") if n > MAX_TYPED_LINE else None


def _slug(text, limit=32):
    """herdr-session-label.py's slug: lowercase words joined by dashes, cut at a word."""
    # Herdr wants a letter first: 2026-04-05-stream-deck is stream-deck.
    s = re.sub(r"^[^a-z]+", "", re.sub(r"[^a-z0-9]+", "-", text.lower())).rstrip("-")
    if len(s) > limit:
        cut = s[:limit + 1]
        s = cut[:cut.rfind("-")] if "-" in cut else s[:limit]
    return s.strip("-")


def given_name(name, taken):
    """A caller's name in Herdr's form, -2, -3 if a session has it. Every
    start path hands one in: a Docs or Jira Start sends the doc's or ticket's
    name as is, and a Resume the name the session had, checked only against
    the board's rows. Refusing a taken or mistyped one failed the start
    ("agent name 'acme-499' is taken") when what you wanted was the session.
    None when there is nothing to name it by: the space's counter does."""
    base = _slug(name or "")
    if not base:
        return None
    if base not in taken:
        return base
    for i in itertools.count(2):
        n = f"{_slug(base, 32 - len(str(i)) - 1)}-{i}"
        if n not in taken:
            return n


def idle_shell(snap, wid, cwd, agent_panes):
    """An unlabelled pane with no agent, sat at a bare prompt in `cwd`. A session
    that exited leaves one, and so does Herdr restoring its layout: on 10-23 rmm
    had seven among its 16 panes and every spawn into it was refused as full.
    Taken only when the space is full by pane count, or when no tab can be
    split and it already has SCALE_TABS_PER_SPACE tabs. The prompt test is what keeps a dev
    server safe; a labelled pane is someone's and is never taken."""
    for p in snap["panes"]:
        if p["workspace_id"] != wid or p.get("label") or p["pane_id"] in agent_panes:
            continue
        try:
            info = herdr("pane", "process-info", "--pane", p["pane_id"])["process_info"]
        except HerdrError:
            continue
        fg = info.get("foreground_processes") or []
        if (fg and info.get("foreground_process_group_id") == info.get("shell_pid")
                and all(os.path.realpath(f.get("cwd") or "") == os.path.realpath(cwd) for f in fg)):
            return p["pane_id"]
    return None


def spawn(space, cwd, name=None, prompt=None, kind="claude", project=None, resume=None, pane=None):
    """Add one session to a space. A project the template knows but the board
    doesn't have (closed, or never built) is opened with this as its first.
    `resume` continues a transcript; `pane` starts in that shell instead of
    finding room (the caller vouches for it)."""
    snap = snapshot()
    cwd = os.path.expanduser(cwd)
    if not os.path.isdir(cwd):
        raise HerdrError(f"no such directory: {cwd}")

    taken = {a.get("name") for a in snap["agents"]}
    name = given_name(name, taken)
    title = name  # given by the caller (from the command or by hand), not a counter
    if not name:
        name = next(f"{space}{i}" for i in itertools.count(1) if f"{space}{i}" not in taken)
    agent_args = launch_args(title, prompt, resume)
    if too_long := typed_line_too_long(kind, agent_args):
        raise HerdrError(too_long)

    ws = next((w for w in snap["workspaces"] if w.get("label") == space), None)
    slot = None
    if pane:
        pass
    elif not ws:
        if not project:
            raise HerdrError(f"no space {space!r}")
        pane = herdr("workspace", "create", "--label", space, "--cwd", cwd,
                     "--no-focus")["root_pane"]["pane_id"]
    else:
        wid = ws["workspace_id"]
        tabs = sorted((t for t in snap["tabs"] if t["workspace_id"] == wid), key=lambda t: t["number"])
        agent_panes = {a["pane_id"] for a in snap["agents"]}
        slot = next((p["pane_id"] for p in snap["panes"] if p["workspace_id"] == wid
                     and p.get("label") == SLOT_LABEL and p["pane_id"] not in agent_panes
                     and os.path.realpath(p.get("cwd") or "") == os.path.realpath(cwd)), None)
        total = sum(t["pane_count"] for t in tabs)
        if total >= SCALE_PANES_PER_SPACE and not slot:
            slot = idle_shell(snap, wid, cwd, agent_panes)
        if total >= SCALE_PANES_PER_SPACE and not slot:
            raise HerdrError(f"{space} is at {total}/{SCALE_PANES_PER_SPACE} panes and has no slot in {cwd}; retire one first")

        if slot:
            pane = slot
        else:
            # A tab under the pane cap can still be full: on a short window no
            # split leaves both halves MIN_PANE_ROWS tall.
            pane = next(filter(None, (split_largest(snap, t["tab_id"], cwd) for t in tabs
                                      if t["pane_count"] < SCALE_PANES_PER_TAB)), None)
        if pane:
            pass
        elif len(tabs) >= SCALE_TABS_PER_SPACE and (slot := idle_shell(snap, wid, cwd, agent_panes)):
            pane = slot
        else:
            labels = {t.get("label") for t in tabs}
            label = next(f"{space}{i}" for i in itertools.count(len(tabs) + 1) if f"{space}{i}" not in labels)
            pane = herdr("tab", "create", "--workspace", wid, "--cwd", cwd, "--label", label,
                         "--no-focus")["root_pane"]["pane_id"]

    if not start_agent(name, pane, kind, False, agent_args):
        raise HerdrError(f"{name} did not start in {pane} ({start_agent.why}); the pane is left at a shell")
    if slot:
        herdr("pane", "rename", pane, "--clear")
    return {"pane": pane, "name": name, "space": space, "cwd": cwd, "slot": bool(slot)}


# ---------------------------------------------------------------------------
# Reboot snapshot and restore
# ---------------------------------------------------------------------------
#
# A snapshot is the board's resumable sessions, one file per boot. Keying by
# boot is what makes a periodic snapshot safe: after a restart the seed fills
# the board with blank sessions, and those land in the new boot's file instead
# of overwriting the list worth restoring.
#
# macOS moves kern.boottime by a second or so when the wall clock is adjusted
# (sleep, NTP): one Oct 2 boot read as …884, …886 and …887 by Oct 10. So a
# file within BOOT_SLACK of this boot is this boot's — it is written to, never
# offered for restore. Two real boots are hours apart, not two minutes.
BOOT_SLACK = 120

def boot_id():
    """Seconds since the epoch at boot: macOS sysctl, else Linux /proc/stat."""
    try:
        out = subprocess.run(["sysctl", "-n", "kern.boottime"], capture_output=True, text=True).stdout
        return int(re.search(r"sec = (\d+)", out).group(1))
    except (OSError, AttributeError):
        pass
    for line in pathlib.Path("/proc/stat").read_text().splitlines():
        if line.startswith("btime "):
            return int(line.split()[1])
    raise HerdrError("cannot read boot time")


def snapshot_sessions(snap, active=None):
    """Every Claude pane with a conversation to resume. A blank session is
    nothing to bring back: its transcript exists (startup hooks write to it)
    but holds no reply, so the test is a reply, not the file."""
    active = active or ran_a_turn
    spaces = {w["workspace_id"]: w.get("label") for w in snap["workspaces"]}
    out = []
    for a in snap["agents"]:
        session = _session(a)
        if a.get("agent") != "claude" or not session or not active(session):
            continue
        out.append({"space": spaces.get(a.get("workspace_id")), "cwd": a.get("cwd"), "name": a.get("name"),
                    "pane": a["pane_id"], "session": session, "status": a.get("agent_status"),
                    "title": a.get("terminal_title_stripped")})
    return out


def save_snapshot():
    """Record this boot's sessions. An empty board is not written: it would
    only ever replace a list worth having."""
    boot = boot_id()
    sessions = snapshot_sessions(snapshot())
    path = _this_boot(boot) or SNAPSHOTS / f"{boot}.json"
    if sessions:
        SNAPSHOTS.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps({"boot": boot, "at": time.time(), "sessions": sessions}))
        tmp.replace(path)
    return {"boot": boot, "saved": len(sessions), "restorable": restorable(boot)}


def _snapshots():
    return sorted((f for f in SNAPSHOTS.glob("*.json") if f.stem.isdigit()), key=lambda f: int(f.stem))


def _this_boot(boot):
    """The file this boot already writes to, if its boot time has drifted."""
    near = [f for f in _snapshots() if abs(int(f.stem) - boot) <= BOOT_SLACK]
    return near[-1] if near else None


def _previous(boot):
    """The newest snapshot from an earlier boot, or None."""
    files = [f for f in _snapshots() if int(f.stem) < boot - BOOT_SLACK]
    return files[-1] if files else None


def restorable(boot=None):
    """What --restore would bring back, for the dashboard's button."""
    f = _previous(boot_id() if boot is None else boot)
    if not f:
        return None
    data = json.loads(f.read_text())
    if data.get("restoredAt"):
        return None
    return {"boot": data["boot"], "at": data["at"], "sessions": len(data["sessions"])}


# A session cut off mid-turn has no reply coming; one that was idle or waiting
# on you resumes exactly where it was, so it is left alone.
RESUME_NUDGE = ("The machine restarted while you were mid-turn. Background jobs and CI waiters are gone: "
                "re-check git status, worktrees and any open PR's CI, then carry on.")


def restore():
    """Resume every session the last boot's snapshot recorded, one at a time.
    Each goes back to its own pane when Herdr restored it as a bare shell in
    the same directory, else into its space like --spawn. Marked done after,
    so a second click cannot resume the same transcripts twice."""
    f = _previous(boot_id())
    if not f:
        raise HerdrError("no snapshot from an earlier boot")
    data = json.loads(f.read_text())
    if data.get("restoredAt"):
        raise HerdrError(f"{f.name} was already restored")
    projects = {p["label"]: p for p in load_projects()}
    restored, failed = [], []
    for s in data["sessions"]:
        snap = snapshot()
        if s["session"] in {_session(a) for a in snap["agents"]}:
            continue
        own = next((p for p in snap["panes"] if p["pane_id"] == s.get("pane")
                    and not any(a["pane_id"] == p["pane_id"] for a in snap["agents"])
                    and os.path.realpath(p.get("cwd") or "") == os.path.realpath(s["cwd"] or "")), None)
        taken = {a.get("name") for a in snap["agents"]}
        name = s.get("name") if s.get("name") and s["name"] not in taken else None
        try:
            out = spawn(s["space"], s["cwd"], name, RESUME_NUDGE if s.get("status") == "working" else None,
                        project=projects.get(s["space"]), resume=s["session"], pane=own and own["pane_id"])
            restored.append({**out, "session": s["session"], "own_pane": bool(own)})
        except (HerdrError, subprocess.TimeoutExpired) as e:
            failed.append({"name": s.get("name"), "session": s["session"], "cwd": s["cwd"], "error": str(e)})
    data["restoredAt"] = time.time()
    f.write_text(json.dumps(data))
    return {"restored": restored, "failed": failed}


# ---------------------------------------------------------------------------
# Projects and autoscaling
# ---------------------------------------------------------------------------

def load_projects(template=DEFAULT_TEMPLATE):
    """The project list: every [[space]] in the template, in keyboard order.

    `dirs` is where a project may scale into. It defaults to the seed panes'
    directories, which with one seed session would leave pm unable to reach
    its second repo — hence the explicit list in the template.
    """
    with open(template, "rb") as fh:
        tpl = tomllib.load(fh)
    vars_ = tpl.get("vars", {})
    return [{"label": spec["label"], "dirs": space_dirs(spec, vars_),
             "jira": spec.get("jira"), "presets": spec.get("presets", []),
             "lander": bool(spec.get("lander", False)),
             "cap": SCALE_PANES_PER_SPACE}
            for spec in tpl.get("space", [])]


def last_active(session):
    """Transcript mtime: when the session last wrote a turn. 0 if it never has."""
    if not session:
        return 0.0
    hits = glob.glob(str(CLAUDE_PROJECTS / "*" / f"{session}.jsonl"))
    return max((os.path.getmtime(h) for h in hits), default=0.0)


def ran_a_turn(session):
    """last_active for a session Claude has replied in, else 0. Read until the
    first reply, which a real conversation has near the top."""
    hits = glob.glob(str(CLAUDE_PROJECTS / "*" / f"{session}.jsonl")) if session else []
    for h in hits:
        with contextlib.suppress(OSError), open(h, encoding="utf-8", errors="replace") as fh:
            if any('"type":"assistant"' in line for line in fh):
                return os.path.getmtime(h)
    return 0.0


def _session(a):
    return (a.get("agent_session") or {}).get("value")


def pick_scale_down(agents, n, active=last_active):
    """The n sessions a scale-down stops: idle only, longest idle first.

    Working and blocked sessions are mid-task, and `done` is a finished turn
    nobody has read yet — stopping any of those loses work. The one exception
    is a session that never ran a turn: Herdr reports a just-booted pane as
    `done`, but there is nothing to review, so it is the first to go.
    """
    idle = [a for a in agents if a.get("agent_status") == "idle"
            or (a.get("agent_status") == "done" and not active(_session(a)))]
    idle.sort(key=lambda a: active(_session(a)))
    return idle[:max(0, n)]


def _claude_agents(snap, wid):
    return [a for a in snap["agents"] if a.get("workspace_id") == wid and a.get("agent") == "claude"]


def scale(space, to=None, by=None, cwd=None, project=None):
    """Move one project toward a session count, within [0, 16].

    Up spawns (filling a leftover slot first); down stops idle sessions and
    closes their panes. A target that would need stopping busy
    sessions stops what it can and reports the shortfall as `held`.
    """
    snap = snapshot()
    ws = next((w for w in snap["workspaces"] if w.get("label") == space), None)
    if not ws and not project:
        raise HerdrError(f"no space {space!r}")
    mine = _claude_agents(snap, ws["workspace_id"]) if ws else []
    have = len(mine)
    want = to if to is not None else have + (by or 0)
    want = max(SCALE_MIN_SESSIONS, min(SCALE_PANES_PER_SPACE, want))
    out = {"space": space, "before": have, "target": want, "started": [], "stopped": []}

    if want > have:
        agent_panes = {a["pane_id"] for a in snap["agents"]}
        slot_cwds = [p.get("cwd") for p in snap["panes"] if ws and p["workspace_id"] == ws["workspace_id"]
                     and p.get("label") == SLOT_LABEL and p["pane_id"] not in agent_panes]
        dirs = (project or {}).get("dirs") or [a.get("cwd") for a in mine]
        for _ in range(want - have):
            # A leftover slot first: it restarts in place instead of re-splitting.
            where = cwd or (slot_cwds.pop(0) if slot_cwds else dirs[0] if dirs else None)
            if not where:
                raise HerdrError(f"no directory known for {space}; pass --cwd")
            try:
                out["started"].append(spawn(space, where, project=project)["name"])
            except HerdrError as e:
                out["failed"] = str(e)
                break
    elif want < have:
        for a in pick_scale_down(mine, have - want):
            try:
                stop(a["pane_id"])
                out["stopped"].append(a.get("name") or a["pane_id"])
            except HerdrError as e:
                out.setdefault("failed", str(e))
        out["held"] = have - want - len(out["stopped"])

    out["after"] = have + len(out["started"]) - len(out["stopped"])
    return out


def seed(projects):
    """One Claude session per template project — what the Herdr startup hook runs.

    Herdr restores the saved layout on a server start, so panes come back as
    fresh shells (with resume_agents_on_restore off). A project that already has
    a Claude session is left alone: that is a live handoff, or someone resumed
    one by hand. Otherwise the session goes in the project's first restored pane
    that is an idle shell in one of its dirs, so the old layout is reused rather
    than split further; with none, spawn opens the space or adds a pane.
    """
    snap = snapshot()
    agent_panes = {a["pane_id"] for a in snap["agents"]}
    taken = {a.get("name") for a in snap["agents"]}
    tab_no = {t["tab_id"]: t["number"] for t in snap["tabs"]}
    out = []
    for p in projects:
        space = p["label"]
        ws = next((w for w in snap["workspaces"] if w.get("label") == space), None)
        if ws and _claude_agents(snap, ws["workspace_id"]):
            out.append({"space": space, "seeded": None})
            continue
        try:
            dirs = {os.path.realpath(d) for d in p["dirs"]}
            pane = ws and next((x for x in sorted(snap["panes"], key=lambda x: tab_no.get(x["tab_id"], 0))
                                if x["workspace_id"] == ws["workspace_id"] and x["pane_id"] not in agent_panes
                                and os.path.realpath(x.get("cwd") or "") in dirs), None)
            if not pane:
                out.append({"space": space, "seeded": spawn(space, p["dirs"][0], project=p)["name"]})
                continue
            name = next(f"{space}{i}" for i in itertools.count(1) if f"{space}{i}" not in taken)
            if not start_agent(name, pane["pane_id"], "claude", False):
                raise HerdrError(f"{name} did not start in {pane['pane_id']} ({start_agent.why})")
            if pane.get("label") == SLOT_LABEL:
                herdr("pane", "rename", pane["pane_id"], "--clear")
            taken.add(name)
            out.append({"space": space, "seeded": name})
        except (HerdrError, subprocess.TimeoutExpired) as e:
            out.append({"space": space, "seeded": None, "error": str(e)})
    return out


def status(projects):
    """Every project, known to the template or only to the board, with live counts."""
    snap = snapshot()
    known = [p["label"] for p in projects]
    labels = known + [w["label"] for w in snap["workspaces"] if w.get("label") not in known]
    agent_panes = {a["pane_id"] for a in snap["agents"]}
    out = []
    for label in labels:
        ws = next((w for w in snap["workspaces"] if w.get("label") == label), None)
        wid = ws and ws["workspace_id"]
        mine = _claude_agents(snap, wid) if ws else []
        counts = {}
        for a in mine:
            counts[a.get("agent_status") or "unknown"] = counts.get(a.get("agent_status") or "unknown", 0) + 1
        out.append({
            "space": label, "open": bool(ws), "sessions": len(mine), "status": counts,
            "scalable_down": len(pick_scale_down(mine, len(mine))),
            "tabs": sum(1 for t in snap["tabs"] if t["workspace_id"] == wid),
            "panes": sum(t["pane_count"] for t in snap["tabs"] if t["workspace_id"] == wid),
            "slots": sum(1 for p in snap["panes"] if p["workspace_id"] == wid
                         and p.get("label") == SLOT_LABEL and p["pane_id"] not in agent_panes),
            "cap": SCALE_PANES_PER_SPACE, "min": SCALE_MIN_SESSIONS,
        })
    return out


def panes(space=None):
    """One row per Claude session, the per-pane view --status's counts leave out. The label is
    herdr's, not the SendMessage name; the session id is what ties a row to ListAgents."""
    snap = snapshot()
    labels = {w["workspace_id"]: w.get("label") for w in snap["workspaces"]}
    # Pane ids carry the workspace id (w3 of w3:pE), so callers pass it as often as the label.
    wid = space if space in labels else next((k for k, v in labels.items() if v == space), None)
    if space and wid is None:
        raise HerdrError(f"no space {space!r}; spaces: "
                         + ", ".join(f"{v} ({k})" for k, v in sorted(labels.items())))
    out = []
    for a in snap["agents"]:
        if a.get("agent") != "claude" or (space and a.get("workspace_id") != wid):
            continue
        ctx = next((v for k, v in (a.get("tokens") or {}).items() if k.startswith("ctx")), None)
        out.append({
            "space": labels.get(a.get("workspace_id")), "pane": a["pane_id"], "label": a.get("name"),
            "status": a.get("agent_status"), "session": (a.get("agent_session") or {}).get("value"),
            "ctx": ctx, "title": a.get("terminal_title_stripped"),
        })
    return out


@contextlib.contextmanager
def board_lock():
    """One board change at a time across every caller — the dashboard queues its
    own, but two orchestrating agents scaling at once would race for the same
    slot, name and tab."""
    STATE.mkdir(parents=True, exist_ok=True)
    with BOARD_LOCK.open("w") as fh:
        fcntl.flock(fh, fcntl.LOCK_EX)
        yield


def _settled(snap, pane, action, force):
    """The pane and its agent, refusing to cut off a session mid-turn or mid-ask."""
    p = next((p for p in snap["panes"] if p["pane_id"] == pane), None)
    if not p:
        raise HerdrError(f"no pane {pane!r}")
    status = p.get("agent_status")
    if status in ("working", "blocked") and not force:
        raise HerdrError(f"{pane} is {status}; pass --force to {action} it anyway")
    # A session can read idle with a background subagent still running, and a clear or retire
    # kills it. Herdr doesn't see those, but each writes its own transcript as it goes.
    session = (p.get("agent_session") or {}).get("value")
    live = [s for s in glob.glob(str(CLAUDE_PROJECTS / "*" / str(session) / "subagents" / "*.jsonl"))
            if time.time() - os.path.getmtime(s) < SUBAGENT_LIVE_SECS] if session else []
    if live and not force:
        raise HerdrError(f"{pane} has {len(live)} subagent(s) still writing; "
                         f"pass --force to {action} it anyway")
    return p, next((a for a in snap["agents"] if a["pane_id"] == pane), {})


def _log_session(action, p, agent):
    """Record the conversation a retire, clear or restart walks away from."""
    session = (p.get("agent_session") or {}).get("value")
    entry = {
        "at": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
        "action": action, "pane": p["pane_id"], "name": agent.get("name"), "status": p.get("agent_status"),
        "cwd": p.get("cwd"), "session": session, "title": p.get("terminal_title_stripped"),
    }
    # The transcript outlives the pane and the context; this is the index back to it.
    RETIRED_LOG.parent.mkdir(parents=True, exist_ok=True)
    with RETIRED_LOG.open("a") as fh:
        fh.write(json.dumps(entry) + "\n")
    if session:
        entry["resume"] = f"cd {p.get('cwd')} && claude --resume {session}"
    return entry


def retire(pane, force=False):
    snap = snapshot()
    p, agent = _settled(snap, pane, "retire", force)
    _close_pane(snap, p)
    return _log_session("retire", p, agent)


def _close_pane(snap, p):
    # A space's last pane closes the space: a board project's --spawn opens it again.
    if sum(t["pane_count"] for t in snap["tabs"] if t["workspace_id"] == p["workspace_id"]) <= 1:
        herdr("workspace", "close", p["workspace_id"])
    else:
        herdr("pane", "close", p["pane_id"])


def clear(pane, force=False, prompt=None):
    """Fresh context, same process and pane; then `prompt`, typed only once the clear took."""
    snap = snapshot()
    p, agent = _settled(snap, pane, "clear", force)
    if not agent:
        raise HerdrError(f"{pane} has no agent to clear")
    entry = _log_session("clear", p, agent)
    herdr("agent", "prompt", pane, "/clear")
    # Typing /clear isn't clearing: it can sit unsubmitted in the input (fonto, 2026-10-13), and
    # a caller chaining `--clear && prompt` would then brief the old context. A clear starts a
    # new session id, so wait for that and fail loudly without it.
    before = entry["session"]
    deadline = time.monotonic() + CLEAR_TIMEOUT
    while True:
        now = next((q for q in snapshot()["panes"] if q["pane_id"] == pane), {})
        after = (now.get("agent_session") or {}).get("value")
        if after not in (None, before):
            break
        if time.monotonic() > deadline:
            raise HerdrError(f"{pane}: /clear was typed but the session didn't change in "
                             f"{CLEAR_TIMEOUT}s; it may be sitting unsubmitted in the input")
        time.sleep(0.5)
    name = _fresh_name(snap, p, agent)
    if name != agent.get("name"):
        herdr("agent", "rename", pane, name)
    # The lead goes in here, not from a caller's `--clear && herdr agent prompt`: a refused clear
    # must type nothing, and a pipe or `;` in the caller's chain undoes that. On 2026-11-27
    # acme-api-da ran `--clear w3:p9Z 2>&1 | grep -E 'error|new_session' && herdr agent
    # prompt …`; grep matched the refusal's "error", and ACME-1033's lead went into acme-1024's
    # working, uncleared session.
    if prompt:
        herdr("agent", "prompt", pane, prompt)
    # entry's session/name/resume describe the context walked away from; a caller reading
    # "session" took it for the new one (acme-be, 2026-10-13), so say both. The label is herdr's,
    # not the SendMessage address: ListAgents named acme-be's w3:pX acme-api-34 while this
    # said acme-be4, and the label hook renames it again from the new work (2026-10-14).
    return {**entry, "new_session": after, "new_label": name, "prompted": bool(prompt)}


def restart(pane, force=False, kind="claude"):
    """Exit and start the agent again in the same pane, so it reloads skills,
    hooks and MCP config. It comes back under a counter name: the new
    conversation isn't the old one's work."""
    snap = snapshot()
    p, agent = _settled(snap, pane, "restart", force)
    if not agent.get("name"):
        raise HerdrError(f"{pane} has no named agent to restart")
    entry = _log_session("restart", p, agent)
    name = _fresh_name(snap, p, agent)
    _exit_agent(pane, agent["name"])
    if not start_agent(name, pane, kind, False):
        raise HerdrError(f"{name} exited but did not start again ({start_agent.why}); {pane} is left at a shell")
    return entry


def _fresh_name(snap, p, agent):
    """The name for a new conversation in a pane. A name a Rename or the label
    hook gave belongs to the old work, so it goes back to a counter, and the
    hook's marker goes too so it names the pane again from the new work."""
    space = next((w.get("label") for w in snap["workspaces"] if w["workspace_id"] == p["workspace_id"]), "") or "cc"
    old = agent.get("name") or ""
    if re.fullmatch(rf"{re.escape(space)}[0-9]+", old):
        return old
    with contextlib.suppress(OSError, subprocess.SubprocessError):
        _label_marker(p["pane_id"]).unlink(missing_ok=True)
    taken = {a.get("name") for a in snap["agents"]} - {old}
    return next(f"{space}{i}" for i in itertools.count(1) if f"{space}{i}" not in taken)


def _label_marker(pane):
    """The label hook's record of the name it gave a pane. The hook runs under
    the pane's shell, whose TMPDIR launchd (and so the dashboard) doesn't set."""
    tmp = os.environ.get("TMPDIR") or subprocess.run(
        ["getconf", "DARWIN_USER_TEMP_DIR"], capture_output=True, text=True, timeout=5).stdout.strip() or "/tmp"
    return pathlib.Path(tmp) / "herdr-pane-metadata" / ("name-" + re.sub(r"[^A-Za-z0-9_-]", "_", pane))


def stop(pane, force=False):
    """Exit the agent, then close its pane. Unlike --retire, Claude gets its
    /exit, so the session ends as it would by hand before the pane goes."""
    p, agent = _settled(snapshot(), pane, "stop", force)
    if not agent:
        raise HerdrError(f"{pane} has no agent to stop")
    entry = _log_session("stop", p, agent)
    _exit_agent(pane, agent.get("name") or pane)
    _close_pane(snapshot(), p)
    return entry


def _exit_agent(pane, name):
    herdr("agent", "prompt", pane, "/exit")
    # Herdr drops the agent within a second or so of the process exiting.
    for _ in range(PANE_READY_TRIES):
        if not any(a["pane_id"] == pane for a in snapshot()["agents"]):
            return
        time.sleep(PANE_READY_DELAY)
    raise HerdrError(f"{name} did not exit in {pane}")


# ---------------------------------------------------------------------------

def main():
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--template", type=pathlib.Path, default=DEFAULT_TEMPLATE)
    ap.add_argument("--space", action="append", metavar="LABEL",
                    help="build only this space; repeatable")
    ap.add_argument("--ticket", metavar="KEY", help="e.g. NW-471")
    ap.add_argument("--no-agents", dest="agents", action="store_false",
                    help="build the layout, leave every pane at a shell")
    ap.add_argument("--dry-run", action="store_true", help="print the plan, change nothing")
    ap.add_argument("--spawn", metavar="SPACE", help="add one session to a live space")
    ap.add_argument("--cwd", help="--spawn: directory to start in")
    ap.add_argument("--name", help="--spawn: agent name (default <space><n>)")
    ap.add_argument("--prompt", help="--spawn/--clear: first prompt, e.g. a skill and a ticket key; --clear types it only once the clear took")
    ap.add_argument("--resume", metavar="SESSION", help="--spawn: continue this conversation id")
    ap.add_argument("--retire", metavar="PANE", help="close one session's pane, logging its resume id")
    ap.add_argument("--clear", metavar="PANE", help="send /clear to one session, logging its resume id")
    ap.add_argument("--restart", metavar="PANE", help="exit and restart one session in place, logging its resume id")
    ap.add_argument("--stop", metavar="PANE", help="exit one session cleanly, then close its pane")
    ap.add_argument("--force", action="store_true", help="--retire/--clear/--restart/--stop: even if working or blocked")
    ap.add_argument("--scale", metavar="SPACE", help="move one project toward --to N (or --by +/-N) sessions")
    ap.add_argument("--to", type=int, help="--scale: target session count, clamped to [0, 16]")
    ap.add_argument("--by", type=int, help="--scale: change relative to the live count")
    ap.add_argument("--status", action="store_true", help="live session counts per project")
    ap.add_argument("--panes", nargs="?", const="", metavar="SPACE",
                    help="one row per session (pane, label, status, session id, context), optionally one space's (label or id, e.g. acme-be or w3)")
    ap.add_argument("--seed", action="store_true",
                    help="start one Claude session in every project that has none (the startup hook)")
    ap.add_argument("--projects", action="store_true", help="the project list from the template")
    ap.add_argument("--snapshot", action="store_true", help="record this boot's resumable sessions")
    ap.add_argument("--restore", action="store_true", help="resume the sessions an earlier boot's snapshot recorded")
    ap.add_argument("--json", action="store_true", help="print the result as JSON")
    args = ap.parse_args()

    # The example's projects are placeholders (ACME paths that aren't on this machine): seeding
    # or building from it fills the board with panes in dirs that don't exist. Until there is a
    # spaces.toml of this machine's own, only an explicit --template, a dry run or a read uses it.
    acts = (args.projects or args.snapshot or args.status or args.panes is not None or args.spawn or args.scale or args.restore
            or args.retire or args.clear or args.restart or args.stop or args.dry_run)
    if (args.template == EXAMPLE_TEMPLATE and "--template" not in sys.argv
            and (args.seed or not acts)):
        print(f"No {USER_TEMPLATE} yet — run /gear to write one from your repos, or copy\n"
              f"{EXAMPLE_TEMPLATE} there and point it at yours.", file=sys.stderr)
        sys.exit(0 if args.seed else 1)

    if args.projects:
        print(json.dumps(load_projects(args.template)))
        return

    if args.snapshot:
        print(json.dumps(save_snapshot()))
        return

    if args.panes is not None:
        try:
            rows = panes(args.panes or None)
        except HerdrError as e:
            sys.exit(f"error: {e}")
        if args.json:
            print(json.dumps(rows))
        else:
            for r in rows:
                print(f"{r['pane']:<8} {r['status'] or '?':<8} {r['ctx'] or '':>5}  {r['label'] or ''}"
                      f"  {(r['session'] or '')[:8]}  {r['title'] or ''}")
        return

    if (args.spawn or args.scale or args.status or args.seed or args.retire or args.clear or args.restart
            or args.stop or args.restore):
        # start_agent narrates to stdout; keep stdout for the JSON result.
        if args.json:
            sys.stdout = sys.stderr
        projects = {p["label"]: p for p in load_projects(args.template)}
        try:
            if args.status:
                out = status(list(projects.values()))
            else:
                with board_lock():
                    if args.seed:
                        out = seed(list(projects.values()))
                    elif args.restore:
                        out = restore()
                    elif args.spawn:
                        if not args.cwd:
                            sys.exit("--spawn needs --cwd")
                        out = spawn(args.spawn, args.cwd, args.name, args.prompt,
                                    project=projects.get(args.spawn), resume=args.resume)
                    elif args.scale:
                        if (args.to is None) == (args.by is None):
                            sys.exit("--scale needs exactly one of --to or --by")
                        out = scale(args.scale, args.to, args.by, args.cwd, projects.get(args.scale))
                    elif args.clear:
                        out = clear(args.clear, args.force, args.prompt)
                    elif args.restart:
                        out = restart(args.restart, args.force)
                    elif args.stop:
                        out = stop(args.stop, args.force)
                    else:
                        out = retire(args.retire, args.force)
        except (HerdrError, subprocess.TimeoutExpired) as e:
            if args.json:
                print(json.dumps({"error": str(e)}), file=sys.__stdout__)
            sys.exit(1 if args.json else f"error: {e}")
        if args.json:
            print(json.dumps(out), file=sys.__stdout__)
        elif args.restore:
            for row in out["restored"]:
                print(f"{row['name']:16} resumed {row['session']} in {row['pane']}")
            for row in out["failed"]:
                print(f"{row['name'] or '?':16} FAILED: {row['error']} (cd {row['cwd']} && claude --resume {row['session']})")
        elif args.seed:
            for row in out:
                print(f"{row['space']:16} {row.get('error') or row['seeded'] or 'already running'}")
        elif isinstance(out, list):
            for row in out:
                print(f"{row['space']:16} {row['sessions']:>2}/{row['cap']}  {row['status']}")
        else:
            print("\n".join(f"{k}: {v}" for k, v in out.items()))
        return

    if os.environ.get("HERDR_ENV") != "1" and not args.dry_run:
        sys.exit("Not running inside Herdr. Start a session first: herdr")

    with open(args.template, "rb") as fh:
        tpl = tomllib.load(fh)
    vars_ = tpl.get("vars", {})

    try:
        if args.ticket:
            print(f"Ticket space {args.ticket}:")
            n = build_ticket(args.ticket, tpl, args.agents, args.dry_run)
        else:
            have = set() if args.dry_run else existing_labels()
            n = skipped = built = 0
            for spec in tpl.get("space", []):
                if args.space and spec["label"] not in args.space:
                    continue
                if spec["label"] in have:
                    print(f"  {spec['label']} — already exists, skipping")
                    skipped += 1
                    continue
                n += build_space(spec, vars_, args.agents, args.dry_run)
                built += 1
            if skipped and not built:
                # The usual cause: `herdr session stop` keeps session.json, so a
                # relaunch restores the old board and every label is taken.
                print("\nNothing built — every space already exists. If you just "
                      "relaunched Herdr\nto rebuild, it restored the saved "
                      "session. From a terminal outside Herdr:\n"
                      "  herdr session stop default\n"
                      "  rm -f ~/.config/herdr/session.json\n"
                      "  herdr",
                      file=sys.stderr)
    except HerdrError as e:
        sys.exit(f"error: {e}")

    print(f"\n{n} agent(s) started." if args.agents else "\nLayout built (no agents).")
    print("""
  prefix+shift+1..9   jump to a space      prefix+1..9   jump to a tab
  prefix+shift+j / k  cycle the attention queue (blocked first)
  prefix+o            jump to whatever last notified you

  herdr agent list                              # who is idle / working / blocked
  ./scripts/herdr-spaces.py --ticket NW-471   # full-stack ticket space""")


if __name__ == "__main__":
    main()
