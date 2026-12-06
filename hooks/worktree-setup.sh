#!/usr/bin/env bash
# worktree-setup.sh — create a git worktree that's usable in seconds, not minutes.
#
# The generic `using-git-worktrees` skill runs a fresh `npm install` per tree and has no
# secrets story — that's the "reinstall tooling that's already available" pain. This script
# fixes it: a fresh worktree is only ever missing node_modules, decrypted secrets, and
# build-generated files (~/.gradle, the Go module cache, and Docker volumes are HOME/daemon-global
# and already shared). So instead of reinstalling, it:
#   • symlinks node_modules from the main checkout when the lockfile is unchanged (else installs)
#   • copies the already-decrypted, git-ignored secret files over (no per-worktree GPG ceremony)
#   • runs the cheap generators whose git-ignored output the build assumes already exists
#
# Worktrees are for SIMULTANEITY of running/building (a hotfix that must build while a feature
# is mid-flight; two Claude sessions editing one repo). For sequential work, `git switch` in the
# main checkout is cheaper. See docs/parallel-work-strategy.md for the decision tree.
#
# Usage:  hooks/worktree-setup.sh <branch-name> [base-ref]
# Run from anywhere inside the repo. Creates <repo>-worktrees/<branch-name> (sibling of the main
# checkout) on a new branch cut from origin's default branch — NOT from whatever the main checkout
# happens to have checked out. Pass [base-ref] to branch from something else.

set -euo pipefail

BRANCH="${1:-}"
BASE_REF="${2:-}"
if [ -z "$BRANCH" ]; then
  echo "usage: worktree-setup.sh <branch-name> [base-ref]" >&2
  exit 2
fi

# --- Resolve the MAIN worktree (first entry of `git worktree list`), regardless of cwd ---
if ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  echo "error: not inside a git repository" >&2
  exit 1
fi
MAIN="$(git worktree list --porcelain | awk '/^worktree / && !f {print $2; f=1}')"
REPO_NAME="$(basename "$MAIN")"

# --- Choose the worktree base dir ---
# Sibling (<repo>-worktrees/, next to the main checkout) is both the convention here and the
# default: a base *inside* the repo puts worktrees under the repo's own find/watch/lint roots
# (that's how a run once tried to symlink node_modules into a nested worktree of itself) and
# forces a .gitignore edit. An in-repo base is honored only when it already holds worktrees —
# a stale, empty .worktrees/ left over from an earlier run must not outrank the sibling dir.
SIBLING="$(dirname "$MAIN")/${REPO_NAME}-worktrees"
has_entries() { [ -d "$1" ] && [ -n "$(ls -A "$1" 2>/dev/null)" ]; }

if   has_entries "$SIBLING";         then BASE="$SIBLING";          INSIDE=0
elif has_entries "$MAIN/.worktrees"; then BASE="$MAIN/.worktrees";  INSIDE=1
elif has_entries "$MAIN/worktrees";  then BASE="$MAIN/worktrees";   INSIDE=1
else                                      BASE="$SIBLING";          INSIDE=0
fi

# An in-repo base sits under the sweeps below, which would then walk the sibling worktrees and try
# to link node_modules into them. Prune it. (Empty for a sibling base — nothing to exclude.)
PRUNE=()
if [ "$INSIDE" = "1" ]; then PRUNE=( -path "$BASE" -prune -o ); fi
# Use "${PRUNE[@]+"${PRUNE[@]}"}" at the call sites — a bare "${PRUNE[@]}" on an empty array is an
# "unbound variable" error under set -u on bash 3.2 (what macOS still ships as /bin/bash).

# --- Safety: an in-repo base MUST be git-ignored, or worktree contents become committable ---
if [ "$INSIDE" = "1" ]; then
  rel_base="$(basename "$BASE")"
  if ! git -C "$MAIN" check-ignore -q "$rel_base"; then
    echo "!! $rel_base/ is not git-ignored — adding it to .gitignore to keep worktrees out of the repo."
    printf '\n# git worktrees (created by hooks/worktree-setup.sh)\n%s/\n' "$rel_base" >> "$MAIN/.gitignore"
    echo "   Added '$rel_base/' to $MAIN/.gitignore — review and commit that change."
  fi
fi

WT="$BASE/$BRANCH"
if [ -e "$WT" ]; then
  echo "error: $WT already exists — pick another branch name or remove it first" >&2
  exit 1
fi

