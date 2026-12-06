# Worktree

Create a git worktree that's usable in **seconds**, not minutes — symlinks `node_modules` from
the main checkout and copies already-decrypted secrets over, instead of the generic skill's
fresh-install-everything. Worktrees are for *simultaneity* (two branches building/running at
once, or two Claude sessions editing one repo). For sequential work, `git switch` is cheaper.
Full doctrine: `claude-skills/docs/parallel-work-strategy.md`.

## Usage

```
/worktree <branch-name>              # <repo>-worktrees/<branch-name>, cut from origin's default branch
/worktree <branch-name> <base-ref>   # ...cut from <base-ref> instead
/worktree sweep                      # report every worktree's verdict; remove nothing
/worktree sweep --all                # ...across every repo alongside this one
```

## Instructions

1. **Check you actually need a worktree first** (`docs/parallel-work-strategy.md` decision tree):
   - Just reading/exploring? → a **subagent**, not a worktree.
   - Sequential feature work? → **`git switch`** in the main checkout.
   - Two branches that must *run/build at once*, or a second Claude session on the same repo?
     → yes, a worktree. Proceed.
   If it's one of the first two, say so and stop — don't create a worktree by reflex.

2. **Run the bootstrap script** from inside the target repo:

   ```
   bash <path-to-claude-skills>/hooks/worktree-setup.sh <branch-name> [base-ref]
   ```

   It resolves the main checkout, fetches, and creates the worktree in the sibling
   `<repo>-worktrees/` (or an in-repo `.worktrees/`/`worktrees/` that already holds worktrees —
   verifying it's git-ignored first), then symlinks `node_modules` when the lockfile is unchanged
   (else installs), copies the git-ignored decrypted secrets, and runs the cheap generators whose
   git-ignored output the build assumes exists (`generate:build-info` → a `buildInfo.generated.ts`
   that only `build:*` writes, without which `type-check` fails in a fresh tree). `~/.gradle`,
   the Go module cache, and Docker volumes are already shared — nothing to do there.

3. **Relay the script's report** — what was symlinked vs installed vs copied vs generated — and
   the `cd` line.

4. **Orient through one subagent before editing anything.** A fresh worktree means a cold read of
   an unfamiliar area — that's the discovery pass, and it belongs off this thread. Dispatch **one**
   `Explore` (Haiku for locating files/symbols, Sonnet if it has to reason about how they fit) with
   a concrete brief: which files carry the change, what the surrounding conventions are, what the
   test/migration/wiring touchpoints are. It returns a small map; the file dumps never enter the
   session. Then `Read` only the handful of files you'll actually edit.

   Skip it only when you already know exactly which files change (a one-line fix, or you just
   mapped this area). "It's probably only a couple of files" is not that — that guess is what
   turns into thirty serial reads.

   *Why this is a step and not a footnote:* `/session-audit` on this project found that worktree
   sessions are where offload dies — several crossed the compact threshold by ~turn 30 with **zero**
   subagent dispatches, then paid the quadratic per-turn tax for the rest of the session. The
   general rule is already in the global `CLAUDE.md` ("Explore in a subagent from the start") and
   it does not survive contact with a ready-to-edit checkout. Hence: here, in the procedure.

## Sweep mode (`/worktree sweep`)

When the argument is `sweep`, skip everything above and run the teardown reporter instead:

```
bash <path-to-claude-skills>/worktree-sweep.sh [--all]
```

1. **Relay the table verbatim** — one line per worktree, `SWEEP` or `KEEP` with the reason. It
   changes nothing on its own, so there is nothing to approve at this stage.
2. **Ask before removing.** Only if the user says go, re-run with `--yes` (add `--all` if that's
   what they looked at). Never pass `--yes` on your own initiative, and never on the strength of a
   table the user hasn't seen — the point of a manual sweep is that a human read the verdicts.
3. **Surface the `NOTE` line if one appears.** A primary checkout parked off the default branch
   means that repo has no clean "latest"; the sweep deliberately refuses to fix it, because
   another session may be working in the primary and switching its branch would yank the floor
   out from under it. Offer the `git -C <repo> switch <default>` line, don't run it unasked.

## Notes

- **Guardrails apply:** the script only creates a branch + worktree. No merge, no force-push, no
  removing an existing worktree without confirmation.
- **Branch base:** always `origin/HEAD` (falling back to `origin/main`/`master`), never the main
  checkout's current HEAD — so a main checkout parked on a feature branch can't leak its commits
  into the new branch. Pass an explicit `<base-ref>` to stack on another branch deliberately.
- **Shared install caveat:** a symlinked `node_modules` is shared with the main checkout — don't
  run conflicting installs in both trees simultaneously. If a worktree needs different deps,
  change its lockfile and re-run install there (the symlink was only valid while lockfiles matched).
  A workspaces monorepo always gets a real install instead. To repair an older
  worktree of one, remove its root `node_modules` and any `packages/*/node_modules` symlinks into
  main (an install writes through them), then run `yarn install --frozen-lockfile` in the worktree.
- **Teardown is manual and batched — never at the end of a run, and never automatic.**
  `worktree-sweep.sh` (repo root, *not* a hook) reports what has landed and removes only with
  `--yes`. Leaving a landed worktree on disk costs nothing, so teardown waits for a human who is
  looking at it, and one run clubs every repo at once (`--all`).
  It used to be a SessionStart hook. That was wrong for a machine running many sessions at once:
  the sweep fired once per session against worktrees *other live sessions owned*, so one bad
  verdict was multiplied by the number of sessions, and the session that could have caught it —
  the one doing the work — was never the one sweeping.
  A branch counts as landed when `gh` reports a **MERGED PR**. Without `gh`, two git-only
  fallbacks apply, both requiring the branch to have been pushed under its own name *and* to have
  moved past the commit it was cut from (its reflog proves it): remote branch since deleted, or
  contained in and strictly behind `origin/HEAD`. That last clause is the fix for the reap —
  "ancestor of `origin/HEAD`" alone is equally true of a brand-new worktree once trunk advances.
  Conservative by construction: it skips any worktree a live tmux pane is sitting in, never passes
  `--force` (dirty trees survive), and deletes branches with `-d` only, so a squash-merged branch
  is intentionally left behind (free) rather than force-deleted (not reversible).
- Registered by symlink via `install.sh`, like the other commands.
