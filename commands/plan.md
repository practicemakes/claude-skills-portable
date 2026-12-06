# Epic Plan

Print the dependency map of an epic — what's ready now, what's behind what, and which tickets can
safely run in parallel. **Read-only: it claims nothing, transitions nothing, and creates no
branches.** This is the command you run once at the start of a work session so that working the
epic doesn't mean re-deriving the ordering by hand on every claim.

**Project-agnostic.** All project specifics come from `.claude/iterate.config.md` in the current
project — see `/iterate` §Setup. Fields used here: `ticket_prefix`.

Config resolves as in `/iterate` §"Where the config comes from" (`--project <ns>`, cwd, repo slug,
or a `/gear` wrapper's absolute path).
## Usage

```
/plan [epic-key]
```

- **Epic key** (e.g. `{PREFIX}-100`) → map that epic.
- **Omitted** → list open epics (`project = {ticket_prefix} AND issuetype = Epic AND statusCategory != Done ORDER BY Rank ASC`) with a ready-count next to each, and let the user pick.

Companions: `/next <epic>` claims the top ready ticket; `/iterate <key>` works one you already have;
`/queue` does the project-wide version of this — ranked ready work minus what's already in flight.

## Why this is separate from `/next`

`/next` is a claim tool — it answers "what do I do now" in two lines and gets out of the way.
Dumping a full tier map into every claim would bury the claim. This command answers the different
question, "what does this epic actually look like," and is worth running once rather than squinting
at a chart continuously. Both run the **same single query**; neither caches.

## Instructions

### Step 0: Load config

Resolve the config per `/iterate` (`--project <ns>` first, then the project root's `.claude/iterate.config.md`, then repo slug). If it's missing, stop and run the setup
interview in `/iterate` §Setup — do not guess the project key.

### Step 1: Fetch the epic in one query

> **Run this in ONE subagent pinned to `model: haiku`** — same reasoning as `/next` Step 2: the
> `searchJiraIssuesUsingJql` payload with `issuelinks` for every child is bulky, and an inline
> tool_result is re-read on every subsequent turn. The subagent returns the rendered map below and
> nothing else. Raw JQL/ADF payloads stay in the subagent.

```
project = {ticket_prefix} AND parent = <EPIC> ORDER BY Rank ASC
```

- **No status or assignee filter.** Unlike `/next`, this command maps the *whole* epic — Done
  tickets are what prove an edge is satisfied, and In Progress tickets are what the ready set is
  waiting on. Filtering them out is what makes a map lie.
- If `parent = <EPIC>` returns nothing (older company-managed projects use the legacy field), retry
  with `"Epic Link" = <EPIC>`.
- Request only `summary`, `status`, `issuetype`, `issuelinks`, `assignee`, `labels`, `components`,
  plus `parent`, `description` and the config's `size_field` (when set; it wins over the
  description's `Size:` line) for the readiness check in Step 4 (the subagent reduces them to
  a verdict; the text never comes back).
- **One query is the whole graph.** Every edge you need is in this payload. Do not issue per-ticket
  follow-up queries to walk the tree.

### Step 2: Build the graph

Nodes are the children. Edges come from Blocks-type `issuelinks`.

**Direction rules** — the most error-prone read here, and getting it backwards inverts the entire
build order. Each link entry holds `type` (e.g. `{inward: "is blocked by", outward: "blocks"}`) and
**exactly one** of `inwardIssue` / `outwardIssue`, containing the *other* issue:

| On issue `X`, the link holds | Read it as | Blocker of `X`? |
|---|---|---|
| `inwardIssue: Y` | X **is blocked by** Y | **Yes** |
| `outwardIssue: Y` | X **blocks** Y | **No** — `Y` is a dependent |

Only `inwardIssue` entries block. Ignore non-Blocks types (`relates to`, `duplicates`).
`/next` Step 2 is canonical for these semantics — fix them there first.

Then derive, in this order:

1. **Satisfied edges**: a blocker in the Done status category no longer constrains.
2. **Ready set**: `statusCategory = "To Do"` with no unsatisfied blocker.
3. **Tiers**: topological sort. Tier 0 is the ready set; tier *n* is everything whose blockers all
   sit in tiers `< n`.
4. **Parallel-safe groups**: tickets in the same tier with **no edges between them**. This falls
   straight out of the sort — it is not a judgment call and needs no human annotation.
5. **Critical path**: the longest chain of unsatisfied edges. Its head is the highest-leverage
   ticket in the epic.

### Step 3: Render the map

Keep it scannable — this is the artifact the user reads instead of a chart. Roughly:

```
{PREFIX}-<n> — <epic summary>
<x> children · <d> done · <p> in progress · <t> to do

READY NOW (<count>)
  {PREFIX}-<n>  <summary>                        unlocks <count>
  {PREFIX}-<n>  <summary>                        unlocks <count>

CRITICAL PATH
  {PREFIX}-<n> (<status>) → {PREFIX}-<n> → {PREFIX}-<n> → <count> more
  Finishing {PREFIX}-<n> unlocks <count> ticket(s).

BLOCKED (<count>)
  {PREFIX}-<n>  <summary>                        waiting on {PREFIX}-<n> (<status>)

PARALLEL-SAFE — <count> agent(s) once {PREFIX}-<n> lands
  {PREFIX}-<n>, {PREFIX}-<n>, {PREFIX}-<n>       no edges between them

DONE (<count>)  {PREFIX}-<n>, {PREFIX}-<n>
```

**Reconcile before you print.** Two identities must hold:

```
done + in progress + to do  ==  child count
ready + blocked             ==  to do
```

If either fails you dropped or double-counted a ticket. Find it and fix it, or state plainly which
keys are unaccounted for — **never print a map whose numbers don't close.** A silently dropped
ticket is invisible to every other check in this command: it looks exactly like a ticket that
doesn't exist, so nobody works it and nothing flags it. Every ticket must land in exactly one
section.

**Print the status category next to any named status that isn't self-evident.** Real workflows
carry statuses like `Post-Release Confirmation`, `In Review`, or `Accepted` whose category can't be
guessed from the name — `Post-Release Confirmation` is in the **In Progress** category, not Done.
Render it as `Post-Release Confirmation (In Progress)`. Getting this wrong silently converts a
still-gating ticket into a satisfied one and marks everything behind it falsely ready.

Collapse empty sections rather than printing them empty. For a large epic, list at most ~8 per
section and say how many were elided.

**When the config declares more than one repo, mark which one each ticket lands in.** Derive it
from the Jira component matching a `repos[].slug`, falling back to the summary when the epic
prefixes them by area. Tag tickets with that repo's `role` (`[frontend]`, `[backend]`). A
legacy ticket needing two repos is tagged `[both]` and routed to its producer repo, which splits
it on claim (`/next` Step 5.2); that's routine, not an anomaly. This is what tells the reader which agent would
take a ticket, and it is the difference between an epic you can hand out and one someone has to
re-triage by hand. Omit the marker entirely on a single-repo project — there it is noise.

**Parallel-safe by the graph is not parallel-safe on disk.** The tiers say nothing about the
filesystem: tickets with no edges between them still contend for the same checkout, so fanning
out means one worktree each (`/worktree {PREFIX}-<n>-<slug>`). This bites hardest when a
parallel-safe group all lands in **one** repo — on a single-repo project, or on a
backend-only/frontend-only stretch of a multi-repo epic — because every parallel agent then wants
the same working tree. Flag any parallel-safe group whose tickets obviously touch the same module
— safe by the graph, but likely to collide in review.

### Step 4: Report anomalies

The map is only as good as the links, so **always run these checks and print anything they catch**
under an `⚠ ANOMALIES` heading. Each one has bitten a real epic:

- **Blocked-but-Done**: a ticket in the Done category with an unsatisfied blocker. Check your
  direction first — this is the fastest tell that Step 2 was read backwards. **If the direction is
  confirmed correct, the edge itself is mis-filed** (someone picked "blocks" when they meant "is
  blocked by"). A Done ticket never gates anything, so **report the edge and ignore it for
  readiness, then keep rendering.** This is a per-edge data-hygiene note, never grounds to refuse
  the map — a couple of bad verbs must not cost you the other 25 tickets' ordering.
- **Cycle**: A blocks B blocks A. The topological sort cannot complete; report the cycle members
  instead of guessing an order.
- **Phase-prefix disagreement**: if summaries carry an ordering convention (`F1`/`D3`, `Phase 2`),
  compare it against the links and report where they disagree. A `D`-tier ticket that isn't blocked
  by its `F`-tier foundation usually means a **missing** link, which is invisible to every other
  check because an unlinked ticket looks ready.
- **Orphans**: no links at all, in an epic where everything else is linked. A *whole cluster* of
  them usually is not a data-hygiene problem — it is a batch of standalone work (hardening,
  chores) that genuinely has no ordering against the main chain. Report a cluster like that as
  unordered rather than as an anomaly; save the anomaly call for the lone unlinked ticket sitting
  in an otherwise fully-linked epic.

- **Split by concern, not by surface**: two or more tickets that each read "X everywhere"
  (headings, contrast, focus, touch targets) all run through the same screens, so every one
  collides with every other. Report the group and suggest re-splitting it by surface (nav shell,
  one feature's screens, mobile settings), with each ticket doing every concern for its surface.
  One a11y wave (2026-10) split by concern ran nine PRs through the same nav and settings files.

- **Bundled ticket**: one ticket whose text names a shared-package change (a core util, a
  shared component) *and* a new screen. It will ship as one oversized PR, and any parallel
  sibling that touches the same shared code risks conflicting with it. Suggest pulling the shared change
  out as its own ticket that blocks the rest. The 2026-10 mobile-parity wave ran four tickets
  like this at 1300–1700 non-test lines each.

- **Single-site slice of a pattern**: a ticket that applies a rule (an auth gate, log
  hygiene, cleanup on delete) to one named controller or service, with no site list in Scope.
  Its siblings will turn up mid-PR as scope forks and pattern asks. Suggest `/refine <KEY>`
  to run the pattern sweep first. In the ARCH org-lockdown epic (2026-11-25), 5 such patterns
  produced 11 asks in one day.

- **Not ready**: any To Do ticket failing the definition of ready (canonical in `/next` Step 2:
  epic parent, an Acceptance section with at least one bullet, Size set, not an `L`). One line
  each: `not ready: <KEY> <reason>`. `/next`, `/queue` and `/orchestrate` will skip these, so
  this is where the author finds out why. The tier map still shows them in their tier.
  When the config sets `ready_status`, a ticket that passes but whose status isn't it gets
  `not ready: <KEY> status <status>, not <ready_status> (needs grooming)`: `/queue` won't list
  it, and a peer stops at claim to ask.

**What a ready ticket looks like.** Size, Why, Scope, Acceptance, in that order. A well-formed child ticket
is the model: a first line `Size: S. Repo: <repo>, committed direct to main.`, a `## Why`
with the measured problem, a `## Scope` with one bullet per deliverable, and a `## Acceptance`
with checks someone can run and what each must show. Full example under `/next` Step 2.

Anomalies are reported, never auto-fixed — filing links is a human call.

**Render the map unless you genuinely cannot.** Only two things justify refusing: a real **cycle**
among non-Done tickets, or links you couldn't read at all. Everything else — backwards edges, Done
tickets with stale blockers, missing links — is an annotation on a map that still gets printed.
Refusing on a per-edge anomaly throws away the ordering for every ticket the anomaly didn't touch,
which is a worse answer than a map with a footnote.

## Notes

- **Read-only by design.** No transitions, no assignee edits, no branches. If the user wants the top
  ready ticket claimed, that's `/next <epic>` — say so rather than doing it.
- **`/plan` is not `/plans`.** This command prints live topology and persists nothing;
  `/plans` persists an epic's decisions-of-record and reads no tickets. They are complementary,
  and the split is deliberate — see the next note for why *this* one must never write a file.
- **Nothing is cached.** The graph is recomputed per invocation. Jira is the source of truth and
  every agent mutates it; a persisted plan file would go stale against the very statuses it reports,
  and re-validating it costs the same query it was meant to save.
- Topology (edges, phase prefixes) changes rarely; **status changes constantly**. That asymmetry is
  why the fresh query is cheap to justify — it's one call, and it is always right.
- Parallel-safe groups are derived, not declared. Same tier + no interior edges = safe to fan out
  one agent per ticket, each claiming through `/next {PREFIX}-<n>`.
- Project-specific forks inline their own project values. Where they disagree with this file,
  **this file is canonical**.
