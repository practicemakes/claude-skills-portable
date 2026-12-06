#!/usr/bin/env bash
# git pre-commit hook — keep the transplant bundles in sync. It catches one class of bug: a
# file edited in isolation while its copy elsewhere goes stale.
#
# EXPORT.md and EXPORT-PORTABLE.md carry verbatim copies of the manifest's source files.
# Editing one of them without regenerating leaves a stale bundle that silently transplants
# an old setup. Worse for the portable bundle: make-export.sh refuses to generate it when a
# bundled file names a proprietary project, and that refusal only protects you if it runs.
# This hook makes both happen at the only moment drift can enter: the commit.
#
# The bundles are generated from the INDEX, not the worktree: make-export.sh reads whatever
# is on disk, so running it directly would fold unrelated uncommitted edits to other
# bundled files into this commit. Checking the index out to a temp tree first means the
# committed bundles always match the commit exactly, and leaves a dirty worktree alone.
#
# A second guard used to live here: check-fork-drift.sh, comparing each project-specific
# command fork against the generic command it was extracted from. It was removed on 2026-08-05
# when the last fork became a wrapper, leaving it nothing to compare. Note what it could never
# have caught, if a fork is ever reintroduced: it only tested whether a fork was *missing*
# generic behaviour, so it reported clean the whole time those forks carried three behaviours
# the generic had no way to express.
#
# Installed by install.sh as .git/hooks/pre-commit (symlink). Bypass with
# SKIP_EXPORT_HOOK=1 git commit ... , or git commit --no-verify.

set -euo pipefail

[ -n "${SKIP_EXPORT_HOOK:-}" ] && exit 0

cd "$(git rev-parse --show-toplevel)"
[ -f ./make-export.sh ] || exit 0

# Read the bundled-file list from the generator itself — one source of truth, so adding
# a file to the manifest automatically puts it under this guard.
manifest=$(grep -oE '^[0-9]+\|[a-z]+\|[^ ]+$' make-export.sh | cut -d'|' -f3 || true)
[ -n "$manifest" ] || { echo "pre-commit: could not read manifest from make-export.sh" >&2; exit 1; }

staged=$(git diff --cached --name-only --diff-filter=ACMRD)
[ -n "$staged" ] || exit 0

# make-export.sh itself counts: a manifest or format change rewrites the whole bundle.
need_export=0
if comm -12 <(sort -u <<< "$manifest") <(sort -u <<< "$staged") | grep -q . \
   || grep -qx 'make-export.sh' <<< "$staged"; then
  need_export=1
fi

[ $need_export -eq 1 ] || exit 0

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

git checkout-index -a --prefix="$tmp/"

if [ $need_export -eq 0 ]; then
  exit 0
fi

if ! (cd "$tmp" && ./make-export.sh >/dev/null 2>"$tmp/.err"); then
  echo "pre-commit: make-export.sh failed against the staged tree:" >&2
  sed 's/^/  /' "$tmp/.err" >&2 || true
  echo "If you deleted or renamed a bundled file, update the MANIFEST in make-export.sh." >&2
  exit 1
fi

# The purity guard runs inside make-export.sh, so a proprietary reference in a portable-tier
# file fails the commit above rather than shipping. Here we only sync the outputs.
changed=()
for bundle in EXPORT.md EXPORT-PORTABLE.md; do
  if ! cmp -s "$tmp/$bundle" "$bundle" 2>/dev/null; then
    cp "$tmp/$bundle" "$bundle"
  fi
  git add "$bundle"
  if ! git diff --cached --quiet HEAD -- "$bundle" 2>/dev/null; then
    changed+=("$bundle")
  fi
done
if [ ${#changed[@]} -gt 0 ]; then
  echo "pre-commit: regenerated ${changed[*]} from the staged tree and added to this commit."
fi
