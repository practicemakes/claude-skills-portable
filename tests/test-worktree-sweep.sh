#!/usr/bin/env bash
# Tests for worktree-sweep.sh.
#
# The bug that motivated this file: the sweep removed any clean worktree whose branch
# was an ancestor of origin/HEAD — which a *freshly cut* branch with zero commits
# satisfies exactly as well as a merged one. Every concurrent session's SessionStart
# would reap brand-new worktrees, branch included, in the window between
# `worktree add` and the first commit.
#
# So the fresh-worktree cases come first here. They are the ones that were wrong;
# the merged cases are regression cover for the fix.
#
# Two passes over the same scratch repo, because the sweep has two ways of deciding
# a branch landed and both have to be right:
#   PASS 1 — no `gh` on PATH: the git-only fallback (remote branch deleted, or
#            contained in trunk *and* the reflog shows the branch ever moved).
#   PASS 2 — a stub `gh` on PATH: the forge answers, and its answer wins. This is the
#            pass that distinguishes a merged PR from one closed without merging,
#            which git alone cannot see.
#
# Everything runs in a `mktemp -d` scratch repo with its own bare remote. No real
# worktree, branch, remote, or tmux server is touched.
#
# Run: bash tests/test-worktree-sweep.sh

set -u

SWEEP=$(cd "$(dirname "$0")/.." && pwd)/worktree-sweep.sh
failures=0

fail() { echo "FAIL: $1"; failures=$((failures + 1)); }
pass() { echo "ok:   $1"; }

# assert_line <output> <regex> <description>
assert_line() {
  if printf '%s\n' "$1" | grep -Eq "$2"; then pass "$3"; else
    fail "$3"
    printf '      expected a line matching: %s\n      got:\n%s\n' "$2" \
      "$(printf '%s\n' "$1" | sed 's/^/        /')"
  fi
}

refute_line() {
  if printf '%s\n' "$1" | grep -Eq "$2"; then
    fail "$3"
    printf '      unexpected line matching: %s\n' "$2"
  else pass "$3"; fi
}

# --- Scratch repo: a bare remote, a clone, and one worktree per scenario ---------
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

git init -q --bare "$TMP/remote.git"
git clone -q "$TMP/remote.git" "$TMP/main" 2>/dev/null
cd "$TMP/main" || exit 1
git config user.email test@example.com
git config user.name  test
git config commit.gpgsign false
echo seed > seed.txt
git add -A && git commit -qm seed
git push -q -u origin HEAD:main
git checkout -qB main
git branch -q --set-upstream-to=origin/main main 2>/dev/null
git remote set-head origin -a >/dev/null 2>&1

wt() { git worktree add -q "$TMP/$1" -b "$1" "${2:-origin/main}"; }
commit_in() { (cd "$TMP/$1" && echo "$1" > "$1.txt" && git add -A && git commit -qm "$1"); }

# (1) Fresh: cut from origin/main, zero commits, never pushed. The original bug.
wt fresh

# (2) Fresh-and-stale: same, but trunk moves on below, so the branch tip ends up
#     *strictly* behind origin/main. "Tip still equals the base" is not on its own a
#     sufficient guard, because trunk advances constantly when sessions run parallel.
wt fresh-stale

# (3) Fresh-but-published: cut, zero commits of its own, but pushed under its own
#     name — so the "never pushed" gate does NOT save it, and once trunk advances it
#     is an ancestor of origin/main and strictly behind it, exactly like a merged
#     branch. Only the reflog clause tells them apart. This is the residual reap.
wt fresh-pushed
(cd "$TMP/fresh-pushed" && git push -q -u origin fresh-pushed)

# (4) Written-but-unpushed: real commits, no upstream. Local-only work is never a
#     candidate no matter what the graph looks like.
wt unpushed
commit_in unpushed

