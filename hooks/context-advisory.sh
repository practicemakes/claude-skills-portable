#!/usr/bin/env bash
# UserPromptSubmit hook: price the decision the session is actually facing, once, at depth.
#
# The question "should we hand off, or finish here?" costs a full turn to ask — at the
# context sizes where it becomes live, the most expensive turns in the session. But the
# answer is computable: the model knows what work remains, and this hook supplies the two
# numbers it can't see. So we codify the ANSWER RULE, not the question, and deliver it on a
# turn the user was already taking. Zero extra turns.
#
# It is also zero floor tokens. The rule text lives here rather than in CLAUDE.md — which
# is re-read on every turn of every session — so it costs nothing until the turn it applies
# to, and each section is emitted at most once per session (the cold-resume one, once per
# resume, because each resume is a separately-priced event).
#
# Three signals, measured over the 30 days to 2026-07-29 (376 sessions, $2,429):
#
#   ctx 150k / 250k   mirrors statusline-command.sh, but says different things at each. A
#                     handoff prompt at 150k is usually noise (28% of crossings end within
#                     10 turns), so that band hands over the rule and stays quiet. 250k is
#                     where the shed ladder has demonstrably failed — 26 sessions, 7% of
#                     runs, 46% of all spend — so it asks for a stated recommendation.
#
#   wall-clock age    the strongest runaway predictor measured. Sessions older than 24h are
#                     1% of runs peaking under 150k, 6% of the 150-250k band, and 50% of the
#                     ones past 250k. Nothing else on the bar can see it.
#
#   cold resume       cache entries live 1h (every write in these transcripts is 1h TTL).
#                     Step away longer and the next turn re-writes the WHOLE context at the
#                     write rate instead of reading it at 0.1x — ~20x for one turn. Measured:
#                     $245.65/month, 10% of all spend, across 175 resumes; $2.06 each in the
#                     sessions past 250k, worst single instance $7.10.
#
# The rule leads with distance-to-landing, which the other branches never asked about. When a
# green commit-push-PR is closer than the handoff doc that would describe it, landing dominates
# both alternatives at once: it makes the handoff unnecessary AND clears the context, where
# handing off only does the second and pays a floor to do it. /handoffs create already refuses a
# merge-stranded PR for this reason — leading with it here moves that test up to the moment the
# choice is actually live, instead of after a handoff has already been decided on. Unlike the
# three signals above this branch is reasoned, not measured: it has no 30-day number behind it.
#
# Registered in ~/.claude/settings.json under UserPromptSubmit. See:
#   claude-skills/docs/context-cost-strategy.md  §1 (cache rates), §4 (ladder), §7 (bands)

payload=$(cat)
transcript=$(printf '%s' "$payload" | jq -r '.transcript_path // ""')
session=$(printf '%s' "$payload" | jq -r '.session_id // ""')
[ -n "$transcript" ] && [ -f "$transcript" ] || exit 0

state="${TMPDIR:-/tmp}/claude-ctx-advisory-${session:-unknown}"
fired() { [ -f "$state" ] && grep -qxF "$1" "$state" 2>/dev/null; }
mark()  { echo "$1" >> "$state"; }

