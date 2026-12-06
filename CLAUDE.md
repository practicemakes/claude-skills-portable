# Global CLAUDE.md — Context & Cost Strategy

Source: `CLAUDE.md` in the claude-skills checkout, symlinked to `~/.claude/CLAUDE.md` by
`install.sh`. Loads in **every session, every project** — a token tax on all of them, so keep it
lean: rules only. The evidence behind each rule: `claude-skills/docs/claude-md-evidence.md`;
derivations: `claude-skills/docs/context-cost-strategy.md`.

## The objective — everything below is mechanism serving this
**Maximize merged PRs per binding usage window, subject to context discipline and non-decreasing
code quality.** On a flat plan spend is not a constraint: bursts are fine, breaks are fine,
hitting the cap is fine. The binding window is the rolling 5h one on plans that have it (Pro,
Max), the **week** on Ultra (no 5h limit) — `hooks/window-advisory.py` picks from the plan meter.
That allowance **does not bank**, so undershooting it destroys the remainder — a day that costs
more and ships more is the better day. On a seat the org pays for by usage (Enterprise, API) the
spend is the org's: stay inside the admin's cap. Either way optimize **`$/PR`, never `$/day`**;
treat subagent fan-out as a throughput multiplier, not thrift. The constraints are what make this
safe, so they get measured (`docs/context-cost-strategy.md` §0–0a) — and when scaling breaks one,
it breaks it by silently dropping a *manual step*. Fix the gate, don't slow down.

## Context is a per-turn tax
The API is stateless: every turn re-reads the whole conversation (cached ~0.1× the input rate —
cheap, not free). Cost per turn scales with context, so long sessions grow ~quadratically.

## Two dials — stop on context, not on spend
**`ctx`** is the *mechanics* dial: it degrades attention and drives the quadratic tax, so it
alone gates "stop and restructure." **`$` / `/spend`** is the *budget* dial — high spend with a
lean `ctx` is the *desired* fan-out state, not a reason to restructure. Shed against `ctx`/`⟳`;
read cost only to audit whether routing is wasteful.
- **1M-window (Opus/Sonnet):** green < 100k, yellow ≥ 100k, `⚠` compact by ~150k, `⚠ handoff` at
  250k (the shed-ladder has failed by then) — cost and attention, not window. Judge by the token
  count, never the % of the window.
- **200K-window (Haiku):** compact by ~120–150k — near the wall.

## When context gets heavy — in order of preference
1. **Subagent** bounded exploration → own window, returns a small summary; the token-heavy middle
   never enters, or re-loads into, this thread. A cost lever, not just speed.
2. **/compact** when the task is continuous and the early trail is spent. Lossy; invalidates the
   cache — not frequently, not mid-precise-refactor.
3. **New session** when pivoting to a different task.
4. **Let it ride** when you still need exact earlier detail — offload *future* reads instead.

## Turns matter
Fewer, denser turns are cheaper. `⟳` tracks turns (yellow ≥30, red ≥75, both context-gated) — the
alarm is **turns × context**, so two reds → shed context. `$` (session-cumulative, includes
subagents) catches wasteful routing — Opus on a mechanical sweep, fat summaries landing back here.
`/spend` scopes to one transcript or day; `/session-audit` grades how a session was routed.

**`Bash` is the unbatched mass** — three in four `Bash` calls ride alone, and each solo call buys
one tool result for one full-context re-read.
- **Two shell commands neither of which reads the other's output go in one block** — `git status`
  + `git diff`, two greps, `gh pr view` + `gh pr checks`. Chain with `;` when they're one thought.
- **Edits are independent by construction.** `old_string` must be unique, so no two edits in a
  group can interfere. If you know the next edit site before making the current one, they ship in
  the same block; the verifying build runs once after the group, never once per edit.
- The counter-case is real but narrow: batch only what you'd have run *anyway*. A speculative
  second command you'd have skipped after seeing the first result is not a saving.
- `hooks/bash-batch-press.py` adds one line after 3 solo read-only lookups in a row.

## Waiting on CI: one waiter, backgrounded
`~/.claude/bin/ci-wait <pr>` with `run_in_background: true`, then end the turn — it exits the
moment the base branch's *required* checks are decided (previews/smoke only noted; `--all` waits
on every check) and the harness wakes you with its one-line verdict. A subagent runs it in the
foreground (`--max 9`, Bash timeout 600000). Never hand-roll a `sleep` + `gh` loop;
`hooks/ci-wait-guard.py` denies them.
**Only below yellow.** At ≥100k, or after several tasks, the open PR *is* the handoff: don't
start the waiter — tell the user to run the repo's iterate command in a fresh session, and stop.
`hooks/pr-open-press.sh` presses this on the PR-open call.

## Explore in a subagent from the start
Exploration burns *turns* long before context looks heavy; a subagent holds down `⟳` and `ctx` at
once. Reserve direct reads for the few files you'll actually edit.

**Writes stay inline — one exception.** Dispatch an edit only when a green build/test run is
sufficient verification of it (codemods, renames across many files, dep bumps, formatter/lint
sweeps, a test file per module) — those go to Sonnet. If you'd have to *read the diff* to trust
it, write it here: a summary of a code change is not the code change, and re-reading the returned
diff pays back the context you were saving. Failure is asymmetric — a bad sweep costs a
re-search, a bad edit costs a review you didn't know you owed.

