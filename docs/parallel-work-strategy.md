# Parallel Work Strategy — two axes, not one

"How do I work items in parallel?" is really two questions with two different tools. Conflating
them is why worktrees sometimes feel like they "don't work" or force you to reinstall tooling
you already have. This doc is the bridge between them.

- **Axis A — in-Claude fan-out** (subagents / forks / workflows). Isolates *context*, not the
  filesystem. All agents see the same working tree. This is a **cost/attention lever** — the
  token-heavy intermediate never enters this thread. Fully covered by
  [`context-cost-strategy.md`](./context-cost-strategy.md) and the `/route`, `/spend`,
  `/session-audit` commands. **This is your default and covers most "parallel work."**
- **Axis B — git worktrees.** Isolates the *filesystem/branch* so two checkouts of one repo can
  **build and run at the same time**. This is a *simultaneity* tool, not an organization tool.

They're orthogonal: you can fan out subagents inside a single worktree, or run one Claude
session per worktree. Reach for Axis B **only** when two branches must be live at once.

## Decision tree

1. **Reading / exploring / independent analysis?** → **subagent fan-out** (Axis A). No git, no
   worktree. Match the model to the task (Haiku sweep, Sonnet impl, Opus architecture).
2. **PR work in a repo with a PR/review workflow?** → **worktree by default**, created with
   [`../hooks/worktree-setup.sh`](../hooks/worktree-setup.sh) (not the naive generic skill). Keep
   the primary checkout on the default branch (`main`/`develop`) as the always-clean "latest"
   (see [below](#the-primary-checkout-holds-main-and-nothing-else));
   the worktree becomes your IDE working root (open it as its own project). Setup is now seconds,
   so this is worth it for *every* PR — not only when two branches must run at once. Simultaneity
   (hotfix while a feature is mid-flight) and a second parallel Claude session on the same repo
   are the same path, just extra reasons.
3. **A repo with no PR workflow** (a trunk-based tooling repo that commits direct to `main`)? →
   **just commit to `main`.** No branch, no worktree; a worktree would be pure overhead.
4. **Pivoting to a different task entirely?** → **new session / `/handoffs`.**

So: parallelism *is* case-by-case. For read/explore the tool is a **subagent**; for PR work in a
PR-based repo the default is a **worktree** (main stays latest); for a trunk-based tooling repo
it's just **commit to main**. "Should I make a worktree" is answered by *does this repo use a PR
workflow*, not by whether two things run at once.

**Caveats when running a worktree alongside main:** use a **different port** for its dev server
(same port collides); the symlinked `node_modules` *tracks main's install* — fine while the
branch's deps match main's (the script installs a **local** node_modules when the lockfile
differs at creation), but a dep-diverging or long-lived PR should own its install (`npm install`
in the worktree breaks the symlink).

## Worktrees: the drawback and the fix

The pain is real but narrow. A fresh worktree is a clean checkout, so it's missing exactly three
things — **`node_modules`**, **decrypted secrets**, and **build-generated files**. Everything else
you might fear is already shared machine-wide and survives across worktrees automatically:

- `~/.gradle` (~3.5G, HOME-based) — Gradle deps never re-download.
- The Go module cache (`$GOPATH/pkg/mod`) — Go builds are ~free in a new tree.
- Docker named volumes (Postgres/Kafka data) — daemon-global.

`hooks/worktree-setup.sh` handles the three missing pieces:

- **node_modules** — symlinks from the main checkout when the lockfile is unchanged (instant,
  ~0 disk); installs only when deps actually changed. Caveat: a symlinked tree is *shared*, so
  don't run conflicting installs in two worktrees at once.
- **secrets** — copies the already-decrypted, git-ignored files (`.env`, `.common-env`,
  `firebase-admin.json`, `serviceAccounts/*`, …) from main. You decrypt once in the main
  checkout; worktrees copy the plaintext — **no per-worktree GPG ceremony.**
- **generated files** — runs the cheap, offline generators whose git-ignored output the build
  assumes already exists. The shape that bites: a package chains `generate:build-info` (or
  similar) only off `build:*`, so the generated module is absent in a clean tree and
  `type-check` fails on an import that resolves fine in main. Matched by script name, not by
  a `generate:*` sweep — that would fire codegen wanting a dev server, a live schema, or a token.

## One session per worktree, decided at launch — never move a running one

A worktree is a second checkout, and the session is what makes it useful. Don't relocate a session
into one after the fact; **start the session there**. One worktree = one checkout = one session =
one pane is the unit Axis B is actually made of.

Moving mid-session doesn't work, and not only for style reasons:

- **The shell cwd doesn't stick.** The harness resets it to the session's startup directory between
  `Bash` calls, so a bare `cd` lasts exactly one command. Everything afterwards needs `cd <wt> &&`
  or `git -C <wt>`, and the one time it's forgotten, a build or a commit lands in the primary.
- **What was bound at launch stays bound.** Which `CLAUDE.md` loaded, which project-scoped MCP
  servers are live, and the `~/.claude/projects/<slug>/` bucket that memory and handoffs write to
  are all fixed by the startup directory. A worktree gets its own bucket, so a session that
  *starts* there namespaces its handoffs to that worktree — right for handoffs, worth knowing for
  memory: a durable lesson learned in a worktree belongs in the repo or the primary's bucket, not
  in a bucket that disappears with the directory.

The cost of starting there is that a worktree is a clean checkout, so every git-ignored thing is
missing. `worktree-setup.sh` already carried `node_modules`, decrypted secrets, and generated
files; it now also symlinks `.claude/settings.local.json` and `.claude/commands/` from the primary,
which is what a session needs to avoid re-approving the project's whole permission allowlist and
its `enabledMcpjsonServers` on arrival. Symlinked, not copied, so an approval given in one tree
holds in the next — and only when `.claude` is git-ignored, since adding untracked files to a
worktree would leave it permanently dirty and therefore unsweepable.

Working on a worktree *from* a session rooted in the primary is still fine for a one-off — `git -C
<wt>` and absolute paths — but don't run the build that way.

## The primary checkout holds `main`, and nothing else

Not a style preference — the primary is the one checkout every other tree is measured against.
`git worktree add` resolves paths and refs through it, `git fetch` runs there, and the sweep reads
its config and reflogs. Parking a feature branch in it is not fatal, and nothing here is designed
to break when it happens — and it does happen (measured 2026-08-02: two of the three repos here had
their primary parked on a feature branch, and only one still held `main`). What it costs is
specific:

- **You lose the always-clean "latest."** `git pull` in the primary now advances a feature branch,
  and anything that reads "the repo" without naming a ref — a quick grep for how something works
  today, a diff against "current" — reads that branch instead of trunk.
- **New worktrees stop sharing `node_modules`.** `worktree-setup.sh` symlinks only when the
  primary's *working-tree* lockfiles match the ref the worktree was cut from. A feature branch that
  touched a lockfile fails that test, so every new worktree does a full install. This is a speed
  tax, not a correctness bug: the check exists precisely so a wrong `node_modules` is never
  symlinked in.
- **That branch can't be checked out anywhere else.** Git refuses the same branch in two
  worktrees, so `/worktree <that-branch>` fails until the primary lets go of it.
- **It lingers.** The sweep never touches the primary (by design — it is the fixed point), so a
  feature branch parked there survives its own merge indefinitely, with nothing to notice. This is
  why the sweep now prints a `NOTE` when the primary is off the default branch.

What is *not* a risk: a drifted primary cannot leak its commits into a new branch.
`worktree-setup.sh` always cuts from `origin/HEAD`, never from the primary's HEAD, exactly so this
failure mode stays closed.

**No change needed in `/iterate` or its per-project wrappers.** None moves the primary when work runs
in a worktree, and the no-worktree fallback names its base explicitly (`git checkout -b <branch>
main`), so it can't inherit a drifted HEAD either. Drift comes from the two paths that leave the
primary holding a branch: taking the declined-worktree fallback, and a run that ended before the
close-out step that does `git checkout <default> && git pull`. Both are recoverable at leisure, and
neither is worth an automatic correction — switching the primary's branch while another session is
working in it yanks the floor out from under that session. The sweep reports it; a human runs
`git -C <repo> switch <default>` when nothing is using it.

## Teardown is a manual batch, not an automatic one

Setup and teardown look symmetric and are not. Setup has to happen before work can start, so it
sits on the critical path. Teardown has no deadline at all: once the branch is merged the worktree
is inert, and leaving it on disk costs a directory.

Teardown originally ran as Step 4 of the `/iterate` close-out, which put it at the worst possible
moment — the very end of a run, with the loop's full context loaded, asking approval for a
destructive `git worktree remove`. That is the most expensive approval prompt in the whole system:
peak context, peak fatigue, and it is guarding a directory nobody needs. It moved to a SessionStart
hook, which fixed both costs — hooks raise no permission prompt, and SessionStart is the cheapest
context point that exists.

**That fix ignored concurrency, and concurrency is the whole shape of this machine.** A
SessionStart sweep fires once per session, in whatever repo the session opens, against worktrees
that *other live sessions own*. Three things follow, and the first is fatal:

1. **A wrong verdict is multiplied by the number of sessions**, and the session that would have
   noticed — the one doing the work — is never the one sweeping. The self-check (`$wt` is not
   `$CURRENT`) only ever protects the sweeping session's own tree, which is precisely the tree
   that was not at risk.
2. **The reap window is the planning phase.** A brand-new worktree is clean, has no commits, and
   sits where it was cut. It looks landed to every graph-shaped test, and it is at its most
   valuable and least recoverable exactly then.
3. Every session in a many-worktree repo pays a `git fetch --prune` before its first prompt.

So teardown moved again — out of the harness entirely. `worktree-sweep.sh` (repo root, not
`hooks/`) is a **manual, report-only batch command**: `/worktree sweep` prints a verdict per
worktree, `--all` covers every repo at once, and `--yes` is what actually removes. Nothing runs it
for you, and it appears in no session that didn't ask for it. Batching is cheaper than the hook
ever was: one run clubs eight worktrees across three repos, where the hook paid per session,
forever.

**Landing is a question for the forge, not the graph.** `gh` is asked whether the branch has a
MERGED PR — the only direct answer. The original test ("contained in `origin/HEAD` and strictly
behind it") is satisfied just as well by a branch cut from trunk and never committed to, and no
amount of commit-counting separates them: after an ordinary merge a landed branch is *also* zero
commits ahead of trunk. Publication narrows it (`worktree add -b <br> origin/main` sets
`branch.<br>.merge = refs/heads/main` on its own via `branch.autoSetupMerge`, so the upstream must
name the branch *itself* to prove a push) but does not close it — push a branch, let trunk advance,
and a zero-commit branch is once again "contained and strictly behind". Git-only fallbacks
therefore also require the reflog to show the branch **moved past the commit it was cut from**,
which is the one thing a fresh worktree can never fake.

The failure mode stays inaction. The sweep skips any worktree a live tmux pane is sitting in — the
guard the hook could not have, since it can see other sessions but not their futures. It never
passes `--force`, so a dirty tree survives. It deletes branches with `-d` only, which *refuses*
squash-merged branches, and that refusal is intended: a stale local branch is free, while `-D` on a
branch whose PR was closed rather than merged throws work away. Removing the worktree was the part
that cost anything, and it is reversible with `git worktree add <path> <branch>`. Regression cover:
`tests/test-worktree-sweep.sh`, fresh-worktree cases first, run once with `gh` stubbed out and once
with it answering.

## Verdict by stack

| Stack | Worktree? | Why |
|---|---|---|
| Go | **Freely** | Module cache is HOME-global; a new tree needs ~nothing. |
| JVM / Gradle | **Freely** | `~/.gradle` + Docker volumes shared; usually only `.env` files to copy (the script does it). |
| Python / venv | **Freely, with a caveat** | Deps live in a venv outside the tree; point the new tree at the same interpreter, or let the script install. |
| yarn/npm workspaces | **Use the script** | A hoisted multi-GB `node_modules` → symlink it, don't reinstall. |
| Node monorepo w/ encrypted secrets | **Use the script** | Big `node_modules` *and* decrypted files → symlink + copy; no re-decrypt per tree. |
| Trunk-based tooling repo | **Never** | Commits direct to `main`; a worktree is pure overhead. |

Measure your own before trusting the table: `du -sh node_modules` and one timed cold install tell
you whether symlinking is worth anything in a given repo.

## pnpm — a documented future option, not this fix

Migrating the node-heavy repos to **pnpm** (content-addressed global store, every checkout
hardlinks from it) would make worktrees free forever and is genuinely more modern than
npm/yarn-classic — faster installs, no phantom-dependency footguns.

But it is a **separate initiative with real risk on exactly the hardest repos**: pnpm's symlinked,
non-flat `node_modules` fights **Firebase Functions** and **Expo/React Native** — you often end up
setting `node-linker=hoisted`, which throws away the disk benefit. You'd also re-resolve every
lockfile and port any `patch-package` patches. Symlink-from-main gets ~95% of the worktree benefit
today with **zero migration and zero layout risk**, so pnpm is *not* on this critical path.

If you ever adopt pnpm, do it **one repo at a time, starting with the safe surface** (pure
web/core packages before touching a mobile or serverless-functions package), driven by day-to-day
install pain — not by the worktree problem, which is already solved.

## See also

- [`context-cost-strategy.md`](./context-cost-strategy.md) — Axis A (subagent fan-out as a cost lever).
- `using-git-worktrees` skill — the generic directory-selection + gitignore-safety logic this builds on.
- `dispatching-parallel-agents` skill — concurrent independent subagents (its "shared state /
  editing same files" blocker is exactly what a worktree removes).
- [`../hooks/worktree-setup.sh`](../hooks/worktree-setup.sh) — the bootstrap script.
- [`../worktree-sweep.sh`](../worktree-sweep.sh) — manual batch teardown (`/worktree sweep`). Not a
  hook; nothing runs it for you.
