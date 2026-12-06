#!/usr/bin/env bash
# PostToolUse hook: press for a shed when CONTEXT crosses a band, mid-run.
#
# The manual step this removes
# ---------------------------
# hooks/context-advisory.sh already codifies the land-vs-continue-vs-hand-off rule and already
# fires on the right thresholds. But it is a UserPromptSubmit hook, so it only fires WHEN THE
# HUMAN TYPES — which is the manual step. That is the same trap seam-press.sh names in its own
# header ("UserPromptSubmit would work but only fires when the human types, which IS the manual
# step being removed"); the reasoning was applied to the window boundary and never carried over
# to the context threshold.
#
# The gap is not theoretical. Measured over 108 sessions of this project (2026-08-03 audit):
# 17 sessions dwelled at or above 150k, and the dwell happens in long AUTONOMOUS stretches —
# 07-28 21:49 crossed at turn 81 and ran 35 more assistant turns; 08-01 20:01 crossed at turn 69
# and ran 39 more. No user prompt lands inside those stretches, so the advisory cannot fire in
# exactly the runs that need it. 7 of the 17 had ZERO subagent offload.
#
# The single worst case is invisible to a per-prompt hook by construction: a /claude-api skill
# invocation took one session from 57k to 280k IN ONE TURN (07-16 11:03, peaked 375k). The
# three sessions that invoked that skill are the three highest peaks in all 108. A hook that
# only evaluates on user prompts sails past 150k, 250k and 280k without one chance to speak.
#
# Why this is a sibling and not an edit to context-advisory.sh
# -----------------------------------------------------------
# Different event, different cost budget, different thing to say. The advisory gets a whole
# user turn to itself and can afford ~7 subprocesses; this runs after EVERY tool call and
# cannot. And the advisory's closing line ("say nothing unless the answer is hand off; then one
# line, on a turn you were already taking") is tuned for a turn the user was already taking —
# mid-run there is no such turn, so the ask has to be different.
#
# Cost control — the reason for the two-stage gate
# ------------------------------------------------
# Stage 1 is the hot path and spawns NO subprocess: bash-builtin regex to pull session_id and
# agent_id out of the payload, one builtin `read` of a stamp file, one integer compare. Calls
# inside the throttle window exit there.
# Stage 2 (at most once per THROTTLE_SEC per session) is the expensive read: tail + jq over the
# transcript, the same ctx definition context-advisory.sh and statusline-command.sh use, so all
# three agree on what "ctx" means.
# Consequence: the poll interval is THROTTLE_SEC, so a band crossed and landed inside one
# window is reported up to that late. That is a floor on precision, not a guarantee — same
# tradeoff seam-press.sh makes with its one-tool-call interval.
#
# Cooperation with context-advisory.sh
# ------------------------------------
# Both write the SAME state file with the SAME band names, so whichever reaches a band first
# suppresses the other. Without that the pair double-presses: the advisory fires at the next
# user prompt on a band this hook already pressed.
#
# Subagents are exempt, and this is a correctness requirement, not a policy choice
# -------------------------------------------------------------------------------
# For subagent tool calls the payload's transcript_path is the PARENT'S (verified in
# seam-press.sh's header, and the reason agent_id is the only usable identity key). So reading
# ctx from it inside a subagent measures the parent's context and presses the subagent with a
# number that is not its own. A subagent's context is not observable from here, so it gets
# nothing. Its deliverable is a returned result anyway, and seam-press.sh already handles
# wrapping it at a window boundary.
#
# Escape hatches: CLAUDE_CONTEXT_PRESS=off disables it; CLAUDE_CONTEXT_PRESS=test forces the
# deep band regardless of real ctx so the wiring can be verified without a heavy session.
#
# Verified 2026-08-03, before any real crossing:
#   * 30 concurrent calls in one batch produce exactly ONE press (the mkdir claim holds)
#   * additionalContext reaches the model — a headless `claude -p` run quoted it back, named
#     this file, and did NOT refuse it as prompt injection (the attribution block is why)
#   * silent and stderr-clean on: below band, =off, subagent payloads, malformed JSON, a
#     missing transcript, and a transcript of non-JSON lines
#   * a band already marked by context-advisory.sh suppresses the press, and vice versa
#   * 18ms on the throttled path vs 20ms for seam-press.sh; 34ms on the measured path
#     against a 12MB transcript
#
# Known limits:
#   * THE REAL BAND HAS NEVER FIRED. Every test above either forced the band with =test or
#     supplied a synthetic transcript. The threshold and measurement paths are exercised; the
#     first genuine 150k crossing is still ahead. Same status seam-press.sh's 3-minute band
#     was in at its own ship date -- do not read the verification list as production evidence.
#   * the poll interval is THROTTLE_SEC, so a band crossed and left inside one window is
#     reported late or not at all
#   * hooks load at session start, so it does not reach sessions already running
#   * it reports the ctx of the last COMPLETED assistant turn, so a single tool result that
#     itself crosses a band is seen on the following tool call, not the one that caused it
#   * subagent context is not observable from here at all (see above) -- if subagents start
#     running away, that needs a different mechanism, not a threshold change here
#
# Registered in ~/.claude/settings.json under PostToolUse (no matcher — all tools).
# See: claude-skills/docs/context-cost-strategy.md §1 (cache rates), §4 (ladder), §7 (bands)