## Match the subagent's model to the task
Set the model *per dispatch* — the tool does **not** infer it; omitting `model` inherits this
thread's (usually Opus). **Every `Explore` dispatch passes `model: "haiku"`.** Sonnet on an
`Explore` is an *override*, not a second default — it takes a one-clause reason in the dispatch
`description` (`"sonnet: ..."`) so the transcript records why; no reason written → Haiku.
**Haiku:** sweeps, file/symbol search, doc and handoff drafting, mechanical edits. **Sonnet:**
multi-file impl, code review, tests, build fixes — the 90% case. **Opus:** architecture,
security, multi-system debugging — where a wrong conclusion is expensive. An explicit
`model: "opus"` takes the same one-clause reason (`"opus: ..."`); no reason written → Sonnet.
`hooks/agent-model-guard.py` denies a dispatch that breaks this. The reason is per dispatch, not
inherited from a plan: Opus pinned for one hard review doesn't carry to later plain ones. Judge
by the *task's* reasoning depth, not the agent type. `fork` ignores the override and carries full
context — reserve it for subtasks that need the conversation.

## Tool payloads are the priciest per-turn tax
A payload costs **size × the turns it survives** — an 8k result at turn 5 of 150 outcosts a 30k
result at turn 148. Fetch narrow, fetch late, and subagent bulky fetches so raw payloads never
land here.
- **`Read` is the biggest measured offender.** Grep to a line range, then `offset`/`limit`. Never
  Read an image or blob into a *code* session; in visual work reading the frame is the task.
  Never re-read a file you already have.
- **A doc-shaped skill goes to a subagent — never load one here**; it rides every later turn. The
  giveaway is that you want one fact from it: dispatch, ask, take back the answer.
- **Atlassian** search cost is result **count**, not field width (`maxResults` floors at 50), so
  every JQL sweep goes to a haiku subagent; a PreToolUse hook denies them on the main thread.
- **List PRs with `gh pr list --json <fields> --limit N`**, never a GitHub MCP list tool — it has
  no field projection and returns full PR bodies.

## The cheapest sufficient record
A finding surfaced mid-work does **not** default to a ticket. Tickets cost no context but tax the
backlog; memories are permanent floor tokens (`docs/session-floor-history.md`); an inline fix is
free once you're already in the code. In order:
1. **Exploitable in prod now?** Escalate or fix — a backlog entry understates it.
2. **Second instance of a pattern this run?** File the *pattern* once with instances as a
   checklist; never one ticket per symptom.
3. **Fixable in the PR you're in, without widening review scope?** Fix it, note it in the PR body.
4. **Someone outside this PR must act?** Ticket — that is the ticket condition.
5. **Otherwise** — a comment at the site, or nothing. Search first; a duplicate is worse than no
   ticket.

**Memory indexes are the one floor item that grows on its own.** A `MEMORY.md` line is permanent
rent. Keep a ticket listed only while something is open — a pending flip, an unfiled gap, a
pattern current work copies; move shipped ones to `memory/archive/`, since Jira and git already
record them. Lessons outlive tickets: put those in `reference_*` files.

## Code comments: why, briefly, once
A wrong comment costs more than a missing one: LLMs follow it over the code, and drift is real.
An accurate *why* still earns its place. Evidence and sources: `docs/code-comments.md`.
- **Delete** restatement (name + signature already say it), changelog ("previously", "changed X
  to Y" — git has it), plans ("once N lands"), and a comment patching unclear code — rename instead.
- **Keep** rationale and rejected alternatives, workarounds and non-idiomatic code, a caller's
  contract (what, not how), and links to the spec or source that explains it.
- **One owner per rationale.** Explain it once, at the declaration that enforces it; other sites
  get a one-line pointer. The same paragraph in two files drifts in two places.
- **Budget 1–3 lines.** A longer block must name the wrong change it stops; background goes in
  the PR body, which nobody has to keep true.
- **The review test:** comment what a reviewer would otherwise ask about, nothing else.
A repo's own `CLAUDE.md` adds examples and guards; it doesn't restate these.

## Parallel work has two axes
Subagent fan-out isolates *context*; **git worktrees** isolate the *filesystem*. Read/explore →
**subagent**. **PR work in a repo with a PR/review workflow** → **offer `/worktree <branch>` by
default**, keeping the primary checkout on the default branch as latest; simultaneity and
second-session are the same path. A **trunk-based repo that commits direct to `main`** (e.g. this
`claude-skills` repo) → **just commit to main, no worktree or branch**. Decision tree and setup:
`docs/parallel-work-strategy.md`.

## Handoffs
Long/unfinished work: `/handoffs create` saves state to `~/.claude/handoffs/<project>/`; next
session `/handoffs` lists open ones (all projects) and `/handoffs continue` resumes the newest. A
`SessionStart` hook surfaces open handoffs automatically. Plan files go in `~/.claude/plans/`, never
the repo, even where a `docs/plans/` folder exists, unless asked for a committed design doc.
