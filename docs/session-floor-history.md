# Session Floor — Measurement History

The running record of what the session floor has cost over time, what moved it, and what
*didn't*. The mechanism and the current numbers live in
[context-cost-strategy.md §1](context-cost-strategy.md#the-session-floor--what-you-pay-before-turn-1);
this file is the audit trail behind them, so a future session can tell a measured number from a
guess without re-running the experiments.

**Floor** = system prompt + built-in tool schemas + skill/agent listings + each connected MCP
server's instruction block + `CLAUDE.md` + the auto-memory index + `SessionStart` hook output.
It is re-read on every turn, including the cheapest one in the session.

---

## Timeline (claude-skills, the reference project)

| Date | Floor | What changed |
|---|---:|---|
| 2026-07-05 | ~31.7k | earliest reading; no config record |
| 2026-07-24 17:32 | 43,105 | CC 2.1.218, Opus 4.8 |
| 2026-07-24 19:54 | 47,707 | CC 2.1.219, Opus 5 |
| 2026-07-25 | 44,214 | baseline before the cleanup |
| 2026-07-26 01:13 | 44,336 | after unlinking 68 third-party skills |
| 2026-07-26 01:40 | 35,921 | after CC 2.1.220 + MCP prune |
| 2026-07-26 02:20 | **23,508** | after `disableWorkflows` + `disableArtifact` + connectors |
| 2026-07-27 03:34 | 23,670 | drift begins; no config change |
| 2026-07-28 03:11 | 24,779 | drift continues |
| 2026-07-28 19:45 | 26,063 | drift peak — +2,555 (+10.9%) in 2.5 days |
| 2026-07-28 20:30 | **24,514** | after `skillListingMaxDescChars: 100` (−1,549) |
| 2026-08-02 15:55 | **24,603** | no config change — the drift stopped (+89 in 5 days) |
| 2026-12-05 | 34,618 | CC 2.1.337, Opus 5.5; plain session, 14 handoffs surfaced |
| 2026-12-05 | 33,327 | isolated run after archiving 52 resolved/stale handoffs (−~1.3k) |
| 2026-12-05 | **33,191** | after disabling the claude.ai Slack connector in every project (−136) |

## The 2026-12-05 re-measurement — +8.6k since August

Approximate, from the first turn's attachments at ~4 chars/tok, not A/B: global `CLAUDE.md` 7,218
→ 12,559 chars (~+1.3k); 24 synced claude.ai plugin skills (`atlassian:*`, `anthropic-skills:*`)
~0.8k of listing; the startup hook output ~2.8k before the handoff archive. The rest is unattributed —
likely Claude Code's own growth.

- **Synced claude.ai plugins can't be turned off from settings.** Both
  `enabledPlugins: {"<name>@synced": false}` and `syncClaudeAiPlugins: false`, passed with
  `--settings`, left the floor and the 24 listed skills unchanged. Untested: `/plugin` in a live
  session, or the claude.ai account settings. At ~0.8k it's not worth chasing.
- **A deferred MCP connector costs almost nothing.** Slack's 21 tools only add their names to the
  list of tools Claude Code loads on demand, so disabling it saved just 136 tokens. Disable a
  connector because you don't use it, not to save context.
- Memory indexes (~tokens, 08-02 → now): northwind 1,562 → **~4,200**, acme-backend 2,951 →
  **~3,900**, acme-frontend 1,038 → **~2,400**, claude-skills 1,034 → ~930. The trim still
  doesn't hold.

Same-day 07-26 readings for the other three projects, before → after: northwind 49.7k → **29.6k**,
acme-frontend ~50k → **27.0k**, acme-backend 52.1k → **30.6k**.

## The 2026-07-28 drift, attributed

23,508 → 26,063 = **+2,555 (+10.9%)** over 2.5 days, with Claude Code pinned at 2.1.220, the same
model, and no MCP or settings change. Readings are from plain sessions only (a slash-command
session carries the command body — see the traps below); the 26,063 endpoint is an isolated
`testsock` run, and this session's own floor agreed at 26,090.

| Cause | Tokens | How it was measured |
|---|---:|---|
| `CLAUDE.md` growth, 4,553 → 7,218 chars over 6 commits | ~+667 | arithmetic at the measured 4.0 chars/tok, not an A/B |
| 4 new commands in the listing (`/gear`, `/plan`, `/acme-plan`, `/northwind-plan`) | ~+80 | estimate |
| `MEMORY.md` here, 10 files | ~+48 | arithmetic |
| **unattributed** | **~+1,760** | nothing we changed explains it |

The unattributed ~1.76k is the open question below re-opening, on the same shape as Jul 5 → Jul
24: Claude Code's own surface growing between releases, without a release.

**A prose pass on `CLAUDE.md` is no longer a lever.** The growth was six commits of *new
load-bearing rules*, not fat. A full rewrite pass on 2026-07-28 reclaimed ~340 chars (~85 tokens)
and was spent immediately on one new rule worth more than it costs. Treat ~1,800 tokens as this
file's floor at its current rule count; to shrink it you have to delete a rule, not a sentence.

## The memory-index regression (2026-07-26 → 07-28)

`acme-backend`'s index went **33 files / 1,746 tokens → 56 files / ~3,300** in two days — a
larger regression than the entire claude-skills drift, on every turn of every session in that
repo. Eleven new files in 48 hours, nearly all per-ticket `project_acme2xx_*` entries recording
work that had already shipped.

Trimmed 2026-07-28 to **8,262 chars (~2,065 tokens), −1,235**, by moving 14 shipped-and-verified
tickets to `memory/archive/` and collapsing the rest. Nothing was deleted; every surviving link
resolves and no top-level file was left unlinked (an unlinked file is recall-invisible, which is
the actual failure mode to check for after a trim).

The rule this produced now lives in the global `CLAUDE.md`: **a ticket keeps an index line only
while something is open** — a pending flip, an unfiled gap, a pattern current work copies. Jira
and git already record what shipped. Lessons outlive tickets and belong in `reference_*` files.

The same trim on the other two project indexes, same day:

| Repo | Before | After | Saved | Archived |
|---|---:|---:|---:|---:|
| acme-backend | ~3,300 | ~2,065 | **−1,235** | 14 files |
| northwind | ~1,604 | ~1,380 | −224 | 7 files |
| acme-frontend | ~1,242 | ~1,027 | −215 | 0 (extracted 1) |

**The size of the win is set by how many per-ticket status entries the index accumulated, not by
how many files the repo has.** `acme-backend` had 56 files and paid 1,235 tokens for entries
like "DONE, merged, PR#99"; `northwind` had 39 files but most were *recipes* — how to re-key a
duplicated auth0 identity, which addresses stall KYC — which stay. `acme-frontend` had almost
no ticket status at all; its win came from a different shape, ~900 chars of inline architecture
prose sitting in the index instead of behind a one-line pointer. Inline prose in `MEMORY.md` is
the second failure mode: the index should be links, not content.

**Check status in Jira before archiving, not the memory's own text.** Six northwind entries
described themselves as merged or resolved; JQL showed NW-23 and NW-37 still `To Do` and
NW-43 only `Code Complete`. One JQL call across 24 keys settled it — and the reverse case
matters more: NW-54, NW-35 and NW-31 are all `Done`, but each carries a manual ops recipe
that outlives the fix. **Archive the status, keep the recipe.**

(That JQL call also blew its own payload budget — `fields: ["status"]` came back as 134k
characters and had to be `jq`'d off disk, which is the [atlassian-mcp-cost.md](atlassian-mcp-cost.md)
thesis reproducing itself inside the cleanup meant to fix the floor.)

## The 2026-08-02 re-measurement — the drift stopped

**24,514 → 24,603, +89 tokens in 5 days**, against +2,555 in the 2.5 days before it. Isolated
`testsock` run, CC still 2.1.220, same settings. The open question below stays open but currently
answers *no*.

It is better than flat, because the controllable side *grew* underneath it: `CLAUDE.md` 7,987 →
8,682 chars (~+174 tok, five commits of new rules) and this repo's memory index 10 → 14 files
(~+222 tok). ~400 tokens of our own growth absorbed at no net cost, so Claude Code's own surface
held or shrank slightly. That is inside the ±1k cross-session band, so don't quote the −300 —
quote the fact that the climb stopped.

Plain-session readings over the same five days spanned **23,492–25,297**. That spread is the
`SessionStart` hooks (usage window, handoff list) varying in length run to run, not drift, and it
is now wide enough to swamp any single lever left on the table. **Only isolated runs are
comparable** — a fifth trap for the list below.

## Memory indexes re-measured 2026-08-02 — the trim does not hold

Five days after the 07-28 trim:

| Repo | 07-28 after trim | 2026-08-02 | Δ | Files | Archived |
|---|---:|---:|---:|---:|---:|
| **acme-backend** | ~2,065 | **~3,249** → 2,951 trimmed | **+1,184** | 52 | 15 |
| northwind | ~1,380 | ~1,562 | +182 | 36 | 7 |
| acme-frontend | ~1,027 | ~1,038 | +11 | 26 | 0 |
| claude-skills | ~812 | ~1,034 | +222 | 14 | 0 |

**`acme-backend` is back to its pre-trim size in five days** — 18 new memory files, 56 index
lines, ~+240 tokens/day. Not pure regression: 9 of the 18 are `reference_*` lessons, which the
rule says to keep. But 7 are `project_acme2xx_*` per-ticket entries, the exact shape the rule was
written to stop, and one index line runs **1,621 chars (~405 tokens) by itself** — inline prose in
the index, the second failure mode named above, reproducing at four times the size that first
triggered it.

The lesson is about the *shape of the fix*: a one-time trim is not a process. The rule lives in
the global `CLAUDE.md` but nothing enforces it at write time, so the index re-inflates at the
rate memories get written. **Re-measure the four indexes whenever the floor is re-measured** —
that pairing is why both live in this file.

### The claude-skills trim, 2026-08-02

**4,136 → 2,449 chars, −1,687 (~−421 tokens/turn), a 41% cut of the index.** Two moves:

- **~1,500 chars of the index was inline content, not links** — an "Installed Skills / Sources /
  Key Paths / Tool Notes" block dating to 2026-03-08. It was also *stale*: it claimed 11 project
  commands against an actual 25, and described the 68 `~/.claude/skills` symlinks that were
  removed on 07-26. Folded into `installed-skills-never-fire`, which already owned the subject;
  the body of a memory costs nothing at the floor, only its index line does.
- **Two index lines were paying twice.** `claude-skills-direct-to-main` and
  `worktree-per-pr-workflow` both state rules already written verbatim in the global `CLAUDE.md`,
  which is itself in the floor of *every* session in every repo. Moved to `memory/archive/`.

Verified after: no top-level file left unlinked, no dead link in the index. Six live memories
still carry `[[...]]` links to the two archived ones; that is fine by design — an unmatched
`[[name]]` is a marker, not an error.

### The acme-backend trim, 2026-08-02

**12,996 → 11,806 bytes, −1,190 (~−298 tokens/turn).** A smaller win than the size suggested, and
the reason is the useful part: **most of that index is legitimately load-bearing.** Of the 18 files
added since 07-28, 9 are `reference_*` lessons the rule says to keep, and of the 36 tickets it
names, 11 are still `To Do`/`In Progress`/`Triage`/`Post-Release Confirmation`. The index grew
partly because the work grew.

What was actually recoverable was **shipped-status narration**, concentrated in two lines:

- The `ACME-250/251` line ran **1,621 bytes — 12.5% of the entire index** — narrating a completed
  D-series migration. Every trap in it was already in the 27,605-byte body it links to. Cut to 397.
- The `ACME-218 → ACME-260 (both DONE)` line ran 492 bytes for two closed tickets; the durable trap
  was likewise already in its body. Cut to ~285, reframed as the lesson rather than the status.

**Verify the body before shrinking the line.** Both cuts were free only because the content already
existed one level down; that took one grep per line to establish, and it is the check that makes
this safe rather than lossy.

**The Jira sweep earned its keep by contradicting the memory twice** — in the direction the doc
already warns about, memories describing themselves as more open than they are:

| Ticket | Memory said | Jira says |
|---|---|---|
| ACME-261 | "filed 2026-07-27, **not started**" | **Done** |
| ACME-216 | accept *route* "still doesn't exist" | **Done** |
| ACME-245 | flip "deferred to ACME-249's rollout" | ACME-249 also **Done** — the stated deferral reason is gone |

ACME-261 was moved out of "Open / not started" with its durable finding kept (`n_live_tup` lies on
this DB; Stripe is live, only 6 of 17 tables dead). **ACME-216 was left in place and flagged as an
unverified contradiction, not silently resolved** — Jira can be wrong about whether a route exists,
and a memory that quietly adopts Jira's answer loses the only record that someone once checked.

**A subagent's negative result deserves the same scrutiny as a positive one.** The first sweep came
back "the ACME project is on `acmeguard.atlassian.net`, which isn't configured — cannot proceed."
There is no such instance; ACME is on `acme`, as this very index records in its
`feedback_jira_browser_links` line. Re-dispatched with the cloudId, it returned all 36 statuses in
a single call. Cost of believing it would have been the whole trim.

**Not every duplicate-looking feedback memory is one.** `feedback_never_merge_without_confirmation`
is fully restated by the `SessionStart` guardrails hook, so it was archived — same double-pay as the
two claude-skills lines. `feedback_wait_for_checks` looked like the same case and is not: it carries
the ruleset-vs-branch-protection recipe (`branches/main/protection` 404s; the real rules live at
`rules/branches/main`) and the "no pending checks ≠ all checks done" trap. **Read the body before
archiving on a title match.**

**A stale count is invisible to a path check.** A subagent audit of all 14 memories verified every
cited path, hook, doc, and config file still existed and reported zero stale — while the index
header was off by 14 on the command count and described a directory that had been emptied a week
earlier. Audit *quantities and dates*, not just existence.

## The 2026-07-26 cleanup, attributed

44,214 → 23,508 = **−20,706 (−47%)**.

| Lever | Tokens | How it was measured |
|---|---:|---|
| `disableWorkflows` | −7,899 | controlled interactive A/B |
| Claude Code 2.1.220 upgrade | −7,347 | 44,336 → 36,989, same day, same model |
| `disableArtifact` | −4,113 | controlled interactive A/B |
| MCP prune (posthog + sentry) | −1,068 | 36,989 → 35,921 |
| `CLAUDE.md` trim | −207 | 5,383 → 4,553 chars |
| Gmail + Calendar disconnect | ~−72 | residual after the above |
| unlinking 68 third-party skills | **0** | 44,214 → 44,336 across the unlink |

The two settings alone are **12,012 tokens on every turn of every session** — more than the
version upgrade and the MCP prune combined.

### Two results that went against expectation

**Unlinking the 68 third-party skills bought nothing.** The symlinks in `~/.claude/skills/` went
at 00:57; the floor read 44,214 before and 44,336 after. They were never in the session listing.
Removing them was still correct — 0 invocations in 263 sessions — but not for cost.

**Opus 4.8 → Opus 5 raised the floor ~4.6k**, not lowered it (43,105 → 47,707). That crossing is
confounded with CC 2.1.218 → 2.1.219, so don't attribute it purely to the model; just don't
count it as a saving.

## Where the remaining 24.6k sits (as of 2026-08-02)

| Component | Tokens | Controllable? |
|---|---:|---|
| CC system prompt + built-in tool schemas + agent listing | ~18.6k | no — grew ~1.8k in 2.5 days to 07-28, then stopped |
| `CLAUDE.md` (8,682 chars) | ~2,171 | no — at its floor for its rule count |
| **all four MCP servers combined** | **1,426** | technically, barely worth it |
| auto-memory index (12 files here, post-trim) | ~612 | yes, and it grows on its own |
| bundled skill listing, clipped at 100 chars | ~420 | already taken |
| `SessionStart` hooks (guardrails, handoffs, window) | ~365 | keep — the guardrails are the hard stops |
| 25 user commands + 3 plugin skills | ~336 | no point |

**~76% of the floor is Claude Code's own fixed cost.** That share stopped rising between 07-28 and
08-02, but the controllable side is nearly exhausted: after the skill-listing clip and the index
trim, the only lever left that grows on its own is the memory index — and `SessionStart` hook
output, which now varies by up to ~1.8k between runs depending on how many handoffs are open.

### MCP is no longer a floor problem

All four connected servers cost **1,426 tokens** at the floor, because their schemas sit behind
`ToolSearch` rather than being inlined. Measured against `--tools ""`, which disables the
built-in set and therefore `ToolSearch` itself, the floor jumps to **46,050** — tool-schema
deferral is silently saving ~22.5k.

So pruning MCP servers to shrink the floor is now near-pointless. MCP cost is a per-*call*
payload problem, which is what [atlassian-mcp-cost.md](atlassian-mcp-cost.md) already argues.
The `everything-claude-code` plugin's ~30 skills never appear in the listing either, so
uninstalling it would buy nothing.

## `skillListingMaxDescChars: 100` — applied 2026-07-28

Parked on 07-26, taken on 07-28 to pay back the drift. Predicted −1,573, **measured −1,549**
(26,063 → 24,514, isolated runs either side) — the closest agreement between a projection and a
measurement in this file.

**It is not free, and the cost is the one we predicted.** Every skill stays listed, but
descriptions clip at 100 chars, and the two skills whose descriptions are *trigger specifications*
rather than summaries lose them: `claude-api`'s TRIGGER/SKIP block (the rule that says read it
before touching anything Claude/Anthropic-shaped) and `dataviz`'s keyword list (chart, plot,
dashboard, heatmap…). Both now show one clipped sentence. Expect them to fire on an explicit
`/claude-api` or `/dataviz` and to stop firing on inference. Revert is one key in
`~/.claude/settings.json`; backup of the prior file at `/tmp/settings.json.bak-floor`.

