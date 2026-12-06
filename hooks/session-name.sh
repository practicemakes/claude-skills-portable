#!/usr/bin/env bash
# Compute a session display name: `<repo>/<story-or-branch> MM-DD HH:MM`
#   acme-backend/ACME-123 07-28 22:10
#   northwind/main        07-28 18:16
#
# Used at launch: tmux-grid.sh passes the result to `claude --name`. (A Stop hook re-ran it
# mid-session and /rename'd the difference until 2026-10-16; it was tmux-only and is retired.)
#
# The rules deliberately mirror statusline-command.sh's story-key logic (worktree collapse at
# :72, branch label at :448, transcript scan at :129). The bar and the session name answer the
# same question — "which repo, which story" — so they read from the same three sources in the
# same order. Change one, change the other.
#
# Usage: session-name.sh [--cwd DIR] [--transcript FILE] [--started EPOCH_SECONDS]
set -uo pipefail

cwd="$PWD"; transcript=""; started=""
while [ $# -gt 0 ]; do
  case "$1" in
    --cwd)        shift; cwd="${1:-$PWD}" ;;
    --transcript) shift; transcript="${1:-}" ;;
    --started)    shift; started="${1:-}" ;;
    # `--carry REPO/KEY` was accepted here until 2026-08-02 and is now swallowed with its value
    # rather than dropped, so an older caller cannot leave `REPO/KEY` sitting in `$1` to be
    # ignored by `*)` and silently change nothing. See the note where the carry source used to be.
    --carry)      shift ;;
    *) ;;
  esac
  shift || true
done

KEY_RE='^([A-Z][A-Z0-9]*-[0-9]+)([-/]|$)'   # Jira project keys are uppercase; see statusline :448

# --- Repo + story from the cwd's worktree layout, when the session sits in one ---
# Covers the three layouts worktree-setup.sh and its predecessors produce.
repo=""; label=""; wt_after=""
case "$cwd" in
  *-worktrees/*)  repo="${cwd%%-worktrees/*}";  wt_after="${cwd#*-worktrees/}" ;;
  */.worktrees/*) repo="${cwd%%/.worktrees/*}"; wt_after="${cwd#*/.worktrees/}" ;;
  */worktrees/*)  repo="${cwd%%/worktrees/*}";  wt_after="${cwd#*/worktrees/}" ;;
esac
if [ -n "$repo" ]; then
  repo="${repo##*/}"
  label="${wt_after%%/*}"
  [[ "$label" =~ $KEY_RE ]] && label="${BASH_REMATCH[1]}"
fi

# --- Otherwise: repo from the checkout, story from the branch ---
branch=""
if [ -z "$repo" ]; then
  top=$(git -C "$cwd" rev-parse --show-toplevel 2>/dev/null)
  repo="${top##*/}"
  [ -n "$repo" ] || repo="${cwd##*/}"
fi
branch=$(git -C "$cwd" rev-parse --abbrev-ref HEAD 2>/dev/null)
if [ -z "$label" ] && [ -n "$branch" ] && [[ "$branch" =~ $KEY_RE ]]; then
  label="${BASH_REMATCH[1]}"
fi

# --- Otherwise: story from the transcript ---
# The /iterate family works a story inside a worktree while the session's cwd stays in the main
# checkout — verified across 108 sessions, `.cwd` never once entered one (statusline :112). So a
# session on `main` that has claimed ACME-123 can only be identified from the paths its own tool
# calls carry. Most-frequent key wins, not most-recent: a late `git worktree list` dump names
# sibling stories once each and would take a last-wins rule.
if [ -z "$label" ] && [ -n "$transcript" ] && [ -f "$transcript" ]; then
  tx=$(awk -v PATHRE='/[A-Za-z0-9._/-]+worktrees/[A-Za-z0-9._-]+' '
    /worktrees\// {
      line = $0
      while (match(line, PATHRE)) {
        rs = RSTART; rl = RLENGTH
        p = substr(line, rs, rl)
        # Collapse `file:///Users/...` to `/Users/...`: PATHRE starts matching at the first slash
        # of `://`, so Gradle warning lines record a three-slash path. wtp is last-wins, so one
        # such mention landing last hands the sibling gate below a path no prefix can match and
        # the key is silently dropped (seen: 68 hits on one key, session still named
        # `northwind/main`).
        sub(/^\/\/+/, "/", p)
        seg = p; sub(/.*worktrees\//, "", seg)
        if (match(seg, /^[A-Z][A-Z0-9]*-[0-9]+(-|$)/)) {
          k = substr(seg, 1, RLENGTH); sub(/-$/, "", k)
          cnt[k]++; last[k] = NR; wtp[k] = p
        }
        line = substr(line, rs + rl)
      }
    }
    END {
      best = ""; bc = 0; bl = 0
      for (k in cnt)
        if (cnt[k] > bc || (cnt[k] == bc && last[k] > bl)) { best = k; bc = cnt[k]; bl = last[k] }
      print best, (best == "" ? "" : wtp[best])
    }' "$transcript" 2>/dev/null)
  tx_key="${tx%% *}"; tx_path="${tx#* }"
  # Sibling gate, same as the statusline's `wt_is_sibling` (:211): without it any worktree path
  # that merely appears in the transcript — a `git worktree list` dump, an `ls` of another
  # checkout — names a story this session never claimed. Caught live, 7 hits in 187 turns.
  if [ -n "$tx_key" ]; then
    case "$tx_path" in
      "${cwd}-worktrees/"*|"${cwd}/.worktrees/"*|"${cwd}/worktrees/"*) label="$tx_key" ;;
    esac
  fi
fi

# --- No carry of the key already on the session's name ---
# A `--carry REPO/KEY` source used to sit here, below the transcript scan and above the branch
# fallback, so a key survived what was believed to be a compaction transcript roll. Re-measured on
# 2.1.220 (2026-08-02): compaction does not roll the transcript at all — it appends a
# `compact_boundary` line to the same file, keeping the sessionId and every tool call the scan
# above reads. `/clear` is what starts the empty transcript, and the session record that held the
# name is keyed by PID, so the name outlives the cleared conversation.
#
# That made carry self-reinforcing: the rename hook lifted the key off the current name, passed it
# back in, and re-stamped it, so a cleared session kept renaming itself onto the story it had just
# been cleared of — and the statusline's matching fallback read the same key back onto the bar.
# Both are gone. A cleared pane is a fresh slate; the next Read into the worktree, or a checkout
# of the ticket branch, puts the key back through the sources above, which is the honest route.
# See the matching note in statusline-command.sh.

# --- Fall back to the branch, then to nothing ---
[ -z "$label" ] && label="$branch"
[ ${#label} -gt 24 ] && label="${label:0:24}"

# Start time, not current time: the name is stamped once and must survive later renames, so the
# Stop hook passes the session's own startedAt rather than letting it drift to "now".
if [ -n "$started" ]; then
  stamp=$(date -r "$started" '+%m-%d %H:%M' 2>/dev/null)
fi
[ -n "${stamp:-}" ] || stamp=$(date '+%m-%d %H:%M')

if [ -n "$label" ]; then
  printf '%s/%s %s\n' "$repo" "$label" "$stamp"
else
  printf '%s %s\n' "$repo" "$stamp"
fi