# (5) Merged, forge keeps the branch: committed, pushed, merged with a merge commit,
#     remote branch still alive. The classic-merge shape (deleteBranchOnMerge=false).
wt merged
commit_in merged
(cd "$TMP/merged" && git push -q -u origin merged)
git merge -q --no-ff -m "merge merged" merged
git push -q origin main

# (6) Squash-merged, forge deletes the branch: pushed, then the remote branch is
#     deleted while main gains a squash commit. The squash-and-delete shape.
wt squashed
commit_in squashed
(cd "$TMP/squashed" && git push -q -u origin squashed)
echo squash > squash.txt && git add -A && git commit -qm "squashed (squash)"
git push -q origin main
git push -q origin --delete squashed

# (7) Pushed and still open: upstream set, live remote branch, not merged.
wt open-pr
commit_in open-pr
(cd "$TMP/open-pr" && git push -q -u origin open-pr)

# (8) Abandoned: pushed, then the remote branch deleted WITHOUT ever merging. Git
#     cannot tell this from (6) — only the forge can, which is what PASS 2 checks.
wt abandoned
commit_in abandoned
(cd "$TMP/abandoned" && git push -q -u origin abandoned)
git push -q origin --delete abandoned

# (9) Merged but dirty: qualifies on every landing test, saved by an uncommitted edit.
wt dirty
commit_in dirty
(cd "$TMP/dirty" && git push -q -u origin dirty)
git merge -q --no-ff -m "merge dirty" dirty
git push -q origin main
echo scratch > "$TMP/dirty/wip.txt"

# (10) Merged, but a live session is sitting in it. Fed in via SWEEP_PANE_PATHS so
#      the test never talks to a real tmux server.
wt in-use
commit_in in-use
(cd "$TMP/in-use" && git push -q -u origin in-use)
git merge -q --no-ff -m "merge in-use" in-use
git push -q origin main
git push -q origin --delete in-use

# --- PASS 1: no gh on PATH — the git-only fallback ------------------------------
# A stub that fails for every invocation stands in for "gh not installed"; the sweep
# treats an empty answer as "the forge knows nothing" and falls back.
mkdir -p "$TMP/nogh"
cat > "$TMP/nogh/gh" <<'STUB'
#!/bin/sh
exit 1
STUB
chmod +x "$TMP/nogh/gh"

export SWEEP_PANE_PATHS="$TMP/in-use"
OUT=$(PATH="$TMP/nogh:$PATH" bash "$SWEEP" 2>&1)

echo "--- PASS 1 (git-only fallback) ---"
printf '%s\n' "$OUT"
echo "----------------------------------"

assert_line "$OUT" '^  KEEP  fresh +never pushed'         "fresh worktree with zero commits is spared"
assert_line "$OUT" '^  KEEP  fresh-stale +never pushed'   "fresh worktree left behind by trunk is spared"
assert_line "$OUT" '^  KEEP  fresh-pushed +not landed'    "fresh-but-pushed worktree is spared (the residual reap)"
assert_line "$OUT" '^  KEEP  unpushed +never pushed'      "unpushed local work is spared"
assert_line "$OUT" '^  SWEEP merged +merged into'         "merge-committed branch is swept (remote kept)"
assert_line "$OUT" '^  SWEEP squashed +pushed, remote'    "squash-merged branch is swept (remote deleted)"
assert_line "$OUT" '^  KEEP  open-pr +not landed'         "open PR is spared"
assert_line "$OUT" '^  KEEP  dirty +uncommitted'          "dirty worktree is spared even though merged"
assert_line "$OUT" '^  KEEP  in-use +a tmux pane'         "worktree a live session sits in is spared"
refute_line "$OUT" '^  (SWEEP|GONE) (fresh|fresh-stale|fresh-pushed|unpushed|open-pr|dirty|in-use) ' \
  "nothing unlanded or in use is swept"
assert_line "$OUT" 'Re-run with --yes'                    "report-only by default"
refute_line "$OUT" '^  GONE '                             "default run removes nothing"

