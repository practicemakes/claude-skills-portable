#!/usr/bin/env bash

# Claude Code -> Herdr sidebar: publish per-session tokens onto the pane.
#
#   herdr-pane-metadata.sh NAME=VALUE [NAME=VALUE ...]
#   herdr-pane-metadata.sh --clear
#
# Herdr's sidebar renders a `$name` token in [ui.sidebar.agents] rows from
# "display-only pane metadata" — a per-pane key/value bag any process in the
# pane may write over the socket API. That is the only place Claude Code's view
# of a session (the ticket it is working, how much context it has burned) and
# Herdr's view of a pane (state icon, workspace, tab) can be joined: Claude Code
# does not know a pane id, and Herdr does not read a transcript. The pane env
# supplies the missing half.
#
# Five tokens ship: `ticket`, `space`, and one of `ctx_green` / `ctx_yellow` /
# `ctx_red`. The namespace is open, but the rail is scanned across eighteen
# agents at once, so a new token has to beat the cost of every row you read
# past it.
#
# The three ctx tokens are one value wearing three styles. A sidebar token's
# style is fixed in config and Herdr strips ESC out of metadata values, so the
# only way to reproduce the statusline's green/yellow/red context threshold is
# to define a token per band and let the caller fill exactly one.
#
# `space` is not pushed by the caller — this script derives it, and only when
# `ticket` arrives empty. See the fallback block below.
#
# Pushed from the statusline in claude-skills, which already computes every
# value on every render and is the only thing that runs often enough to keep
# them honest. Anything else that knows a fact worth seeing across the grid can
# call this too — the token namespace is open.
#
# Silent no-op outside a Herdr pane, so the statusline stays portable.

set -uo pipefail