## Still measured but NOT applied

| Setting | Saves | Why we passed |
|---|---:|---|
| `"skillListingMaxDescChars": 60` | −1,763 | only 190 more than 100 for materially worse triggering |
| `"disableBundledSkills": true` | −1,969 | loses `/run`, `/init`, `/review`, `/security-review`, `/simplify`, `/loop`, `/schedule`, `/dataviz`, `/claude-api`, `/update-config` for ~400 tokens over the option above |
| `"skillListingBudgetFraction": 0.001` | −552 | weakest knob even at an extreme value |

## How to measure

Floor = the first assistant message's `input_tokens + cache_creation_input_tokens +
cache_read_input_tokens`, minus the first user message's own text. `CLAUDE.md`, memory, and hook
output are `attachment` entries rather than user-message content, so they land *inside* the
figure — which is what you want, since they're the parts you control. Transcripts are under
`~/.claude/projects/-Users-you-IdeaProjects-<repo>/`; skip `isSidechain` entries.

For a settings A/B, run isolated sessions on a scratch tmux socket. `--settings` layers on top of
the real config, so the floor stays realistic and only the flag varies:

```sh
tmux -L testsock new-session -d -c ~/some-repo \
  "claude --session-id $ID --settings /tmp/variant.json"
# send "hi", read the floor out of the transcript, then: tmux -L testsock kill-server
```

Never `kill-server` the default socket — the live `cc` session runs there.

### Traps this history has already paid for

- **`/clear` does not reload MCP config or settings.** It starts a new session on the *running
  process*, keeping existing MCP connections and their instruction blocks. This produced a false
  "no change" reading for the MCP prune. Full quit + relaunch.
- **Headless `claude -p` measures a different surface.** It never loads the `Artifact` tool at
  all (an entrypoint gate, not a settings one), so it scores `disableArtifact` at zero, and it
  undercounts `Workflow` at 6,023 vs 7,899 interactive. Use interactive for anything you'll quote.
- **A session opened by a slash command carries the command body inside the measured floor.** The
  `/handoffs` session that produced these numbers reads 27.7k where a plain one reads 23.6k.
- **Don't detect loaded MCP servers by grepping transcripts for `mcp__<name>__`.** It matches
  incidental mentions in tool results and prior analysis output, and produced a false "posthog
  still loaded everywhere" reading. Use the settings state plus a restart.
- **`SessionStart` hook output is now the largest source of run-to-run noise.** Plain sessions
  spanned 23,492–25,297 over five days with no config change, because the handoff list and window
  advisory vary in length. Never compare two ordinary sessions; compare isolated runs only.
- Interactive same-config runs were stable to single tokens here (23,613 twice), but cross-session
  comparisons still deserve ±1k.

## Open question

The floor drifted from ~31.7k (Jul 5) to ~50k (Jul 24) with no config change that explains it —
most of it Claude Code's own growth. Worth revisiting if it starts climbing again.