# The primary sits on main here, so the drift notice must stay quiet.
refute_line "$OUT" 'NOTE  primary checkout is on'         "no drift notice when primary is on main"

# --- PASS 2: a stub gh — the forge answer wins ----------------------------------
# `merged` has a MERGED PR, `abandoned` a CLOSED one, `open-pr` an OPEN one. Under
# git alone `abandoned` looks exactly like `squashed`; only this pass separates them.
mkdir -p "$TMP/withgh"
cat > "$TMP/withgh/gh" <<'STUB'
#!/bin/sh
# Stub `gh pr list --json headRefName,state` / `--head <br> --json state`.
head=""
prev=""
for a in "$@"; do
  [ "$prev" = "--head" ] && head="$a"
  prev="$a"
done
if [ -n "$head" ]; then
  case "$head" in
    merged|squashed) echo MERGED ;;
    abandoned)       echo CLOSED ;;
    open-pr)         echo OPEN ;;
  esac
  exit 0
fi
printf 'merged\tMERGED\n'
printf 'squashed\tMERGED\n'
printf 'abandoned\tCLOSED\n'
printf 'open-pr\tOPEN\n'
exit 0
STUB
chmod +x "$TMP/withgh/gh"

OUT2=$(PATH="$TMP/withgh:$PATH" bash "$SWEEP" 2>&1)

echo "--- PASS 2 (forge answers) ---"
printf '%s\n' "$OUT2"
echo "------------------------------"

assert_line "$OUT2" '^  SWEEP merged +PR merged'          "merged PR is swept on the forge's say-so"
assert_line "$OUT2" '^  SWEEP squashed +PR merged'        "squash-merged PR is swept on the forge's say-so"
assert_line "$OUT2" '^  KEEP  abandoned +PR closed'       "branch closed without merging is spared"
assert_line "$OUT2" '^  KEEP  open-pr +PR is still open'  "open PR is spared"
assert_line "$OUT2" '^  KEEP  fresh +never pushed'        "fresh worktree still spared with gh present"
assert_line "$OUT2" '^  KEEP  fresh-pushed +not landed'   "fresh-but-pushed still spared with gh present"

# --- The same repo, for real: --yes must match the report ------------------------
PATH="$TMP/withgh:$PATH" bash "$SWEEP" --yes >/dev/null 2>&1
LIST=$(git worktree list --porcelain)

for keep in fresh fresh-stale fresh-pushed unpushed open-pr abandoned dirty in-use; do
  if printf '%s\n' "$LIST" | grep -q "^worktree .*/$keep$"; then
    pass "live run kept the $keep worktree"
  else
    fail "live run REMOVED the $keep worktree"
  fi
done

for gone in merged squashed; do
  if printf '%s\n' "$LIST" | grep -q "^worktree .*/$gone$"; then
    fail "live run kept the $gone worktree"
  else
    pass "live run removed the $gone worktree"
  fi
done

# The spared branches themselves must survive — the sweep deletes the branch too.
for keep in fresh fresh-stale fresh-pushed unpushed open-pr abandoned dirty in-use; do
  if git show-ref --verify --quiet "refs/heads/$keep"; then
    pass "branch $keep survives"
  else
    fail "branch $keep was DELETED"
  fi
done

# --- Drift notice: primary off the default branch --------------------------------
git checkout -q -b some-feature
OUT3=$(PATH="$TMP/withgh:$PATH" bash "$SWEEP" 2>&1)
assert_line "$OUT3" 'NOTE  primary checkout is on .some-feature., not main' \
  "primary parked off main is reported, not corrected"
if [ "$(git rev-parse --abbrev-ref HEAD)" = "some-feature" ]; then
  pass "the sweep never switches the primary checkout itself"
else
  fail "the sweep MOVED the primary checkout"
fi
git checkout -q main

echo
if [ "$failures" -eq 0 ]; then
  echo "All worktree-sweep tests passed."
else
  echo "$failures test(s) failed."
fi
exit $((failures > 0))