[[ "${HERDR_ENV:-}" == 1 ]] || exit 0
[[ -n "${HERDR_PANE_ID:-}" ]] || exit 0
command -v herdr >/dev/null 2>&1 || exit 0
# Every herdr call here gets 3s. The statusline runs this in the background
# on every render, so a hung herdr used to leave one stuck copy per render in
# every pane until it recovered. macOS has no timeout(1); perl's alarm
# survives the exec and kills the call.
herdr() { perl -e 'alarm shift; exec @ARGV or exit 127' 3 herdr "$@"; }
(( $# )) || exit 0

# `--source` scopes a write: reports from different sources coexist on one pane
# and each clears only its own. Claude Code's own agent-state reports arrive
# under a different source and are untouched by anything here.
SOURCE="claude-control"

# The statusline re-renders far more often than any of these values change —
# several times a turn — and each push costs a fork plus a socket round trip.
# Remember the last payload per pane and skip the no-ops; on a quiet pane that
# takes the steady-state cost to zero.
cache_dir="${TMPDIR:-/tmp}/herdr-pane-metadata"
mkdir -p "$cache_dir" 2>/dev/null || exit 0
state_file="$cache_dir/${HERDR_PANE_ID//[^A-Za-z0-9_-]/_}"

if [[ "$1" == "--clear" ]]; then
  # SessionEnd: drop the row rather than leave a dead session reading 142k. The
  # pane usually outlives the agent in this setup.
  #
  # `ctx`, `branch` and `health` are tokens this hook published in earlier
  # shapes of the rail. Nothing writes them any more, but a pane that has been
  # up since then still carries them, and clearing a token that was never set is
  # free — so they stay in the clear list.
  herdr pane report-metadata "$HERDR_PANE_ID" \
    --source "$SOURCE" \
    --clear-token ticket --clear-token space --clear-token topic --clear-token peer \
    --clear-token ctx_green --clear-token ctx_yellow --clear-token ctx_red \
    --clear-token ctx \
    --clear-token branch --clear-token health \
    >/dev/null 2>&1 || true
  # The next session in this pane gets named and slot-checked afresh.
  rm -f "$state_file" "$cache_dir/name-${state_file##*/}" "$cache_dir/slot-${state_file##*/}" 2>/dev/null || true
  exit 0
fi

payload="$*"
if [[ -r "$state_file" ]]; then
  read -r last < "$state_file" || true
  [[ "${last:-}" == "$payload" ]] && exit 0
fi

args=()
ticket_given=0
ticket_value=""
for kv in "$@"; do
  [[ "$kv" == *=* ]] || continue
  [[ "$kv" == ticket=* ]] && { ticket_given=1; ticket_value="${kv#ticket=}"; }
  args+=(--token "$kv")
done
(( ${#args[@]} )) || exit 0

# Placeholder: a row with no story falls back to the space name, so it still
# says *where* it is rather than going down to a bare state icon. A row with a
# story shows the story alone — the space is the one thing you can already infer
# from the grouping the row sits under, so it earns its columns only when the
# more specific label is missing.
#
# Two tokens rather than one value with a fallback baked in, because they carry
# different weight: `$ticket` is bold yellow (the bar's own story color) and
# `$space` is quiet base0, so a real story reads as a claim and the placeholder
# recedes. Exactly one of them is ever non-empty, and an empty token takes no
# columns, so the row never shows both. `$space` is pushed empty when a ticket
# exists for the same reason `ticket=` is pushed empty at all: a token has to be
# overwritten to be retired.
#
# Only the id is in the pane env, so the label costs a socket round trip. That
# is not cached: this point is reached only when the dedupe above found a
# CHANGED payload and a push was already happening, so the extra call rides
# along with one that was going to be paid anyway, and a rename shows up on the
# next turn instead of never. A quiet pane still costs nothing.
#
# `topic` sits between the two: with no ticket, the session's title says what
# the work is, which the space can't — two sessions in one space read the same.
# herdr-session-label.py works it out from the same agent lookup it uses to
# name the session and clear a stale `slot` label; see that file. If it fails,
# the old space lookup below still runs, so the row never goes blank.
#
# `peer` rides along from the same script: Claude Code's own name for the
# session (acme-df), the one an orchestrating session is offered when it
# lists peers to message. Nothing else on screen carries it.
if (( ticket_given )); then
  space=""
  topic=""
  peer=""
  label_out="$(python3 "$(dirname "$0")/herdr-session-label.py" "$HERDR_PANE_ID" "$ticket_value" 2>/dev/null)"
  if [[ "$label_out" == *$'\t'* ]]; then
    topic="${label_out%%$'\t'*}"
    rest="${label_out#*$'\t'}"
    space="${rest%%$'\t'*}"
    [[ "$rest" == *$'\t'* ]] && peer="${rest#*$'\t'}"
  elif [[ -z "$ticket_value" && -n "${HERDR_WORKSPACE_ID:-}" ]]; then
    # Single-line JSON, one field wanted, and this script has no jq dependency
    # worth adding for it. If `label` is absent the first expansion is a no-op
    # and `rest` still holds the whole document, which the equality test below
    # catches; a label containing a quote would truncate, which is cosmetic.
    raw="$(herdr workspace get "$HERDR_WORKSPACE_ID" 2>/dev/null)"
    rest="${raw#*\"label\":\"}"
    [[ "$rest" != "$raw" ]] && space="${rest%%\"*}"
  fi
  args+=(--token "space=$space" --token "topic=$topic" --token "peer=$peer")
fi

# Note the argument order: `report-metadata` takes the pane id as a POSITIONAL
# FIRST, then its options. `herdr pane report-metadata --source x <pane>` fails
# with "unknown option", and `--source=x` is parsed as a different option
# entirely, so both silently report nothing.
herdr pane report-metadata "$HERDR_PANE_ID" \
  --source "$SOURCE" \
  "${args[@]}" >/dev/null 2>&1 || exit 0

printf '%s\n' "$payload" > "$state_file" 2>/dev/null || true
