# Route

A **dispatch planner**. Given a task, decide *how to run it* — the routing decision the model
doesn't make on its own — per the context/cost + delegation strategy
(`claude-skills/docs/context-cost-strategy.md`). Not an intent classifier (Claude Code already
auto-triggers skills from their descriptions); this decides the mechanics *around* the work:
inline vs subagent, which model tier, which of your overlapping tools, and which guardrails to
inject. Plans first, then dispatches on your approval.

## Usage

```
/route <task description>       # emit a dispatch plan for the task, then wait for approval
```

## Instructions

1. **Read the task and produce a plan — do not start work yet.** Output exactly this compact
   block (no preamble, no narration of options you won't pick):

   ```
   Route: <one-line restatement of the task>
   • Vehicle    — <skill:name | command:/name | subagent | inline>  (why in ≤8 words)
   • Placement  — <main thread | subagent | worktree>  (why: reads-heavy → offload; edits verified by reading the diff → inline; edits verified by a green suite → subagent; PR work in a PR-based repo → worktree)
   • Model      — <Haiku | Sonnet | Opus>  (why: task's reasoning depth; if Explore+Sonnet, the override reason)
   • Guardrails — <the 1–2 GUARDRAILS lines this task could trip, or "none apply">
   ```

2. **Decide each field by the doctrine, not by habit:**
   - **Placement** — offload to a subagent when the task means *reading across files to orient*
     (exploration cost accrues in turns before context looks heavy). Keep inline only the few
     files you'll actually edit. When in doubt, offload. **Writes route by how they're
     verified**, not by size: if a green build/test run settles it (codemod, rename sweep, dep
     bump, lint pass, a test file per module) → subagent on Sonnet; if you'd have to read the
     diff to trust it → inline, because the returned summary isn't reviewable and re-reading the
     diff spends back the context. Race-sensitive steps (ticket claims) are always inline.
     Choose **worktree** (→ `/worktree
     <branch>`) for **PR work in a repo with a PR/review workflow** — do it by default there,
     keeping main on the default branch as latest (simultaneity / a second session are the same
     path). A trunk-based repo that commits direct to `main` (e.g. `claude-skills`) needs no
     worktree — just commit. See `docs/parallel-work-strategy.md`.
   - **Model** (cache-read scales with tier — Haiku $0.10/1M, Sonnet $0.30, Opus $0.50):
     - **Haiku** — sweeps, file/symbol search, doc/handoff drafting, mechanical edits.
     - **Sonnet** — multi-file impl, code review, tests, build fixes (the 90% case).
     - **Opus** — architecture, security, complex multi-system debugging (wrong ≈ expensive).
     Judge by the *task's* reasoning depth, not by which agent type is handy. An `Explore`
     dispatch is Haiku unless the Model line states the override reason — "Sonnet because the
     sweep needs judgment about X". Silence means Haiku; carry that reason into the dispatch
     `description` so the transcript records it.
   - **Vehicle** — prefer an existing skill/command when one fits (check the available-skills
     list and `commands/`); fall back to a raw subagent or inline work. Name the specific one.
   - **Guardrails** — scan `claude-skills/GUARDRAILS.md`; name only the lines this task could
     realistically trip.

3. **Stop and wait for approval.** Present the plan and ask the user to confirm, adjust, or
   cancel. Do not dispatch until they green-light it.

4. **On approval, dispatch as planned.** If the route is a subagent, set the model per the plan
   and **prepend the contents of `claude-skills/GUARDRAILS.md`** to the subagent's prompt —
   subagents do not inherit CLAUDE.md, so this is the only path that gets hard stops into a
   fan-out. If inline, just proceed. Relay the subagent's returned summary, not its raw work.

## Notes

- Plan-then-approve is deliberate (Otto-style plan-first). For a route you're sure of, approve
  in one word and move on — the gate is one cheap turn, not a ceremony.
- Pairs with `INTENTION.md`/`GUARDRAILS.md`: the SessionStart hook (`surface-context.sh`)
  surfaces them to the main thread; `/route` is what carries GUARDRAILS into subagents.
- This command is prompt-logic only (no script). Source of truth for the doctrine it applies:
  `docs/context-cost-strategy.md` and the global `CLAUDE.md`.
