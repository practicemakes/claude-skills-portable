#!/usr/bin/env bash

# Claude Code -> audible cue: exactly two tones across the whole board.
#
#   notify-prompt.sh          Notification hook — an agent has a question
#   notify-prompt.sh done     Stop      hook — an agent finished its turn
#
# Two tones, two meanings, nothing else:
#
#   sounds/request.mp3   650Hz -> 450Hz, falling  "this one needs you"
#   sounds/done.mp3      625Hz -> 825Hz, rising   "this one is finished"
#
# Both live in ~/.config/herdr/sounds and are the stock Herdr assets, extracted
# from the binary so the mapping is ours rather than inferred. Swap either file
# to change a tone; nothing here encodes pitch.
#
# Played with afplay directly rather than through `herdr notification show`,
# which couples the sound to toast delivery — and toasts are off here, because
# macOS never registered a notification client for either route: Herdr's
# "system" delivery shells out to `osascript display notification` (posting as
# Script Editor) and Claude Code's Ghostty channel uses OSC 777. Neither bundle
# appears in com.apple.ncprefs, so every popup this setup ever raised was
# silently dropped. Sound is the channel that actually works; the sidebar is the
# channel for detail.

set -uo pipefail

# DISABLED 2026-09-19: this fired a 1.08s tone per turn end across 12+ agents,
# debounced only to 1/second. That is not a cue, it is a siren. Remove this block
# to re-enable, but fix the rate first — see docs/handoff notes.
exit 0

INPUT=""
[ -t 0 ] || INPUT=$(cat)

[[ "${HERDR_ENV:-}" == 1 ]] || exit 0
[[ -n "${HERDR_PANE_ID:-}" ]] || exit 0
command -v afplay >/dev/null 2>&1 || exit 0

SOUND_DIR="${WALTER_SOUND_DIR:-$HOME/.config/herdr/sounds}"

case "${1:-notification}" in
  done)
    kind="done"
    ;;
  *)
    # Only permission_prompt earns a tone. idle_prompt is a "still waiting after
    # ~60s" nag, not a completion — it used to drive the done tone here, which is
    # why a finished agent either chimed a minute late or not at all. Stop owns
    # completion now.
    [[ "$(jq -r '.notification_type // empty' <<<"$INPUT" 2>/dev/null)" == "permission_prompt" ]] || exit 0
    kind="request"
    ;;
esac

sound="$SOUND_DIR/$kind.mp3"
[[ -r "$sound" ]] || exit 0

# Don't sound a pane you can already see. A pane is visible when its workspace
# is focused AND its tab is that workspace's active tab — pane-level focus is
# the wrong test, since every pane in a split grid is on screen at once. This is
# the same rule Herdr's own [ui.sound] applies, but at tab granularity rather
# than workspace, so a background tab of the space you are in still speaks up.
# 3s, after which the cue plays as if the pane were hidden (see herdr-pane-metadata.sh).
focus=$(perl -e 'alarm shift; exec @ARGV or exit 127' 3 herdr api snapshot 2>/dev/null \
  | jq -r '.result.snapshot | "\(.focused_workspace_id)\t\(.focused_tab_id)"' 2>/dev/null)
if [[ -n "$focus" ]]; then
  IFS=$'\t' read -r fws ftab <<<"$focus"
  [[ "$fws" == "${HERDR_WORKSPACE_ID:-}" && "$ftab" == "${HERDR_TAB_ID:-}" ]] && exit 0
fi

# Coalesce per tone. At a dozen agents two panes finishing half a second apart
# produce one smeared noise rather than two cues, and the second carries nothing
# the first didn't. Per-kind, so a question is never swallowed by a completion.
# Whole-second granularity on purpose: macOS ships bash 3.2, which has no
# $EPOCHREALTIME, and buying milliseconds would cost a perl or python fork on
# every turn end across a dozen agents to sharpen a threshold that is a guess
# anyway.
lock="${TMPDIR:-/tmp}/walter-tone-$kind"
now=$(date +%s)
if [[ -r "$lock" ]]; then
  read -r last < "$lock" || last=0
  (( now - ${last:-0} < 1 )) && exit 0
fi
printf '%s\n' "$now" > "$lock" 2>/dev/null || true

afplay "$sound" >/dev/null 2>&1 &
disown 2>/dev/null || true
exit 0
