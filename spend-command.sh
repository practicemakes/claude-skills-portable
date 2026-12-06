#!/usr/bin/env bash
# /spend — accurate running spend for a session (or a day), main thread + subagents.
# (Custom command; distinct from Claude Code's built-in /cost.)
#
# Unlike the statusline's `$` (Claude Code's session-cumulative `.cost.total_cost_usd`, which
# resets on /clear and can't isolate one transcript within a session),
# this sums the ACTUAL `usage` object of every assistant message in the transcript JSONL,
# priced per-model, and rolls up every subagent sidechain — the spend the statusline can't
# see. Rates (per 1M tokens) come from docs/context-cost-strategy.md §1:
#   Opus 5.5   in $4  read $0.20  write5m $5     write1h $8   out $20
#   Opus ≤5    in $5  read $0.50  write5m $6.25  write1h $10  out $25
#   Sonnet 5   in $3  read $0.30  write5m $3.75  write1h $6   out $15
#   Haiku 4.5  in $1  read $0.10  write5m $1.25  write1h $2   out $5
# Unknown model → priced as Opus (conservative). Cache-creation is split by TTL
# (usage.cache_creation.ephemeral_{5m,1h}_input_tokens); if the split is absent the whole
# cache_creation_input_tokens is priced at the 5m rate (the API default TTL).
#
# These are API-EQUIVALENT shadow prices. On a subscription they proxy how fast the usage
# window burns, not a literal bill.
#
# Usage:
#   spend-command.sh                 # current session (newest transcript in this project) + subagents
#   spend-command.sh session <path>  # a specific transcript file + its subagents
#   spend-command.sh day             # every transcript in this project touched today + subagents
#   spend-command.sh day all         # every transcript across ALL projects touched today

# Deliberately NOT errexit/pipefail: jq returns nonzero on any malformed transcript line and
# would abort a whole day's scan. `set -u` still catches variable typos.
set -u

mode="${1:-session}"
arg2="${2:-}"

PROJ_DIR="$HOME/.claude/projects/$(pwd | sed 's#/#-#g')"

# --- jq program: emit one TSV row per assistant msg → model, in, read, write, out, cost($) ---
JQ_PROG='
def rates($m):
  if   ($m|test("opus-5-5";"i")) then [4,0.2,5,8,20]
  elif ($m|test("opus";"i"))   then [5,0.5,6.25,10,25]
  elif ($m|test("sonnet";"i")) then [3,0.3,3.75,6,15]
  elif ($m|test("haiku";"i"))  then [1,0.1,1.25,2,5]
  else [5,0.5,6.25,10,25] end;                       # unknown → Opus
