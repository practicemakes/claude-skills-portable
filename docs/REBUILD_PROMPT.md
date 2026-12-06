# Rebuild Prompt — Portable Context/Cost Doctrine

> Paste everything below the line into a fresh Claude Code (or Claude.ai) session to
> regenerate the **project-agnostic** layer of this repo from scratch: the context/cost
> strategy, the MCP cost discipline, the statusline, the hooks, and the handoff/spend/audit
> scaffolding.
>
> **What this prompt does NOT rebuild:** the *project knowledge* inside the `pm-*` and `rmm-*`
> commands — the Acme entity hierarchy, Liquibase conventions, Northwind's
> Firebase/Redux internals. Those can only be regenerated against those live codebases; no
> prompt can invent them faithfully. It **does** rebuild the story-loop *machinery* those
> commands wrap (`/iterate`, `/next` — deliverables 17–18), which is project-agnostic and
> parameterized by a per-project config file. This prompt reproduces the *portable IP*: the
> doctrine and the machinery that enforces it.
>
> The prompt below is **spec-bearing**: it carries the actual numbers, the mechanism, and the
> rules as hard invariants. Do not let the model re-derive or "improve" them — they are
> calibrated against real transcript evidence. If pricing or the model lineup changes, update
> the invariants in this file, not the model's guesses.

---

You are rebuilding the portable, project-agnostic layer of a Claude Code configuration repo.
Produce the files listed under **Deliverables**. The **Invariants** are ground truth — encode
them exactly; do not soften, round, or "modernize" them. Match the terse, load-bearing tone of
a file that is a token tax on every session: no filler, every line earns its place.

## Core thesis (the one idea everything follows from)

The Messages API is **stateless**: every turn resends the entire conversation so far as input.
So the cost driver in an agent session is not any single message — it is that **the whole
context is re-read on every turn.** Prompt caching softens this (cache read ≈ 0.1× input rate)
but does not remove it. Therefore cost per turn is roughly linear in context size, and
**cumulative session cost grows ~quadratically** as context fills and turns accumulate. Keeping
context lean is the master lever. Every rule below is a corollary.

## Invariants — encode these exactly

### Pricing & cache mechanics
- Cache **read** ≈ 0.1× input rate. Cache **write** ≈ 1.25× (5-min TTL) or 2× (1-hour TTL),
  charged only on the new increment. Output at full rate.
- Per-1M rates to use in tables: Opus 4.8 — input $5, cache-read $0.50. Sonnet 5 — input $3,
  cache-read $0.30. Haiku 4.5 — input $1, cache-read $0.10.
- Worked example that must appear: a real turn re-read 394,395 tokens (cache hit, 0.1× rate)
  while only 2 tokens were genuinely new. Over ~40 turns, a 150k Opus context costs ~$3 *just
  to re-carry it*, before any output. This $3/40-turn/150k figure is the anchor for the
  statusline's red thresholds — keep them consistent.

### Per-model compaction thresholds
Two forces set the "shed context" line and pull opposite ways: **cost** scales with input rate
(a cheaper model tolerates more context), while **window headroom** hits a wall in absolute
tokens (Haiku's 200K fills far sooner than Opus/Sonnet's 1M).
- Opus 4.8 (1M window): green < 100k, yellow ≥ 100k, compact ~150k. Driver: cost + attention,
  *not* window (150k = 15% of a 1M window).
- Sonnet 5 (1M window): compact ~150–200k. Cost ~60% of Opus; attention still argues ~150k.
- Haiku 4.5 (200K window): compact ~120–150k. Driver: **window** — 150k is 75% full.
- **On 1M windows judge by token count, not percentage.** 150k reads as a harmless 15% but is
  where cost and attention bite. Color the statusline by token count for exactly this reason.

### The two-dial distinction (do not conflate — this is the most-corrected rule)
- **Stop dial = main-thread mechanics:** `ctx` (context size) and `⟳` (turns in the current
  transcript). These gate stop/compact/subagent. They drive the quadratic tax and degrade
  attention.
- **Budget dial = cumulative cost:** the `$` segment / `/spend`. A spend/efficiency question,
  **not a stop signal.**
