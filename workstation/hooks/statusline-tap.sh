#!/usr/bin/env bash

# Claude Code statusline tap: keep the plan usage /usage shows, then draw the
# real statusline from the same input.
#
#   settings.json  "statusLine": { "type": "command",
#                    "command": "bash <checkout>/workstation/hooks/statusline-tap.sh" }
#
# Claude Code hands the statusline `rate_limits` — the 5-hour session and 7-day
# weekly windows, as used_percentage and resets_at — on every render, the same
# numbers as /usage's two bars. Nothing else outside the process sees them, so
# this saves the latest to ~/.local/state/walter/usage.json for the
# dashboard. One account, so every session reports the same windows; last
# write wins.
#
# Which bar it draws:
#   - ~/.claude/statusline-command.sh (the claude-skills statusline) when it is
#     installed. That one also pushes the Herdr sidebar tokens.
#   - Otherwise Walter is installed on its own, so this pushes the two tokens
#     the rail and the dashboard need — ticket and context band — itself, then
#     runs the command in ~/.config/walter/statusline (install.sh saves the
#     statusline you already had there), or prints a one-line bar if there is
#     none.
#
# It can't break the bar: a failed jq or write is skipped, and the input
# reaches the statusline byte for byte either way.

input="$(cat)"

# Last write used to win outright, and a session idle since its last API call
# keeps re-rendering the reading it got then: on 10-31 the week flipped
# 9→2→9→7→9 within seconds as old and fresh sessions took turns. A window's %
# only rises until its reset, so per window the reading with the later reset
# (to the minute, since sessions can differ by a second), then the higher %,
# wins. A window a session no longer reports stays until its reset passes.
state="$HOME/.local/state/walter"
old="$(jq -c . "$state/usage.json" 2>/dev/null)"
[[ -n "$old" ]] || old=null
usage="$(printf '%s' "$input" | jq -c --argjson old "$old" '
  def key: [((.resets_at // 0) / 60 | floor), (.used_percentage // 0)];
  def pick(o; n): if n == null then (if o != null and (o.resets_at // 0) > now then o else null end)
    elif o == null then n
    elif (o | key) > (n | key) then o else n end;
  select(.rate_limits != null)
  | { five_hour: pick($old.five_hour; .rate_limits.five_hour),
      seven_day: pick($old.seven_day; .rate_limits.seven_day), at: (now | floor) }' 2>/dev/null)"
if [[ -n "$usage" ]]; then
  mkdir -p "$state" 2>/dev/null
  tmp="$state/usage.json.$$"
  printf '%s\n' "$usage" > "$tmp" 2>/dev/null && mv -f "$tmp" "$state/usage.json" 2>/dev/null
  # usage.json keeps only the latest reading, so a window's closing % was lost
  # at reset. Append a line whenever the reading moves; bin/usage-windows prices
  # each window's peak against the ledger to measure what 100% costs. `at` is
  # last, so stripping it compares the readings alone.
  hist="$state/usage-history.jsonl"
  last="$(tail -n 1 "$hist" 2>/dev/null)"
  [[ "${usage%,\"at\":*}" != "${last%,\"at\":*}" ]] && printf '%s\n' "$usage" >> "$hist" 2>/dev/null
fi

skills="$HOME/.claude/statusline-command.sh"
[[ -f "$skills" ]] && exec bash "$skills" < <(printf '%s' "$input")

# --- Walter on its own ---
# Same thresholds as the claude-skills bar: red at 150k (or 85%), yellow at 100k (or 60%).
IFS=$'\x1f' read -r cwd model tokens pct < <(printf '%s' "$input" | jq -r '[
    (.workspace.current_dir // .cwd // ""),
    (.model.display_name // ""),
    (.context_window.total_input_tokens // "" | tostring),
    (.context_window.used_percentage // "" | if type == "number" then floor else . end | tostring)
  ] | join("\u001f")' 2>/dev/null)

ctx="" band=""
if [[ "$tokens" =~ ^[0-9]+$ ]]; then
  ctx="$(( (tokens + 500) / 1000 ))k"
elif [[ "$pct" =~ ^[0-9]+$ ]]; then
  ctx="${pct}%"
fi
if [[ -n "$ctx" ]]; then
  t=${tokens:-0} p=${pct:-0}
  [[ "$t" =~ ^[0-9]+$ ]] || t=0
  [[ "$p" =~ ^[0-9]+$ ]] || p=0
  if   (( t >= 150000 || p >= 85 )); then band=red
  elif (( t >= 100000 || p >= 60 )); then band=yellow
  else band=green; fi
fi

# A story key in the branch name (acme-61-fix-login -> ACME-61), the same key a worktree carries.
ticket=""
branch="$(git -C "${cwd:-.}" branch --show-current 2>/dev/null)"
if [[ "$branch" =~ (^|[/_-])([A-Za-z][A-Za-z0-9]+-[0-9]+) ]]; then
  ticket="$(printf '%s' "${BASH_REMATCH[2]}" | tr '[:lower:]' '[:upper:]')"
fi

# Every token is pushed, empty ones included: an empty value is how a band is retired.
# No-ops outside a Herdr pane.
g="" y="" r=""
case "$band" in red) r="$ctx" ;; yellow) y="$ctx" ;; green) g="$ctx" ;; esac
bash "$(dirname "${BASH_SOURCE[0]}")/herdr-pane-metadata.sh" \
  "ticket=$ticket" "ctx_green=$g" "ctx_yellow=$y" "ctx_red=$r" >/dev/null 2>&1 &

own="$HOME/.config/walter/statusline"
[[ -s "$own" ]] && exec bash -c "$(cat "$own")" < <(printf '%s' "$input")
printf '%s' "$model${ctx:+ · $ctx}${ticket:+ · $ticket}"
