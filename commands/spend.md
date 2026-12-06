# Spend

Report the **accurate** running spend for the current session (or a day), summed from the
actual `usage` objects in the transcript JSONL and priced per-model — including a **subagent
rollup** the statusline can't see. Part of the context/cost strategy
(`claude-skills/docs/context-cost-strategy.md`).

This is the on-demand companion to the statusline's live `$` segment. The statusline shows
Claude Code's own `.cost.total_cost_usd` — a **session-cumulative** estimate that includes
subagents and resets to $0 on `/clear` (Claude Code ≥ v2.1.211; older builds accumulated across
`/clear`). `/spend` instead scopes to a **single transcript** (or a day), doing the real
arithmetic over every assistant message and every subagent sidechain — so it answers "what did
*this* transcript cost," which the statusline's whole-session figure can't isolate. (The
statusline `$` is the same number as the built-in `/cost` / `/usage`.)

## Usage

```
/spend              # current session (this project's newest transcript) + its subagents
/spend day          # every transcript in THIS project touched today + subagents
/spend day all      # every transcript across ALL projects touched today (plan-window burn)
```

## Instructions

1. **Run the script in ONE command** — it does all the parsing/pricing. Do not read transcript
   JSONL into this thread (that's the exact context this avoids):

   ```sh
   bash ~/.claude/spend-command.sh          # or: … day   |   … day all
   ```

   Pass the user's scope argument through verbatim (`day`, `day all`). The script prints a
   formatted, colorized breakdown — main thread and subagents on separate lines, per-model
   token counts, and a grand TOTAL.

2. **Relay the output** as-is (it's already formatted for the terminal). Add one line of
   interpretation only if useful — e.g. flag when subagent spend rivals the main thread, or
   when a single session dominates the day.

3. **Frame it honestly.** These are **API-equivalent shadow prices** (the doc's reference
   rates), not a literal bill — on a subscription they proxy how fast the usage window burns.
   Cache-creation is split by TTL (5-min 1.25× vs 1-hour 2×) when the transcript records it.

## Notes

- The live source of truth is `claude-skills/spend-command.sh` (version-controlled; `install.sh`
  symlinks it to `~/.claude/spend-command.sh`, same as the statusline).
- "Current session" = the newest `*.jsonl` in this project's transcript dir. To price a
  specific transcript instead: `bash ~/.claude/spend-command.sh session <path-to.jsonl>`.
- Rates live at the top of the script and mirror `docs/context-cost-strategy.md` §1. Unknown
  models are priced as Opus (conservative).
- **Statusline `$` vs `/spend`:** the statusline `$` (`.cost.total_cost_usd`) is Claude Code's
  **session-cumulative** estimate — it includes subagents and resets to $0 on `/clear`
  (v2.1.211+), but it can't isolate one transcript within a session. `/spend` (no arg) prices
  just the newest transcript, so the two intentionally differ: statusline = whole current
  session, `/spend` session = this transcript. Both count subagent spend.
