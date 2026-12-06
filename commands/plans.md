# Plans — durable decisions-of-record

Create, list, open, and append to **plan documents**: the per-epic file that holds what is still
true next week. Plans live in `~/.claude/plans/<KEY>-<slug>.md` — **one global folder, not
per-project**, because an epic outlives any single checkout and is read from every worktree
working it.

**Not `/plan`** (singular), which is the read-only Jira dependency mapper for an epic. That one
prints live topology and caches nothing; this one persists decisions and reads no tickets. Both
can be right about the same epic at once — `/plan` for *what's ready*, `/plans` for *what we
already decided and must not re-litigate*.

## Plan vs handoff — the distinction that keeps both honest

| | **plan** | **handoff** |
|---|---|---|
| scope | one epic | one session's unfinished task |
| lifetime | **no terminal state** — never swept | `open → consumed → resolved`, then deleted |
| path | `~/.claude/plans/<KEY>-<slug>.md` | `~/.claude/handoffs/<project>/YYYY-MM-DD-<slug>.md` |
| dated? | **no** — a date prefix asserts staleness that isn't there | yes, the date *is* the snapshot |
| readers | many sessions, concurrently, repeatedly | one successor session, once |
| contains | decisions, semantics, traps, provenance, **the finish-line ledger** | current state, next steps, what's half-done |
| live status? | **never** — see the one rule below | yes, that's most of it |

They compose: **a handoff should link its epic's plan rather than restate it.** That is what
keeps handoffs short — the durable material lives in one place instead of being re-copied into
every snapshot, where each copy then ages independently.

## The one rule

**A plan holds what is durable. It does not hold live status.** Everything written here should
still be true next week. Live state goes stale within *hours* and must be fetched, never read
from a file:

| question | where the answer actually lives |
|---|---|
| Is PR #N open / mergeable? | `gh pr view <n> --json state,mergeable,baseRefName` |
| Did the review pass? | `gh pr view <n> --json comments` |
| Who owns ticket X right now? | Ask that session via `SendMessage`. Not a file. |
| What's the ticket status? | Jira, swept from a haiku subagent. |

This rule is not style. It was violated on 2026-09-19 and cost real work: two sessions picked up
the same ticket because a *file* still said `open`, and a third acted on a merge authorization
recorded in a file after that authorization's session had been cleared. **A written status is a
claim about the past tense.** When you catch yourself writing "currently", "in review", or
"waiting on", that line belongs in a handoff or nowhere.

## Finish-line ledger — everything the epic still owes, each with one owner

Merged is not done. An epic's finish line includes work no story's acceptance criteria name: a
per-environment script to run after promotion, a flag to flip, an external reply to send, an
approval to get, a ticket that was agreed but never filed. On RMM-61 those had no home — the
handoff chain carried them, links dropped them, and `RMM-61-open-items.md` (rebuilt by hand on
2026-10-11) found **14 orphans** that every session believed someone else was tracking.

The ledger is the one place they live. One row per item:

```markdown
| item | owner | done when |
|---|---|---|
| Run backfill-tenants.js against prod | ACME-301 | script output pasted in ACME-301 |
| Send the vendor the compliance reply | you | reply sent, PDFs regenerated after #1279 |
| Debit surcharge copy | UNOWNED — agreed 10-02, ticket never filed | |
| Husky lint off in every checkout | accepted 10-11 — CI lint covers it | |
```

- **`owner` is exactly one of:** a ticket key, a PR number, a named person (for work no ticket
  will ever represent — an email, a call, a manual smoke), or `accepted <date> — <reason>`.
  **`UNOWNED` is the alarm**, not a resting state: `/plans` counts those rows, and an unowned
  row is the next thing to resolve before anything else in the epic.
- **The owner is the status.** The row never says "in progress" or "waiting" — that is the one
  rule above. Whether RMM-301 is done is a Jira fetch; the row only says *who* holds it.
- **Delete a row when its `done when` is verifiably true**, and if it mattered, leave one dated
  line under Decisions of record ("10-14: prod backfill ran, output in RMM-301"). Completed rows
  piling up is how a plan becomes 237KB.