select(.type=="assistant" and (.message.usage != null))
| (.message.model // "unknown")        as $model
| rates($model)                        as $R
| (.message.usage)                     as $u
| ($u.input_tokens // 0)               as $in
| ($u.cache_read_input_tokens // 0)    as $rd
| ($u.output_tokens // 0)              as $out
| (($u.cache_creation.ephemeral_5m_input_tokens) // 0) as $s5
| (($u.cache_creation.ephemeral_1h_input_tokens) // 0) as $s1
| ($u.cache_creation_input_tokens // 0)                as $cctot
| (if ($s5 + $s1) > 0 then $s5 else $cctot end)        as $w5
| (if ($s5 + $s1) > 0 then $s1 else 0     end)         as $w1
| (($in*$R[0] + $rd*$R[1] + $w5*$R[2] + $w1*$R[3] + $out*$R[4]) / 1000000) as $cost
| [(.message.id // .uuid), $model, $in, $rd, ($w5+$w1), $out, $cost] | @tsv
'

# Aggregate a set of files → prints "cost\tin\tread\twrite\tout\tmsgs\tmodels" (one summary line).
aggregate() {
  # shellcheck disable=SC2068
  { cat $@ 2>/dev/null \
    | jq -rc "$JQ_PROG" 2>/dev/null \
    | awk -F'\t' '
        # One API turn is written to the JSONL as SEVERAL records — one per content block
        # (thinking / text / each tool_use) — and the same `usage` object is copied onto every
        # one of them. Summing per record double-counts (measured 2.07x median against Claude
        # Code'"'"'s own .cost.total_cost_usd, n=72). Count each message.id once; records with no
        # id fall back to .uuid, which is per-record and so never collapses two real turns.
        $1 in seen { next }
        { seen[$1]=1;
          cost+=$7; in_+=$3; rd+=$4; wr+=$5; out+=$6; n++;
          m=$2; models[m]++ }
        END {
          ml="";
          for (m in models) ml = ml (ml==""?"":",") m ":" models[m];
          printf "%.4f\t%d\t%d\t%d\t%d\t%d\t%s\n", cost+0, in_+0, rd+0, wr+0, out+0, n+0, ml
        }' ; } 2>/dev/null || true
}

fmt_usd() { awk -v c="$1" 'BEGIN{ printf "$%.2f", c }'; }
fmt_tok() { awk -v t="$1" 'BEGIN{ if(t>=1e6) printf "%.1fM", t/1e6; else if(t>=1e3) printf "%.0fk", t/1e3; else printf "%d", t }'; }

# Print a labeled breakdown line from an aggregate() summary line.
print_line() {
  local label="$1" summary="$2"
  IFS=$'\t' read -r cost in_ rd wr out n models <<<"$summary"
  [ -z "${cost:-}" ] && cost=0
  printf '  %-22s %8s  ' "$label" "$(fmt_usd "$cost")"
  printf 'in %s · read %s · write %s · out %s · %s msgs\n' \
    "$(fmt_tok "${in_:-0}")" "$(fmt_tok "${rd:-0}")" "$(fmt_tok "${wr:-0}")" "$(fmt_tok "${out:-0}")" "${n:-0}"
  # stash cost for grand total
  echo "$cost" >>"$TOTALS"
}

TOTALS="$(mktemp)"
trap 'rm -f "$TOTALS"' EXIT

report_transcript() {
  local t="$1" show_name="$2"
  [ -f "$t" ] || return 0
  local sub_dir="${t%.jsonl}/subagents"
  local name; name="$(basename "$t" .jsonl)"

  local main_sum has_sub=0
  main_sum="$(aggregate "$t")"
  compgen -G "$sub_dir/agent-*.jsonl" >/dev/null 2>&1 && has_sub=1

  # In day mode (show_name=1) skip transcripts with no activity, then print a header.
  if [ "$show_name" = "1" ]; then
    local nmsgs; nmsgs="$(printf '%s' "$main_sum" | cut -f6)"
    [ "${nmsgs:-0}" = "0" ] && [ "$has_sub" = "0" ] && return 0
    printf '\n\033[1m%s\033[0m\n' "$name"
  fi

  print_line "main thread" "$main_sum"

  if [ "$has_sub" = "1" ]; then
    local nsub; nsub=$(ls "$sub_dir"/agent-*.jsonl 2>/dev/null | wc -l | tr -d ' ')
    print_line "subagents ($nsub)" "$(aggregate "$sub_dir"/agent-*.jsonl)"
  fi
}

case "$mode" in
  session)
    if [ -n "$arg2" ] && [ -f "$arg2" ]; then
      target="$arg2"
    else
      target="$(ls -t "$PROJ_DIR"/*.jsonl 2>/dev/null | head -1 || true)"
    fi
    if [ -z "${target:-}" ] || [ ! -f "$target" ]; then
      echo "No transcript found in $PROJ_DIR" >&2; exit 1
    fi
    printf '\033[1mSession cost\033[0m  (%s)\n' "$(basename "$target" .jsonl)"
    report_transcript "$target" 0
    ;;
  day)
    if [ "$arg2" = "all" ]; then
      root="$HOME/.claude/projects"; scope="all projects"
    else
      root="$PROJ_DIR"; scope="$(basename "$(pwd)")"
    fi
    printf '\033[1mToday'\''s cost\033[0m  (%s)\n' "$scope"
    found=0
    while IFS= read -r t; do
      [ -z "$t" ] && continue
      # skip subagent files themselves — they're rolled up under their parent
      case "$t" in */subagents/*) continue ;; esac
      found=1
      report_transcript "$t" 1
    done < <(find "$root" -maxdepth 2 -name '*.jsonl' -newermt 'today 00:00' 2>/dev/null | sort)
    [ "$found" -eq 0 ] && echo "  (no transcripts touched today)"
    ;;
  *)
    echo "Usage: spend-command.sh [session [<transcript>] | day [all]]" >&2; exit 1 ;;
esac

grand=$(awk '{s+=$1} END{printf "%.4f", s+0}' "$TOTALS")
printf '\n\033[1m  %-22s %8s\033[0m\n' "TOTAL" "$(fmt_usd "$grand")"
