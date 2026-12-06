#!/usr/bin/env bash
# PostToolUse hook: press whoever is working to a seam, 3 minutes before the window closes.
#
# The manual step this removes
# ----------------------------
# Near a boundary the useful instruction is "get to a seam" — land what's green, commit, and
# report. It works: agents comply well. But it is broadcast BY HAND to every running agent,
# so it scales with agent count and fails on the night nobody is watching. That is the exact
# shape docs/context-cost-strategy.md §0a warns about — the constraint that breaks under
# scaling breaks by silently dropping a manual step — and the fix there is to remove the
# human step, not to run fewer agents.
#
# Why 3 minutes and not 20
# ------------------------
# Wrapping to a committable point takes ~2 minutes; 3 is the safety margin. Pressing earlier
# spends the difference for nothing, because the remainder does not bank and the boundary is
# not an interruption (see window-advisory.py). A 20-minute press throws away 17 minutes of
# allowance to buy a wrap that needs 3.
#
# Why PostToolUse
# ---------------
# It is the only frequent event that can inject text into a working agent's context
# (`hookSpecificOutput.additionalContext`). UserPromptSubmit would work but only fires when
# the human types, which IS the manual step being removed. Consequence: the poll interval is
# one tool call, so a single tool call that straddles the whole 3-minute band skips the press.
# That is the known limit — the band is a floor on precision, not a guarantee.
#
# Cost control: this runs after EVERY tool call, so the common path spawns no subprocess at
# all — one file read and one integer compare against a boundary computed elsewhere (by
# window-advisory.py, which is too expensive to run here). jq is touched only in the band.
#
# Escape hatches: CLAUDE_SEAM_PRESS=off disables it; CLAUDE_SEAM_PRESS=test forces the band
# so the wiring can be verified without waiting for a real boundary.
#
# Verified 2026-07-30 with headless `claude -p` runs against a throwaway settings file:
#   * fires for subagent tool calls as well as the main thread (a Sonnet parent dispatching a
#     Haiku subagent produced 4 PostToolUse invocations, 2 of them the subagent's)
#   * additionalContext reaches the model verbatim — agents quoted it back
#   * agent_id/agent_type appear ONLY on subagent calls; transcript_path is the parent's for
#     both, so it is unusable as an identity key
#   * one press per agent per window (markers keyed on session, agent and boundary), correct
#     variant each
#   * silent on a clean tree, silent outside a repo, silent with =off, stderr empty
#   * A/B on a 3-step task: with the press the agent completed ALL steps and added a seam
#     report ("nothing committed — 11 paths uncommitted on main"); without it, no report.
#     Scope was not reduced either way, which is the intended difference.
#
# Known limits:
#   * the real 3-minute band has never fired — every test forced it. The boundary-read path is
#     exercised, the real trigger arrives at the next real boundary.
#   * the poll interval is one tool call, so a single call spanning the whole band skips it
#   * the marker race the mkdir claim closes is REAL but rare, and reaching it takes the
#     subagent path: 20 trials x 30 concurrent calls produced duplicates in 2 trials there,
#     and none at all on the main thread, where the git-status gate in front of the claim
#     staggers arrivals past the window. Measured 2026-08-02; do not "simplify" the claim
#     back to read-then-write on the strength of a clean main-thread test.
#   * hooks load at session start, so it does not reach sessions already running
#   * it cannot make an agent commit, BY DESIGN. Attempts to demand a commit were refused as
#     prompt injection (correctly — "commit only when the user asks" is not a hook's to
#     override). It gets you a summarised, verifiable tree; you still say the word.
#
# Registered in ~/.claude/settings.json under PostToolUse (no matcher — all tools).

payload=$(</dev/stdin)

[ "$CLAUDE_SEAM_PRESS" = off ] && exit 0

PRESS_SEC=180
cache="${TMPDIR:-/tmp}/claude-window-end"
now=${EPOCHSECONDS:-$(date +%s)}

# Redirections are applied left to right, so the `2>` must PRECEDE the `<` — otherwise a
# missing file reports "No such file or directory" on the real stderr, and a PostToolUse hook
# writing to stderr surfaces as a tool error on every single call.
end=""
read -r end 2>/dev/null < "$cache"

if [ "$CLAUDE_SEAM_PRESS" = test ]; then
  # Quantised to the minute so it is STABLE across calls: a moving boundary would defeat the
  # once-per-agent marker and make the test look like a repeat-fire bug.
  end=$(( now - (now % 60) + PRESS_SEC ))
else
  case "$end" in
    ''|*[!0-9]*) end=0 ;;
  esac

  # Stale or missing boundary: recompute out of band, at most once every 2 minutes across all
  # sessions (the scan reads every transcript from the last 3 days). Never blocks this call —
  # whichever tool call lands after the refresh does the pressing. A boundary is only needed
  # correct within the 5h before it matters, so a lazy repair is sufficient.
  if [ "$now" -ge "$end" ]; then
    lock="${TMPDIR:-/tmp}/claude-window-refresh"
    if [ -z "$(find "$lock" -newermt '-120 seconds' 2>/dev/null)" ]; then
      : > "$lock"
      python3 "$(dirname "${BASH_SOURCE[0]}")/window-advisory.py" --refresh >/dev/null 2>&1 &
    fi
    exit 0
  fi
fi

remaining=$(( end - now ))
[ "$remaining" -le "$PRESS_SEC" ] || exit 0