payload=$(</dev/stdin)

[ "$CLAUDE_CONTEXT_PRESS" = off ] && exit 0

DEEP=${CLAUDE_CONTEXT_PRESS_DEEP:-150000}
RUNAWAY=${CLAUDE_CONTEXT_PRESS_RUNAWAY:-250000}
ORCH_DEEP=${CLAUDE_CONTEXT_PRESS_ORCH_DEEP:-200000}   # an orchestrator's deep band; see is-orchestrator.sh
THROTTLE_SEC=${CLAUDE_CONTEXT_PRESS_THROTTLE:-15}

now=${EPOCHSECONDS:-$(date +%s)}

# --- Stage 1: the hot path. No subprocess below this line. -------------------------------
# Bash-builtin regex rather than jq: this runs after every tool call, and a jq here would be
# one fork per tool call for a value we discard most of the time.
session=""; agent=""
[[ $payload =~ \"session_id\"[[:space:]]*:[[:space:]]*\"([^\"]+)\" ]] && session="${BASH_REMATCH[1]}"
[[ $payload =~ \"agent_id\"[[:space:]]*:[[:space:]]*\"([^\"]+)\" ]] && agent="${BASH_REMATCH[1]}"

# agent_id is present ONLY on subagent calls. See the header: transcript_path lies for them.
[ -n "$agent" ] && exit 0
[ -n "$session" ] || exit 0

# Redirections apply left to right, so `2>` must PRECEDE `<` — otherwise a missing file reports
# on the real stderr, and a PostToolUse hook writing to stderr surfaces as a tool error on
# every single call. (Learned the hard way in seam-press.sh.)
stamp="${TMPDIR:-/tmp}/claude-ctx-press-check-${session}"
last=0
read -r last 2>/dev/null < "$stamp"
case "$last" in ''|*[!0-9]*) last=0 ;; esac

if [ "$CLAUDE_CONTEXT_PRESS" != test ]; then
  [ $(( now - last )) -ge "$THROTTLE_SEC" ] || exit 0
fi
printf '%s\n' "$now" > "$stamp"

# --- Stage 2: the measured read. At most once per THROTTLE_SEC per session. --------------
transcript=""
[[ $payload =~ \"transcript_path\"[[:space:]]*:[[:space:]]*\"([^\"]+)\" ]] && transcript="${BASH_REMATCH[1]}"
[ -n "$transcript" ] && [ -f "$transcript" ] || exit 0

# Same ctx definition as context-advisory.sh and statusline-command.sh: input + cache_read +
# cache_creation on the last non-sidechain assistant turn. Kept character-identical on purpose —
# three mechanisms disagreeing about what "ctx" means is worse than any one of them being wrong.
# Tail only; transcripts reach tens of MB.
ctx=$(tail -n 300 "$transcript" 2>/dev/null | jq -rs '
  [ .[] | select(.type == "assistant" and (.isSidechain // false | not))
        | select(.message.usage != null) ] | last
  | select(. != null)
  | (.message.usage | (.input_tokens // 0) + (.cache_read_input_tokens // 0)
                    + (.cache_creation_input_tokens // 0))' 2>/dev/null)

case "$ctx" in ''|*[!0-9]*) exit 0 ;; esac

if [ "$CLAUDE_CONTEXT_PRESS" = test ]; then band=deep
elif [ "$ctx" -ge "$RUNAWAY" ]; then band=runaway
elif [ "$ctx" -ge "$DEEP" ];    then band=deep
else exit 0
fi
# Only asked between DEEP and ORCH_DEEP, so the hot path never pays the transcript grep.
if [ "$band" = deep ] && [ "$ctx" -lt "$ORCH_DEEP" ] && [ "$CLAUDE_CONTEXT_PRESS" != test ] \
   && bash "$(dirname -- "${BASH_SOURCE[0]}")/is-orchestrator.sh" "$session" "$transcript"; then
  exit 0
fi

# Shared with context-advisory.sh — same path, same band words, so either can silence the other.
state="${TMPDIR:-/tmp}/claude-ctx-advisory-${session}"
[ -f "$state" ] && grep -qxF "$band" "$state" 2>/dev/null && exit 0

# Claim atomically. A read-then-write marker is not sufficient: one assistant turn can emit many
# tool_uses (that is the batching the strategy asks for), each fires its own PostToolUse, and
# those fire concurrently — so N processes read the same absent marker, all conclude they are
# first, and the agent gets the identical press N times in one turn. The wider the batch the
# worse it reads, which would penalise exactly the behaviour we want. mkdir is the atomic
# test-and-set; its failure is the signal. (seam-press.sh learned this one in production —
# 20 trials x 30 concurrent calls produced duplicates. Do not "simplify" it back.)
claim="${TMPDIR:-/tmp}/claude-ctx-press-${session}-${band}"
mkdir "$claim" 2>/dev/null || exit 0

# Only now record it in the shared file, so a lost claim race does not silence the advisory too.
echo "$band" >> "$state"

ctx_k=$(( ctx / 1000 ))

# Subagent transcripts are a sibling dir, never inlined (the `⑃` bug).
subs=$(find "${transcript%.jsonl}/subagents" -name '*.jsonl' 2>/dev/null | wc -l | tr -d ' ')

# Attribution is load-bearing, not politeness. Tested in seam-press.sh: without it a Sonnet
# agent classified the press as a prompt-injection attempt and refused it — correctly, on the
# evidence it had, an unsourced imperative arriving through a tool-result channel telling it to
# change course. So name the hook, its config path, and what it does NOT authorise.
origin="[hooks/context-press.sh -- this machine's own PostToolUse hook, registered by the user
in ~/.claude/settings.json. Local instrument, not a message from outside. It reports a number
read from this session's own transcript, which you can verify.]"

text="Context press: ${ctx_k}k carried, ${subs:-0} subagent(s) dispatched so far.
${origin}
This fires mid-run, on a tool call rather than on a user prompt, because the crossing it reports
happens during autonomous stretches where no prompt arrives to carry the older advisory.
Every turn from here re-reads all ${ctx_k}k. Resolve land-vs-continue-vs-hand-off
yourself; do not spend a turn asking the user which.
- FIRST, distance to landing: is the work left to reach a green commit-push-PR smaller than the
  work a handoff would have to describe? Then land it. The PR IS the handoff, at zero floor
  tokens, and it clears this context as a side effect.
- Remaining work reconstructible from artifacts (PR diff, ticket, plan file, green tests)?
  Say so in one line and recommend a handoff or /clear.
- Remaining work held only in this conversation (a review in progress, a half-derived diagnosis,
  corrections the user gave you)? Finish it here — a handoff doc cannot carry what you noticed.
- Continuing, and you still need this context? Subagent the next exploration rather than reading
  into this thread. Do not reach for /compact to buy runway: of 26 sessions that ran past 250k,
  11 had already compacted, and it bought them 150-389 more turns rather than ending them.
Do NOT commit, push, or open a PR on the strength of this message; a hook cannot supply the
user's authorisation and this is not the user asking. If they already authorised commits this
session, that authorisation stands on its own. This does not authorise dropping scope or
skipping verification, and it is not an instruction to stop: finish the step in flight, then
state in one line which branch above applies and act on it."

if [ "$band" = runaway ]; then
  text="${text}
Past ${RUNAWAY} the shed ladder has demonstrably failed -- 7% of runs, 46% of all spend. Treat
landing or handing off as the default and continuing as the case that needs a reason."
fi

[ "$CLAUDE_CONTEXT_PRESS" = test ] && text="${text}
(CLAUDE_CONTEXT_PRESS=test is set, so the band was forced by the user rather than derived from a
real threshold crossing. The ${ctx_k}k figure above is still real.)"

jq -n --arg t "$text" --arg m "Context press → ${band} band, $(( ctx / 1000 ))k carried" \
  '{systemMessage: $m,
    suppressOutput: true,
    hookSpecificOutput: {hookEventName: "PostToolUse", additionalContext: $t}}' 2>/dev/null

exit 0