# --- Last assistant turn: context carried, model, and when it happened -------------------
# Read only the tail; transcripts reach tens of MB and this hook blocks the user's turn.
read -r ctx model last_ts < <(
  tail -n 300 "$transcript" 2>/dev/null | jq -rs '
    [ .[] | select(.type == "assistant" and (.isSidechain // false | not))
          | select(.message.usage != null) ] | last
    | select(. != null)
    | [ (.message.usage | (.input_tokens // 0) + (.cache_read_input_tokens // 0)
                        + (.cache_creation_input_tokens // 0)),
        (.message.model // "opus"),
        ((.timestamp // "")[0:19] | if . == "" then 0 else (. + "Z" | fromdateiso8601) end)
      ] | @tsv' 2>/dev/null)

case "$ctx" in ''|*[!0-9]*) exit 0 ;; esac

# Premium paid per token when the cache has expired: write rate minus read rate, in $/1M.
# Every cache_creation record in these transcripts is 1h TTL (in $10 / read $0.50 on Opus).
case "$model" in
  *haiku*)  prem_num=190  ;;   # $2.00 − $0.10, in hundredths of a cent per 1M
  *sonnet*) prem_num=570  ;;   # $6.00 − $0.30
  *)        prem_num=950  ;;   # $10.00 − $0.50
esac
dollars() { printf '%d.%02d' $(( $1 / 100 )) $(( $1 % 100 )); }   # cents → $N.NN

emitted=0

# --- Cold resume: the 1h cache TTL has expired while you were away -----------------------
# Fires per resume rather than once per session: each is a separate charge. Gated at 50k so
# premiums under ~$0.50 stay quiet.
if [ -n "$last_ts" ] && [ "$last_ts" -gt 0 ] 2>/dev/null && [ "$ctx" -ge 50000 ]; then
  idle=$(( $(date +%s) - last_ts ))
  if [ "$idle" -ge 3600 ] && ! fired "resume:$last_ts"; then
    mark "resume:$last_ts"
    cents=$(( ctx * prem_num / 1000000 ))
    printf 'Cold resume: idle %dh, so the 1h prompt-cache TTL has expired.\n' $(( idle / 3600 ))
    printf 'This turn re-writes all %sk of carried context at the write rate instead of\n' "$(( ctx / 1000 ))"
    printf 'reading it — roughly $%s for the one turn, ~20x a warm one. It is a one-off, not\n' "$(dollars $cents)"
    echo "a new rate: turns after it are cheap reads again. But every future break longer"
    echo "than an hour costs the same again at whatever the context has grown to, so if a"
    echo "long gap is coming, landing the work or handing off beats parking the session."
    emitted=1
  fi
fi

# --- Wall-clock age: the signal no threshold on the statusline can see -------------------
first_ts=$(head -n 60 "$transcript" 2>/dev/null | jq -rs '
  [ .[] | (.timestamp // "") | select(. != "") ] | first
  | select(. != null) | (.[0:19] + "Z" | fromdateiso8601)' 2>/dev/null)

# Same 50k floor as the resume signal: a session can be a week old and still be nothing to
# act on if it never accumulated anything. Age is only a warning in company with weight.
if [ -n "$first_ts" ] && [ "$first_ts" -gt 0 ] 2>/dev/null && [ "$ctx" -ge 50000 ]; then
  age_h=$(( ( $(date +%s) - first_ts ) / 3600 ))
  if [ "$age_h" -ge 24 ] && ! fired "age"; then
    mark "age"
    [ "$emitted" = 1 ] && echo ""
    printf 'Session age: %dd %dh since its first turn.\n' $(( age_h / 24 )) $(( age_h % 24 ))
    echo "Age is the strongest runaway predictor measured: past 24h it describes 1% of"
    echo "sessions that stay under 150k, but 50% of the ones that pass 250k. A session this"
    echo "old is usually several tasks wearing one context. If the current task is separable"
    echo "from what this session started on, that is the cheap split — end here, start fresh."
    emitted=1
  fi
fi

# --- Context depth: the continue-vs-hand-off rule ----------------------------------------
if   [ "$ctx" -ge 250000 ]; then band=runaway
elif [ "$ctx" -ge 150000 ]; then band=deep
else exit 0
fi
# An orchestrator's deep band is 200k, the same as context-press.sh; see is-orchestrator.sh.
if [ "$band" = deep ] && [ "$ctx" -lt "${CLAUDE_CONTEXT_PRESS_ORCH_DEEP:-200000}" ] \
   && bash "$(dirname -- "${BASH_SOURCE[0]}")/is-orchestrator.sh" "$session" "$transcript"; then
  exit 0
fi
fired "$band" && exit 0
mark "$band"
[ "$emitted" = 1 ] && echo ""

# Subagent transcripts are a sibling dir, never inlined (the `⑃` bug).
subs=$(find "${transcript%.jsonl}/subagents" -name '*.jsonl' 2>/dev/null | wc -l | tr -d ' ')

printf 'Context checkpoint: %sk carried, %s subagent(s) dispatched so far.\n' \
  "$(( ctx / 1000 ))" "${subs:-0}"
echo "Resolve land-vs-continue-vs-hand-off yourself — do not spend a turn asking it."
echo "- FIRST, distance to landing: is the work left to reach a green commit-push-PR smaller"
echo "  than the work a handoff would have to describe? Then land it. The PR IS the handoff,"
echo "  at zero floor tokens, and it clears this context as a side effect. Only fall through"
echo "  when landing is genuinely far — tests red for a cause you have not found, review"
echo "  feedback unaddressed, or the change spans work not yet started."
echo "- Remaining work reconstructible from artifacts (PR diff, ticket, plan file, green tests)?"
echo "  Hand off or /clear. A fresh session rebuilds it for the price of one session floor."
echo "- Remaining work held only in this conversation (a review in progress, a half-derived"
echo "  diagnosis, corrections you gave me)? Finish it here — a handoff doc cannot carry what"
echo "  I noticed, and re-reading the diff next session spends what the handoff saved."
echo "- Continuing, and you still need this context? Subagent the next exploration."
echo "  Do not reach for /compact to buy runway: of the 26 sessions that ran past 250k,"
echo "  11 had already compacted, and it bought them 150-389 more turns rather than"
echo "  ending them. Compaction is only worth it when the work is genuinely almost done."

if [ "$band" = runaway ]; then
  echo "Past 250k the shed ladder has already failed. State the recommendation in one line on"
  echo "this turn, name which branch above applies, and act on it."
else
  echo "Say nothing about this unless the answer is hand off; then one line, on a turn you were"
  echo "already taking."
fi

exit 0