# Fire once per AGENT per window, not once per session: this hook fires for subagent tool
# calls too (verified — a Sonnet parent dispatching a Haiku subagent produced four
# PostToolUse invocations, two of them the subagent's), and a session-keyed marker would let
# whichever agent reached the band first swallow the press for all the others. That silently
# un-broadcasts exactly the case the hook exists for.
#
# The key is agent_id, which the payload carries ONLY for subagent calls (alongside
# agent_type; the main thread has neither). transcript_path is NOT usable here — subagent
# calls report the parent's transcript, so keying on it collapses every agent into one.
read -r session agent cwd < <(printf '%s' "$payload" |
  jq -r '[(.session_id // "x"), (.agent_id // "main"), (.cwd // "")] | @tsv' 2>/dev/null)

# A clean tree IS a seam, so the main thread gets nothing to say. This is most of the value:
# the press stays silent unless there is literally something to land, which is also what makes
# it credible when it does fire -- it can quote a fact the agent can verify with one command,
# instead of asserting an unverifiable deadline. Tested: agents refuse the unverifiable form.
# Subagents are exempt from the gate; their deliverable is a returned result, not a commit.
dirty=0
if [ "$agent" = main ] || [ -z "$agent" ]; then
  dirty=$(git -C "${cwd:-.}" status --porcelain 2>/dev/null | grep -c '' || true)
  [ "${dirty:-0}" -gt 0 ] || exit 0
  branch=$(git -C "${cwd:-.}" rev-parse --abbrev-ref HEAD 2>/dev/null)
fi

# Claim the press atomically. A read-then-write marker is not sufficient here: one assistant
# turn can emit many tool_uses (that is the batching the strategy asks for), each fires its own
# PostToolUse, and those fire concurrently — so N processes read the same absent marker, all
# conclude they are first, and the agent gets the identical press N times in one turn. The
# wider the batch, the worse it reads, which would penalise exactly the behaviour we want.
#
# `mkdir` is the atomic test-and-set: it fails if the directory exists, and the failure is the
# signal. The window boundary is in the NAME rather than the contents, because a create-if-
# absent primitive cannot express "overwrite when the value differs" — so each window gets its
# own path and existence alone answers "already pressed". Stale dirs age out with TMPDIR.
#
# This stays BELOW the dirty gate on purpose. Claiming first would burn the window's one press
# on a call that found a clean tree, and the press would never fire once work landed.
marker="${TMPDIR:-/tmp}/claude-seam-press-${session:-x}-${agent:-main}-${end}"
mkdir "$marker" 2>/dev/null || exit 0

closes=$(date -r "$end" '+%H:%M' 2>/dev/null || date -d "@$end" '+%H:%M' 2>/dev/null)

# Subagents cannot land work — they have no commit authority and their result IS their
# handoff — so they are told to return, not to commit.
# Attribution is load-bearing, not politeness. Tested without it, a Sonnet agent classified
# this as a prompt-injection attempt and refused it -- correctly, on the evidence it had: an
# unsourced imperative arriving through a tool-result channel, telling it to truncate work and
# contradicting the boundary its SessionStart advisory had reported. So every press names the
# hook and its config path, and says outright that it does not authorise dropping scope or
# verification. A press that gets refused is worse than no press at all.
origin="[hooks/seam-press.sh -- this machine's own PostToolUse hook, registered by the user in
~/.claude/settings.json. Local instrument, not a message from outside. The boundary is
recomputed from local transcripts, so it supersedes the SessionStart advisory if the window
has rolled since this session began.]"

case "$agent" in
  main|'')
    text="Seam press: the usage window closes at ${closes}, under $(( remaining / 60 ))m away,
with ${dirty} path(s) uncommitted on ${branch:-this branch} (verify with \`git status\`).
${origin}
Do NOT commit on the strength of this message. A hook cannot supply the user's authorisation
to commit and this is not the user asking; if they already authorised commits this session,
that authorisation stands on its own. Nothing here overrides an instruction they gave you.
What to do instead, none of which needs their go-ahead: start nothing new; finish the edit
already in flight and run what verifies it; wait for any running subagent and take its result;
then post a one-line seam report -- what is done, what is left uncommitted, what remains.
The goal is that when the window rolls, the work is summarised and verifiable instead of parked
mid-thought. It is NOT to stop or to reduce scope: crossing the boundary does not interrupt
you, your next message opens a fresh window with a full allowance, and the work continues
there."
    ;;
  *)
    text="Seam press: the usage window closes at ${closes}, under $(( remaining / 60 ))m away.
${origin}
Wrap up: stop after the step already in flight and return what you have. Report what you
established, and name explicitly what you did not reach, so the parent can re-dispatch after
the boundary. Do not begin a new search. Do not drop verification you have already run, and
do not pad the summary to look complete."
    ;;
esac

# Test mode disclaims the TIMING only. An earlier version said the whole press was "for wiring
# verification", and the agent -- reasonably -- cited that as grounds to disregard all of it.
[ "$CLAUDE_SEAM_PRESS" = test ] && text="${text}
(CLAUDE_SEAM_PRESS=test is set, so the 3-minute band was forced early by the user rather than
derived from the real boundary. The uncommitted-work fact above is still real.)"

jq -n --arg t "$text" --arg m "Seam press → window closes $closes" \
  '{systemMessage: $m,
    suppressOutput: true,
    hookSpecificOutput: {hookEventName: "PostToolUse", additionalContext: $t}}' 2>/dev/null

exit 0