# --- Base ref: origin's default branch, NOT the main checkout's current HEAD ---
# `git worktree add -b` defaults to HEAD, so if the main checkout sits on a feature branch the new
# worktree silently inherits that branch's commits. Always cut from the freshly-fetched default.
if [ -z "$BASE_REF" ]; then
  if git -C "$MAIN" remote get-url origin >/dev/null 2>&1; then
    git -C "$MAIN" fetch --quiet origin 2>/dev/null || echo "!! fetch failed — basing on the local origin/* refs"
    DEFAULT="$(git -C "$MAIN" symbolic-ref --quiet --short refs/remotes/origin/HEAD 2>/dev/null || true)"
    if [ -z "$DEFAULT" ]; then
      # No origin/HEAD (common on clones made with --single-branch); probe the usual names.
      for c in origin/main origin/master; do
        git -C "$MAIN" rev-parse --verify --quiet "$c" >/dev/null && { DEFAULT="$c"; break; }
      done
    fi
    BASE_REF="$DEFAULT"
  fi
  if [ -z "$BASE_REF" ]; then
    for c in main master; do
      git -C "$MAIN" rev-parse --verify --quiet "$c" >/dev/null && { BASE_REF="$c"; break; }
    done
  fi
  [ -n "$BASE_REF" ] || { echo "!! no default branch found — basing on HEAD"; BASE_REF="HEAD"; }
fi
git -C "$MAIN" rev-parse --verify --quiet "$BASE_REF" >/dev/null \
  || { echo "error: base ref '$BASE_REF' does not exist" >&2; exit 1; }

mkdir -p "$BASE"
echo "==> Creating worktree: $WT  (branch $BRANCH from $BASE_REF)"
git -C "$MAIN" worktree add "$WT" -b "$BRANCH" "$BASE_REF"

# --- node_modules: symlink from main when deps are unchanged, else install ---
# Walk every dir that has a package.json AND a real node_modules in main (skips hoisted
# workspace subpackages that have no node_modules of their own — correct: root symlink covers them).
#
# The worktree's lockfiles are BASE_REF's, so the symlink is valid exactly when main's *working
# tree* lockfiles match BASE_REF — that covers both uncommitted edits in main and main sitting on a
# different branch. `git diff <ref>` ignores untracked/stray lockfiles (e.g. a leftover yarn.lock
# next to a tracked package-lock.json), which a raw file compare would wrongly treat as a change.
symlinked=0; installed=0
# A workspaces monorepo never symlinks: its root node_modules links each workspace package
# (node_modules/@scope/core -> ../../packages/core), so a shared one resolves the worktree's own
# packages to main's source and dist, and an install in the worktree writes through the links into
# main. Seen 11-18 in an acme monorepo fleet: verify-run's `yarn install --frozen-lockfile` died
# on ENOENT in such a tree and type-checks ran against main's core; a real install costs ~30s.
if [ -f "$WT/package.json" ] && grep -q '"workspaces"' "$WT/package.json"; then
  echo "==> node_modules: workspaces monorepo — installing in the worktree (a symlink would resolve its packages to main)"
  if   [ -f "$WT/yarn.lock" ];         then ( cd "$WT" && yarn install --frozen-lockfile )
  elif [ -f "$WT/pnpm-lock.yaml" ];    then ( cd "$WT" && pnpm install --frozen-lockfile )
  else ( cd "$WT" && npm ci ); fi
  installed=1
fi
while [ "$installed" = 0 ] && IFS= read -r pkgjson; do
  dir="$(dirname "$pkgjson")"
  rel="${dir#"$MAIN"}"; rel="${rel#/}"           # path relative to repo root ("" for root)
  main_nm="$dir/node_modules"
  [ -d "$main_nm" ] || continue                  # only handle dirs that are actually installed in main
  wt_dir="$WT/$rel"; [ "$rel" = "" ] && wt_dir="$WT"
  [ -d "$wt_dir" ] || continue                   # dir exists in main but not in BASE_REF (untracked/newer)

  # deps unchanged  ==  main's lockfiles for this dir match the ref the worktree was cut from.
  prefix="${rel:+$rel/}"
  if git -C "$MAIN" diff --quiet "$BASE_REF" -- \
       "${prefix}package-lock.json" "${prefix}yarn.lock" "${prefix}pnpm-lock.yaml" 2>/dev/null; then
    same=1
  else
    same=0
  fi

  label="${rel:-.}"
  if [ "$same" = "1" ]; then
    ln -s "$main_nm" "$wt_dir/node_modules"
    echo "==> node_modules ($label): symlinked from main (lockfile unchanged) — shared install, don't run conflicting installs in both trees at once"
    symlinked=$((symlinked + 1))
  else
    echo "==> node_modules ($label): lockfile changed — installing fresh"
    if   [ -f "$wt_dir/yarn.lock" ];         then ( cd "$wt_dir" && yarn install )
    elif [ -f "$wt_dir/package-lock.json" ]; then ( cd "$wt_dir" && npm ci || npm install )
    elif [ -f "$wt_dir/pnpm-lock.yaml" ];    then ( cd "$wt_dir" && pnpm install )
    else ( cd "$wt_dir" && npm install ); fi
    installed=$((installed + 1))
  fi