- **Who writes rows:** `/iterate` Step 14 at every merge that leaves promotion work behind, any
  session that agrees something with a human, and `/handoffs create` instead of carrying the
  item itself.

## Keeping a plan readable

A plan is read in sections by sessions that `sed` the two they need. It stops working when it
outgrows that: `ACME-61-vendor-compliance.md` reached 237KB / ~4,500 lines, past anything a
session re-reads, and eight sibling files accreted beside it.

- **Evidence lives beside, not inside.** Review-pass outputs, collated findings, accept-lists,
  draft emails and smoke logs go in `~/.claude/plans/archive/<KEY>/`, linked from the plan by
  path. The plan keeps the *decision* each one produced, one line with its date. `/plans` and the
  `SessionStart` hook only see top-level `<KEY>-*.md`, so archive files never get surfaced as
  plans of their own.
- **Over ~40KB, split before adding.** `/plans <slug>` warns when it opens a plan past that
  size; the fix is moving evidence and settled detail to `archive/<KEY>/`, not trimming
  decisions.
- **Routing pins expire.** A plan line that pins a model, a reviewer, or a process ("Opus
  one-hop review per PR") must carry its reason and its scope — `until: the 3 legal-exposure
  reviews land`. A pin with no scope outlives its reason: RMM-61's Opus pin for three legal
  reviews kept running for 13 plain PR reviews (~$73, see the global `CLAUDE.md`). When the
  scope is met, strike the line.

## Usage

```
/plans                      # list plans for this project's ticket_prefix
/plans all                  # list every plan on this machine
/plans <slug>               # open one — print its path and section headings, not its body
/plans create <KEY> [title] # scaffold a new plan for an epic
/plans note <decision>      # append a decision of record to the matching plan
/plans owe <item> [owner]   # add a finish-line ledger row (owner defaults to UNOWNED)
/plans ledger [slug]        # print the ledger only — UNOWNED rows first
```

Plans are addressed by **unique case-insensitive substring of the slug** — `payments` and
`ACME-123` both reach `ACME-123-payments-compliance`. Never by ordinal: the list is a render-time
position over a mutable directory, and rows shift under you (same reasoning as
`/handoffs` §Addressing — that one is canonical).

## Instructions

### Default — list

1. Read `ticket_prefix` from `.claude/iterate.config.md` at the git top-level. Missing → behave
   as `all` and say why.
2. List `~/.claude/plans/<PREFIX>-*.md`, one row each: slug, H1 title, the count of entries
   under a `Decisions still open` heading if the file has one (match the heading at any
   level — existing plans nest it under `## Decisions of record`), the count of `UNOWNED`
   rows under `Finish-line ledger`, and the file size when it is over ~40KB.
3. Do **not** print bodies. These files run to tens of KB; the list exists to hand the user a
   slug, and an inlined plan costs more than the re-derivation it was meant to save.

### `<slug>` — open

Print the absolute path and the `##`/`###` heading outline, then **stop and ask which section to
read**. If the file is over ~40KB, say so in one line and offer the split in §Keeping a plan
readable. Read only that section with `sed -n '<start>,<end>p'`.

Reading a whole plan into the main thread is the single most expensive thing this command can do,
and it is almost never what's needed — a session working a ticket wants the two sections that
touch it. If the user genuinely wants the whole file summarized, dispatch a haiku subagent and
take back the summary.

### `create <KEY> [title]`

1. **Refuse to duplicate.** If `~/.claude/plans/<KEY>-*.md` exists, open that instead and say so.
   One plan per epic — a second one splits the decisions of record, which is the failure this
   whole document type exists to prevent.
2. Path: `~/.claude/plans/<KEY>-<slug>.md`, slug 2–4 kebab-case words from the title. **No date
   prefix** — see Notes.
3. Scaffold, filling what this session actually knows and leaving the rest as headings:

```markdown
# <KEY> — <title>

> **This file is the epic's decisions-of-record.** It lives in the global `~/.claude/plans/`
> folder — one copy on this machine, reachable from every worktree by absolute path.
>
> **If you are starting <KEY> work, read this first. When a decision lands, write it here** —
> a decision that lives only in a session's context is one `/clear` from being re-litigated.
> Holds nothing time-sensitive: for live status see the routing table below.

## The one rule for this document
<the durable-not-live rule + the routing table, verbatim from /plans>

## Goal — what "done" looks like
<the finish line, numbered. Name what is NOT the finish line if shipping code isn't it.>

## Decisions of record
<each: the decision, the date, and *why* — a decision without its reason gets re-argued>

### Decisions still open
<the ones that will block something later, with who or what unblocks them>

## Gotchas that have each cost a session real time
<the traps. `path:line` pointers for depth, but write the *fact* here.>

## Ticket map
<children, and the related-but-not-parented ones — the second list is where surprises live>

## Finish-line ledger
<everything the epic owes beyond merged code — one owner per row, UNOWNED is the alarm.
Format and rules: /plans §Finish-line ledger>

| item | owner | done when |
|---|---|---|

## Evidence
<paths under ~/.claude/plans/archive/<KEY>/ — review passes, drafts, logs. Never inline them.>
```

4. **Grill the open decisions before the epic's tickets get worked.** Seed `Decisions still
   open` from the epic and its children: contracts between tickets, schema shape, FE/BE seams,
   and what "done" excludes. Walk them depth-first with `AskUserQuestion` (≤4 forks per
   call, recommended option first, parents before children), answering from the code first. Each answer moves to
   `Decisions of record` with the date and reason. One the user can't settle now stays open with
   who or what unblocks it. This is the epic-level counterpart of `/iterate` Step 5.2's grill.
   Settling a contract here means each ticket's run doesn't re-ask it, and an orchestrator can
   answer a blocked worker from this file.
5. Confirm the path in one line. Do not echo the file back.

### `note <decision>`

Append under the `Decisions of record` heading (any level) in the plan matching the current
branch's ticket key (or the slug the user names). Write the decision, the date, and the reason.
If the decision closes something under `Decisions still open`, move it rather than writing it
twice.

If no plan matches, say so and offer `create` — **do not invent one from a single decision.** A
plan scaffolded around one fact reads as authoritative while being almost entirely empty.

### `owe <item> [owner]`

Append a row to `Finish-line ledger` in the plan matching the current branch's ticket key (or
the named slug), creating the heading and table header if an older plan lacks it. `owner` must
be a ticket key, PR number, person, or `accepted <date> — <reason>`; anything else, or nothing,
is written as `UNOWNED`. Write a concrete `done when` — "script output pasted in RMM-301", not
"done". If a row for the same item already exists, update its owner instead of adding a second.

No matching plan → same as `note`: say so and offer `create`. Don't park the item in a handoff
instead; the handoff is what drops it.

### `ledger [slug]`

Print only the `Finish-line ledger` section of the matching plan, `UNOWNED` rows first, then the
rest. For each row owned by a ticket or PR, offer — don't run — a live check (`gh pr view`, or a
haiku Jira sweep); the ledger itself never says whether the owner is finished.

## Notes

- **No `resolve`, no `clean`, no terminal state.** This is the deliberate difference from
  handoffs and the reason these are separate commands. An epic's semantics, traps, and
  provenance stay true after its last PR merges; a sweep verb would eventually delete exactly
  the material that took longest to learn. Plans are removed by hand, or not at all.
- **No date prefix**, unlike handoffs. The filename is an identity, not a timestamp. Dating a
  durable document invites readers to discount it for being old, which is backwards — an old
  plan is a *tested* plan.
- **Global, not per-project.** An epic spans worktrees (`acme/`, `acme-ACME-124/`)
  and sometimes repos. A per-project folder would give one epic several plans, which is the
  duplicate-decisions failure again.
- **Not in git, on purpose.** Plans carry counsel questions, vendor findings, and half-formed
  legal positions. They also don't travel to other machines or cloud sessions — paste the
  relevant section if one needs it.
- The `SessionStart` hook (`hooks/surface-handoffs.sh`) prints matching plans by slug at session
  start, above handoffs. Paths only, never contents.
