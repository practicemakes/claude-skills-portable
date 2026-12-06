#!/usr/bin/env bash
# worktree-sweep.sh — batch teardown of worktrees whose work has already landed.
#
# MANUAL BY DESIGN, AND REPORT-ONLY BY DEFAULT. Run it when you feel like clubbing
# worktrees; nothing runs it for you.
#
#   worktree-sweep.sh              # this repo: table of every worktree and a verdict
#   worktree-sweep.sh --all        # every repo beside this one — the batch case
#   worktree-sweep.sh --all --yes  # actually remove the ones marked SWEEP
#
# Why it is not a hook anymore
# ----------------------------
# It used to run at SessionStart, on the theory that a hook needs no approval and
# costs no context. Both were true; the theory was still wrong, because it ignored
# how many sessions run at once here. A SessionStart sweep fires once per session,
# in whatever repo that session opens, against worktrees that OTHER live sessions
# own — so the blast radius of a wrong verdict is multiplied by the number of
# sessions, and the one session that could have caught the mistake (the one doing
# the work) is not the one running the sweep. It also made every session in a
# many-worktree repo pay a `git fetch` before the first prompt.
#
# Reclaiming a directory is worth none of that. A landed worktree is disposable and
# stays disposable, so the sweep can wait for a human who is looking at it. Batching
# is strictly cheaper anyway: one run clubs eight worktrees across three repos, where
# the hook paid per session forever.
#
# What counts as landed
# ---------------------
# The forge, not the shape of the graph. `gh` is asked whether the branch has a
# MERGED pull request, which is the only thing that actually answers the question.
# The old test — "branch is an ancestor of origin/main and strictly behind it" — is
# also satisfied by a branch that was cut from main and never committed to, which is
# exactly what a brand-new worktree looks like once trunk moves on. That is the bug
# that reaped new worktrees, and no amount of commit-counting fixes it: after an
# ordinary merge, a landed branch is *also* zero commits ahead of trunk.
#
# Git-only fallbacks run when `gh` is unavailable or knows nothing about the branch,
# and each one now demands positive evidence that the branch carried work:
#   (a) pushed under its own name, and its remote branch has since been deleted —
#       the signature of a forge with deleteBranchOnMerge on.
#   (b) contained in and strictly behind origin/HEAD, AND its reflog shows it moved
#       past the commit it was cut from. Covers forges that keep merged branches.
#       The reflog clause is the one a fresh worktree cannot fake.
# A branch that was never pushed is never a candidate under any rule.
#
# Safety — the worst case is "does nothing"
#   * Report-only unless --yes.
#   * `git worktree remove` runs WITHOUT --force: dirty or untracked-carrying trees
#     are refused by git even if this script were wrong about them.
#   * A worktree another session is sitting in is skipped (tmux pane cwd), so a
#     parallel session never has the floor pulled out from under it.
#   * Removal is reversible: `git worktree add <path> <branch>` puts it back.
#   * Branch deletion is `-d`, never `-D`. A squash-merged branch looks unmerged to
#     git, so `-d` refuses it and the branch survives on purpose. A stale local
#     branch is free; a deleted unmerged one is not.
#
# See claude-skills/docs/parallel-work-strategy.md.

set -u

APPLY=0
ALL=0

usage() {
  cat <<'USAGE'
usage: worktree-sweep.sh [--all] [--yes]

  (no flags)  report every worktree in this repo with a verdict; change nothing
  --all       scan every git repo alongside this one, not just this one
  --yes       remove the worktrees marked SWEEP (still refuses dirty trees)
  --dry-run   accepted and ignored — reporting is already the default
USAGE
}

for arg in "$@"; do
  case "$arg" in
    --yes|-y)      APPLY=1 ;;
    --all|-a)      ALL=1 ;;
    --dry-run|-n)  APPLY=0 ;;
    -h|--help)     usage; exit 0 ;;
    *) echo "worktree-sweep: unknown option '$arg'" >&2; usage >&2; exit 2 ;;
  esac
done

git rev-parse --git-dir >/dev/null 2>&1 || { echo "worktree-sweep: not in a git repository" >&2; exit 1; }

CURRENT=$(git rev-parse --show-toplevel 2>/dev/null)

# Where the live sessions are sitting right now, so a worktree someone is working in
# is spared. tmux is the source of truth here (every session runs in a pane); listing
# panes is read-only and never touches the server's state. SWEEP_PANE_PATHS overrides
# it with a newline-separated list — for the tests, and for a non-tmux setup.
TMUX_PATHS=${SWEEP_PANE_PATHS-$(tmux list-panes -a -F '#{pane_current_path}' 2>/dev/null)}

total_swept=0
total_kept=0
total_repos=0

