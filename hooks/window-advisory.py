#!/usr/bin/env python3
"""SessionStart + UserPromptSubmit hook: show the 5-hour usage window you are in.

On a plan with no 5-hour limit (Ultra, 2026-10) it says where the WEEK stands instead and
publishes no boundary -- see week_only(). Everything below is the 5h case.

The problem this solves
-----------------------
The 5h window opens on your FIRST message and hard-closes exactly 5h later, whether or not
you used it. So the first message of the day silently sets the phase of every window that
follows -- and it is the one decision made with the least information, because nothing in
the UI shows window state.

Measured over July 2026 (53 windows, all projects, EDT):

  * 9 of 53 windows (17%) had ALL their activity inside the first hour, then died with 4h+
    of allowance unused. Worst instances: Jul 27 02:17 ($26 of work, 39 min used),
    Jul 05 20:40 ($26, 56 min), Jul 17 02:19 ($17, 54 min).

  * Anchoring the day at 11:00 tiles the active span (11:00-02:00) into THREE balanced
    windows -- 11/16/21, burns 29.3 / 28.0 / 24.1 avg $. Anchoring at 09:00 instead
    sprawls the same work across FIVE (20.2 / 33.0 / 25.7 / 11.1 / 1.7): a 12% higher peak
    window, and it splits the 13:00-18:00 peak across a boundary so the throttle lands
    mid-afternoon instead of at a natural break.

Neither rule is enforceable -- they govern a human, not the model. So this hook does the
one thing that actually helps: it puts the window state in front of you at the moment the
decision is live, and says nothing at all when there is nothing to decide.

Every branch here points the same direction -- spend the window down. The tail branch used
to point the other way ("land something small, or wait for the reset and start the real
block there"), which was wrong twice over: a window close is not an interruption (nothing
gets cut off; the next message simply opens a fresh window with a full allowance), and
idling the remainder destroys allowance that does not bank. It also leaked into the model's
answers as clock-based caveats on deliverables. Scoping work down for the clock is the
user's call, so no branch here makes it.

Why it also runs on UserPromptSubmit (--prompt)
-----------------------------------------------
A window opens on a MESSAGE, which SessionStart cannot see -- it runs strictly before the
first one. So a session that starts cold got the prediction ("your next message opens
17:36-22:36") and then nothing at all for the following five hours: the OPEN branch below was
only reachable by starting ANOTHER session after the window was already open. Measured on
2026-07-31, that is exactly what happened -- the window opened at 17:36 and no hook ever
confirmed it. --prompt closes that hole by announcing the transition on the message that
causes it, once per session per window (see announced()).

That branch carries more than the cold start it was written for. Only 2% of session starts
(11 of 454, last 14 days) happen with no window open -- but a window opens ~1.4 times a day
and every session already running has to be told, because SessionStart fired for them hours
earlier against the previous boundary. Measured over the 26h after it shipped: 15 firings
against SessionStart's 68. It is the only signal a long-lived session gets that it is now on
a fresh allowance, which is why it prints through `systemMessage` rather than stdout --
see announce_open().

The common path is one file read, not a scan: the boundary below is already published, so
--prompt only pays for recent_timestamps() on the prompt that finds it stale -- i.e. the one
opening a window -- and republishes immediately so the next prompt is cheap again.

This also publishes the boundary to $TMPDIR/claude-window-end, because computing it means
scanning every transcript from the last LOOKBACK_DAYS -- affordable once per session start,
never per tool call. hooks/seam-press.sh reads that file on a hot path and re-invokes this
one with --refresh when it goes stale.

Registered in ~/.claude/settings.json under SessionStart (no flag) and UserPromptSubmit
(--prompt). See docs/context-cost-strategy.md §2a (the window is use-it-or-lose-it).
"""

import datetime
import glob
import json
import os
import re
import sys

WINDOW_H = 5
# Derived from July 2026's activity distribution; re-run /session-audit to re-fit. The
# number is a property of when this person works, not of the product.
ANCHOR_HOUR = 11
# Below this the window is a tail -- which is a reason to spend it down, never a reason to
# hold work back. See docs/context-cost-strategy.md §2a.
NEARLY_SPENT_MIN = 45
LOOKBACK_DAYS = 3
WEEK_S = 7 * 86400
# Walter's statusline tap (workstation/hooks/statusline-tap.sh) logs the plan meter here.
USAGE_HISTORY = os.path.expanduser('~/.local/state/walter/usage-history.jsonl')