- The asymmetry that matters: **high budget with a lean `ctx` is the *desired* fan-out state**
  (you offloaded exploration to subagents) — it must never trigger a restructure. The worse
  position is low spend + bloated `ctx`. So gate restructuring on `ctx`/`⟳`; use the budget
  dial only to *audit routing* (Opus where Haiku would do; fat summaries returning to the
  parent — the latter also shows as `ctx` growth, which is how you catch it).

### The `$` (session cost) semantics — get these exactly right
- Source: Claude Code's `.cost.total_cost_usd` from the statusline payload — the client-side
  estimate `/cost` and `/usage` report (output + cache-creation + cache-read + input).
- It **includes subagent spend.** It is **session-cumulative.** It **resets to $0 on `/clear`**
  (Claude Code ≥ v2.1.211; older builds accumulated across `/clear` for the process lifetime),
  **survives `/compact`**, and **carries forward on resume**. It is an estimate, not a bill.
- `/spend` is the narrower scope: per-transcript or per-day, summed from actual transcript
  `usage` per-model, rolling up sidechains. Frame it as the "what did *this* cost" tool, NOT as
  "the only subagent-inclusive number" (the `$` is already subagent-inclusive).

### Subagents as a cost lever (not just parallelism)
- There is **no "subagent" field in the API `usage` object** (keys: `input_tokens`,
  `output_tokens`, `cache_creation`, `cache_read`, `iterations`, `server_tool_use` — where
  `iterations` is the server-tool/fallback breakdown, *not* subagents). Subagents are separate
  transcripts (`agent-*.jsonl`, `isSidechain: true`), each with its own cache-read tax in its
  own window.
- If 100k of carried context is old exploration, you pay `100k × $0.50/1M = $0.05` on Opus
  **every parent turn** to keep carrying it. Offload it to a subagent and you pay it **once**,
  in the subagent's window; the parent only ingests a small summary.
- Caveats: subagents have their own internal quadratic cost (they win for *bounded* work
  returning a *small* conclusion, not work that itself balloons); a `fork` subagent inherits
  the parent's full context (and ignores per-spawn model overrides), so reserve it for subtasks
  that genuinely need the conversation; delegating a search means keeping the conclusion, not
  redoing it inline.
- **Match model to task, set per dispatch.** Haiku ($0.10/1M): file/symbol sweeps, "where is
  X", greps, doc/handoff drafting, mechanical single-file edits. Sonnet ($0.30/1M): multi-file
  implementation, code/PR review, tests, build fixes — the 90% default. Opus ($0.50/1M):
  architecture, security, complex multi-system debugging — where a wrong conclusion is
  expensive. Judge by the *task's* reasoning depth, not the agent type.

### Decision order when context gets heavy (prefer earlier — they prevent bloat)
1. **Subagent** bounded exploration → runs in its own window, returns a small summary; the
   token-heavy intermediate never enters or re-loads into this thread.
2. **/compact** when the task is continuous and the early trail is spent. Lossy (drops verbatim
   detail — file contents, exact errors, line numbers) and **invalidates the prompt cache**
   (next turn pays a full cache-write) — so don't do it frequently or mid-precise-refactor.
3. **New session** (`/clear` + restate, or a handoff) when pivoting to a different task.
4. **Let it ride** when you still need exact earlier detail — offload *future* exploration to
   subagents instead of compacting away what you need.

### Turns matter
Each turn re-reads the full context, so fewer, denser turns are cheaper. Batch independent tool
calls into one turn; act when you have enough rather than round-tripping to confirm. A 10-turn
exchange over a 200k context costs ~2× a 5-turn exchange over the same context.

### MCP is the priciest per-turn tax
Tool responses get re-read every turn. Three rules: **fetch narrow** (only the fields you need),
**fetch late** (search to narrow, then one full fetch), **subagent bulky fetches** so raw
payloads never land in the main thread. Name the Atlassian MCP as the canonical offender (ADF +
full-field + metadata dumps) and write a short case study explaining *why* it dominates token
usage and how to keep it cheap.

