# Iterate

Drive a story front-to-back: claim the ticket, set up isolated workspaces, implement, then run
the review→fix→merge loop. **Front-to-back spans two sessions, not one** — Step 5.6 stops
unconditionally once the PRs are open and green, and Step 1 resumes from there.

**Project-agnostic.** Every project specific — repos, per-repo stack, ticket prefix, verify
commands, file domains, anti-patterns, review bot, deploy flow — is read from an
`iterate.config.md`. This file is never edited per project; the config is. Template:
`claude-skills/templates/iterate.config.md`.

**Where the config comes from**, first match wins (`/next`, `/plan`, `/queue` resolve the same way):
1. `--project <namespace>` (`/iterate --project acme ACME-93`): the `claude-skills/examples/*/iterate.config.md`
   whose `namespace:` matches. Namespaced aliases are one-liners for this.
2. `.claude/iterate.config.md` in the current project.
3. The cwd's `git remote` slug matched against `repos[].slug` across `examples/*/iterate.config.md`.
4. An absolute path named by a `/gear` wrapper (`/acme-iterate`): use it, don't re-resolve from cwd.

For 1 and 3, if `repos[0].path/.claude/iterate.config.md` exists, that live copy wins over the
tracked example. Say which config resolved in your first line. None found → Setup below.

**Assumes Jira + GitHub.** The Step 3 claim is a Jira compare-and-swap; that atomicity is why
parallel agents don't collide. A different tracker needs a different lock, not a renamed one.

## Usage

```
/iterate [--project <ns>] [pr-number ...] [jira-key]
/iterate {PREFIX}-<n>
```

Arguments are optional; omitted, infer the key from the current branch name and search every
repo in `repos` for open PRs. This is the **default entrypoint for a story**: point it at a key
and it picks up wherever the ticket is (no PR yet, PR open, mid-review) and carries it to merge
**across invocations, never within one session**. `/next` is the way to *pull* a story off an
epic when you have no key.

## Working agreement

**Propose, you approve, then it acts.** Never write code or merge without showing the intent
first. Approving the plan also approves its commit, push and PR once `verify` is green and the
diff stays inside the plan (Step 5). Every stop point below is a real stop. **Never merge
unprompted**: stop at "ready for review" (Step 14).

**Context discipline** (measurements: `docs/orchestration-rationale.md#iterate-context`).
- Fetch discovery through a subagent (Step 6), never inline.
- **130k is a stop, not a warning.** Stop *between* iterations, never mid-fix; findings live in
  the session file. Do not cross the threshold and keep looping.
- **Plan for two sessions.** A: Steps 1–5 (claim → PRs open, ~46k→140k). B: Steps 6–14 (review⇄fix,
  merge, ~46k→120k). Don't split between plan and implement, or inside the review⇄fix loop,
  unless discovery itself ran long (then hand off on the *findings*).
- **Arm at yellow (`ctx` ≥ 100k):** don't *start* a unit of work you can't land by 130k (a new
  file, a fresh fix round); name the seam in one line. **At 130k stop at the next sub-step
  boundary**, not the next Checkpoint: Step 5 after a repo's edits are verified and pushed;
  Step 13 after any single finding's fix is pushed; Step 9 at any poll
  (`#iterate-arm-the-stop`).
- **Two structural stops fire whatever `ctx` reads:** Step 5.6 (PR open) and a story boundary
  (just merged, about to claim the next: `/clear` first). Neither is budgeted against `ctx`.
  Never wait for the first review in the session that opened the PR.
- A `ctx`-gated seam is budgeted by what comes *after* it; never gate one below ~70k (the 54–71k
  re-entry cost).

**A command only the user can run is a companion-run script, wherever it comes up** — a prod
read auto mode denied, a secret to create, a stage/prod script, a login, a cutover step, a
pre-merge check. No `! cmd` lines, no bare block, no pointer to where the command is. The user
runs it in a Walter companion shell, often from a phone:
```bash
~/.claude/bin/companion-run ACME-123-dupes 'count duplicate league dates in prod' <<'EOF'
heroku pg:psql -a <app> -f /tmp/ACME-123-dupes/count.sql
EOF
```
It writes `/tmp/<slug>/run.sh` and prints `bash /tmp/<slug>/run.sh`; the script traces each
command, stops at the first failure, saves everything to `out.txt` ending in `EXIT=`. Other
files it needs (SQL) go in the same directory. SQL goes in such a file, run with `-f` (or `-c` for one
statement), and its first statement is `SELECT 'ok' AS sentinel;`. `heroku pg:psql` fed by a
heredoc prints nothing past "Connecting" and exits 0, which reads as a pass (reproduced on
heroku 11.14, 11-27); companion-run refuses that shape. A missing sentinel means the read never
ran. In the body, `interactive firebase login
--reauth` runs on the real terminal and `secret API_TOKEN` reads a value without echo or log.
Never put a token on the command line.
- End your message with the `bash /tmp/<slug>/run.sh` line as the last code block, just above
  `Next:`, with every script still owed.
- Ask with `AskUserQuestion` (`Ran it` / `Skip`); the user can't paste output from a pane. On
  `Ran it`, run `companion-run --read <slug>` (exit 0 only for a finished run of the current
  script; it says if the file is stale or half-written).
