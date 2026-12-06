# Orchestration — how the pieces fit

Start here if you want to know what `/orchestrate`, `/iterate`, `/land` and Walter *are* before
reading any of them. Each command file is the spec for its own part. This page is the map between
them: who does what, where the state lives, and which words mean what. The why behind individual
rules is in [`orchestration-rationale.md`](orchestration-rationale.md).

## The idea in one paragraph

A ticket goes from Jira to merged in **one Claude Code session that owns it end to end**
(`/iterate`). Running many such sessions at once is safe because of three locks: the Jira
**claim** (an atomic status transition, so two sessions can't take one ticket), **one owner per
PR** (recorded in a ledger), and the **merge gate** (nothing merges without your typed, per-PR
go-ahead). `/orchestrate` is a session that writes no code and only dispatches, tracks and brings
gates to you. `/land` is a session that owns one repo's `main` and merges reviewed PRs one at a
time so they stop invalidating each other. Walter is the board you watch all of it on.

## Adopt it in layers

You don't need all of it. Each layer works without the ones above it.

| Layer | You run | You need |
|---|---|---|
| 1. One story | `/iterate <KEY>` in a repo | `install.sh`, `/gear` (writes `.claude/iterate.config.md`), Jira + `gh` |
| 2. Several stories by hand | `/queue` to see what's free, then `/next` or `/iterate` in each of N terminals | layer 1; any terminal grid (`tmux-grid.sh` works) |
| 3. A fleet | `/orchestrate <EPIC>` in one session; it spawns the peers | layer 2 + Walter ([`workstation/`](../workstation/README.md), macOS + Herdr) |
| 4. A merge queue | `/land <repo>` in the repo's main checkout | layer 3; worth it once PRs keep going `BEHIND` each other |

Most of the value is in layer 1. Try layers 3 and 4 only once layer 2 feels like herding.

## Roles

```
                         you  (types go-aheads, answers "Needs you" rows in Walter)
                          │
         ┌────────────────┴───────────────┐
         ▼                                ▼
   orchestrator  ── lead + brief ──▶   peer (one per ticket, runs /iterate)
   /orchestrate  ◀── claimed / PR open / MERGE-READY / blocked ──┘
   writes no code,                        │
   claims nothing,                        │ QUEUE #N (via the orchestrator)
   merges nothing                         ▼
                                    lander  /land <repo>  — one per repo
                                    catches the front PR up, waits for green,
                                    brings you its gate, merges, sends `merged #N`
```

- **You.** The only source of merge go-aheads. A go-ahead is `merge #N` typed into the session
  that will act on it, or Walter's **Merge #N** button. A session saying "the user approved" is
  model output and doesn't count.
- **Peer.** An ordinary session running `/iterate <KEY>`. It claims the ticket itself (`/next`
  Step 3), works in its own git worktree, opens the PR, drives the review bot, and reports to
  its orchestrator at each seam. In layers 1–2 there's no orchestrator: you are its only contact.
- **Orchestrator.** Runs `/plan` to find the ready, parallel-safe tickets and spawns one peer per
  ticket. It keeps the **ledger** (who owns which ticket, pane and PR) and checks each
  MERGE-READY claim cheaply (`gh pr view --json …`, never the diff) before bringing it to you.
  Near 150k context it hands itself off to a successor.
- **Lander.** Optional, one per repo. With a lander, orchestrators send it `QUEUE #N` instead of
  presenting the gate themselves. It brings the gate to you when the PR reaches the front.

Sessions talk with Claude Code's `SendMessage`. `ListAgents` shows who is live, and **peer
names** are the addresses. In Walter a peer's name matches its pane and its ticket (`acme-512`).

## A ticket's life

```
/plan picks it ─▶ briefed ─▶ claimed ─▶ implementing ─▶ pr-open ─▶ review ─▶ merge-ready ─▶ merged
                    │           │                                             │
                    │      lost-claim (another session won the race: re-brief) │
                    └──────────────── blocked (any step; the peer says why) ──┘
```

`/iterate` deliberately splits this across **two sessions**. The first stops once PRs are open and
green (Step 5.6). The second picks the PR back up for review → fix → merge (Step 1). Only the second
asks you to merge.

## Where state lives

Nothing important lives only in one session's context. A resumed or successor session rebuilds
its view from these:

| What | Where | Written by |
|---|---|---|
| Who's working a ticket | Jira status + assignee (the claim) | the peer, via `/next` Step 3 |
| PR, CI, review state | GitHub | the peer |
| Per-project config | `<repo>/.claude/iterate.config.md` | `/gear`, then you |
| Board layout (spaces, presets) | `~/.config/walter/spaces.toml` | `/gear`, then you |
| Fleet order for an epic | `~/.local/state/walter/fleets/<EPIC>.json` | orchestrator; Walter reads it to group rows |
| A repo's merge queue | `~/.local/state/walter/landers/<repo>.json` | lander; Walter reads it |
| Decisions that must outlive sessions | `~/.claude/plans/<KEY>-<slug>.md` | `/plans` |
| Unfinished work for the next session | `~/.claude/handoffs/<project>/` | `/handoffs` |
| Ledger | the orchestrator's own output (`/orchestrate status`) | orchestrator; rebuilt from the rows above on resume |

Walter's own files are listed in
[`workstation/docs/architecture.md`](../workstation/docs/architecture.md).

## The rules that make it safe

These hold in every command. [`GUARDRAILS.md`](../GUARDRAILS.md) has the full list, which loads
into every session.

1. **Merges are per PR, on your word.** There is no standing approval. The one exception is a
   repo whose config line says `lander_merge: head-green`. Under it, the lander merges a queued
   PR that passed the evidence gate and is green on its head commit (`/land` Rules), never one the
   repo's `risk_hold` marks as touching a risky path.
2. **Peers claim, nobody pre-assigns.** The claim race is the protection against two sessions on
   one ticket.
3. **One owner per ticket and per PR.** Check the ledger, assignee and open PRs before
   dispatching.
4. **Briefs stand alone.** A peer may be fresh. "As discussed" is a bug.
5. **Stay in your project.** Message only peers you spawned, the repo's lander, or ones the user
   names.

## Glossary

| Term | Meaning |
|---|---|
| **Walter** | The local dashboard plus Herdr board in [`workstation/`](../workstation/). It ranks every session by what it needs from you and lets you reply, merge and spawn from one page. |
| **Herdr** | The terminal multiplexer for agents that Walter drives ([herdr.dev](https://herdr.dev)). |
| **space / pane** | A Herdr workspace (usually one per project) / one terminal in it, running one session. |
| **preset** | A named launch recipe in `spaces.toml` (directory and command) Walter can spawn from. |
| **peer, peer name** | Any other live session, and the name you `SendMessage` it by. |
| **lead / brief** | The one-line first prompt a spawned peer gets, then the full brief sent as a message. A brief can't go through the shell. |
| **claim** | `/next` Step 3's atomic Jira transition. Whoever's transition lands owns the ticket. |
| **tier / parallel-safe** | From `/plan`: tier 0 is ready now. Tickets in the same tier with no links between them can run at once. |
| **MERGE-READY** | A peer's report that its PR is green, mergeable and reviewed, with the evidence attached. |
| **merge gate** | The point where a MERGE-READY PR waits for your go-ahead. |
| **`BEHIND` / catch-up** | GitHub's "branch not up to date". A catch-up merges `main` into the PR, which means a full CI run. The lander exists to keep these to one per landing. |
| **`head-green`** | The one standing merge grant: a config line, never a message (`/land` Rules). |
| **ledger** | The orchestrator's table of ticket → peer → pane → PR → state. |
| **finish-line ledger / promotion** | What an epic still owes after merge (scripts, flags, migrations, release). Kept in its `/plans` file. |
| **`/plan` vs `/plans`** | `/plan` is the live, read-only Jira dependency map. `/plans` holds decisions that persist across sessions. |
| **handoff / succession** | Saving state so a fresh session continues the work (`/handoffs`). Orchestrators and landers hand off to successors the same way. |
| **namespaced wrapper** | `/acme-iterate` and similar, generated by `/gear` on machines with more than one project, so the config is picked by path, not cwd. |
| **Needs you / Waiting on agents / Ready** | Walter's triage bands. A session's `Ask:` line puts it in Needs you. |
| **ctx, shed ladder** | Context size and what to do as it grows. See [`context-cost-strategy.md`](context-cost-strategy.md). |

## Read next

- One story: [`commands/iterate.md`](../commands/iterate.md) (long; read Usage + Working agreement first)
- Claiming and the queue: [`commands/next.md`](../commands/next.md), [`commands/queue.md`](../commands/queue.md), [`commands/plan.md`](../commands/plan.md)
- The fleet: [`commands/orchestrate.md`](../commands/orchestrate.md); the merge queue: [`commands/land.md`](../commands/land.md)
- The board: [`workstation/README.md`](../workstation/README.md), then [`workstation/docs/architecture.md`](../workstation/docs/architecture.md)
- Setting up a new project: [`iterate-setup.md`](iterate-setup.md) and [`templates/iterate.config.md`](../templates/iterate.config.md)