### Parallel work has two axes
Subagent fan-out isolates **context**; git **worktrees** isolate the **filesystem**. Decision
tree: read/explore → a subagent. PR work in a repo with a PR/review workflow → a worktree per PR
(keep the primary checkout on the default branch as latest). A trunk-based repo that commits
direct to `main` → just commit to main, no worktree/branch.

## Deliverables

Produce each file. Keep the always-loaded ones (`CLAUDE.md`, `GUARDRAILS.md`, `INTENTION.md`)
ruthlessly lean — they are a token tax on every session.

1. **`CLAUDE.md`** — the condensed, always-loaded ruleset (~80 lines). Symlinked to
   `~/.claude/CLAUDE.md` by the installer, so it loads in every session of every project. State
   the per-turn-tax thesis, the two-dial stop/budget distinction, per-model thresholds, the
   heavy-context decision order, "turns matter," the MCP payload rule, the two-axes parallel
   rule, and a pointer to the full rationale doc. Link out; don't inline the derivations.

2. **`docs/context-cost-strategy.md`** — the full rationale (~280 lines) behind CLAUDE.md.
   Sections: (1) the per-turn tax mechanism with the real `usage` object and the per-model tax
   table; (2) per-model thresholds with the two opposing forces; (3) turns matter; (4)
   heavy-context decision order with compact-friendly vs compact-risky task lists; (5) subagents
   as a cost lever with the model-to-task table; (6) the handoff protocol with a template; (7)
   statusline thresholds as reference; (8) a self-assessment section with a dated **revision
   log** (this doc is a living calibration, not gospel).

3. **`docs/atlassian-mcp-cost.md`** — the MCP case study (~110 lines): why the Atlassian MCP
   dominates token usage (ADF verbosity, full-field fetches, metadata dumps) and the
   fetch-narrow / fetch-late / subagent-the-payload remedies with concrete before/after.

4. **`docs/parallel-work-strategy.md`** — the two-axes doc (~95 lines): subagent context
   isolation vs. worktree filesystem isolation, the decision tree, and painless worktree setup.

5. **`docs/mcp-servers.md`** — a reference table of the MCP servers in use (scope: global vs.
   project; one line each on what it does and its cost profile).