# Both sides of the comparison get resolved to a physical path first. A pane's cwd
# and `git worktree list` can spell the same directory differently whenever a symlink
# is in the way — on macOS /var vs /private/var is enough to make the guard silently
# never match, which is the failure mode that matters (it fails OPEN, and sweeps).
resolve() { (cd "$1" 2>/dev/null && pwd -P) || printf '%s\n' "$1"; }

PANES_RESOLVED=""
if [ -n "$TMUX_PATHS" ]; then
  PANES_RESOLVED=$(while IFS= read -r p; do
    [ -n "$p" ] && resolve "$p"
  done <<EOF
$TMUX_PATHS
EOF
)
fi

# in_use <worktree-path> — true when a live tmux pane sits in or under it.
in_use() {
  [ -n "$PANES_RESOLVED" ] || return 1
  target=$(resolve "$1")
  while IFS= read -r p; do
    case "$p" in
      "$target"|"$target"/*) return 0 ;;
    esac
  done <<EOF
$PANES_RESOLVED
EOF
  return 1
}

# sweep_repo <primary-worktree-path>
sweep_repo() {
  PRIMARY="$1"
  count=$(git -C "$PRIMARY" worktree list --porcelain 2>/dev/null | grep -c '^worktree ')
  [ "${count:-0}" -gt 1 ] || return 0

  total_repos=$((total_repos + 1))
  echo "=== $(basename "$PRIMARY")  ($((count - 1)) linked worktree(s))"

  # Refresh remote-tracking refs so "the remote branch is gone" means something, and
  # drop bookkeeping for worktrees whose directory a human already deleted.
  git -C "$PRIMARY" worktree prune >/dev/null 2>&1
  git -C "$PRIMARY" fetch --prune --quiet >/dev/null 2>&1

  DEFAULT=$(git -C "$PRIMARY" symbolic-ref --quiet --short refs/remotes/origin/HEAD 2>/dev/null)
  if [ -z "${DEFAULT:-}" ]; then
    for cand in origin/main origin/master; do
      git -C "$PRIMARY" rev-parse --verify --quiet "$cand" >/dev/null 2>&1 && { DEFAULT="$cand"; break; }
    done
  fi
  [ -n "${DEFAULT:-}" ] || { echo "  (no origin default branch — skipped)"; echo; return 0; }
  DEFAULT_NAME=${DEFAULT#origin/}

  # The primary checkout is meant to hold the default branch as an always-clean
  # "latest". Say so when it doesn't — never fix it here: another session may be
  # working in the primary, and switching its branch underneath it is destructive.
  primary_branch=$(git -C "$PRIMARY" rev-parse --abbrev-ref HEAD 2>/dev/null)
  if [ -n "$primary_branch" ] && [ "$primary_branch" != "$DEFAULT_NAME" ] && [ "$primary_branch" != "HEAD" ]; then
    echo "  NOTE  primary checkout is on '$primary_branch', not $DEFAULT_NAME — this repo has"
    echo "        no clean 'latest'. Park it with: git -C $PRIMARY switch $DEFAULT_NAME"
    echo "        (only when no session is working in the primary)."
  fi

  # One `gh` call for the whole repo instead of one per branch. Branches whose PR is
  # older than this window fall through to a targeted lookup below.
  PRS=""
  if command -v gh >/dev/null 2>&1; then
    PRS=$( (cd "$PRIMARY" && gh pr list --state all --limit 100 \
             --json headRefName,state -q '.[] | "\(.headRefName)\t\(.state)"' 2>/dev/null) )
  fi

  wt=""; br=""
  while IFS= read -r line; do
    case "$line" in
      "worktree "*) wt=${line#worktree }; br="" ;;
      "branch refs/heads/"*) br=${line#branch refs/heads/} ;;
      "")
        [ -n "$wt" ] && [ -n "${br:-}" ] || { wt=""; continue; }

        # Never the primary checkout, this session's own tree, or trunk itself.
        if [ "$wt" = "$PRIMARY" ] || [ "$wt" = "${CURRENT:-}" ] || [ "$br" = "$DEFAULT_NAME" ]; then
          wt=""; continue
        fi

        # A worktree some other live session is sitting in. The old SessionStart hook
        # could only ever check its own cwd, which is precisely the tree that is NOT
        # at risk; every other session's was.
        if in_use "$wt"; then
          printf '  KEEP  %-46s a tmux pane is working in it\n' "$br"
          total_kept=$((total_kept + 1)); wt=""; continue
        fi

        if [ -n "$(git -C "$wt" status --porcelain 2>/dev/null)" ]; then
          printf '  KEEP  %-46s uncommitted or untracked changes\n' "$br"
          total_kept=$((total_kept + 1)); wt=""; continue
        fi

        # Published under its own name? An upstream pointing back at a remote branch
        # of the SAME name is what only a push can produce — `worktree add -b <br>
        # origin/main` sets branch.<br>.merge = refs/heads/main all by itself, so a
        # bare "has an upstream" is true of a branch that never left this machine.
        pushed=0; remote_ref=0
        [ "$(git -C "$PRIMARY" config --get "branch.$br.merge" 2>/dev/null)" = "refs/heads/$br" ] && pushed=1
        git -C "$PRIMARY" rev-parse --verify --quiet "refs/remotes/origin/$br" >/dev/null 2>&1 && remote_ref=1

        if [ "$pushed" -eq 0 ] && [ "$remote_ref" -eq 0 ]; then
          printf '  KEEP  %-46s never pushed — nothing of it can have landed\n' "$br"
          total_kept=$((total_kept + 1)); wt=""; continue
        fi

        # Ask the forge first: a MERGED PR is the only direct evidence of landing.
        state=UNKNOWN
        if [ -n "$PRS" ]; then
          hit=$(printf '%s\n' "$PRS" | awk -F'\t' -v b="$br" '$1==b{print $2}')
        else
          hit=""
        fi
        if [ -z "$hit" ] && command -v gh >/dev/null 2>&1; then
          hit=$( (cd "$PRIMARY" && gh pr list --head "$br" --state all --limit 5 \
                   --json state -q '.[].state' 2>/dev/null) )
        fi
        if [ -n "$hit" ]; then
          if printf '%s\n' "$hit" | grep -q MERGED; then state=MERGED
          elif printf '%s\n' "$hit" | grep -q OPEN; then state=OPEN
          else state=CLOSED; fi
        fi

        landed=0; why=""
        case "$state" in
          MERGED) landed=1; why="PR merged" ;;
          OPEN)
            printf '  KEEP  %-46s PR is still open\n' "$br"
            total_kept=$((total_kept + 1)); wt=""; continue ;;
          CLOSED)
            # Closed without merging. The old rule called this squash-merged the moment
            # the branch was deleted on the forge, and reaped abandoned work with it.
            printf '  KEEP  %-46s PR closed without merging\n' "$br"
            total_kept=$((total_kept + 1)); wt=""; continue ;;
        esac

        if [ "$landed" -eq 0 ]; then
          # No forge answer — fall back to git, demanding evidence of real work.
          moved=0
          [ "$(git -C "$PRIMARY" reflog show "$br" 2>/dev/null | wc -l | tr -d ' ')" -gt 1 ] && moved=1

          if [ "$pushed" -eq 1 ] && [ "$remote_ref" -eq 0 ] && [ "$moved" -eq 1 ]; then
            landed=1; why="pushed, remote branch deleted"
          elif [ "$moved" -eq 1 ] \
            && git -C "$PRIMARY" merge-base --is-ancestor "$br" "$DEFAULT" 2>/dev/null \
            && [ "$(git -C "$PRIMARY" rev-parse "$br" 2>/dev/null)" \
                 != "$(git -C "$PRIMARY" rev-parse "$DEFAULT" 2>/dev/null)" ]; then
            landed=1; why="merged into $DEFAULT"
          fi
        fi

        if [ "$landed" -eq 0 ]; then
          printf '  KEEP  %-46s not landed yet\n' "$br"
          total_kept=$((total_kept + 1)); wt=""; continue
        fi

        if [ "$APPLY" -eq 0 ]; then
          printf '  SWEEP %-46s %s\n' "$br" "$why"
          total_swept=$((total_swept + 1))
        elif git -C "$PRIMARY" worktree remove "$wt" >/dev/null 2>&1; then
          # -d only, and its refusal on squash-merged branches is the intended
          # outcome — see the safety note at the top.
          git -C "$PRIMARY" branch -d "$br" >/dev/null 2>&1
          printf '  GONE  %-46s %s\n' "$br" "$why"
          total_swept=$((total_swept + 1))
        else
          printf '  KEEP  %-46s git refused to remove it (not clean?)\n' "$br"
          total_kept=$((total_kept + 1))
        fi
        wt=""
        ;;
    esac
  done <<EOF
$(git -C "$PRIMARY" worktree list --porcelain 2>/dev/null)

EOF
  echo
}

PRIMARY_START=$(git worktree list --porcelain 2>/dev/null | awk '/^worktree /{print substr($0,10); exit}')
[ -n "${PRIMARY_START:-}" ] || exit 0

if [ "$ALL" -eq 1 ]; then
  ROOT=$(dirname "$PRIMARY_START")
  for d in "$ROOT"/*/; do
    d=${d%/}
    [ -d "$d/.git" ] || continue
    sweep_repo "$d"
  done
else
  sweep_repo "$PRIMARY_START"
fi

if [ "$total_repos" -eq 0 ]; then
  echo "No linked worktrees found."
elif [ "$APPLY" -eq 1 ]; then
  echo "Removed $total_swept worktree(s); kept $total_kept."
else
  echo "$total_swept to sweep, $total_kept kept. Re-run with --yes to remove them."
fi

exit 0
