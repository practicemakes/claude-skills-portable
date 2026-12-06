# Dispatch Queue

Print the **dispatchable queue** — every ranked, ready ticket in the project *minus* everything
already being worked — so you can fan agents out without two of them landing on the same ticket.
**Read-only: it claims nothing, transitions nothing, and creates no branches.**

**Project-agnostic.** All project specifics come from `.claude/iterate.config.md` in the current
project — see `/iterate` §Setup. Fields used here: `ticket_prefix`, `repos`, and the optional
`ready_status`.

Config resolves as in `/iterate` §"Where the config comes from" (`--project <ns>`, cwd, repo slug,
or a `/gear` wrapper's absolute path).
## Usage

```
/queue
```

No arguments. The queue is the whole project, always: **sweep the project, not its epics.**
Epic-scoped queries cannot see epic-less tickets — one-off bugs and chores filed straight to the
backlog — and those are routinely the top of the ranked column.

Companions: `/plan <epic>` maps one epic's dependency graph; `/next <key>` claims one ticket;
`/iterate <key>` carries a claimed one to merge. This command is the one you run *before* those,
when the question is "how many agents can I start right now, and on what."

## Why this is separate from `/next` and `/plan`

Three different questions, one shared query shape:

| | question | scope | writes |
|---|---|---|---|
| `/next` | what do **I** do next | one ticket | claims it |
| `/plan` | what does this **epic** look like | one epic | none |
| `/queue` | what can **N agents** start now | whole project | none |

`/next` deliberately answers in two lines and gets out of the way, so it cannot tell you the
queue is four deep in the backend and empty in the frontend. `/plan` sees one epic, so it cannot
see the cross-epic contention that decides whether two agents collide. Neither subtracts
in-flight work, which is the expensive half of this command.

## Instructions

### Step 0: Load config

Resolve the config per `/iterate` (`--project <ns>` first, then the project root's `.claude/iterate.config.md`, then repo slug). If it's missing, stop and run the setup
in `/iterate` §Setup — do not guess the project key or the repo slugs.

### Step 1: Fetch the queue (subagent) and the in-flight signal (here) — in parallel

These two do not depend on each other. **Dispatch the subagent and run the `gh` block in the
same turn**, then join the results in Step 2.

**1.1 — The Jira query goes in ONE subagent, never inline.** Dispatch `general-purpose` pinned to
**`model: haiku`**. Same reasoning as `/next` Step 2 — a whole-project `searchJiraIssuesUsingJql`
payload is the bulkiest thing this command touches, and an inline tool_result is re-read on every
later turn. On top of that, a `PreToolUse` hook may deny Atlassian searches on the main thread
outright.

- Use `general-purpose`, **not `Explore`** — the `Explore` agent can't
  invoke the Atlassian MCP tools (it falls back to asking for credentials); `general-purpose` runs
  them fine.
- The subagent loads schemas first:
  `ToolSearch "select:mcp__atlassian__searchJiraIssuesUsingJql"`.
- JQL — dispatchable pool **plus** what's already moving, in one query:

  ```
  project = {ticket_prefix} AND statusCategory in ("To Do", "In Progress") AND issuetype != Epic ORDER BY Rank ASC
  ```

  - **`ORDER BY Rank`, not Priority.** The ready column of a board is hand-ranked by whoever
    grooms it; Priority is very often untouched and ordering by it silently shuffles the queue
    into an order nobody chose.
  - **If the config sets `ready_status`, narrow the To Do half to it**
    (`status in ({ready_status}) OR statusCategory = "In Progress"`). A board with a grooming
    column — `Triage` / `To Do` / `Ready` — puts ungroomed tickets in the same *category* as
    dispatchable ones, and handing an agent an ungroomed ticket is how a session spends an hour
    inventing requirements. With no `ready_status` configured, `statusCategory = "To Do"` is the
    portable default; never hardcode a project's named statuses here.
  - **Keep `In Progress` in the result.** It is not noise — it is the subtraction set, and it is
    also the only way the output can say "3 of the top 5 are already claimed" instead of
    pretending the queue is deeper than it is.
  - Fields: `summary`, `status`, `issuetype`, `issuelinks`, `assignee`, `components`, `labels`.
    `maxResults` 50. Add `parent`, `description` and the config's `size_field` (when set; it wins
    over the description's `Size:` line) **only for the readiness check** (below), and
    only inside the subagent: it reduces them to a verdict per To Do ticket and never returns the
    text. The brief stays one line per ticket.
  - `issuelinks` is on that list for the blocker check in Step 2. It costs nothing extra on a
    query already being made, and without it the queue confidently offers tickets that are
    blocked.
- The subagent returns a **compact brief and nothing else**: one line per ticket
  (`key — summary — status — components/labels — blocked-by keys`), plus which of them carry a
  gate comment (below). Raw JQL/ADF stays in the subagent.
- **Gate comments.** If a ticket's remaining work is human-only (a prod verification, a vendor
  dashboard change, an account only a person can touch), the team convention is to say so in a
  comment on the ticket. Have the subagent flag tickets whose latest comment reads as a gate —
  it must **not** fetch full comment bodies for the whole pool, only for tickets it is otherwise
  about to call dispatchable.

**1.2 — In-flight detection runs here, with `gh` and `git`.** It is cheap, and it must be exact.
Batch it into one `Bash` block — one command per repo in `repos`:

```sh
gh pr list --repo <slug> --state open --json number,title,headRefName --limit 30
```

and, for each `repos[].path`:

```sh
git -C <path> fetch -q && git -C <path> for-each-ref --sort=-committerdate \
  --format='%(refname:short) %(committerdate:relative)' refs/remotes/origin | head -20
```

- **`gh pr list --json`, never the GitHub MCP list tool** — measured 145× fatter on the same PRs.
- The branch sweep catches what the PR list cannot: another session that has pushed a branch but
  not opened a PR yet. That window is minutes to hours wide and it is exactly when a duplicate
  claim happens.
- **Two kinds of noise in that ref list.** The bare `origin` entry is the remote's HEAD symref,
  not a branch — skip it. And **merged branches linger**: a ref whose ticket already moved on is
  not in-flight, which is why the Jira status is what decides and the branch only ever *adds* a
  ticket to the in-flight set, never keeps one there on its own.
- **Age is the tell for an abandoned branch.** A branch pushed hours ago against a still-Ready
  ticket means a live session; one from two weeks ago means someone walked away. Flag the old one
  as in-flight anyway, but say how stale it is — the reader decides whether to take it over.
- Extract ticket keys with the `ticket_prefix` (`{PREFIX}-\d+`) from branch names *and* PR
  titles. `branch_pattern` says where the key sits, but read both — a hand-made branch off-pattern
  still means someone is working it.

### Step 2: Subtract, and account for every ticket

Partition the fetched pool into exactly five buckets. **Every ticket lands in exactly one** —
this is the same reconciliation rule as `/plan` Step 3, for the same reason: a silently dropped
ticket looks identical to a ticket that doesn't exist, so nobody works it and nothing flags it.

1. **In flight** — `statusCategory = "In Progress"`, **or** named by an open PR or a recent
   remote branch from Step 1.2. The second half matters: a session that started work without
   transitioning the ticket is common, and status alone would re-offer that ticket to the next
   agent.
2. **Blocked** — has an `issuelinks` blocker not in the Done category. Direction rules are
   canonical in `/next` Step 2: only `inwardIssue` entries block; `outwardIssue` means this
   ticket blocks *that* one. Reading them backwards inverts the whole queue.
3. **Gated (human)** — a gate comment says the remaining work needs a person. Keep these
   **visible** in the output as a short list; do not silently drop them. Dropping is how a
   ticket waiting on one human action sits in the backlog for a month.
4. **Not ready** — fails the definition of ready (canonical in `/next` Step 2: epic parent,
   Acceptance section with a bullet, Size set, not an `L`). Never dispatchable. Print one line
   each under the queue, `not ready: <KEY> <reason>`, so nothing is skipped silently.
5. **Dispatchable** — everything else. This is the queue.

**Assignee is never a subtraction signal.** On a solo or small-team board every ticket is
self-assigned at filing time, so filtering on it empties the queue for a fully-ready board — and
the output cannot tell that apart from "everything is claimed." Status, open PRs, and pushed
branches are the signal.

Then reconcile before printing:

```
in flight + blocked + gated + not ready + dispatchable  ==  tickets fetched
```

If it doesn't close, say which keys are unaccounted for rather than printing a queue that lies.

### Step 3: Annotate each dispatchable ticket

- **Repo.** When the config declares more than one repo, mark which one the ticket lands in.
  When a repo declares `jira_components`, match the ticket's components against those literal
  strings (case-insensitive, whole-string) and stop — that is a lookup, not a judgment call. A
  ticket matching nothing, or carrying no components at all, falls through as if the field were
  absent: declaring the map must never route worse than omitting it. The fallback ladder, in
  order: a component matching a `repos[].slug`, an area tag in the summary — `[Frontend]`,
  `[backend]`, `[web]`, `[mobile]`, `[api]`, matched case-insensitively — then what the ticket
  obviously touches. Use the repo's `role` (`frontend` / `backend`) — never `both`: a ticket
  that needs two repos goes under its producer repo, because `/next` Step 5.2 splits it there on
  claim. Don't flag that; the split is routine. Mark a row whose repo came from that last rung — a guessed column that looks identical to a known one is
  how a queue lies. Omit the column on a single-repo project; there it is noise.
- **Rec.** One clause: what an agent would actually do first. Not a summary of the summary.
- **Sequencing conflicts.** Two dispatchable tickets that rewrite the same layer are not
  parallel-safe even with no Jira link between them — a spike that redefines an API surface and a
  migration onto that surface will both rewrite the same files. Call the pair out and say which
  one goes first. This is judgment, not graph output, which is why `/plan`'s parallel-safe tiers
  don't cover it.
- **Worktree pressure.** When several picks land in the same repo, say so: parallel agents there
  need one worktree each (`/worktree {PREFIX}-<n>-<slug>`), because the graph says nothing about
  the filesystem.

### Step 4: Render — one table, then the direction

```
{project_name} queue — <d> dispatchable · <f> in flight · <b> blocked · <g> gated   (as of <time>)

 rank  ticket      summary                              repo      rec
   1   {PREFIX}-60  <one line>                          backend   <one clause>
   2   {PREFIX}-155 <one line>                          frontend  <one clause>
   ...

IN FLIGHT (<f>)   {PREFIX}-<n> PR #<x> · {PREFIX}-<n> branch only · {PREFIX}-<n> In Progress
BLOCKED (<b>)     {PREFIX}-<n> waiting on {PREFIX}-<n> (<status>)
GATED — human (<g>)  {PREFIX}-<n> <what the person has to do>

⚠ SERIALIZE  {PREFIX}-<a> before {PREFIX}-<b> — both rewrite <layer>
⚠ WORKTREES  <n> picks in <repo> — one worktree each

→ Backend agents: {PREFIX}-<n>, {PREFIX}-<n>.  Frontend: {PREFIX}-<n>.  You: {PREFIX}-<n>.
```

**The output contract is one table plus a 2–3 line direction summary.** No per-ticket prose
beyond the rec column — the whole value here is that it fits on one screen and can be acted on
without scrolling back.

**The rank column is Jira's order, not an address.** Claim by **key** (`/next {PREFIX}-123`),
never by row number: rank shifts whenever anyone grooms the board, and a stale ordinal resolves
to a *different real ticket* with no signal anything went wrong.

Collapse empty sections. On a long queue, show the top ~10 dispatchable and say how many were
elided — the tail of a ranked queue is not what anyone is picking from.

## Notes

- **Read-only by design.** No transitions, no assignee edits, no branches. If the user wants the
  top ticket claimed, say `/next {PREFIX}-<n>` — don't claim it for them. Promotions
  (`To Do → Ready`) are a separate explicit ask; resolve transition ids at runtime with
  `listJiraIssueTransitions` (via `executeRead`) rather than hardcoding them.
- **Nothing is cached, and nothing is rendered from context.** Under parallel agent sessions this
  board moves in minutes. A
  queue printed one turn ago is a snapshot, not a view. Always re-run Step 1.
- The subtraction is the whole point. A ranked-Ready list is one query anybody can run; knowing
  which of those rows already has a session on it is what makes the list dispatchable.