6. **`statusline-command.sh`** — a shell statusline reading Claude Code's JSON payload on stdin.
   It must: **print and color the context readout by token count** (green < 100k · yellow ≥ 100k ·
   red ≥ 150k or ≥ 85% of window `⚠`, and a second tier at ≥ 250k rendering `⚠ handoff` in words —
   set the escalation at 250k, not at the compact line, because a large share of sessions that
   cross the compact line are about to end anyway) — print the *tokens*, never the percentage,
   because 150k on a 1M window renders as a harmless-looking 15% and the glyph would then
   contradict its own color; show a **turn counter** `N⟳` (count of non-sidechain assistant
   messages in the current transcript), colored on the same scale but **context-gated**
   (green < 30; yellow ≥ 30 *and* ctx ≥ 60k/30%; red ≥ 75 *and* ctx ≥ 130k/60%) so high turns
   over a tiny context stay green; show a **session cost** segment `$N.NN` from
   `.cost.total_cost_usd` **dim and uncolored** — it is a cumulative counter that only rises, so
   any fixed threshold saturates into wallpaper, and a red budget dial contradicts the "high
   spend + lean ctx is the desired fan-out state" rule above. Add a `⑃N` marker counting the subagent transcripts this session spawned
   (a count, not a boolean — the boolean correlates with *big* sessions rather than well-routed
   ones, so it restates what the context readout already says) — detected by globbing `<transcript-stem>/subagents/*.jsonl`,
   **not** by grepping the parent for `"isSidechain":true`, which never matches because subagent
   records are written to that sibling directory rather than inlined. **Invert that marker when
   the count is zero**: if the context segment is red and nothing has been dispatched, render a
   red `⑃0` instead — an alarm for the *absence* of fan-out, which is the state worth
   interrupting (a badge that only lights up on good behavior cannot prompt the behavior). Gate
   it on the context segment's own color, not a second copy of the threshold, so it tracks the
   red line by construction. Keep it silent when no context data is available. Provide a `~$` proxy
   fallback (turns × ctx × cache-read rate) when `.cost` is absent. Exclude subagent turns from
   the turn count. Abbreviate the **model** to family-initial + version (`Opus 4.8` → `O4.8`) and
   color it by *surprise* — muted when it's whatever you run by default, bold otherwise — so the
   slot catches a wrong-tier session instead of restating the default every render.
   For de-emphasised segments use a **fixed mid-gray** (256-color 244), not SGR 2 (DIM): DIM is
   relative to the theme foreground, so it can vanish on a light theme, and some terminals drop it
   entirely — which would silently restore the emphasis you were trying to remove.
   Set every threshold against *your own* transcript distribution, not intuition: an alarm placed
   at the median session fires half the time and teaches you to ignore the bar. In the
   **git segment**, collapse a `/next`-style branch — and the worktree's own directory name — to
   the leading **Jira story key**, matching `^[A-Z][A-Z0-9]*-[0-9]+([-/]|$)`: the convention is
   `{KEY}-<slug>` (a `/` would make git store the branch as a directory), with `/` still accepted
   so older slash branches render; uppercase-only keeps `release-2/foo` intact. Drop the key from the git
   segment when the directory segment already ends in it. Dirty flags are `+`/`!`/`?`/`⇡`/`⇣` —
   no stash flag: it's long-lived, never actionable, and costs a `git rev-parse` per render.
   Finally, show the **claimed story** even when the cwd can't reveal it: under `/acme-iterate` the
   session's cwd stays in the main checkout (a Bash `cd` does not move it — `.cwd` is constant
   across every transcript) while the work happens in `<repo>-worktrees/<KEY>-<slug>`. Recover
   the key from `worktrees/<KEY>` paths in the transcript, in the **same awk pass** as the turn
   count, and take the **most frequent** key — a trailing `git worktree list` dump names sibling
   stories once each and defeats a last-wins rule. Suppress it when the cwd already shows a key.
   Record that key's **full worktree path** in the same pass, and when cwd is not itself inside a
   worktree, run the status call against that path instead (`git -C <worktree>` — still one fork,
   just a different target). Without this the segment answers about the main checkout while the
   edits land in the worktree, and reports a green "clean" tick over a dirty tree — a false
   all-clear, which is worse than a stale flag. **Guard it with a prefix match against cwd** so
   only a worktree *of this repo* can retarget the segment: transcripts routinely mention other
   repositories' worktree paths (a `git worktree list`, an `ls` of a sibling checkout), and an
   unguarded rule will happily report another project's branch and dirty state. Apply the same
   guard to the claimed-story segment, for the same reason. Fall back to cwd if the path no longer
   exists — a pruned worktree should not blank the segment.

7. **`spend-command.sh`** + **`commands/spend.md`** — `/spend [day|day all]`: sum actual
   transcript `usage` per-model (including subagent rollup the statusline `$` shows but can't
   itemize), scoped to one transcript or a day. Shadow prices, not a bill. The `.md` is a thin
   frontend; the logic lives in the `.sh`.

8. **`commands/handoffs.md`** — `/handoffs [create|here|continue <slug>|clean]`. Handoffs are
   addressed by **slug only** — never by a rendered row number, which shifts on every
   create/delete/resolve and fails *open* (a stale ordinal silently hits a different real
   handoff). No arg lists open
   handoffs across all projects with age; `create [task]` writes a tight state snapshot to
   `~/.claude/handoffs/<project>/YYYY-MM-DD-<slug>.md`; `continue` resumes the newest open;
   `clean` sweeps. **Never auto-deletes** — surfaces consumed/stale (>7d) for the human to
   decide. Pickup marks `status: consumed`. Use the handoff template from deliverable 2.

9. **`hooks/surface-handoffs.sh`** — a `SessionStart` hook printing open handoffs for the
   current project into session context.

10. **`hooks/surface-context.sh`** — a `SessionStart` hook surfacing `GUARDRAILS.md` and
    `INTENTION.md` into session context.

11. **`GUARDRAILS.md`** — hard-stop refusals injected into every session and every fan-out
    worker: never merge unprompted; no force-push to shared branches; confirm before
    destructive/irreversible ops; confirm before production-impacting actions; nothing leaves
    the machine without a green light; never commit secrets; read before you overwrite/delete.