TS_RE = re.compile(rb'"timestamp":"(20\d\d-\d\d-\d\dT\d\d:\d\d:\d\d)')
LOCAL = datetime.datetime.now().astimezone().tzinfo
CACHE = os.path.join(os.environ.get('TMPDIR', '/tmp'), 'claude-window-end')
# Per-session, so the announcement follows the reader rather than the window: two sessions
# live across the same boundary both need telling, and a shared marker would let whichever
# one spoke first silence the other. Same reasoning as seam-press.sh's per-agent marker.
MARKER = os.path.join(os.environ.get('TMPDIR', '/tmp'), 'claude-window-open-')


def publish(end):
    """Write the boundary as an epoch second, or empty when no window is open.

    Empty is written rather than left alone on purpose: a stale value from the window that
    just closed would make seam-press.sh fire against the wrong boundary, and firing early
    is the one failure mode that costs allowance. Concurrent sessions all write the same
    answer, so an atomic replace makes the race harmless.
    """
    try:
        tmp = f'{CACHE}.{os.getpid()}'
        with open(tmp, 'w') as fh:
            fh.write(f'{int(end.timestamp())}\n' if end else '')
        os.replace(tmp, CACHE)
    except OSError:
        pass


def cached_end():
    """The published boundary, or None when it is absent or empty (no window was open)."""
    try:
        with open(CACHE) as fh:
            raw = fh.read().strip()
    except OSError:
        return None
    try:
        return datetime.datetime.fromtimestamp(int(raw), LOCAL) if raw else None
    except ValueError:
        return None


def announced(session, end):
    """True if this session already announced the window ending at `end`; marks it if not.

    Check and mark are one call on purpose -- every caller does both, and splitting them
    invites a branch that announces without marking, which would repeat the message on every
    prompt for five hours. Keyed by boundary, not by a flag, so the next window re-arms it.
    """
    path = MARKER + (session or 'x')
    stamp = str(int(end.timestamp()))
    try:
        with open(path) as fh:
            if fh.read().strip() == stamp:
                return True
    except OSError:
        pass
    try:
        with open(path, 'w') as fh:
            fh.write(stamp + '\n')
    except OSError:
        pass
    return False


