#!/usr/bin/env bash
# SessionStart hook: say so when this claude-skills clone is behind the repo it came from.
#
# Counts against the last fetch (`--status`, local git only) and never fetches itself: a detached
# `--check` refreshes the refs for the next session, so a slow or absent network costs session
# start nothing. Silent when current or ahead; one line when behind.
set -uo pipefail

dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
update="$dir/bin/claude-skills-update"
[ -x "$update" ] || exit 0

(nohup "$update" --check >/dev/null 2>&1 &)

# A read-only mirror clone (its push URL is "no-push", as its README sets up) is never edited in
# place: local edits block the fast-forward and blur whose code is whose. Say so while it's cheap
# to move them into the overlay.
if [ "$(git -C "$dir" remote get-url --push origin 2>/dev/null)" = "no-push" ]; then
    n=$(git -C "$dir" status --porcelain 2>/dev/null | wc -l | tr -d ' ')
    [ "$n" -gt 0 ] && echo "This claude-skills clone is a read-only mirror but has $n locally changed file(s) (git -C $dir status). Tell the user: move the change into the overlay (CLAUDE_SKILLS_OVERLAY, see the clone's README) and restore the clone with \`git -C $dir checkout -- . && git -C $dir clean -fd\` after confirming — edits made in place block updates and mix the owner's code with this machine's."
fi

"$update" --status 2>/dev/null | python3 -c '
import json, sys
s = json.load(sys.stdin)
n = s.get("behind") or 0
if n:
    newest = (s.get("subjects") or [""])[0]
    print(f"claude-skills is {n} commit{"s" if n != 1 else ""} behind upstream (newest: \"{newest}\"). "
          f"Tell the user, and offer to run `~/.claude/bin/claude-skills-update` — it fast-forwards "
          f"and re-runs any installer the update needs. Walter has the same button in its header.")
'
exit 0