12. **`INTENTION.md`** — a tiny editable "current focus" file surfaced at session start; stays
    silent when empty; instruct absolute dates, not relative.

13. **`commands/session-audit.md`** (+ backing script) — grade a past session against this
    doctrine: was context shed at the right time, were subagents used for bounded exploration,
    was the model matched to the task, were MCP payloads kept narrow.

14. **`commands/route.md`** — a dispatch planner: given a task, decide how to run it (inline vs.
    subagent vs. worktree; which model tier) per the levers above.

15. **`commands/worktree.md`** + **`hooks/worktree-setup.sh`** — `/worktree <branch>`: create a
    usable git worktree in seconds (symlink `node_modules`, copy decrypted secrets — no reinstall
    or GPG round-trip), keeping the primary checkout on the default branch.

16. **`install.sh`** / **`uninstall.sh`** — symlink `commands/*.md` into `~/.claude/commands/`,
    symlink this repo's `CLAUDE.md` to `~/.claude/CLAUDE.md` only where none exists (never move,
    rename or overwrite a user's own file or symlink; `bin/link-claude-md`), wire the `SessionStart` hooks into
    `~/.claude/settings.json` (print the snippet if not auto-wiring), and set up
    `~/.claude/handoffs/`. Uninstall reverses it.

17. **`commands/next.md`** — `/next [epic-or-story-key]`: claim the next unstarted, unblocked
    story so parallel agents don't collide. **The lock is a Jira status transition** — Jira
    transitions are an atomic compare-and-swap on the server, so when agent A applies
    `To Do → In Progress`, that transition is no longer valid *from* In Progress and agent B's
    attempt fails, telling B it lost the race. The branch is the workspace, not the lock. Query
    by `statusCategory`, never named statuses; resolve transition IDs at runtime, never hardcode
    them. Skip candidates with an unresolved `is blocked by` link. Assignee is a human-visible
    marker only (all agents may share one Jira user). Document the dead-claim recovery path:
    In Progress + no open PR + no commits beyond trunk is a strong stale signal, but never
    silently steal an active claim.

18. **`commands/iterate.md`** + **`templates/iterate.config.md`** — `/iterate [pr…] [key]`: the
    front-to-back story loop in 14 steps — resolve state → attach workspace → claim (defers to
    deliverable 17) → worktree → implement → gather context → load review memory → trigger review
    → poll → cross-reference standards → classify → report → apply fixes + update memory → merge
    and close. **The command is project-agnostic and never edited per project**; all specifics
    (repos, ticket prefix, verify commands, file domains, anti-patterns, review bot, deploy flow)
    live in `<project>/.claude/iterate.config.md`. Required properties:
    - **Review-bot discovery at setup.** Do not assume the bot is Claude — inspect recent merged
      PRs and `.github/workflows/` to find the reviewing bot login, whether it runs on push or
      needs a trigger comment, and record it. If none exists, record `review_bot: none` and fall
      back to a local reviewer subagent over the diff. A blank field must never cause a 10-minute
      poll against a bot that isn't installed.
    - **Review memory** (`review-memory.json`, per project): track `timesRaised`/`timesAccepted`
      per pattern; downgrade a finding one level when `acceptanceRate < 0.40`, **never** for
      Critical or High. This is what stops the loop re-litigating nits the human always dismisses.
    - **Diff-aware re-review**: session state in `iterate-session-<key>.json`; on iteration 2+
      only analyze files changed since, tag findings `[NEW]`/`[CARRIED]`, and always lead the
      report with "Resolved This Iteration" so progress is visible.
    - **Propose-then-approve at every mutation** — plan, diff, fixes, merge, and worktree
      teardown are all real stops.
    - Close-out must print what the merge did *not* achieve (merged ≠ deployed).

## Style constraints
- Terse and load-bearing. These files are read on every turn or every session — filler is a
  recurring tax.
- Prefer tables for thresholds and model/task mappings.
- Every rule states its *why* in one clause; the doctrine is only durable if the reasoning
  travels with it.
- When two numbers could drift (e.g. the statusline red line and the $3/40-turn anchor), tie
  them explicitly so a future edit keeps them consistent.
