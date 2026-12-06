# Claim Next Story

Claim the next unstarted, unblocked story from an epic so multiple agents can work the same
epic in parallel without colliding. Selects a candidate, claims it atomically via a Jira status
transition (the lock), verifies the claim, sets up an isolated workspace, and hands off to
implementation → PR → `/iterate`.

**Project-agnostic.** All project specifics come from `.claude/iterate.config.md` in the current
project — see `/iterate` §Setup for the config contract and how to bootstrap one. Fields used
here: `ticket_prefix`, `repos`, `default_branch`, `branch_pattern`, `size_field` (optional).

Config resolves as in `/iterate` §"Where the config comes from" (`--project <ns>`, cwd, repo slug,
or a `/gear` wrapper's absolute path).

**Assumes Jira + GitHub.** Stated up front and on purpose: the race-safety guarantee below *is*
a property of Jira transitions. A different tracker needs a different lock, not a renamed one.

## Usage

```
/next [epic-key-or-story-key]
```

- **Epic key** (e.g. `{PREFIX}-100`, an Epic issue type) → auto-pick the next unblocked, unclaimed story in that epic.
- **Story key** (e.g. `{PREFIX}-123`, a Story/Task/Bug) → claim that specific story directly (skip selection).
- **Omitted** → ask the user how to pull: from a specific epic, or board-wide (see Step 1.2).

`/queue` renders the whole dispatchable pool without claiming anything — run it first when the
question is how many agents to start, not which ticket to take.

## Why this is race-safe

Two agents never work the same story because **the claim is a Jira status transition, and Jira
transitions are atomic compare-and-swap on the server**. When agent A moves a ticket
`To Do → In Progress`, that "Start Progress" transition is no longer valid *from* In Progress —
so agent B's attempt to apply it **fails**, and B knows it lost the race and moves to the next
candidate. The selection query only ever returns tickets in the **To Do** status category, so a
claimed ticket is invisible to the next agent. The branch is the *workspace*, not the lock.

## Instructions

### Step 0: Load config

Resolve the config per `/iterate` (`--project <ns>` first, then the project root's `.claude/iterate.config.md`, then repo slug). If it's missing, stop and run the setup
interview in `/iterate` §Setup — do not guess the project key, repos, or branch convention.

### Step 1: Resolve the target

1. If an argument was given, fetch it with `getJiraIssue` — requesting **only** the same light
   field list Step 2 uses (`summary`, `status`, `issuetype`, `issuelinks`, `assignee`,
   `components`, `labels`), never `description` — and read its issue type:
   - **Epic** → go to Step 2 with the epic-scoped pool.
   - **Story / Task / Bug** → this is a direct claim; skip to Step 3 with this issue as the sole candidate.
2. If no argument, **ask the user which pool to pull from** — never pick one silently, since
   working an epic down and grazing the board are different intents:
   - **From an epic** (default) — list candidate epics and let them choose:
     ```
     project = {ticket_prefix} AND issuetype = Epic AND statusCategory != Done ORDER BY Rank ASC
     ```
     Filter the shortlist to epics that actually have ready work — for each, check the Step 2
     pool is non-empty — so the user can't pick an epic that dead-ends immediately. Show the
     unclaimed count next to each epic.
   - **Board-wide** — the next ready story anywhere in the project, epic or no epic:
     ```
     project = {ticket_prefix} AND statusCategory = "To Do" AND (assignee IS EMPTY OR assignee = currentUser()) AND issuetype != Epic ORDER BY Rank ASC
     ```
     This is the only path that can reach **epic-less** tickets — one-off bugs and chores filed
     straight to the backlog are invisible to the epic-scoped query. Say so when offering it.
   - If the user picks board-wide, **show the top candidate and confirm before claiming**. The
     epic path has an implicit scope check (they chose the epic); board-wide has none, so the
     confirmation is what stops an agent wandering into unrelated work.

### Step 2: Select a candidate

> **Run this step's search in ONE subagent — do not run the JQL inline.** The
> `searchJiraIssuesUsingJql` result, plus the issue-links walked for the blocker check below, is the
> bulkiest payload this command touches, and an inline tool_result is re-read on *every* subsequent
> turn of the claim loop. Dispatch one `general-purpose` agent pinned to **`model: haiku`** to run
> the query and the readiness walk (items 1–3 below) and return a compact brief: the ready
> candidates as a ranked list (`key — summary — statusCategory`), each skipped candidate as one line
> with its blocker, the single top pick, and the two forward-context lines Step 6 prints (what the
> pick unlocks, and the next ready candidate after it). Raw JQL/ADF payloads stay in the subagent.
> Step 3's claim runs inline on the main thread — it is race-sensitive and touches only the one
> chosen issue.
>
> **The one query already contains the whole graph.** Requesting `issuelinks` for every child means
> the subagent holds every edge in the epic, not just the candidate's. Deriving what a ticket
> unlocks, and what is ready after it, is free compute on a payload already fetched — never issue a
> second round of per-ticket queries for it. For the full tier map rather than the next claim, use
> `/plan <epic>`, which runs this same query read-only.

1. **Query the unclaimed pool** with `searchJiraIssuesUsingJql` — the epic-scoped or board-wide
   JQL from Step 1, depending on what was chosen:
   ```
   project = {ticket_prefix} AND parent = <EPIC> AND statusCategory = "To Do" AND (assignee IS EMPTY OR assignee = currentUser()) ORDER BY Rank ASC
   ```
   - `statusCategory = "To Do"` is portable across workflows (it's the standard To Do / In Progress / Done bucket) — do **not** hardcode named statuses.
   - **Do not filter on `assignee IS EMPTY` alone.** On a solo or small-team board every ticket is
     typically self-assigned at filing time, and that clause silently returns an empty pool for a
     fully-ready epic — indistinguishable, in the output, from "everything is blocked". Assignee is
     not the lock (Step 3.2 is), so it must never be able to zero the pool.
   - If `parent = <EPIC>` returns nothing (older company-managed projects use the legacy field), retry with `"Epic Link" = <EPIC>`.
   - Request only the fields you need (`summary`, `status`, `issuetype`, `issuelinks`, `assignee`, `components`, `labels`, plus `parent`, `description` and the configured `size_field` for the readiness check, which the subagent reduces to a verdict) to keep the payload small. `components`/`labels` are on that list because Step 5.2 decides which repos the story touches from them — leave them out and that step falls back to guessing from the description, or to setting up every repo.
2. **Order comes from the tickets, not a rank field.** `ORDER BY Rank ASC` is only a stable default. Before committing to a candidate, walk the pool top-to-bottom and pick the first one that is genuinely ready:
   - **Blocker check**: read the candidate's `issuelinks` using the direction rules below. If it is
     blocked by an issue **not** in the Done status category, skip it and try the next candidate.
   - **Definition of ready** (below): skip a ticket that fails it, and list it in the brief as
     `not ready: <reason>`. If the whole pool fails, say so rather than reporting an empty pool.
   - If the ticket description prose names an explicit prerequisite ("do {PREFIX}-X first") that isn't Done, skip it too.
   - **Phase-prefix cross-check**: if the epic's summaries carry an ordering convention
     (`F1`/`F2`/`D3`, `Phase 1`, `Step 2`), compare it against the link graph. They should agree.
     Where they *disagree*, trust the links, claim nothing, and report the disagreement — it means
     a link was filed backwards or is missing, and that is worth a human's attention before an
     agent starts work in the wrong order.

#### Reading blocker links (get the direction right)

This is the single most error-prone read in this command, and getting it backwards inverts the
entire build order — it will hand out the story that *consumes* a foundation before the one that
*builds* it. Be literal about it:

Each entry in `fields.issuelinks` has a `type` (e.g. `{name: "Blocks", inward: "is blocked by",
outward: "blocks"}`) and **exactly one** of `inwardIssue` / `outwardIssue`, holding the *other*
issue. The issue you fetched always takes the phrase matching the key that is present:

| On issue `X`, the link holds | Read it as | Is `Y` a blocker of `X`? |
|---|---|---|
| `inwardIssue: Y` | X **is blocked by** Y | **Yes** — gate on `Y`'s status |
| `outwardIssue: Y` | X **blocks** Y | **No** — `Y` is a *dependent*, ignore it here |

So **only `inwardIssue` entries on a Blocks-type link can block `X`.** Treating `outwardIssue`
entries as blockers reverses every edge, which typically shows up as a foundation ticket appearing
"blocked by" the tickets built on top of it, or an already-Done ticket appearing blocked.

**If you compute a blocker for a ticket that is already Done, recheck your direction first** — that
is the cheapest tell that you read the links backwards. If the direction is confirmed correct, the
*edge* is mis-filed (someone picked "blocks" when they meant "is blocked by"). A Done ticket never
gates anything: skip that edge for readiness, note it, and carry on selecting. An epic is commonly
a **mix** of correctly- and backwards-filed links, so one bad edge is not proof the whole graph is
inverted — and never a reason to abandon the claim.

Ignore link types other than Blocks (`relates to`, `duplicates`) for readiness.

#### Definition of ready (canonical; `/plan`, `/queue` and `/orchestrate` cite this)

Unblocked is not the same as dispatchable. A ticket handed to an agent without requirements gets
them invented at the plan gate, and corrected there by hand, ticket by ticket (about 42% of recent
tickets had no acceptance section). A ticket is **ready-to-dispatch** only if all of these hold:

1. **Epic parent.** `fields.parent` is an Epic. An orphan fails.
2. **Acceptance.** The description has a heading named `Acceptance`, `Acceptance criteria` or
   `Definition of done` (any heading level, case-insensitive, a trailing colon is fine) followed
   by at least one bullet or numbered item before the next heading.
3. **Size.** Set. When the config sets `size_field`, read that field first (a select: take its
   `value`, `S`, `M` or `L`). Fall back to the description's first non-blank line,
   `Size: S`, `Size: M` or `Size: L`, only when the field is empty or no `size_field` is
   configured. A set field wins over a disagreeing first line.
4. **Not an `L`.** Judged on the size that won in rule 3. An `L` fails with the reason
   `split before dispatch`.

A failing ticket is reported as `not ready: <reason>` with every reason that applies, from
`no epic parent`, `no Acceptance section`, `Acceptance has no bullets`, `no Size`,
`Size L: split before dispatch`. It is never claimed, dispatched or dropped silently: the command
that skipped it names it, one line each, and `/refine <KEY>` is how to make it ready. Fetch `description`, `parent` and the `size_field` (when
configured) for the check inside the
subagent and return only the verdict; the description text stays out of this thread.

Example of a ticket that passes (the shape of a well-formed child ticket):

```
Size: S. Repo: <repo>, committed direct to main.

## Why
<the measured problem, one short paragraph>

## Scope
* <what changes, one bullet per deliverable>

## Acceptance
* <a check someone can run, and what it must show>
```

3. If no candidate is ready, **say which of the two failures it was** — they have opposite fixes,
   so "no ready work" alone is not a usable answer. Report:
   - **Empty pool** (the query matched nothing): the child count, and how many were excluded by
     status vs by assignee. This usually means the epic is done, or a filter is wrong.
   - **All blocked** (candidates exist, none ready): one line per candidate — `key — blocker key —
     blocker status`. Name the single ticket that would unlock the most others if finished.

   Then stop. Do not claim a blocked story. On the epic path, offer board-wide as the next thing to try.

### Step 3: Claim atomically (the lock)

1. **Pre-check** (cheap, avoids obvious collisions): confirm the candidate is still
   `statusCategory = "To Do"` via a fresh `getJiraIssue` requesting **only `status` and
   `assignee`** — this is a two-field question and a full issue re-fetch here is pure waste,
   since Step 1 or Step 2 already read everything else — and that its assignee is empty or
   yourself — an assignee who is *someone else* means a human took it, so skip that candidate.
   Status is the signal that matters; assignee alone never disqualifies. Also check for
   an existing branch/PR — for **each** repo in `repos`: `git -C <path> ls-remote --heads origin
   '{PREFIX}-<n>-*'` and search open PRs on that repo's `slug`. If a branch or open PR already
   exists anywhere, another agent is on it — go back to Step 2 for the next candidate (or stop,
   if this was a direct story claim).
2. **Transition To Do → In Progress** (this is the atomic claim):
   - `listJiraIssueTransitions` (via `executeRead`) for the candidate.
   - Pick the transition whose **target status is in the "In Progress" status category** (commonly named "In Progress" / "Start Progress" / "In Development"). Don't hardcode a transition ID — resolve it each run.
   - Apply it with `transitionJiraIssue`.
   - **If the transition call fails or the transition is no longer available**, another agent claimed it in the race window. Back off and return to Step 2 with the next candidate (for a direct story claim, report that it's already taken and stop).
3. **Set the visible claim marker**: set the assignee to the current user via `editJiraIssue` (get your account id from `atlassianUserInfo`). Note: when all agents run as the same Jira user, assignee is a *human-visible* marker, not the mutex — the transition in 3.2 is the real lock.

### Step 4: Verify (read-after-write)

1. Re-fetch the ticket with `getJiraIssue`, requesting **only `status`** — this is a
   read-after-write on one field, and you already hold the summary from Step 1/2. Confirm
   `statusCategory` is now **In Progress**. If it isn't (eventual-consistency or a lost race),
   back off and return to Step 2.
2. Announce the win: `Claimed {PREFIX}-<n>: <summary>`.

### Step 5: Set up the workspace

1. Derive a deterministic branch slug from the ticket summary: lowercase, non-alphanumerics → `-`,
   collapse repeats, trim, truncate ~40 chars. Branch name from `branch_pattern` (default
   `{PREFIX}-<n>-<slug>`), **the same name in any repo it is reused in**.
   **Separate the key from the slug with `-`, never `/`.** A slash makes git store the branch as
   a *directory* (`.git/refs/heads/{PREFIX}-<n>/`), which then blocks a plain `{PREFIX}-<n>`
   branch on the same key, and makes `hooks/worktree-setup.sh` nest the tree one level deeper
   than `<repo>-worktrees/<branch>`. Both have bitten before.
2. **Decide the one repo this ticket lands in. One ticket, one repo, one session** — a session
   never edits, commits or opens a PR in a second repo. (2026-11-19: 173 sessions in a month did,
   because this step used to set up every repo a ticket matched.) If `repos` has one entry, that's
   the answer. If any repo declares `jira_components`, match the ticket's components against those
   literal strings (case-insensitive, whole-string) — one match is the answer, and no inference
   runs for that ticket. A ticket that matches **nothing** — including one carrying no components
   at all — falls through to inference exactly as if the field were absent: an area tag in the
   summary (`[backend]`, `[web]`, …), then what the Scope obviously touches. Declaring the map
   must never route worse than omitting it. Say in the handoff when the repo was inferred.

   **A ticket that needs two repos is split on claim, not worked as one.** Keep the producer half
   on this ticket — the repo declaring `contract.produces`, else the `backend` role — and file the
   consumer half as a new ticket: same epic, the consumer repo's component (set as
   `additional_fields: {"components": [{"name": "<C>"}]}`), its own `Size`, the
   consumer-side Scope and Acceptance bullets moved over **verbatim**, and an `is blocked by` link
   to this one. Then trim this ticket's Scope and Acceptance to the producer half. Producer first
   because the consumer has nothing to call until the contract exists, and on a project whose
   backend deploys on merge while the frontend ships on its own release step, the wait is only
   the backend PR's review. This is the one ticket `/next` files without asking (set 2026-11-19);
   it goes in the handoff as one `Split:` line, never as a question or a warning.
   **The producer half is additive**: new endpoints, new optional fields, nothing the consumer's
   main already calls renamed or removed. It deploys before the consumer exists, and 797 and 949
   (2026-11) each found a contract mistake during frontend work; additive means fixing that is
   one more additive backend ticket, never a break in production.
   - *Contingent* other half ("backend change only if `/x` can't carry it"): claim it in the repo
     that does the definite work and don't split up front. If the condition turns out true
     mid-implementation, file the other half the same way, with this ticket blocked by the new
     one when the new one is the producer.
   - A ticket that matched two components but whose Scope only touches one repo is a mislabel,
     not a split: work it in that repo and fix the component.
3. Create an isolated worktree in that repo so this agent's filesystem is isolated from any
   sibling agent working another story. Prefer the existing flow — run `/worktree {PREFIX}-<n>-<slug>`
   (which uses `hooks/worktree-setup.sh` to symlink `node_modules` and copy decrypted secrets).
   If not using worktrees, `git checkout -b {PREFIX}-<n>-<slug> <default_branch>`.

### Step 6: Hand off

Print a short handoff so the user (or this agent) can start implementing:

```
✅ Claimed {PREFIX}-<n> — <summary>
   Status:   In Progress (assignee: you)
   Branch:   {PREFIX}-<n>-<slug>
   Repo:     <the repo Step 5.2 chose; `(inferred)` if no component decided it>   (omit on a single-repo project)
   Split:    <consumer half → {PREFIX}-<m>, blocked by this one>   (omit unless Step 5.2 split it)
   Plan:     ~/.claude/plans/<KEY>-<slug>.md                   (omit when the epic has no plan)
   Worktree: <path>   (or: on branch in primary checkout)

   Unlocks:  <count> ticket(s) — <keys>        (or: nothing downstream)
   Then:     <next ready key — summary>        (or: nothing else ready until this lands)
```

Then, outside that block, in `/iterate` Step 5.6's `Next:` form (plain line, each command in
backticks):

```markdown
Next: `/clear` → `/iterate {PREFIX}-<n>`
```

**Print the `Next:` line exactly as written — a bare command line and nothing else.** No clause
explaining what `/iterate` does, what it will detect, why `/clear` comes first, or what the loop's
steps are. The user has run this hundreds of times; every word after the key is re-explaining a
command they chose. The line above used to carry three lines of that explanation on every single
claim. This rule is about the *explanation*, not the facts: the block above it stays, because
branch, worktree path, and unlocks are things the user would otherwise have to go look up.

The `Plan:` line is a path, never a summary — print it when `~/.claude/plans/<KEY>-*.md`
matches this ticket's epic and omit the line entirely otherwise. Do not read the plan here: this
command claims and hands off, and `/iterate` Step 1 reads the sections that matter once the work
actually starts.

The two forward-context lines come free from the Step 2 graph — they exist so working an epic
doesn't require re-deriving the ordering by hand on every claim. Keep them to one line each; the
full tier map belongs in `/plan`, not in a claim handoff.

Do **not** auto-start implementation unless the user asks — this command's job is the claim +
setup handoff.

## Reclaiming a dead claim

Using Jira status as the lock has one failure mode: if a session dies mid-work, its story is
stranded in **In Progress** and the next agent skips it. Recovery:

- **Manual (default)**: transition the stranded ticket back to To Do in Jira (or clear its
  assignee). The next `/next` will pick it up normally.
- **Assisted**: `/next {PREFIX}-<n>` on an In-Progress ticket you know is dead — confirm with the
  user that no live session and no open PR/active branch exists for it, then transition it back
  to To Do and re-run the claim. A story that is In Progress **with no open PR and no commits
  beyond `<default_branch>` on its branch** is a strong dead-claim signal, but always confirm
  before reclaiming — never silently steal an active claim.

## Notes

- The atomic lock is the **Jira To Do → In Progress transition**, not the branch or assignee. Because assignee is not the lock, it must never *filter* the pool — see Step 2.1.
- `statusCategory` keeps the JQL portable — never hardcode a project's named statuses or transition IDs; resolve transitions at runtime with `listJiraIssueTransitions` (via `executeRead`).
- Selection order is driven by ticket **blocker links** and prose, not a rank field; `ORDER BY Rank` is only a stable tiebreaker. Link *direction* is read-error-prone — Step 2 has the table; only `inwardIssue` blocks.
- **Nothing about the dependency graph is cached.** Jira is the source of truth and every agent mutates it, so the graph is recomputed from one query per invocation. A persisted plan file would go stale against the statuses it exists to report, and validating it costs the same query it was meant to save. `/plan` recomputes too.
- This command exists for one job: **pulling an unassigned story off an epic or the board** when you don't have a ticket in hand. If you already know the key, `/iterate {PREFIX}-<n>` does the whole loop including this claim.
- Step 3 is the **canonical claim procedure** — `/iterate`'s own Step 3 defers to it. Fix claim bugs here, not in both files.
- Board-wide selection (Step 1.2) is the only path that reaches epic-less tickets; the epic-scoped JQL cannot see them.
- Project-specific forks of this command may exist, predating it and inlining their own values. Where they disagree with this file on the claim procedure, **this file is canonical**.
