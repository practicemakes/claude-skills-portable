# Session Audit

Grade this project's past Claude Code sessions against the context/cost + delegation strategy
(`claude-skills/docs/context-cost-strategy.md`) — a deterministic scorecard summed from the
actual transcript JSONL. The retrospective companion to `/spend`: where `/spend` prices a
session, `/session-audit` asks *was it routed well* — did reads get offloaded, did writes
balloon the main thread, did context dwell above the compact threshold without a compact.

## Usage

```
/session-audit                 # every session in the CURRENT project
/session-audit <project-dir>   # a specific ~/.claude/projects/<slug> dir
/session-audit session <path>  # one transcript file
```

## Instructions

1. **Run the script in ONE command** — it does all the parsing. Do NOT read transcript JSONL
   into this thread (that's the exact context this avoids):

   ```sh
   python3 ~/.claude/session-audit-command.py          # or: … <project-dir>  |  … session <path>
   ```

   Pass any scope argument through verbatim. The script prints a formatted scorecard: a
   per-session table, a flagged-detail section, a payload diagnostic, and totals.

2. **Read the columns:**
   - `dwell` — assistant turns spent with context ≥ the compact threshold (150k). This is the
     headline signal, not peak: a session that sat 400 turns above compact paid the quadratic
     tax 400 times. `1st↑` is the turn it first crossed.
   - `agt` / `sub` — Agent dispatches and subagent transcript files (work offloaded off main).
   - `t/T` — main-thread tool_uses per assistant turn (overall turn density).
   - `0T` / `wide` / `mxB` — the **turn-density** breakdown, which `t/T` alone can't give you:
     `0T` = share of turns that fired **zero** tools (pure text — a full context re-read that
     bought nothing, i.e. the confirm-round-trip tax); `wide` = count of turns that fired **≥2**
     tools (actual batching); `mxB` = widest single batch. A middling `t/T` is ambiguous — high
     `0T` means too much chatter, while low `wide` with a high `tool` count means serial
     one-file-at-a-time reads that should have been one parallel block or a subagent.
   - `fat` — count of tool_results ≥ 6k tokens that landed on the main thread.
   - The `!` flag = dwelled above compact with **zero** offload → prime restructure candidate.

3. **Trust the payload diagnostic.** It prints the largest main-thread tool_results seen across
   all sessions with their tool name. If the biggest MCP/Bash payloads sit under the 6k
   threshold, a "0 fat payloads" verdict is *provably real*, not a detector blind spot. If a
   known-heavy fetch is missing there, the detector — not the session — is wrong.

4. **Relay the table as-is, then add the judgment the numbers can't.** The extraction is
   deterministic; the verdict is not. For each flagged session ask: was the inline read
   *legitimately* cheap, or should it have been a subagent? Did a long write session that
   dwelled above compact warrant a mid-session `/compact` or a `/handoff` split? Was a subagent
   dispatched on the right model tier for its task? Call out the 1–2 sessions most worth
   restructuring next time; don't narrate every row.

## Notes

- Source of truth: `claude-skills/session-audit-command.py` (version-controlled; `install.sh`
  symlinks it to `~/.claude/session-audit-command.py`, same pattern as `/spend`).
- Thresholds (`YELLOW`, `COMPACT`, `FAT_PAYLOAD_TOKENS`) live at the top of the script and
  mirror `docs/context-cost-strategy.md`. Adjust there; both statusline and this stay in sync.
- Deterministic metrics only — no pricing (that's `/spend`) and no verdicts (that's your read
  in step 4). The two are designed to be run together on a session worth reviewing.
- **One API turn ≠ one JSONL record.** Claude Code writes a separate record per content block
  (thinking / text / each `tool_use`) and copies the *same* `usage` dict onto every one of them.
  The script groups by `message.id` so a turn counts once. Any future metric added here must do
  the same — summing usage per record inflates turns, `dwell` and `out` by ~3x and caps every
  observed batch width at 1.
```