done < <(find "$MAIN" -maxdepth 4 "${PRUNE[@]+"${PRUNE[@]}"}" \
  -name package.json -not -path '*/node_modules/*' -print 2>/dev/null)

# --- Secrets: copy the already-decrypted, git-ignored secret files from main (no re-decrypt) ---
# `git check-ignore` decides what's a local secret: committed *.gpg/*.enc are tracked → skipped;
# their decrypted plaintext is ignored → copied. Contents are never printed.
copied=0
while IFS= read -r f; do
  rel="${f#"$MAIN"/}"
  git -C "$MAIN" check-ignore -q "$rel" || continue     # only copy git-ignored (local, secret) files
  mkdir -p "$(dirname "$WT/$rel")"
  cp -p "$f" "$WT/$rel"
  echo "==> secret copied: $rel"
  copied=$((copied + 1))
done < <(find "$MAIN" -maxdepth 4 "${PRUNE[@]+"${PRUNE[@]}"}" \
  \( -name '.env' -o -name '.env.*' -o -name '.common-env' -o -name 'firebase-admin.json' \
     -o -name 'config.dev.*.js' -o -name 'config.dev.cjs' -o -path '*/serviceAccounts/*.json' \) \
  -not -path '*/node_modules/*' -not -name '*.gpg' -not -name '*.enc' -print 2>/dev/null)

# --- Generated files: run the cheap generators a clean checkout hasn't run yet ---
# The third thing a fresh worktree is missing, after node_modules and secrets: files that are
# git-ignored because a build step writes them. Type-check doesn't run that build step, so a new
# tree fails on an import that resolves fine in main — a web package's
# src/buildInfo.generated.ts is the one that bites (only `build:*` chains `generate:build-info`,
# so `type-check` in a fresh tree can't find the module).
# Runs after the secrets copy, since a generator may read .env. Only generators known to be
# offline and dependency-free are matched by name: a blanket `generate:*` sweep would fire codegen
# that wants a dev server, a live schema, or a token.
if   [ -f "$WT/yarn.lock" ];      then PM=yarn
elif [ -f "$WT/pnpm-lock.yaml" ]; then PM=pnpm
else                                   PM=npm
fi
generated=0
while IFS= read -r pkgjson; do
  dir="$(dirname "$pkgjson")"
  for script in generate:build-info generate-build-info build-info; do
    grep -q "\"$script\"[[:space:]]*:" "$pkgjson" || continue
    label="${dir#"$WT"/}"; [ "$dir" = "$WT" ] && label="."
    if ( cd "$dir" && "$PM" run "$script" >/dev/null 2>&1 ); then
      echo "==> generated ($label): $PM run $script"
      generated=$((generated + 1))
    else
      echo "!! generated ($label): '$PM run $script' failed — run it by hand if type-check complains"
    fi
    break
  done
done < <(find "$WT" -maxdepth 4 -name package.json -not -path '*/node_modules/*' -print 2>/dev/null)

# --- Local Claude config: symlink the git-ignored .claude bits from main ---
# A worktree is a clean checkout, so everything git-ignored is missing — and for .claude that is
# the project's permission allowlist, its enabledMcpjsonServers (without which the repo's *tracked*
# .mcp.json servers need re-approving), and any project-local slash commands. A session started in
# the worktree, which is the whole point of a worktree, would re-prompt for all of it.
# Symlinked rather than copied so a permission approved in one tree is approved in the next.
# Only when .claude is git-ignored: if it isn't, adding files here would leave the worktree
# permanently untracked-dirty, which is also what stops worktree-sweep.sh from ever reclaiming it.
if [ -d "$MAIN/.claude" ] && git -C "$MAIN" check-ignore -q .claude 2>/dev/null; then
  for item in settings.local.json commands; do
    [ -e "$MAIN/.claude/$item" ] || continue
    [ -e "$WT/.claude/$item" ] && continue
    mkdir -p "$WT/.claude"
    ln -s "$MAIN/.claude/$item" "$WT/.claude/$item"
    echo "==> .claude/$item: symlinked from main"
  done
fi

# --- IDE config: symlink .idea so run configs come along (optional, harmless) ---
if [ -d "$MAIN/.idea" ] && [ ! -e "$WT/.idea" ]; then
  ln -s "$MAIN/.idea" "$WT/.idea"
  echo "==> .idea: symlinked from main"
fi

# --- Report ---
echo ""
echo "Worktree ready: $WT"
echo "  node_modules: $symlinked symlinked, $installed installed"
echo "  secrets copied: $copied"
echo "  generated files: $generated"
echo "  already shared (nothing to do): ~/.gradle, Go module cache, Docker volumes"
echo ""
echo "  cd \"$WT\""
echo "  # teardown: leave it. '/worktree sweep' (or worktree-sweep.sh --all) clubs the landed ones in batch."