- Orchestrated: put the run line in your report too.
`hooks/companion-press.py` sends a turn back once if it ends with `! cmd`, a bare command block
for the user, or a pointer to a command.

**Prefer `/handoffs create` + `/clear` over `/compact`** (state is durable: session file, PR
threads, ticket); `/compact` only mid-review⇄fix with one or two findings left. At the two
structural stops (5.6, Step 14's merge gate) skip the handoff: the PR is the state.

**`Next:` line form, everywhere a command prints one:** a plain line, never inside a code block,
each command in its own backticks (that gives each its own copy button in Walter).

## Setup (first run in a new project)

No config resolved → **stop before Step 1**, Read `claude-skills/docs/iterate-setup.md`, follow
it (discover by inspection, propose, get approval, write, then Step 1). Never infer config values
mid-loop. If a config exists, skip this and **never Read that file**.

### Step 1: Resolve the target and catch up to it

The argument may be PR numbers, a Jira key, or absent. On a multi-repo project resolve state
**per repo**.

**Check for the epic's plan.** If `~/.claude/plans/<KEY>-*.md` exists for this ticket's epic (the
`SessionStart` hook names it; `/plans` lists them), read the sections touching this ticket
(decisions of record, gotchas) before Step 5, plus its `Finish-line ledger` rows owned by this
ticket (part of what the story delivers even if the acceptance criteria don't name them).
**Read sections, not the file** — outline it and `sed` the two you need. Nothing in it is live
status.

1. **Identify the ticket**: a Jira key, else infer from PR branch names, else from the current
   branch. `getJiraIssue` with **only** `summary`, `status`, `assignee`, `issuelinks`,
   `components`, `labels`. **Never pull `description`/acceptance criteria here**: Step 6's
   subagent fetches it once in its own window.
2. **Look for existing PRs** on every repo in `repos` for branch `{PREFIX}-<n>-*`, and
   `git -C <path> ls-remote --heads origin '{PREFIX}-<n>-*'` for a pushed branch with no PR.
3. **Branch**:
   - PR(s) on every touched repo → Step 2, then Step 6.
   - No PRs, no branches → Steps 3–5, then Step 6.
   - **Partial** (branch with no PR, or a PR on one repo not the other) → report the split state
     and **ask** before continuing. Don't guess which half still needs work.

### Step 2: Attach to the workspace of an existing PR

For each repo with a PR, compare its head branch to `git -C <path> branch --show-current`:
- Already on it → nothing. A worktree exists (`git worktree list`) → work there via absolute
  paths and `git -C <path>`; share the path, don't block on the user `cd`-ing.
- Neither → offer `/worktree {PREFIX}-<n>-<slug>` with the PR's head branch; fall back to
  `git checkout` in the primary checkout if declined.

**Then decide whether anyone planned this PR.** Attaching skips Steps 3–5, so the acceptance-
criteria read and sibling-site enumeration never fire. Name which case this is:
- **Planned here** — session file `iterate-session-{ticket-key}.json` exists, or this run resumed
  a handoff for the ticket, or the commits are yours from a session whose plan is in context, or
  an orchestrator re-briefed you onto the PR you opened (the PR-open clear: Step 5.6 writes no
  session file, so the PR body and ticket are the plan's record). Say which signal matched;
  continue.
- **Unplanned attach** — none of those. **Do not re-run the Step 5 gate** (a retrospective plan is
  theatre). Carry an **unplanned attach** marker into Step 6, which adds two checks, and say
  plainly that this session did not plan the PR.

### Step 3: Claim the ticket

Skip if already In Progress and assigned to you. Otherwise apply the atomic-claim procedure from
**`/next` Step 3**: `listJiraIssueTransitions` (via `executeRead`) at runtime, apply the transition whose target
is in the **In Progress** category, then set assignee as the visible marker. That transition is
the lock. Fix claim bugs in `/next` only.

Transition fails → another agent won the race: **stop and report**; unlike `/next`, don't fall
through to another story. Already In Progress for someone else, **or with an active session**,
→ stop and say so rather than steal the claim (`/next` §"Reclaiming a dead claim"). The session
check matters independently of assignee: when every agent runs as one Jira user, "assigned to
someone else" is never true.

### Step 4: Set up the workspaces

1. Branch slug from the summary: lowercase, non-alphanumerics → `-`, collapse, trim, ~40 chars.
   Branch per `branch_pattern`.
2. **Decide the one repo** per `/next` Step 5.2, including its split on claim for a ticket that
   needs two. Never set up a worktree in a second repo.
3. `/worktree {PREFIX}-<n>-<slug>` in that repo (declined → `git checkout -b … <default_branch>`).
4. A worktree outside this session's cwd is fine: absolute paths and `git -C <worktree-path>`.

### Step 5: Implement

Step 5 ends at a median 129k across ~110 turns; the only lever is not accumulating
(`#iterate-step5-measurements`). Four rules:
- **Never Read unbounded**: grep to a line range, then `offset`/`limit`.
- **Never re-read a file you already read this run.**
- **Never Read an image.**
- **Pipe verify output** (`| tail -30` on success; full output only for a failure).

1. **Read the acceptance criteria** and the code it touches; read files before proposing changes.
   Then **enumerate the sibling sites**: for every pattern you add or change (an authorization
   check, a normalization, a null guard, a new field on a write), search for the *other* places
   it already applies and name each in the plan as in scope or out. **Dispatch that search to a
   subagent — not conditional** (`#iterate-sibling-sites`). When the ticket's Scope already lists
   the sites (a `/refine` pattern sweep), the subagent checks that list against the code and
   returns only what it is missing. What is missing is the real finding: the plan-time search
   was wrong.
   **Sites left out of scope have one route** (`#iterate-pattern-tickets`). Briefed by an
   orchestrator → send it `PATTERN <name>: <file:line, …>` and file nothing; the lead
   dedupes across the fleet. Solo, with the config's `pattern_tickets: file` → one `model:
   haiku` subagent searches the epic for an open ticket covering the pattern, then adds the
   sites to it or creates one ticket (parent: this ticket's epic, the sites as a checklist,
   `Size:` per the ready shape, and the `jira_components` entry the sites live under as
   `additional_fields.components`; the payload guard denies a create without one) and returns
   the key; name it in the plan and the PR body. That
   config line is the authorization, so don't ask. `ask` or unset → one `AskUserQuestion`
   option, `File one pattern ticket`.
2. **Present the plan, then gate on it.** One message, **≤40 lines, no `File | Change` table**:
   one path per line, what it does indented under it, ≤100 chars per line:

   ```
   PLAN — {PREFIX}-<n>  <summary>

   <repo>/<path>
     what this change does, and which acceptance criterion it satisfies
   ```

   **Size it; split before writing.** Close with one line estimating non-test lines changed. Over
   ~1000, find the seam that merges on its own (shared refactor, then shared components, then
   the screen) and plan each as its own PR on the same ticket. The repo's advisory size check
   uses the same count.

   Then ask the open questions with **`AskUserQuestion`**, not numbered prose: at most 3, each a
   genuine fork (a scope call, or two defensible implementations), recommended option first.
   Anything you'd build the same way regardless is not a question: decide it, state it in one
   line.

   **Grill instead of capping at 3** when any trigger holds: the ticket has no acceptance
   criteria; the plan changes a schema, migration, or API contract; it touches more than one
   repo; or a plan line can't name the criterion it satisfies. Open with one line,
   `GRILL — <PREFIX>-<n>: <triggers that held>`; the `#iterate-grill` audit greps for it, so
   keep the exact form. Walk the decision tree
   depth-first, one `AskUserQuestion` call per level (≤4 sibling forks, each with its
   recommended option first), settling a parent before its children, until no plan line rests on an
   unstated assumption. Answer from the code before asking: a question the repo settles is
   not a question. Fold each answer into the plan. If the epic has a `/plans` doc, `/plans note`
   each answer that outlives this ticket (`#iterate-grill`). Then wait for approval before writing code.
3. **Implement** the approved plan, following `conventions`.
4. **Review once, then verify.** In each touched repo that has `.github/review/*.md`, dispatch
   **one fresh-context reviewer** over the final diff (`git diff <default_branch>`, uncommitted
   work included), **pinned to `model: opus`** with description `"opus: pre-PR pass, parity with
   the Opus bot"`. The bot runs Opus, so a Sonnet pass isn't parity. Multi-repo → one dispatch per
   repo, sent together. The brief gets the repo's `stack`, the ticket's acceptance criteria, the
   path to its `.github/review/*.md` files as the checklist (it reads them; don't paste them),
   and the diff command. It does **not** get the plan, the `## Decisions` lines or this
   conversation, because a session rating its own work is biased. It returns only findings: severity
   (High / Medium / Low), `path:line`, the concrete failure scenario. Then:
   - **High and Medium**: fix each, or reject it with a one-line reason that goes under `##
     Decisions`. A fix that leaves the approved plan hits the 5.5 stop rule like any other.
   - **Low**: drop it. Don't fix it. List it, one line each under the `Local review:` line
     (`Low dropped: path:line <finding>`). The review half runs after a clear, and with only a
     count it can't tell a bot repeat from a new finding (2026-11-28).
   - **One run, no re-run** after the fixes. The bot still reviews the PR (Step 8).
   - **Leave the worktree alone while it reads**: no revert-checks that swap a fixed file out
     (one made a reviewer report the fix missing, 12-01; run them in a scratch worktree), and no
     second Gradle run from a test-writing subagent. Two in one worktree collide on `build/`,
     and `heavy` only queues across worktrees.

   Add one line to the PR body: `Local review: <n> fixed, <n> rejected, <n> Low dropped` (or
   `Local review: clean`). Measurement greps for it. No `.github/review/` in the repo → skip
   the pass. Step 8's `review_bot: none` reviewer covers those repos.

   Then **verify** before claiming done: run `~/.claude/bin/verify-run` in each touched repo, which
   runs its `verify` commands; report actual output (don't pipe it: `| tail` hides the exit
   code, and its last line is already the verdict), and if something fails say so rather than
   proceeding. `hooks/verify-gate.py` denies `gh pr create` unless it passed on exactly the code
   being committed, so re-run it if Step 5 changes anything.
5. **Check the diff's added comments, then commit without asking again.** The repo
   CLAUDE.md's comment section governs; otherwise each added comment must say what the name,
   type and signature don't (a rename that makes it unnecessary beats rewording); config and
   rollout state live in one place and other sites point to it; a ticket key appears once and
   only for why something exists; no changelog narrative, no plans.

   The plan approval covers this step. In the product repos over the 21 days to 2026-11-09, 334
   of 341 asks to commit, push or open a PR got their first option. The other 7 were fix-round
   picks, one error, and one refusal of a recommended `--no-verify` push. So **stop, show the
   diff and ask** only when:
   - a hook fails or `verify` isn't green on exactly this code. Never bypass a hook
     (`--no-verify`, skipping a check) without a typed go-ahead for that push. If a hook's test
     times out in a file the diff doesn't touch while the machine is loaded, re-run that file
     alone first and put the result in the ask: passing alone shows it's load, not the diff.
   - the diff leaves the approved plan: it changes a shared contract (API, schema, an event
     another repo reads), auth, tenancy, money or data handling, or another ticket's work, or
     it settles a question the plan left open in a way the user would want to see. A smaller
     call made inside the ticket goes in `## Decisions` instead. A call the user made goes
     there with their words quoted, so a reader outside this session can tell it from yours.

   Otherwise print `git diff --stat` and the `## Decisions` lines, write the commit message and
   the PR body to files, and run **`~/.claude/bin/iterate-tail ship --message-file <m> --title
   "<title>" --body-file <b>`** in each touched repo. It runs verify, commits, checks the stamp
   still matches HEAD, pushes, and opens the PR against `<default_branch>` (as a draft when the
   repo sets `draft_until_review: true`), then prints one line. Exit `0 SHIPPED` → go on;
   `10`/`11`/`12` (verify red, a hook refused, tree changed) → the stop-and-ask rule above;
   `13 REFUSED` → read the line. Don't hand-run the sequence it covers. The title references the
   ticket key; the body carries a short **`## Decisions`** section (one line per contested
   call: picked, rejected; omit when nothing was contested) and the `Local review:` line.
   Don't persist the plan itself.
6. **Checkpoint — unconditional stop.** PRs open and `verify` green; Step 6 re-derives everything
   from the PRs and ticket. **End the session here whatever `ctx` reads**; never trigger the
   first review and wait in the session that opened the PR. Print exactly this and stop, with no
   paragraph after it:

   ```markdown
   Next: `/clear` → `/iterate {PREFIX}-<n>` (PRs are open and green)
   ```

   On a `draft_until_review` repo, "green" means `verify` passed locally: the repo runs no CI on a
   draft, so its checks read skipped-as-passing until Step 14 marks it ready.

   **Orchestrated** (brief says "Orchestrated by <lead>"): send the lead your PR-open report
   first, then print `Next: <lead> clears this session and re-briefs it for review (PRs are open
   and green)` with no command in backticks.

   **No handoff here**: the PR, the `## Decisions` section and the ticket carry everything. The
   exception is partial state (a repo pushed with `verify` red, or a split whose consumer
   ticket couldn't be filed): name it in the stop message, and write a handoff only if what's unfinished is a decision
   rather than a mechanical step.

   **The other repo's half is never this session's.** Find mid-implementation that the other repo
   needs a change → don't edit it: file it per `/next` Step 5.2's split and finish this repo's
   half. Moving a criterion to its own ticket intact is not trimming scope; dropping it is.

   **Do not manufacture the seam.** Never trim scope, defer an acceptance criterion, or push a
   repo with `verify` red to reach it. Why unconditional, not a `ctx` threshold:
   `docs/context-cost-strategy.md` §2d.

### Step 6: Gather context

> **Dispatch this step's fetching to ONE subagent, never inline.** One `general-purpose` agent
> pinned to **`model: haiku`** (an unpinned agent inherits Opus) does 2–4, plus 6 and 8 when
> their gates are open, and returns a compact brief: PR titles + changed files grouped by domain,
> each finding as one line (`file:line — claim — severity`), the acceptance criteria as bullets,
> and the 6/8 lists. Raw diffs stay in the subagent; pull a hunk inline only for a file you're
> about to edit. **Decide 6 and 8 before dispatching**: they cost nothing extra on this dispatch
> and get silently skipped otherwise.

1. **Identify PRs**: carry Step 1's forward. Arrived without Step 1 → resolve from the branch or
   given PR numbers; don't proceed on an unresolved PR.
2. **Fetch PR details**: description, changed files, diffs.
3. **Fetch reviews** from `review_bot.login`, inline and top-level — every one since the head,
   not just the latest: one round can post several comments seconds apart (a main review and
   a "second review"), and `last` alone has missed a Medium.
4. **Fetch Jira** description and acceptance criteria.
5. **Iteration number**: (a) the session file `<memory-dir>/iterate-session-{ticket-key}.json`
   (findings, file lists, count); else (b) count trigger comments with bot responses (or, for
   `auto_on_push: true`, distinct bot review submissions); current is N+1. Treat "Issues Fixed
   Since Last Review" / "Fixed since Review N" as resolved; "Remaining" / "Still outstanding" →
   `[CARRIED]`. One cycle → iteration 1.
6. **Cross-repo contract surface** — *only* when one repo declares `contract.produces`, another
   `contract.consumes`, and the other side of this ticket's contract has a PR: on a consumer
   ticket, the producer PR of the ticket it is blocked by; on a producer ticket, the consumer PR
   of a ticket blocked by it. Fetch the other side with `gh pr diff <n> -R <slug>`, merged or
   not; neither has a PR yet → skip silently, the later of the two runs it. (A legacy run with a
   PR in both repos still qualifies.) Same subagent returns two flat lists:
   producer surface (`method path — shape`, from its diff by `contract.produces`) and consumer
   calls (`call site — shape referenced`, by `contract.consumes`). Neither side declares → skip
   silently. Exactly one side → say so once in the report: half-configured looks like clean.
7. **Categorize changed files** by `domains`; first matching prefix wins; unmatched → "Other"
   (a recurring "Other" means add a domain).
8. **Unplanned attach (Step 2): add two items to the same brief:**
   - **Acceptance-criteria coverage**: map each criterion to the changed files that satisfy it, or
     mark it `NOT ADDRESSED`.
   - **Sibling-site enumeration**: for each cross-cutting pattern the diff introduces or changes,
     list the other sites it applies to that the diff missed (Step 5.1 run against a diff).

   **Reported, never auto-fixed**; feed into Step 12 as findings for the user to decide.

### Step 7: Load review memory

**Load the projection, not the file** (`#iterate-review-memory`). Step 11 only downgrades patterns
with `acceptanceRate < 0.40`, so read only those, via `jq`, not Read:
```sh
jq -r '.patterns | to_entries[]
       | select(.value.acceptanceRate < 0.40)
       | "\(.key)\t\(.value.acceptanceRate)\t\(.value.description)"' \
  <memory-dir>/review-memory.json
```
Schema: `{"patterns": {"<key>": {"description", "category", "timesRaised", "timesAccepted",
"acceptanceRate", "lastSeen"}}, "version": 1}`. `acceptanceRate` is stored (maintained by Step
13); trust it. No file → empty map. Memory is **per project**. You hold a slice, not "the memory".

### Step 8: Trigger review

**Steps 8–9 are one command**: `~/.claude/bin/iterate-tail review <N>` from the repo checkout,
with `run_in_background: true`, then end the turn. It applies the rules below as code and wakes
you with one line: `0 REVIEW-CURRENT` / `0 REVIEW-LANDED` → Step 10 (say so when the line reads
`partial`); `20 REVIEW-LOCAL` or `21 REVIEW-TIMEOUT` → dispatch the local reviewer per 8.2; `2`
→ a config or `gh` error, read it. User says "skip" → stop the task and go on with what landed.
Multi-repo → one per PR, sent together. The rules stay here as its spec:

1. **Already current?** Latest review from `review_bot.login` newer than the last push covers
   current code → skip triggering. No commit timestamps → a trigger comment and response within
   15 minutes counts.
2. **Trigger**:
   - `auto_on_push: true` → nothing to post; go to Step 9.
   - `auto_on_open: true` **and the bot has never reviewed this PR** → nothing to post (the open
     event queued a review); go to Step 9. **This branch must come before `trigger`**, or you ask
     for a review of a PR already under review (`#iterate-review-pending`). First round only:
     with `auto_on_push: false`, every re-review after a push must be asked for.
   - `trigger` set → post that comment.
   - `review_bot: none` → skip Steps 8–9. Dispatch a **reviewer subagent** over the diff with
     `anti_patterns`, `conventions` and the Step 5.5 comment check as its checklist, **pinned to
     `model: sonnet`** (Opus only for authorization, money movement or legal exposure, with the
     reason in the dispatch description). Open the brief with the repo's `stack`; on multi-repo
     dispatch **one reviewer per repo**, each with its own stack; no `stack:` line → "stack not
     recorded". Say plainly in the report that this was a local review with no PR-comment audit
     trail.
3. Record the trigger time for Step 9.
4. **If step 1 found current reviews, skip Step 9** and go to Step 10: nothing was triggered, so
   polling would burn the full timeout and fire the Step 9.4 fallback against a review already there.

### Step 9: Poll for review completion

`iterate-tail review` does this; later steps need its result, so wait for the wake.
1. Every 30s, re-read the PR for reviews from `review_bot.login` (or a login containing it).
2. Complete when a bot comment or review *changed* after the Step 8 trigger and is not the
   tracking stub. claude-code-action posts its comment at once and edits it in place, so
   `created_at` is frozen at the stub: match `updated_at` and the body. A comment still saying
   "working", headed by the spinner, or linking an Actions run not yet completed is a review in
   progress. A re-review runs on `issue_comment` and never attaches to the head SHA, so neither
   `statusCheckRollup` nor `ci-wait --all` sees it.
3. **Timeout** `review_bot.poll_timeout_min` (default 10): if **any** bot review landed, proceed
   with it; if **none**, **fall back to the local reviewer subagent** from Step 8 rather than an
   empty finding set (a silent zero-findings report reads as a clean review). Note either outcome.
4. User says "skip" or "continue" → stop polling at once.
5. Every 60s: "Still waiting for review... ({elapsed}s elapsed). Say 'skip' to proceed with
   what's available."

### Step 10: Cross-reference against standards

Compare findings against `CLAUDE.md`; the config's `conventions` and `anti_patterns`; the
`stack` of the repo **owning the finding's file** (judging `src/pages/…` in the TypeScript repo by
the Kotlin repo's idioms dismisses correct findings and misses real ones); and the `verify`
commands (a finding one would have caught means the loop skipped a check: run it).

**Cross-repo contract check** — only if Step 6.6 ran. Raise a **Cross-Repo Mismatch** for each:
- **Missing fields**: producer adds or drops a field the consumer doesn't follow.
- **Renamed shapes**: producer renames a type the consumer still references by the old name.
- **Removed endpoints**: producer removes or moves a path the consumer still calls.
- **Type mismatches**: a producer field changes type and the consumer's doesn't follow.

Also note it if the ticket isn't linked to every PR in the run. Neither repo's own reviewer can
see this class, hence High by default even when each side looks clean.

**Diff-aware filtering (iteration 2+):** session file → analyze only files new or modified since
the previous iteration; else bot "Fixed Since Last Review" → resolved, "Remaining" → `[CARRIED]`,
the rest `[NEW]`. **Always lead the report with "Resolved This Iteration".**

### Step 11: Classify findings

Extend, don't replace, with `severity_overrides`:

| Category | Severity | Action |
|----------|----------|--------|
| **Bugs** | Critical | Must fix before merge |
| **Security** | Critical | Must fix before merge |
| **Data Safety** | High | Must fix — bad reads/writes corrupt data |
| **Cross-Repo Mismatch** | High | Must fix — only fires when Step 6.6 ran |
| **Regressions** | High | Must fix before merge |
| **Performance** | Medium | Should fix |
| **Architecture/Pattern** | Medium | Should fix |
| **Style/Convention** | Low | Nice to have |
| **Minor** | Info | Optional |

**Memory-adjusted severity** (Step 7): a finding matching a pattern with `acceptanceRate < 0.40`
that is **not** Critical or High → downgrade one level, noting `[historically dismissed {n}% of
the time]`. Never downgrade Critical or High.

### Step 12: Report

```
## Review Summary — {project_name} {ticket-key}

| Metric | Value |
|--------|-------|
| PR(s) analyzed | #{number} |
| Review source | {bot login | local subagent (fallback)} |
| Reviews collected | {count} |
| Resolved this iteration | {count} |
| Remaining findings | {count} |
| Iteration | {n} (first / re-iteration) |
| Planned in-session | {yes, via <signal> | no — unplanned attach} |

### Changes by Domain
- {domain label}: {count} files

### Acceptance Criteria (unplanned attach only)
- ✓ {criterion} — {file(s)}
- ⚠ NOT ADDRESSED: {criterion} — no changed file appears to satisfy it

### Sibling Sites Missed (unplanned attach only)
- {pattern} applied at {file:line} but not at {file:line}

### Resolved This Iteration (on re-iterations)
- ~~{finding}~~ → Fixed: {how}

### Critical (must fix)
1. [CARRIED] [File:line] Description — proposed fix

### High (should fix)
2. [NEW] [File:line] Description — proposed fix

### Low (nice to have)
3. [CARRIED] [File:line] Description [historically dismissed 75% of the time]
```

Each finding: file:line, `[NEW]`/`[CARRIED]`, the issue, a fix snippet, the severity note.

### Step 13: Apply fixes & update memory

**Checkpoint — read `ctx` before applying** (fixes are writes):
- **≥ 130k and more than ~2 findings** → save session state and memory first, then
  `/handoffs create` and stop; a fresh session re-enters at Step 6.
- **≥ 130k with 1–2 left** → `/compact` and finish (the one place compact beats a handoff).
- **< 130k** → proceed.

Present the report, ask which fixes to apply. Then:
1. **Apply approved fixes** with Edit.
2. **Run `post_fix_hooks`** if declared: each `{repo, when, run}` runs `run` in that repo's
   checkout when a file touched this round matches `when`, *before* verifying (skip it and
   `verify` passes against a stale artifact). A failing hook stops the round like a failing
   `verify`; report its output.
3. **Run the Step 5.5 comment check** on this round's added comments.
4. **Ship the round**: `~/.claude/bin/iterate-tail ship --message-file <m>` in each touched
   repo. It runs `verify`, commits and pushes to the open PR; report its lines, and handle a
   non-zero exit as in Step 5.5.
5. **Re-trigger the build label** if `label_retrigger` is declared and this round touched one of
   its `when` paths. The label is a *trigger*, not a flag: **absent → add it; already present →
   remove, then re-add** (the old build predates your push). Say which you did.
6. **Re-trigger review**: repeat Steps 8–9; if clean, confirm ready to merge; if new findings,
   report and ask.

   **Stop re-triggering after `review_bot.max_rounds` fix rounds (default 3)**, counted from the
   session file's `iteration` (`#iterate-max-rounds`): `~/.claude/bin/iterate-tail round
   <memory-dir>/iterate-session-{ticket-key}.json` before re-triggering; exit `30 ROUND-CAP`
   means the cap is reached. At the cap list what's open and get a call
   on each: **Critical/High → fix** (one more round, only those); **anything else → accept with a
   named owner** (a follow-up ticket, or a finish-line ledger row via `/plans owe`). Then Step 14.
   "Converged" means nothing open is unowned.

**Update review memory** per finding. Step 7 loaded a slice, so **never serialize "the memory"
back out from context** (it drops every unloaded pattern, which re-enter at rate 0). Read-modify-
write each touched key against the file on disk:

```sh
jq --arg k "<pattern-key>" --arg d "<description>" --arg c "<category>" \
   --arg now "$(date -u +%Y-%m-%d)" --argjson acc 0 \
   '.patterns[$k] //= {description:$d, category:$c, timesRaised:0, timesAccepted:0}
    | .patterns[$k].timesRaised += 1
    | .patterns[$k].timesAccepted += $acc
    | .patterns[$k].acceptanceRate =
        (.patterns[$k].timesAccepted / .patterns[$k].timesRaised)
    | .patterns[$k].lastSeen = $now' \
   <memory-dir>/review-memory.json > <tmp> && mv <tmp> <memory-dir>/review-memory.json
```
Fix approved → `--argjson acc 1`; dismissed/skipped → `0`. `timesRaised` increments either way;
`acceptanceRate` and `lastSeen` are recomputed by the filter.

**Save session state** to `<memory-dir>/iterate-session-{ticket-key}.json`:
```json
{"ticketKey": "ACME-23", "iteration": 2, "lastRunAt": "2026-04-05T14:30:00Z",
 "prs": [{"repo": "acme/web", "number": 456}], "changedFiles": ["src/pages/Foo.tsx"],
 "findings": [{"id": "f1", "file": "src/api/billing/collect.ts", "line": 42,
   "description": "Missing null check", "category": "Data Safety", "severity": "High",
   "status": "fixed", "patternKey": "missing-existence-check"}]}
```
- A `deferred` or `dismissed` finding records why in a `reason` field; it exists nowhere else.
- If the *reviewer* needs that reason, reply on the review comment itself in the PR thread (this
  file is local and deleted at Step 14).

### Step 14: Merge & close

**Draft-first repos (`draft_until_review: true`) go ready here, once** (`#iterate-draft-gate`).
The review has converged on a draft that CI never ran on. `gh pr ready <N>` starts the PR's one
full CI run (the repo's review workflow skips re-reviewing a head it already covered); wait for it
per the global CI rules. Red → a fix round (Step 13, pushes now run CI); green → continue below.
Never report MERGE-READY or QUEUE a draft: it cannot merge, and its skipped checks read as passing.
Mark ready earlier only when the user asks, or when a fix round needs CI's evidence, not the
reviewer's.

**`BEHIND` is not a reason to update from main; `CONFLICTING` is** (`#iterate-behind-not-reason`).
Update from main only when: the PR is `CONFLICTING`/`DIRTY`; main changed files your PR also
touches since the merge base (`git diff --name-only $(git merge-base HEAD origin/<default_branch>) origin/<default_branch>`
vs `gh pr diff <N> --name-only`; a non-empty overlap means your green run tested a stale base);
or it is the next PR to merge and the merge is refused for being behind (catch up once, at the
gate; with `merge_admin: true` this doesn't come up); or the PR adds or tightens a tree-wide
guard (a source scan, a declaration registry) and main moved since its last green run: a sibling
that landed a site the guard flags turns main red with both PRs green (two PRs did,
merged 26s apart, 11-28). Waiting for CI or review is never a reason. A PR opened `CONFLICTING`
never gets the bot's review. After the merge push, post `@claude review` and wait for it with
`iterate-tail`. Don't use `ci-wait --all` for this: it can read GREEN before `claude.yml` has
registered.

**In a lander repo, the merge goes through the lander.** A repo has one when
`~/.local/state/walter/landers/<repo last segment>.json` exists and `ListAgents` shows the
session in its `name` field; read the name from the file each time you send. When the review is
clean:
- **Orchestrated**: report MERGE-READY to your orchestrator, which queues the PR.
- **Solo**: send the lander `QUEUE #<N> <KEY> peer=<your name> orch=none after=none
  sweep=<y|n> flags=<what Step 0 below would raise, or none>`.

Then stop, idle, without catching up. `merged #N` → run steps 2 onward; `#N conflicts with main …`
→ update, resolve, re-verify, report MERGE-READY again (or re-send `QUEUE`); "I merged main into
your branch" → `git pull` before your next edit or push. A `merge #N` typed into *your* prompt is
a real go-ahead: merge per step 1, then send the lander `merged #N`.

**The merge gate strands work by design.** Merge always waits for an explicit human instruction;
"review clean, not merged" is routine. When merge is **not** authorized in this session: **no
full handoff**. Report the PR number, mergeable status and what remains (approval, promotion,
Jira transition) in 2–3 lines and stop. A handoff only if something *besides* the merge is
unfinished (an open decision, a half-applied fix, ordered promotion); if the user asks anyway,
keep it to Goal + the blocked step.

When the review is clean and the user confirms ready to merge:

0. **If Step 6.8 reported an uncovered criterion, say so before merging** and get an explicit
   call on each: fix it, or waive it with a reason. Never merge past a `NOT ADDRESSED` criterion
   silently.
0a. **Check for a teammate's open PR**: run `~/.claude/bin/land-yield {number}` in the repo, in its own
   call. `CLEAR` → merge. `NOT-YOURS` → never merge it; its author does. `CONFLICT` → update from
   main first, keeping a teammate's behaviour in any file marked `THEIRS`. `YIELD`, `OVERLAP` or
   `ERROR` → show its lines and ask once more, unless the user has already seen them for this head.
   If the lander's state file has `ice` set, say so and don't merge until the user thaws it there.
1. **Merge** each PR per `merge_strategy` (e.g. `gh pr merge {number} --squash`). With
   `merge_admin: true`, add `--admin --match-head-commit <sha>` on the **first** attempt, `<sha>`
   being the head whose required checks you saw pass, and chain the gate so the auto-mode
   classifier can see the checks (`#iterate-chained-admin-merge`):
   `gh pr checks {number} --required && gh pr merge {number} --squash --admin --match-head-commit <sha>`
   "Base branch was modified" right after a sibling lands: retry the identical command once; no
   update is needed.
   `--admin` skips required checks as well as the review rule, so it is only for a head with every
   required check green; the explicit merge instruction is still the gate. Without `merge_admin`,
   a policy refusal is reported to the user, **never retried with `--admin`**.
2. **Transition Jira** toward `merge_terminal_status` (default Done/Complete when absent):
   `listJiraIssueTransitions` (via `executeRead`) at each step, progress until the ticket *reaches* that status,
   then stop. **Match on the target status, not the transition name.** **When
   `merge_terminal_status` is set, do not walk past it**: it is set precisely because merging
   doesn't ship, and moving to Done claims a release that hasn't happened.
2a. **Record what promotion still owes.** Does promotion need a script run, a flag or env var, a
   migration ordered, an approval, a message sent, or a manual check (`#iterate-promotion-owes`)?
   If the config's `smoke` has an entry whose `when` matches a merged file, print its `how`,
   owned by its `who`. One finish-line ledger row per item with one owner (`/plans owe <item>
   <owner>`) when the epic has a plan, otherwise a `Before release:` list in the PR body. Say
   "nothing owed beyond the release cut" when true; an unasked question is the failure.
2b. **A check only the user can run goes last, as a companion-run script** (§Working agreement).
3. **Clean up**: delete `iterate-session-{ticket-key}.json`.
4. **Return to trunk.** `git rev-parse --git-dir` vs `--git-common-dir` differ → worktree.
   - **Not in a worktree**:
     `git checkout <default_branch> && git fetch origin <default_branch> && git merge --ff-only origin/<default_branch>`.
     **Not `git pull`**: with `pull.rebase=true` it aborts on any unstaged tracked change.
     **If the fast-forward fails, report and stop — do not "fix" it.** Never `stash`, `reset
     --hard`, `checkout -f`, or delete an untracked file to force it. Name the files (a locally
     modified tracked file the incoming commits touch, or an untracked file at a path they add)
     and leave them for the user. The merge already landed.
   - **In a worktree**: do nothing, say nothing. **Never run `git worktree remove`** and don't
     offer to; teardown is the user's `/worktree sweep`.
5. **Deploy reminder**: print the config's `deploy` text verbatim. Merging is not shipping.
6. **Carry-over check** — *only if a trigger fired*; silence is the default, never ask routinely.
   Triggers: a finding deferred **twice**; work named out of scope mid-story; a test left failing
   or skipped; a fix applied without addressing its pattern. Name the specific thing, then the
   cheapest record: **fix now** if small and in code you touched; a **code comment** if the next
   reader of that file is the audience; a **ticket** only if someone outside this PR must act
   (search first; a duplicate is worse than none). **A memory is not the cheap option**: a
   `MEMORY.md` line is permanent rent (`docs/session-floor-history.md`); memory only if a future
   session here needs it to work. **Roadmap and planning items are not carry-over**; they belong
   to `/plan`.
7. **Resolve the handoff, if any**: this run resumed one and its loops are closed → `/handoffs
   resolve`; a carry-over left something open → leave it `consumed` and say what. Never on a
   bare `/clear`.
8. **Next command**: end with a bare command line and nothing after it:

   ```markdown
   Next: `/clear` → `/next <epic>` (or `/iterate {PREFIX}-<n>` if the next key is in hand)
   ```

   No sentence explaining `/clear` or the next command.

## Notes

- Always read files before proposing changes; don't guess line numbers from diffs.
- **Step 5's gate is not the harness's plan mode.** Plan mode is a session-wide read-only lock;
  this loop must claim the ticket and build a worktree first. "No plan was requested" is not a
  way to skip the gate (`docs/plan-gate-rationale.md`).
- **A worktree is a fully workable checkout — never say, or let a dispatched agent claim, that
  you "can't work in a worktree."** Use absolute paths and `git -C <worktree-path>`; confirm the
  path first (`git worktree list`). Husky hooks can misfire in isolated worktrees; commit/push
  with `--no-verify` if they do.
- Prioritize bugs, security and data/money safety over style nits.
- `<memory-dir>` is the current Claude Code project's memory directory; use the runtime path,
  don't hardcode a hash.