def announce_open(start, end, now, tz, as_prompt=False):
    left = int((end - now).total_seconds() // 60)
    headline = (f"Usage window OPEN since {start:%H:%M} {tz} -- closes {end:%H:%M}, "
                f"{left // 60}h {left % 60}m left.")
    if left <= NEARLY_SPENT_MIN:
        body = (f"That remainder does not bank, and {end:%H:%M} is a seam, not a stop: "
                "the next message after it opens a fresh window with a full allowance. "
                "Spend this down and flow through. Do not scope work down for the clock "
                "-- that call is the user's. The only thing worth timing is being at a "
                "committable point when you cross.")
    else:
        body = ("This window is already paid for -- it closes at that time whether or "
                "not you use it. Front-load the heavy work into it.")

    if not as_prompt:
        print(headline)
        print(body)
        return

    # UserPromptSubmit renders nothing: its stdout is folded into the model's context as a
    # hook_success attachment and never drawn in the TUI. Measured on 2026-08-01 -- this branch
    # had fired 15 times in the 26h since it was added, every one of them invisible to the human
    # it was written for, which reads from the pane as "the hook stopped working."
    #
    # `systemMessage` is the field that draws (all hooks, per the CLI's own hook docs), so the
    # announcement goes out twice: one line on screen, the full text into context. It stays one
    # line because this fires on a prompt the user just typed -- it is a status note next to
    # their own message, not a briefing.
    json.dump({
        "systemMessage": headline,
        "hookSpecificOutput": {
            "hookEventName": "UserPromptSubmit",
            "additionalContext": f"{headline}\n{body}",
        },
    }, sys.stdout)


def on_prompt(now, tz, session):
    """UserPromptSubmit: announce the window this message is in, once per session.

    Silent whenever the session has already been told -- which is the overwhelmingly common
    case, because SessionStart marks the boundary it reports. The message a cold session
    actually needs is the one below: the window opened just now, BECAUSE of this prompt.
    """
    end = cached_end()
    if end is not None and end > now:
        start = end - datetime.timedelta(hours=WINDOW_H)
    else:
        # Stale or empty boundary. Pay for the scan here rather than trusting now+5h: an
        # empty cache usually does mean "nothing open", but if another session opened one
        # while this cache was cleared, guessing would publish a boundary LATER than the
        # truth -- and seam-press.sh only refreshes once its boundary has passed, so a
        # too-late value suppresses the press for the rest of the window.
        try:
            start = current_window(recent_timestamps())
        except Exception:
            return
        end = start + datetime.timedelta(hours=WINDOW_H) if start else None
        if end is None or end <= now:
            # The scan confirms nothing was open, so THIS message is what opens the window.
            start, end = now, now + datetime.timedelta(hours=WINDOW_H)
        publish(end)

    if announced(session, end):
        return
    announce_open(start, end, now, tz, as_prompt=True)


def recent_timestamps():
    """Every assistant-turn timestamp in the last LOOKBACK_DAYS, across all projects.

    Byte-level regex rather than json.loads: this runs on the user's session start and the
    transcripts reach tens of MB. We only need the instants, not the records.
    """
    cutoff = datetime.datetime.now().timestamp() - LOOKBACK_DAYS * 86400
    out = []
    roots = [
        os.path.expanduser('~/.claude/projects/*/*.jsonl'),
        os.path.expanduser('~/.claude/projects/*/*/subagents/*.jsonl'),
    ]
    for pattern in roots:
        for path in glob.glob(pattern):
            try:
                if os.path.getmtime(path) < cutoff:
                    continue
                with open(path, 'rb') as fh:
                    blob = fh.read()
            except OSError:
                continue
            for m in TS_RE.finditer(blob):
                out.append(m.group(1).decode())
    stamps = []
    for s in sorted(set(out)):
        try:
            dt = datetime.datetime.fromisoformat(s).replace(
                tzinfo=datetime.timezone.utc).astimezone(LOCAL)
        except ValueError:
            continue
        if dt.timestamp() >= cutoff:
            stamps.append(dt)
    return sorted(stamps)


def current_window(stamps):
    """Greedy-tile windows over recent activity; return the newest window's start.

    Correct tiling needs the full history, but any gap >= WINDOW_H provably closes every
    open window -- so the first stamp after the most recent such gap is a true window
    boundary. A daily sleep gap guarantees one inside the lookback.
    """
    if not stamps:
        return None
    anchor = stamps[0]
    for prev, cur in zip(stamps, stamps[1:]):
        if (cur - prev).total_seconds() >= WINDOW_H * 3600:
            anchor = cur
    start = anchor
    for s in stamps:
        if s < start:
            continue
        if (s - start).total_seconds() >= WINDOW_H * 3600:
            start = s
    return start


def week_only():
    """The weekly reading when this account has no 5-hour limit, else None.

    Ultra (2026-10) drops the 5-hour limit for verified accounts; Pro and Max keep it. The plan
    itself is visible nowhere, but the meter shows it: Walter's statusline tap logs every move of
    the `rate_limits` Claude Code hands the statusline. On a plan with a 5h window, any use
    opens one, so the week growing while `five_hour` stays null means there is no window to open.
    A bare null is not enough -- a 5h plan between windows reports null too, until its next
    message. No history (a teammate without Walter, or a stale log) keeps the 5h behaviour.
    """
    try:
        with open(USAGE_HISTORY) as fh:
            lines = fh.readlines()[-3000:]
    except OSError:
        return None
    # Week readings compare as (reset, %), so a new week counts as growth too. `base` is the week
    # at the last 5h reading (or at the first null one, if the log never saw a 5h window).
    base, top, last = None, None, None
    for line in lines:
        try:
            rec = json.loads(line)
        except ValueError:
            continue
        week = rec.get('seven_day') or {}
        key = (week.get('resets_at') or 0, week.get('used_percentage') or 0)
        last = rec
        if rec.get('five_hour'):
            base, top = key, None
        else:
            base = key if base is None else base
            top = key if top is None or key > top else top
    if not last or last.get('five_hour') or not last.get('seven_day'):
        return None
    if datetime.datetime.now().timestamp() - (last.get('at') or 0) > 86400:
        return None
    if top is None or top <= base:
        return None
    return last['seven_day']


def announce_week(week, now, tz):
    pct = round(week.get('used_percentage') or 0)
    # astimezone() rather than LOCAL: LOCAL is today's fixed offset, and a week can cross DST.
    reset = datetime.datetime.fromtimestamp(week['resets_at']).astimezone()
    left = (reset - now).total_seconds()
    gone = round(max(0, min(100, 100 - left / WEEK_S * 100)))
    print(f"No 5-hour window on this plan -- the WEEK is the binding allowance: {pct}% used, "
          f"{gone}% of it gone, resets {reset:%a %H:%M %Z}.")
    if pct < gone:
        print(f"Behind pace by {gone - pct} points. That allowance does not bank -- front-load "
              "the heavy work and fan out; there is no 5h deadline to beat, only the week's.")
    else:
        print("At or ahead of pace. Hitting the cap is fine (the objective is PRs, not "
              "conserving); just know a cap now lasts until the weekly reset.")


def main():
    # --refresh: publish the boundary and say nothing. Called by seam-press.sh when its cached
    # boundary has expired, out of band so it never blocks a tool call.
    refresh = '--refresh' in sys.argv
    prompt = '--prompt' in sys.argv
    payload = {}
    if not refresh:
        try:
            payload = json.load(sys.stdin) or {}
        except Exception:
            payload = {}
    session = payload.get('session_id') or ''

    now = datetime.datetime.now(LOCAL)
    tz = now.strftime('%Z')

    # No 5h limit: publish no boundary (seam-press.sh then stays quiet -- there is no seam) and
    # skip the transcript scan. Only SessionStart speaks; per-prompt there is nothing that
    # changes on a message, unlike a window opening.
    week = week_only()
    if week:
        publish(None)
        if not refresh and not prompt:
            announce_week(week, now, tz)
        return

    if prompt:
        on_prompt(now, tz, session)
        return

    try:
        start = current_window(recent_timestamps())
    except Exception:
        return

    if start is not None:
        end = start + datetime.timedelta(hours=WINDOW_H)
        if now < end:
            publish(end)
            if refresh:
                return
            # Mark before printing: this session has now been told about this boundary, so
            # the --prompt run on its very first message must stay quiet.
            announced(session, end)
            announce_open(start, end, now, tz)
            return

    # No window open: the next message opens one, and sets the day's phase. Clear the cached
    # boundary rather than predicting now+5h -- the window opens on the first MESSAGE, which
    # may be hours away, and a boundary guessed early would make seam-press.sh fire early.
    publish(None)
    if refresh:
        return

    end = now + datetime.timedelta(hours=WINDOW_H)
    print(f"NO usage window open. Your next message opens one: "
          f"{now:%H:%M}-{end:%H:%M} {tz}.")

    if now.hour < ANCHOR_HOUR:
        tiles = " / ".join(
            f"{(now.hour + i * WINDOW_H) % 24:02d}:{now.minute:02d}" for i in range(3))
        a_tiles = " / ".join(f"{(ANCHOR_HOUR + i * WINDOW_H) % 24:02d}:00" for i in range(3))
        print(f"That anchors the whole day at {now:%H:%M} -- windows tile {tiles}, and the "
              f"13:00-18:00 peak lands split across a boundary.")
        print(f"Measured anchor is {ANCHOR_HOUR:02d}:00 ({a_tiles}, three balanced windows "
              f"covering 11:00-02:00). Opening now instead of at {ANCHOR_HOUR:02d}:00 costs "
              "roughly two extra windows and a 12% higher peak-window burn.")
        print("Worth it only if you are starting the real block NOW and running it "
              "continuously. If this is a quick check, it spends a window on a task that "
              "cannot fill it.")
    else:
        print("In July, 9 of 53 windows (17%) were opened by a task that finished inside "
              "the first hour and then died with 4h+ unused. If this is a quick check "
              "rather than the start of a real block, that is what this message is about.")


if __name__ == '__main__':
    main()
