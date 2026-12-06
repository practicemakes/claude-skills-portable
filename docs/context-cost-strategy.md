# Context & Cost Strategy

How token cost actually accrues in a Claude Code session, and the operating rules
that follow from it: per-model compaction thresholds, when to compact vs. subagent
vs. hand off, and how to keep sessions lean over long-horizon work.

The condensed, always-loaded version lives in this repo's `CLAUDE.md` (symlinked to
`~/.claude/CLAUDE.md`). This file is the full rationale.

For a case study in one MCP server that abuses the per-turn tax below, see
[atlassian-mcp-cost.md](atlassian-mcp-cost.md).

---

## 0. What this is all for

Everything below is mechanism. This is the thing the mechanism serves, and when the two
appear to conflict, this wins.

> **Maximize merged PRs per usage window, subject to two constraints that must not slip:
> context discipline and non-decreasing code quality.**
>
> **Spend is not one of the constraints.** Bursts are fine. Breaks are fine. Hitting the cap
> is fine.

Three consequences, because this is easy to misread as a licence to be wasteful — it isn't,
it's a redirection of what "waste" means:

1. **Unspent allowance is destroyed, not saved.** The window (§2a) doesn't bank. A day that
   ends under budget bought nothing with the remainder. Undershooting is the more common
   failure than capping, and the more expensive one.
2. **The efficiency metric is `$/PR`, never `$/day`.** A day that costs more and ships more
   is a *better* day. Read §5 (subagents) as a throughput multiplier — the same window buys
   ~8 PRs at $15/PR or ~13 at $10/PR — and never as thrift. `ctx` and `⟳` still gate hard,
   because they degrade the work; `$` never gates anything on its own.
3. **The constraints are what make this safe to say.** Without them "burn harder" is just
   a way to ship regressions faster. Quality is not a hope here — it is measured, and the
   moment it moves the wrong way the answer is to fix the gate, not to slow down. The 2026-07-28
   review-coverage collapse (§0a) is the worked example.

### 0a. Quality is a measured constraint, not a vibe

The constraint binds only if it's instrumented, and the natural instruments lie — grepping commit
messages for `revert|hotfix` measures commit *hygiene*, not defect rate, and returned "0 reverts
in 183 commits" for a day that contained a crash-on-boot regression. What actually held up on
2026-07-28, measured across two repos:

| signal | how to get it | what it showed |
|---|---|---|
| test-to-source ratio | `git ls-tree` counts at weekly checkpoints | backend 0.02 → **0.11** while source shrank 20%; frontend stuck at **0.01** |
| CI failure rate | `gh run list` conclusions by week | backend ~1.3%, frontend 6.9% → 4.3% |
| PR blast radius | `changedFiles` per merged PR | 12.6 → **7.8** files |
| **review coverage** | merged PRs with a bot review comment ÷ merged PRs | **100% → 88% → 80% → 72%** as throughput went 5 → 30 PRs/week |
| rework rate | merged PRs followed within 7 days by a merged PR touching ≥1 of the same non-test source files whose title matches `/fix\|bug\|regress\|revert\|hotfix/i` ÷ merged PRs. Append-only registries don't count as a shared file: Liquibase `db.changelog-master*`, `CHANGELOG*`, lockfiles, `package.json` version bumps. (Rule fixed 2026-10-17. Registries excluded 2026-10-29: 10 of BE's 14 hits on 10-17..29 were one ticket's changelog line. The 07-28 figure used a ticket rule with no written boundary.) | **4 of 10** tickets filed that day |

Throughput roughly doubled while size, CI health and rework held or improved — which is what
earns the right to burst. The one signal that degraded, **review coverage**, degraded *because*
of throughput: review was triggered by hand, so it failed on whatever got forgotten, and what
got forgotten was the RLS connection-pool change that crash-looped the app on boot.

**That is the shape to watch for.** The dangerous constraint violations are the ones caused by
scaling, and they show up as a *manual step* that quietly stops happening. The fix is to remove
the human step — make review fire on `pull_request: [opened, ready_for_review]` — not to lower
throughput.

#### Re-runs — a trend, not one baseline

BE = a Kotlin backend, FE = its TypeScript frontend, RMM = a separate product app. Each column is a merge window ending
on its date: 07-28→08-06, 09-01→09-23 (last Opus 5 stretch), 09-24→10-16 (Opus 5.5). Review
coverage counts bot *comments* (`gh pr list --json comments`), since `--json reviews` reads a
false 0%. Test ratio is `git ls-tree` at `git rev-list -1 --before=DATE origin/main`. CI uses
`gh run list --workflow=… --created A..B`, because `--limit` is a run count, not a time window.

| signal | 08-06 | 09-23 | 10-16 |
|---|---|---|---|
| test:source, BE | 0.353 | 0.421 | 0.438 |
| test:source, FE | 0.031 | 0.061 | 0.092 |
| review coverage, BE | 91% (125/137) | 2/2 | 100% (29/29) |
| review coverage, FE | 82% (42/51) | 4/4 | 93% (25/27) |
| **review coverage, RMM** | — | 84% (117/140) | **69% (142/205)** |
| files/PR mean, BE · FE · RMM | 9.8 · 4.8 · — | 9 · 2.2 · 11.9 | 10.6 · 6.4 · 16.1 |
| CI failure, BE | 14.7% (42/286) | 4/6 | 3.9% (3/76) |
| CI failure, FE | 20.5% (27/132) | 21% (6/28) | 17.5% (17/97) |
| CI failure, RMM (PR Checks) | — | 6.0% | 3.1% |
| rework, BE · FE | 5.8% · 17.6% | 0/2 · 0/4 | 0/29 · 1/27 |
| **rework, RMM** | — | 12.1% (17/140) | **≥21.0% (43/205)** |

A high CI failure rate is failures *caught before merge*, not broken code shipped. The 09-23 BE/FE
columns are 2 and 4 PRs, so they say nothing on their own. 10-16 rework is a lower bound: PRs
merged after 10-09 haven't had their full 7 days. RMM's test ratio isn't shown because the
patterns matched 0 test files there, so it's unmeasured, not zero.

**RMM's review coverage repeated the 07-28 failure exactly.** Throughput rose 46% and coverage
fell 84% → 69%, because that repo's `claude.yml` triggers only on comments, reviews and issues,
never on `pull_request`. 62 PRs merged unreviewed after 09-24, including `[hotfix]`es and a prod
Stripe key rotation. Its rework rose 12% → ≥21% in the same window. BE got the trigger fix on
07-28 and holds 100%. Same fix, same reason.

---

## 1. The core mechanism: context is a per-turn tax

The Messages API is **stateless**. Every turn resends the entire conversation so far
as input. So the cost driver in an agent session isn't any single message — it's that
**your whole context gets re-read on every turn.**

Prompt caching softens this but does not remove it:

- Cache **read** ≈ 0.1× the input rate (the repeated prefix)
- Cache **write** ≈ 1.25× (5-min TTL) or 2× (1-hour TTL) — but only on the small new increment
- Output tokens at full rate

A real `usage` object from an actual session turn:

```json
{ "input_tokens": 2, "cache_read_input_tokens": 394395,
  "cache_creation_input_tokens": 1363, "output_tokens": 454 }
```

That turn re-read **394,395 tokens** (cache hit, 0.1× rate) while only **2 tokens** were
genuinely new. The cost of the turn is dominated by re-reading context you're carrying.

**Consequence:** cost per turn is roughly linear in context size, so cumulative session
cost grows **~quadratically** as context fills and turns accumulate. Without caching it
would be 10× worse — caching is the only reason long sessions are affordable at all.

Per-turn cache-read tax (0.1× input rate), by model, at 150k of carried context:

| Model | Input $/1M | Cache-read $/1M | Tax/turn @150k | Window |
|---|---|---|---|---|
| Opus 4.8 | $5 | $0.50 | $0.075 | 1M |
| Sonnet 5 | $3 | $0.30 | $0.045 | 1M |
| Haiku 4.5 | $1 | $0.10 | $0.015 | 200K |

Over 40 turns, a 150k Opus context is ~$3 *just to re-carry it*, before any output.

### The session floor — what you pay before turn 1

The tax above applies to a context you never chose. Before your first prompt, every session
already carries the system prompt, the built-in tool schemas, the skill and agent listings,
each connected MCP server's instruction block, `CLAUDE.md`, the auto-memory index, and any
`SessionStart` hook output. That is the **floor** — and it is the one line item re-read on
*every* turn, including the cheapest one in the session.

**How to measure it.** The floor isn't recorded directly, but it's recoverable from the
transcript: take the first assistant message's `input_tokens + cache_creation_input_tokens +
cache_read_input_tokens`, then subtract the first user message's own text. `CLAUDE.md`, memory,
and hook output are stored as `attachment` entries rather than inside the user message, so they
land *inside* the resulting figure — which is what you want, since they are the parts you
control.

Measured 2026-07-26 after a full restart, one clean session per project:

| Project | Floor | vs. 2026-07-25 |
|---|---|---|
| tooling repo (no project MCP, short CLAUDE.md) | 23.6k | −20.6k |
| large JS monorepo | 27.0k | −23k |
| Node monorepo + project MCP | 29.6k | −20.1k |
| JVM backend + project MCP | 30.6k | −21.5k |

Attribution matters more than the totals. Of that ~20k, the **two settings below are ~12k**,
the **Claude Code 2.1.220 upgrade ~7k**, and the **MCP prune only ~1.1k**
([mcp-servers.md](mcp-servers.md)). Disconnecting the Gmail and Google Calendar connectors —
which expose nothing but `authenticate` — bought under 300 tokens; capability-free connectors
are not where the weight is.

**The floor does not stay where you put it.** Re-measured 2026-07-28: the tooling repo had
drifted 23.5k → **26.1k in 2.5 days** with Claude Code pinned at 2.1.220 and no config change —
~670 tokens of it our own `CLAUDE.md` growth, ~1.8k unattributable to anything we did. Taking
`skillListingMaxDescChars: 100` (measured −1,549) brought it back to **24.5k**, at the cost of
`claude-api` and `dataviz` no longer carrying their trigger paragraphs. Re-measure monthly;
budget for the floor rising on its own between releases. Full audit trail, the drift attribution,
and the levers still unpulled: [session-floor-history.md](session-floor-history.md).

**Memory indexes are the one controllable line item that grows by itself.** The JVM backend
repo's went 1,746 → ~3,300 tokens in two days on per-ticket entries for work that had already
shipped (trimmed back to ~2,065 on 07-28). A `MEMORY.md` line is permanent rent on every session:
keep a ticket listed only while something is *open*, archive it once it ships, and put the
durable lesson in a `reference_*` file where it outlives the ticket.

**MCP is no longer a floor problem.** All four connected servers cost **1,426 tokens** combined,
because their schemas sit behind `ToolSearch` instead of being inlined — disabling the built-in
tool set (and therefore `ToolSearch`) sends the floor to 46,050. Prune servers for per-*call*
payload reasons (§ below, [atlassian-mcp-cost.md](atlassian-mcp-cost.md)), not for the floor.

#### Payload cost is size × survival, and `Read` dominates it

A tool result is re-read on every *subsequent* turn, so its true cost is its size multiplied by
the turns it survives — **when** it lands matters more than how big it is. An 8k result at turn 5
of a 150-turn session costs more than a 30k result at turn 148.

Measured 2026-07-28 over 215 sessions in two work repos, summing (payload × turns remaining) for
every tool_result ≥ 6k: **25.2M cache-read tokens, ~$12.60** at Opus rates. The split is not what
the MCP-focused guidance above would predict:

| Tool | Residual re-read | Cost |
|---|---|---|
| `Read` | 17.6M | **$8.80** |
| `searchJiraIssuesUsingJql` | 4.2M | $2.10 |
| `github list_pull_requests` | 1.6M | $0.79 |
| `getJiraIssue` | 0.9M | $0.43 |
| everything else | 1.0M | $0.48 |

`Read` is 70% of it — 3.5× all Atlassian traffic. Three properties of the fat reads explain it,
and each has a different fix:

- **All 17 were unbounded.** `offset`/`limit` was used zero times. Grep to a line range first.
- **The worst single one was an image** — an 83k-token PNG at `/tmp`, 2.0M residual tokens by
  itself. Images and blobs should never enter the main thread.
- **6 of 17 were one file**: `review-memory.json`, loaded whole by `/iterate` Step 7 at turn ~2
  of a hundred-turn loop. Self-inflicted, and fixed 2026-07-28 by loading a `jq` projection of
  only the sub-0.40-acceptance patterns (~35k bytes → ~2.9k) — the rest of the file cannot
  change a Step 11 decision.

**Keep this in proportion.** The whole 25.2M above is one-and-a-half days of the context *dwell*
this doc's thresholds target (~$15/day, measured the same date). Payload discipline is worth it
because it is nearly free; it is not the lever.

#### `list_pull_requests`: the parameter that isn't there

The third row above has no parameter fix, because the parameter does not exist. Audited
2026-08-02 over all 74 `mcp__github__list_pull_requests` calls in `~/.claude/projects`:

- **16 of the 74 passed `minimal_output` or `fields`.** Neither is in the tool's schema — only
  `owner`, `repo`, `state`, `head`, `base`, `sort`, `direction`, `page`, `perPage`. They come
  from the GitHub MCP server's *instruction blurb* ("Use minimal_output parameter set to true if
  the full information is not needed"), which the server ships to every session and which its own
  tool schemas contradict. The server accepts the unknown keys silently: **0 of the 16 errored,
  and none came back smaller** — `perPage=20` with the flag ran a 2,270-token median against
  1,934 without it. A no-op that reads like a fix is worse than no fix, because it stops the
  search.
- **`perPage` is not the lever either.** The two fattest results (12,135 and 10,256 tokens) were
  `perPage` 10 and 20 — smaller page sizes than several sub-400-token calls. Payload size tracks
  the *body* text of the PRs that happen to match, which no page-count parameter bounds.
- **The fix is to leave the MCP tool.** `gh pr list` projects fields server-side, so it is the
  only form that drops the bodies. Measured on a private work repo, same 10 PRs:

  ```sh
  gh api "repos/{owner}/{repo}/pulls?state=all&per_page=10"          # 305,496 bytes
  gh pr list --state all --limit 10 \
    --json number,title,headRefName,state,isDraft,updatedAt          #   2,107 bytes  (145×)
  ```

No hook guards this one, and as of **2026-09-19 none is needed: the server is gone.** The
habit-only approach was the right call at $0.79 — a deny-and-retry round trip would have cost
more than it saved — but habits decay, and the transcripts showed it: 13 of the 68 lifetime
`mcp__github__` calls were `list_pull_requests`, the exact call this rule names. Removing the
server enforces by absence what the rule was asking of memory. The Atlassian gate still exists
because *routing* is the only lever there — you cannot delete a server you actually use.

#### The two biggest levers are two settings

`disableWorkflows` and `disableArtifact` in `~/.claude/settings.json` remove two tool schemas
that together cost **12,012 tokens on every turn of every session**:

| Setting | Removes | Interactive cost |
|---|---|---|
| `"disableWorkflows": true` | the `Workflow` tool | **7,899** |
| `"disableArtifact": true` | the `Artifact` tool | **4,113** |

Both default to on (`Otr()` returns `true` for artifacts), so you pay for both unless you
opt out. The two are exactly additive, and repeated same-config runs came back byte-identical
(23,613 twice), so these are measurements, not estimates. Reversible: set `false`, restart.

Measure a settings A/B without disturbing your live session — `--settings` layers on top of the
real config, so the floor stays realistic and only the flag varies:

```sh
tmux -L testsock new-session -d -c ~/some-repo "claude --settings /tmp/s.json --session-id $ID"
# send "hi", then read the floor out of ~/.claude/projects/*/$ID.jsonl
```

Headless `claude -p` is cheaper but measures a *different* surface: it never loads the
`Artifact` tool at all (an entrypoint gate, not a settings one), so it scores `disableArtifact`
at zero and undercounts `Workflow` at 6,023. Use interactive for anything you plan to quote.

Same-config *interactive* sessions were stable to single tokens here, but a session whose first
turn is a slash command carries the command body inside the measured figure — the `/handoffs`
session that produced these numbers reads 27.7k, not 23.6k, for that reason. Compare like with
like, and treat cross-session readings as ±1k.

> **Gotcha — MCP and settings changes need a full process restart, not `/clear`.**
> `/clear` starts a new *session* on the running process: it keeps the existing MCP
> connections, so a server you just removed from `~/.claude.json` stays connected and its
> instruction block stays in the system prompt. The first attempt to measure the 2026-07-26
> prune read as "no change" for exactly this reason — the session doing the measuring still
> had PostHog loaded, while the config on disk no longer did. **Quit Claude Code entirely,
> relaunch, then measure.** Confirmation that it took: a `mcp__<server>__*`
> tools-no-longer-available notice mid-session, or `/mcp` no longer listing the server.

---

## 2. Per-model thresholds

Two forces set the "time to shed context" line, and they pull opposite ways:

- **Cost** scales with the model's input rate → a cheaper model tolerates more context.
- **Window headroom** → Haiku's 200K window hits the wall in absolute tokens far sooner
  than Opus/Sonnet's 1M.

| Model | Window | Compact around | Driver |
|---|---|---|---|
| Opus 4.8 | 1M | ~150k (yellow 100k) | cost + attention, *not* window (150k = 15% of window) |
| Sonnet 5 | 1M | ~150–200k | cost is ~60% of Opus; attention still argues for ~150k |
| Haiku 4.5 | 200K | ~120–150k | **window** — 150k is 75% full; cheap tokens, but near the wall |

**On big (1M) windows, the token count — not the percentage — is the signal.** 150k on a
1M window is a scary-cheap-looking 15%, but it's still the point where cost and attention
start to bite. The statusline is wired to color by token count for exactly this reason.

Attention/recall degradation as context fills is real on all models regardless of price.

### 2a. The usage window is the real ceiling, and it is use-it-or-lose-it

Everything above is about *cost*. On a subscription the binding constraint is a **rolling
5-hour usage window**, and it behaves nothing like a budget you're conserving — allowance you
don't draw is allowance you lose. Windows tile: one opens on your first message after the
previous expires, so a working day is four or five of them back to back.

Measured 2026-07-28 (deduped, §1 rates):

| window (local) | drawn | note |
|---|---|---|
| 10:30–15:30 | $85 | ~65% used, no cap |
| **15:30–20:30** | **$133** | **capped at 18:53** |
| 20:30–01:30 | $4.60 | returned 21:45 |

So the ceiling sits above $85 and at-or-below **~$130 of API-equivalent per window**. Two rules
fall out, and neither is "burn slower":

1. **Undershooting costs more than capping.** The cap bit once; the other two windows went
   largely unused. A burst that ends in a cap has extracted the whole allowance.
2. **Take the break at the cap, return at the reset.** The lockout is free — you were stopped
   anyway. The 2h52m gap that day cost only its last 75 minutes, because the window had already
   reset at 20:30 and nobody was there.

**Plan scaling.** 2026-07-28 was on **Max 5x**; the switch to **Max 20x** came 2026-07-31. On
20x, 08-12 → 10-11 logged no limit hit at all; the biggest window was **$445** (09-20 18:43), a
typical heavy one $200–270. So the 20x ceiling is >$445, consistent with but not proving
4 × $133 ≈ $530. To pin it, run `bin/usage-windows` (top windows by $) right after a window
that caps or nearly does. It reads `~/.claude/usage-ledger`, which `hooks/usage-ledger.py`
appends at every SessionStart and never prunes, so the comparison outlives transcript deletion
(`cleanupPeriodDays` is 180; the default 30 is why nothing before 08-12 survived).

**Ultra (2026-10-31): no 5-hour window — the week binds.** Anthropic renamed Max 20x to Ultra
($200) and dropped the 5h limit for verified accounts; Pro and Max ($100) keep it. The author's 5h meter
stopped reporting at 01:00 on 10-31 and never reopened while the week climbed 2% → 10%. Measured
by `bin/usage-windows` from the plan-meter log (`statusline-tap.sh`) plus `bin/ci-ledger`: **a full
week ≈ $2.8k** of API-equivalent (11% at $248 local + $58 Claude CI; ±0.5 of a point of rounding
gives ~$2.65–2.9k). Without CI it read $2.2–2.3k — CI was ~19% of the week's draw. **≈ $400/day** to
land on 100% at the reset. The last 5h windows before the
switch priced at ≈ $610–630 each; the 10-29 cap at $43 is a 15× outlier left out. Everything in
this section still holds with "window" read as **week**: it does not bank, undershooting is the
loss, a cap is fine — but a cap now lasts until the weekly reset, not 5h. `window-advisory.py`
detects which plan you are on from the meter (week growing while `five_hour` stays null) and
switches its advice; Walter draws the week bar alone. Re-measure after the first full week.

The throughput lever is therefore **$/PR, not $/day**: a ~$130 window at $15/PR buys ~8 PRs;
at $10/PR it buys ~13. Offloading exploration to subagents is what moves that ratio — the same
burn rate, more shipped work per window. Read §5 as a throughput multiplier, not as austerity.

### 2b. CI review bots draw the *same* window, and `/spend` cannot see them

`.github/workflows/claude.yml` authenticates with `claude_code_oauth_token` — the subscription
token, not an API key. **Every `@claude review` run bills the same 5-hour window as the
interactive sessions**, and it leaves no local transcript, so `/spend` and `/session-audit` are
structurally blind to it.

On 2026-07-28 that was **50 bot runs / ~72 min of bot wall time** against $229 of measured local
spend. It was thought unmeasurable, but the action prints the SDK result to the job log, and that
carries `total_cost_usd` once per Claude step. **`bin/ci-ledger`** pulls it per run into
`~/.claude/ci-ledger.jsonl` (incremental; `bin/usage-windows` syncs it first and adds it to the
plan-meter table). First sync, 10-24 → 10-31: **236 costed runs, $110**, ~$0.50/run on Opus 5.5 —
~19% of the Ultra week's draw.

**A `/spend` total is still local-only** — say so when reporting one, or run `bin/ci-ledger`.

### 2c. The first message of the day sets every window's phase

§2a says windows tile back to back. The consequence it doesn't draw out: **the first message
opens the first window, so it fixes the boundaries of every window after it** — and it is the
decision made with the least information, because nothing in the UI shows window state.

Measured across July 2026 (53 windows, all projects, EDT). Tiling 5h windows from each
candidate anchor over the observed hourly burn:

| anchor | windows needed | peak window | tiling |
|---|---|---|---|
| **11:00** | **3** | **$29.3** | 11:00 / 16:00 / 21:00 — burns 29.3 / 28.0 / 24.1 |
| 10:00 | 4 | $30.5 | 10:00 / 15:00 / 20:00 / 01:00 |
| 09:00 | 5 | $33.0 | 20.2 / 33.0 / 25.7 / 11.1 / 1.7 |

An 11:00 anchor covers the whole active span (11:00–02:00) in three balanced windows. A 09:00
anchor sprawls the same work across five, raises the peak window 12%, and splits the
13:00–18:00 peak across a boundary — so the cap lands mid-afternoon instead of at a natural
break. The anchor is a property of *when this person works*; re-fit it with `/session-audit`
rather than treating 11:00 as a constant.

**Two rules, and neither is about burning slower:**

1. **Anchor the day at 11:00.** Not "don't work before 11" — don't *open a window* before the
   block you'll actually run continuously. An early one-line check phases the entire day.
2. **Never open a window with a small task.** 9 of 53 July windows (17%) had all their activity
   inside the first hour and then died with 4h+ unused — Jul 27 02:17 ($26 of work, 39 min
   used), Jul 05 20:40 ($26, 56 min), Jul 17 02:19 ($17, 54 min). Fold small tasks into a
   window that is already open.

These govern a human, not the model, so they cannot be enforced. `hooks/window-advisory.py`
(SessionStart, and UserPromptSubmit via `--prompt`) instead surfaces the state at the moment the
decision is live: whether a window is open and how much is left, or — when opening one — what
phase it commits you to. It is silent when there is nothing to decide.

The `--prompt` registration is what covers the *opening* itself. SessionStart runs before the
first message, so it can only ever predict the window that message will open; on 2026-07-31 the
window opened at 17:36 and nothing confirmed it for the rest of the session. A window opens on a
message, so the announcement has to hang off one.

**Corollary for a week you intend to cap out:** once the *weekly* limit is the binding
constraint rather than the 5h one, window count stops limiting total draw and starts limiting
*when* you can draw it. Getting throttled mid-block with weekly allowance still on the table is
the failure mode — which is what good phasing prevents.

---

### 2d. A gate at a seam is budgeted by what follows the seam, not by the global threshold

The thresholds above say where you must *already have stopped*. A checkpoint placed mid-loop is a
different object: it has a known chunk of work still ahead of it, and it has to fire early enough
that the chunk fits underneath the global number. Reusing the global number at such a gate makes
the breach structural rather than accidental.

Measured 2026-08-01 across **144 local sessions** that reached a `gh pr create` (598 top-level
transcripts scanned; 167 further sessions mention an iterate loop but never open a PR in-transcript
and are excluded). Context at PR-open: **median 129,008**, mean 134,508, min 40,152. Growth after
PR-open: **median 26,286**, p75 55,662, p90 116,839. Outcome: **37 of 144 (26%)** were under 130k
at PR-open, cleared a 130k gate there, and crossed 130k anyway; **63% ended ≥150k** and **21%
ended ≥200k**.

The median run therefore arrived at `/iterate`'s cleanest seam *already sitting on* the 130k gate,
with a median 26k of review-and-fix work still to come — the gate had no headroom to give. The fix
is `130k − p75 growth ≈ 80k` at that specific checkpoint. Step 5.6 gated there from 2026-08-01 to
2026-08-23, when the gate was replaced by an unconditional stop for a reason outside this
arithmetic — see the amendment below.

Two honest limits on the number. First, sampling the largest deltas showed roughly **half** the
post-PR growth is the session *starting the next ticket*, not the review loop — that's a
story-boundary violation inflating the delta, and it should not be credited to the review loop.
Second, the arithmetic has a floor: fresh sessions re-enter that loop at **54–71k**, so a seam gate
below ~70k would order a `/clear` into a session heavier than the one being abandoned. For a small
story reaching PR-open at 40–60k, splitting strictly loses on context.

**Amended 2026-08-23 — Step 5.6 stops unconditionally, because the counterfactual above is
fictional.** Nothing in the measurement changed and the floor is still real, but the paragraph
before this one compares two *disciplined* outcomes: split at 50k and re-enter at 54–71k, versus
continue and land somewhere modest. Under that comparison splitting loses. It is not the
comparison the data describes. When this seam lets a session through, what follows is the tail
measured in this very sample — **63% ended ≥150k, 21% ≥200k**, and **26% cleared a gate here
honestly and crossed anyway** — against a baseline whose session-end `ctx` is p75 **153k**, p90
**213k** (§7), and the 2026-07-28 trio that crossed at turns 52/61/32 then ran **81/24/52 more
turns above** the threshold, peaking 240k/174k/237k. Priced against *that*, the split is not a
marginal loss; it is the only thing standing between a run and the quadratic tail.

**The gate's shape is the failure mode, not its number.** A `ctx` threshold is a judgment call
made mid-flow against momentum — a habit, and the 2026-08-22 audit in §8 found habit-shaped rules
decay to baseline in about a week while rules encoding a fact or a fixed procedure step hold for a
month. `130k − p75 growth` was a better *number* than 130k and still the wrong *kind* of rule for
this position. An unconditional stop has no number to read and no call to make, so there is
nothing to erode.

The rest stands. When the split genuinely is unnecessary the cost is bounded and small — the
median run arrives here at 129k, already above the old gate, so only the light minority changes
behaviour, at a wash-to-~20k loss. Durability is why the stop sits at *this* point rather than
another: PR-open is where state is provably outside the conversation and where a human most often
walks away, and the session cannot know how long the break will be. The ~70k floor still binds
every `ctx`-*gated* seam; it does not bind the two structural stops (a story boundary, and
PR-open), which fire on where the work is, not on what the counter reads.

**Check run 2026-08-23 — the gate was dead on arrival, and this amendment is understated.** 886
transcripts over the 30 days to 2026-08-23 carry 370 `/iterate` invocations, 183 of which opened a
PR. Compliance with "end the session at PR-open" is **72/183 = 39%** — 44% if the 21 borderline
runs (PR opened, 4–9 further turns, no review tooling touched) are dropped from the denominator
rather than scored against it. 90 runs went on to trigger or poll the first review, or kept
pushing commits, in the session that opened the PR. A further 158 were legitimate Step-6
re-entries and are not scored.

**The number was never the problem.** Of the 90 violations, **only 2 sat below 80k at PR-open**
(70,383 and 79,359). The rest ran a median **126k** — some 46k past the gate — before the PR
existed at all. The threshold was not being narrowly missed or honestly cleared: it was already
reading red in 98% of the runs that blew it, and they proceeded anyway. A `ctx` gate at this seam
did not fail by sitting too high. It failed by being a number nobody stopped to read.

Which is the uncomfortable half of the result, because the replacement is *also* prose, and the
mechanism that ate the 80k gate eats sentences just as happily. The two runs since this amendment
shipped both violated it (161k and 185k at PR-open — n=2, not yet a measurement). What the data
supports is narrower than "unconditional works": it supports **prose at this seam does not work**,
and points at an enforcement hook fired on `gh pr create` — the shape `context-press.sh` already
uses for the context bands — rather than at another pass over the wording. That hook shipped
2026-08-24 as `hooks/pr-open-press.sh`, scoped to sessions that actually invoked the loop. Whether
it moves 39% is the next check; re-run the method above against runs after that date.

Method, so the number is reproducible: sessions selected by `<command-name>/(pm-)?iterate`, each
invocation sliced to the next `/clear` so windows don't bleed; PR-open is the first turn calling
`gh pr create` or `create_pull_request`; a violation is any review-tool signal after that turn
(`gh pr view|checks`, `gh run watch`, `@claude review`, `pull_request_read`) or 10+ further turns;
`ctx` is `input + cache_creation + cache_read` on the assistant `usage` block at that turn.
Re-entry and no-PR classification are heuristic and spot-checked, not exhaustively verified.

### 2e. Where the pre-PR 129k actually comes from — floor plus turns, not one fat read

§2d establishes that an iterate run reaches PR-open at a median 129k. The obvious hypothesis is
that the implement step reads too much. Measured 2026-08-02 across **146 sessions** (600 non-subagent
transcripts scanned), that hypothesis is wrong in two ways.

**First, a third of it is paid before the step runs.** Median session floor — ctx at the *first*
assistant message, so system prompt, tool schemas, CLAUDE.md, MEMORY.md, hook output, and the
expanded slash command — is **45,978** (mean 43,623, max 60,263). That is 36% of the 129k, and no
change to the loop can touch it. The floor is its own lever (`session-floor-history.md`).

**Second, the remaining ~83k is not a payload problem, it is a turn problem.** Median assistant
turns to PR-open: **110** (mean 124, range 12–733). That is roughly 750 net tokens per turn — lean
per turn, and there is no single fat step to excise.

Attribution over the pre-PR span (6.5M tokens across 146 sessions, `len/4` estimate; 0.00%
unresolved tool results, so the map is trustworthy):

| bucket | share | median/session |
|---|---:|---:|
| assistant tool-call **inputs** (Edit/Write bodies) | 27.1% | 10,236 |
| `Bash` output | 19.3% | 7,253 |
| user text (incl. the expanded command file) | 18.1% | 8,307 |
| `Read` output | 18.0% | 5,977 |
| assistant text | 6.0% | 2,084 |
| Jira MCP (all tools combined) | ~5% | — |

**Read is fourth at 18%, not first.** This does not contradict the global rule that Read is ~70% of
*fat-payload* cost — that measures the tail, this measures the bulk. Both hold; aim them at
different problems. The top four buckets are 82.4% of everything.

What is actually reducible, with the number attached:

- **Unbounded reads.** 46.4% of 1,332 pre-PR `Read` calls passed no `offset`/`limit`, and those ran
  **2.1×** larger (median 801 vs 376 tokens).
- **Re-reads.** 52% of sessions re-read a path already read in the same pre-PR span — 224 events,
  **135,138 tokens** on reads after the first.
- **Zero delegation.** 28.8% of sessions dispatched no subagent at all before opening a PR. Median
  dispatches is 1.0, and a subagent result comes back at a median of **269 tokens** — delegation is
  demonstrably cheap where it happens, and simply skipped where it doesn't.
- **Images.** Two `/tmp` PNG screenshots cost **96,418 tokens** between them (one was 82,996) — the
  two largest single reads in the corpus, and already forbidden.
- **Repeat orientation reads.** Reference files are re-read across sessions at high counts
  (`reference_jira_workflow.md` 16×, `reference_prod_db_access.md` 13× for 16,355 cumulative
  tokens). That is a floor question, not a Step 5 question.

`/iterate` Step 5 now carries these four rules as a preamble, and its sibling-site search is an
unconditional subagent dispatch rather than a conditional one.

---

## 3. Turns matter

Each turn re-reads the full context (§1). Therefore **fewer, denser turns are cheaper
than many small ones** carrying the same context:

- Batch independent tool calls into one turn instead of round-tripping.
- Act when you have enough information rather than confirming/narrating across extra turns.
- A 10-turn exchange over a 200k context costs ~2× a 5-turn exchange over the same context.

This is why "just one more quick check" is not free — it's another full-context re-read.

### 3a. Turn count does *not* predict the context threshold — don't gate on it alone

Turns drive cost (above), so it is tempting to read a turn number as a proxy for context and
add a "checkpoint at turn N" rule. **It doesn't hold.** Measured over this repo's 88 sessions
(75 with assistant turns, 15 of which crossed 150k), the turn at which a session first crossed:

```
8, 20, 34, 45, 49, 56, 64, 69, 71, 73, 80, 81, 87, 87, 101      median 69
```

A checkpoint at turn 80 — the shape suggested by the four most recent sessions, all of which
crossed at T81–T101 — would **miss 10 of 15**, and it misses them in the worst possible
direction. `corr(crossing turn, peak) = −0.73`: **the earlier a session crossed, the worse it
got.** The three earliest crossings are the three largest sessions in the repo.

| crossed | peak | max single-turn jump | median jump |
|---|---|---|---|
| T8 | 375k | **+213k** | 4k |
| T20 | 308k | **+221k** | 1k |
| T34 | 413k | **+233k** | 1k |
| T45–T101 (n=12) | med 169k | med +7k | 1k |

**Those three are one event each, and it is not an agent-side one.** Each is a single user
message of ~570–630 KB of pasted text (566,831 / 586,556 / 626,774 chars → 213k–234k
`cache_creation` tokens on the very next turn). No tool_result ≥6k appears in any of them, so
the `Read` discipline in §1 is not the lever here and could not have been. A paste is
**exogenous**: no turn counter, subagent rule, or payload discipline predicts or prevents it.

This is why the ctx dial must stay **magnitude-based**, and why the two indicators are
complementary rather than redundant:

- **`ctx` (§2) catches the exogenous spike the same turn it lands** — at turn 8 the session was
  already at 279k, past both the 150k and 250k lines, while `⟳` sat green at 8 turns. Only a
  threshold on the number itself can fire here.
- **`⟳` red (≥75 turns, *context-gated*) catches slow accumulation**, which is the endogenous
  mode: the other 12 crossings grew 1k/turn with no jump over 48k.

The context gate on `⟳` is load-bearing, not belt-and-braces. One session ran **101 turns and
peaked at 143k** — never crossed. An ungated turn-80 rule fires a compact on it for nothing;
the `ctx_elevated` conjunction (`statusline-command.sh:384`) correctly holds. Of the 10
sessions that reached turn 80, ctx at that turn ranged 121k–179k — a 58k spread, i.e. the turn
number alone locates you nowhere in particular.

**Conclusion — rejected: a turn-N checkpoint in `CLAUDE.md`.** It restates the existing
turn-75 line at worse precision, adds permanent floor tokens to every session in every project
(§1), and covers a band both dials already reach. Even restricted to the 12 endogenous
crossings it would still miss 7. Scope caveat: this is one repo's sessions, and it is a
doc-editing workload — the crossing *turns* will differ elsewhere, but the two mechanisms
(exogenous spike vs. 1k/turn accumulation) are not repo-specific.

---

## 4. When context gets heavy — decision order

Prefer earlier options; they prevent bloat rather than paying to carry it.

1. **Subagent it** — if the work is *bounded exploration* (read across many files, search a
   subsystem, audit naming) that returns a small conclusion. The subagent runs in its **own
   context window**; the token-heavy intermediate never enters this thread, so you never pay
   to re-read it on later turns. See §5. This is a **cost lever, not just parallelism.**

2. **/compact** — when the task is one continuous thing and the early trail is *spent*
   (exploratory reads, dead ends whose conclusions you've absorbed). Lossy: drops verbatim
   detail (exact file contents, precise errors, line numbers). Also **invalidates the prompt
   cache** — the next turn pays a full cache-write on the new smaller context, so don't
   compact frequently.

3. **New session** (`/clear` + restate, or a handoff) — when pivoting to a genuinely
   different task and the old context is pure baggage.

4. **Let it ride** — when you still need exact earlier detail and can't afford the loss.
   Offload *future* exploration to subagents instead of compacting away what you need.

**Compact-friendly tasks:** long research/debugging where conclusions matter more than the
trail; sequential independent subtasks.
**Compact-risky tasks:** precise multi-file refactors where you need exact prior state;
work accumulating many specific facts you'll reference again.

---

## 5. Subagents as a cost lever

There is **no "subagent" field in the API `usage` object** — the keys are just
`input_tokens / output_tokens / cache_creation / cache_read / iterations / server_tool_use`
(`iterations` is the per-model-request breakdown for server tools / fallbacks, *not*
subagents). Subagents are tracked as **separate transcripts** (`agent-*.jsonl`,
`isSidechain: true`), each accumulating its **own** cache-read resend tax across its **own**
turns, in its **own** window.

So "subagent cost" *is* a context-window resend — the subagent's own, isolated to its
thread. The parent only pays a few new `input_tokens` to ingest the subagent's final
summary; it never re-reads the subagent's exploration.

**Why this is the strongest lever:** if 100k of your carried context is old exploration,
you pay `100k × $0.50/1M = $0.05` on Opus **every parent turn** to keep carrying it.
Offload the same exploration to a subagent and you pay it **once**, in the subagent's
window, and get back a small summary.

**Caveats:**
- Subagents have their own internal quadratic cost — real ones ran 43–78 messages. They win
  for *bounded* work returning a *small* conclusion, not for work that itself balloons.
- A `fork` subagent **inherits the parent's full context**, so it pays to load it. Use fork
  only when the subtask genuinely needs the conversation so far.
- Delegating a search means keeping the conclusion, not the file dumps — don't also redo the
  search inline.

**Use subagents more, and earlier, for:** broad file/symbol sweeps, cross-file audits,
"read this subsystem and tell me X", answering from many sources. Keep the main thread for
the decisions and the writes.

**The one exception for writes — route by verification, not by size.** Dispatch an edit when a
green build/test run is sufficient to trust it: codemods, renames across many files, dep bumps,
formatter/lint sweeps, a generated test file per module. Keep it inline when trusting it means
reading the diff. The compression that makes fan-out cheap is exactly what you can't accept on a
code change — "I refactored the middleware and tests pass" isn't reviewable, and pulling the diff
back to review it spends the context the dispatch was supposed to save. Three costs push the
same way: briefing an agent well enough to write correct code costs a spec nearly as precise as
the code (a loss under ~200 lines); a fresh agent lacks the corrections and repo idioms this
thread is holding, which is most of what makes an edit land right; and two agents editing
overlapping files on one filesystem corrupt each other (that's the worktree axis, not this one).
Failure is asymmetric — a bad sweep costs a re-search, a bad edit returns a plausible summary of
wrong code.

**Match the model to the task (set it per dispatch).** Cache-read tax scales with tier —
Haiku $0.10/1M, Sonnet $0.30, Opus $0.50 — so run each subagent on the cheapest tier that's
sufficient. This harness takes a `model` override on each Agent dispatch (and `model`/`effort`
per `agent()` in a workflow); use it rather than letting subagents inherit the session's Opus.

| Tier | Task types |
|---|---|
| **Haiku** ($0.10/1M) | file/symbol sweeps, "where is X", cross-file greps, doc/handoff drafting, mechanical single-file edits |
| **Sonnet** ($0.30/1M) | multi-file implementation, code/PR review, test writing, build-error fixing — the 90% default |
| **Opus** ($0.50/1M) | architecture & planning, security analysis, complex multi-system debugging — where a wrong conclusion is expensive |

Judge by the *task's* reasoning depth, not the agent type: a `general-purpose` agent doing a
security audit is Opus; an `Explore` agent finding files is Haiku.

**Pinning is not the same as pinning cheap.** The first failure mode is omitting `model` and
silently inheriting Opus; the second — which replaces it once the habit lands — is pinning
Sonnet reflexively on sweeps that Haiku would finish. Both read identically on the statusline: a
lean `ctx` with a rising `$` looks like healthy fan-out either way. So `Explore` + Sonnet takes a
written reason in the dispatch `description` (`"sonnet: ..."`), and no reason means Haiku. The
point of writing it in the `description` rather than just deciding it is that transcripts are
greppable — an override you can't count is an override you can't audit. Note `fork` ignores the
per-spawn model override (and inherits full context), so it always runs parent-model — one
more reason to reserve it.

---

## 6. Handoff protocol

For long or unfinished tasks, capture state so the next session resumes without re-deriving.

- **Write:** `/handoffs create [task]` → `~/.claude/handoffs/<project>/YYYY-MM-DD-<slug>.md`
- **Review:** `/handoffs` (no arg) lists open handoffs across all projects, with age; `here`
  narrows to the current project. Flags consumed or stale (>7d) ones so you can decide continue
  / keep / delete. **Never auto-deletes.**
- **Surfacing:** a `SessionStart` hook (`hooks/surface-handoffs.sh`) prints open handoffs for
  the current project into session context, so they're mentioned at the start of the next session.
- **Pickup = cleanup:** when a handoff's task is resumed, mark it `status: consumed` (the
  `/handoffs` command and the resume flow do this). Consumed + stale entries are the sweep list.

A handoff doc is a **handoff, not a novel** — keep it tight:

```markdown
---
status: open            # open | consumed
created: 2026-07-12
project: acme-api
task: ACME-152 prod build pipeline
refs: [PR #224, ACME-152]
---

## Goal
<one or two lines>

## Current state
<what's done, what's verified, what's not>

## Next steps
1. ...

## Key files / commands
- path:line — why it matters

## Gotchas / open questions
- ...
```

---

## 7. Statusline thresholds (reference)

**Two dials, one instrument.** The statusline reads out both. The **stop dial** is main-thread
mechanics: `ctx` (context size) and `⟳` (turns, current transcript) — these tell you when to
shed and restructure. The **budget dial** is `$` (`.cost.total_cost_usd`) — Claude Code's own
cumulative spend across the main thread *and every subagent*. It's a spend/efficiency question,
not a "stop" signal. Scope: `$` is **session**-cumulative and resets to $0 on `/clear` (Claude
Code ≥ v2.1.211; older builds accumulated across `/clear` for the process lifetime) — **now
confirmed empirically** (§8 revision log, 2026-07-24) — and survives `/compact`. It does **not**
carry the prior process's total across a full resume: reopening a session reloads the transcript
(context `%` is preserved) but the `$` counter restarts at $0. For a
per-transcript or per-day breakdown — the one thing the whole-session `$` can't isolate —
`/spend` scopes narrower and rolls up sidechains.

The asymmetry that matters: **high budget with a lean `ctx` is the desired fan-out state**
(you offloaded exploration to subagents — §5), so it must never trigger a restructure.
The reverse — low spend, bloated `ctx` — is the worse mechanical position. So gate
stop/compact/subagent on `ctx`/`⟳`; use the budget dial only to audit routing (Opus where
Haiku would do, fat summaries returning to the parent — the latter also shows as `ctx`
growth, which is how you'd actually catch it).

`~/.claude/statusline-command.sh` both **prints and colors** the context readout by **token
count** (not %):

- green < 100k · yellow ≥ 100k · red ≥ 150k (or ≥ 85% of window) `⚠` · **≥ 250k `⚠ handoff`**

The second red tier exists because "crossed the compact line" and "this session is a runaway"
want different actions, and only the first is common. Of 88 sampled sessions that crossed 150k,
**28% ended within 10 turns of crossing** — a handoff prompt there is noise, and the median
crossing had 25 turns left. But 30% ran past 250k and averaged **$42.55 each**, and the 10 worst
above-compact sessions alone account for **32% of a month's entire spend**. 250k is where the
shed-ladder (§4) has demonstrably stopped working, so the bar names the action in words instead
of asking you to remember what a shade of red meant.

This makes the compact line fire correctly even on a 1M window where 150k reads as a
harmless 15%. Until 2026-07-27 the segment *printed* the percentage while *coloring* by tokens,
which meant the two halves of the same glyph disagreed: the median session ended showing a
calm-looking `10%`, p90 showed `21%`, and the red line itself renders as `15%`. The number now
shown is the number the threshold is set against.

The yellow line moved 130k → 100k at the same time. The old 130k–150k band is 20k wide — one
or two turns — and only 8% of 320 sampled sessions ever ended inside it, so red arrived with no
runway. 100k sits just under the observed median session context (105k).

It also shows a **turn counter** (`N⟳`) — the number of non-sidechain `assistant`
messages in the current transcript, i.e. real API round-trips (§3). Turns are colored
on the same green/yellow/red scale — but **context-gated**, so a high turn count over a
tiny context stays green:

- green < 30 · yellow ≥ 30 *and* ctx warm (≥ 60k / ≥ 30%) · red ≥ 75 *and* ctx elevated
  (≥ 130k / ≥ 60%)

The gate encodes that turns only bite when they carry weight — 75 cheap turns cost little,
75 heavy ones are the danger. High turns + high context is the quadratic-cost danger zone —
two reds means shed context (subagent / compact / §4). Subagent turns run in their own window,
so they're excluded from the count.

The lines moved 20/40 → 30/75 on 2026-07-27. The original 40-turn red was anchored on §1's
reference point (~40 turns carrying 150k of Opus context ≈ $3 just to re-carry it), which is
sound arithmetic but turned out to describe a *median* session, not a dangerous one: across 320
sampled transcripts the median session ran 34 turns. Because `⟳` only rises, firing at the
median meant the segment then stayed red for a median of 29 further turns (p90 164, max 541) —
37% of all turns worked were spent under a red `⟳`, which is indistinguishable from wallpaper.
75 sits between the observed p75 (66) and p90 (99).

Finally, a **session cost** segment (`$N.NN`) shows Claude Code's own cumulative figure
(`.cost.total_cost_usd` from the statusline payload — the client-side estimate `/cost` and
`/usage` report, covering output + cache-creation + read + input, and **including subagent
spend**). It is **printed dim and never colored** (was: green < $1 · yellow ≥ $1 · red ≥ $3,
retired 2026-07-27).

Three findings retired the coloring, in ascending order of force:

1. **It contradicted the doctrine above.** This section already says high budget with a lean
   `ctx` is the *desired* state; painting it red told you to stop doing the right thing.
2. **The red line sat on the median.** Across 320 sessions the median cost $3.39 against a $3
   red line, so it fired in 54% of sessions and across 49% of all turns worked. And like `⟳`
   it only rises: once lit it stayed lit for a median of 25 more turns (p90 118, max 549).
3. **It was nearly redundant with `⟳`.** corr(turns, `$`) = 0.925 (0.954 in logs) — cost per
   turn is tightly clustered (p10 $0.065, median $0.095, p90 $0.148), so dollars are close to
   turns × a constant. The two segments agreed on color in 70% of sessions.

A `$/turn` **rate** was evaluated as the replacement — non-monotonic, so it can recover, and it
should diagnose "fat context on an expensive model." It was rejected on the numbers: `$/turn` is
67% explained by context size alone (R² = 0.673 against mean ctx), it would have differed in
color from the `ctx` segment in only 18% of sessions, and every top-`$/turn` session was simply
a high-context one (272k–386k mean). It is a third view of a variable already on the bar.

Accuracy was *not* a reason to demote it. Checked against 12,045 real statusline renders, the
bar's `$` tracks `/spend` closely: median ratio 1.05x, 81% within ±25%, landing in a different
color band in only 8% of sessions.

The apparent outliers in that comparison (a session showing $54.37 against $10.33 of actual
transcript spend, another $43.47 against $9.06) are **entirely pre-v2.1.211** and are the
`/clear` carry-forward described below — not a live defect. Bucketing the same log by version
settles it: every carry-forward instance ran 2.1.207 or 2.1.208, all on 2026-07-16, and they
chain visibly — `eb65ddd1` ends at $43.4659929, `5a2fa226` *begins* at $43.4659929 with an empty
context, then ends at $54.3711294, which is exactly where `9f67756c` begins. Across the 43
logged sessions on 2.1.211, 25 on 2.1.217 and 34 on 2.1.218, **zero** carry-forward. The fix
held; no statusline-side workaround is warranted, and the segment should keep using
`.cost.total_cost_usd` rather than re-deriving cost from the transcript (which would cost a full
usage-summing pass plus every subagent file on every render — the transcript read is already
~128 ms on a 3 MB session).

It's session-scoped: resets to $0 on `/clear` (Claude Code ≥ v2.1.211, confirmed empirically —
§8), survives `/compact`, and restarts at $0 on a full resume (the transcript reloads but the
cost counter does not carry forward) — an estimate, not a bill. A `⑃N` marker gives the **number
of subagent transcripts** this session has spawned (their spend is already in the `$`). It is a
count rather than a boolean because the boolean did not discriminate: across sessions ≥20 turns,
those carrying the flag had a *higher* median `$/turn` ($0.116 vs $0.086) and a higher median
peak context (154k vs 120k) than those without — you fan out because the work is hard, so the
flag mostly restated "this is a big session", which `ctx` and `⟳` already say, and it appeared in
13 of the 20 most expensive sessions. The count instead answers a mid-session question you can
act on — *have I delegated anything yet?* — making it a scoreboard for the §5 habit rather than a
badge for something you already knew.

**The marker also inverts.** When the context segment is red and *nothing* has been dispatched,
it renders `⑃0` in red — an alarm for the **absence** of fan-out. This is the state worth
interrupting: a badge that only lights up on good behavior cannot prompt the behavior, whereas
"you are past the compact line and have offloaded nothing" names both the problem and the fix
(§5 — the cheapest exploration turns never touch this thread). It is `/session-audit`'s strongest
flag, computed live from two inputs already on hand rather than after the run is over. It
discriminates: over 322 sessions in the 30 days to 2026-07-27 it fires on **33 (10%)** — against
the 54% that the retired `$` red managed — and it is not a restatement of `ctx` red, selecting
only 37% of the 89 sessions that crossed 150k and staying dark for the 56 that did fan out
(median 2 subagents). The ones it picks are the target shape: median 93 turns, 195k peak, 9 of
them past 250k; in the 20 costliest sessions, 7 were exactly this and cost $308 between them.
The red state is gated on the context segment's own color rather than a second literal
threshold, so it tracks the red line by construction (including the percentage path on
200K-window models) and cannot drift if that line moves again. With no context data it stays
silent — absent fan-out is only damning when the depth is known.

That marker was
**broken from introduction until 2026-07-27**: it grepped the parent transcript for
`"isSidechain":true`, but subagent records are written to a sibling directory,
`<transcript-stem>/subagents/*.jsonl`, and never inlined — across 377 main transcripts in a
30-day window every occurrence of the key was `"isSidechain":false`. It therefore never rendered
once, despite 622 `Agent` dispatches across 138 sessions. `spend-command.sh` and
`session-audit-command.py` always globbed the right location; only the statusline was wrong. For a
per-transcript or per-day breakdown, run `/spend`. On a Claude Code too old to send `.cost`, the
segment falls back to a `~$` proxy (turns × context × cache-read rate) — re-carry cost only, so
it runs low on output-heavy turns; the exact field is why it's preferred.

### The 2026-07-27 baseline — frozen, not reproducible

Every threshold above was set against this measurement: **320 sessions, 16,245 turns, $2,320**
(main $2,165 + subagents $155) over the 30 days ending 2026-07-27. It is recorded here because
**it cannot be recomputed** — the window slides, so a later run of the same script measures a
different month. Compare future measurements against *these* numbers, never against a fresh
"before".

| metric | value |
|---|---|
| session cost | p25 $1.05 · **med $3.39** · p75 $7.19 · p90 $13.58 · max $191.51 |
| session turns | p25 11 · **med 34** · p75 66 · p90 99 · max 593 |
| ctx at session end | p25 61k · **med 105k** · p75 153k · p90 213k |
| red-fire rate (pre-change bands) | `$` 54% of sessions · `⟳` 32% · `ctx` 27% |
| turns worked under red | `$` 49% · `⟳` 37% · `ctx` 31% |
| saturation (turns still red after first firing) | `$` med 25 (max 549) · `⟳` med 29 (max 541) |
| corr(turns, $) | **0.925** — `$` and `⟳` were ~one signal |
| $/turn | p10 $0.065 · med $0.095 · p90 $0.148; **R² 0.673 vs mean ctx** |
| spend above the 150k compact line | **$1,157 = 53%**, from just 88 sessions; top 10 = 32% of ALL spend |
| subagent share of spend | **6.7%**; by tier: Sonnet $76.86, Opus $73.52, **Haiku $4.98** |
| fan-out reach | 119/379 transcripts (31%) had a `subagents/` dir |
| compaction | only 20/320 sessions showed a mid-session ctx drop; 11 of 88 red-ctx sessions recovered |

Two caveats on reading it later. The subagent rows are a **pre-rule** measurement — §5's "every
`Explore` dispatch passes `model: haiku`" is newer than the data, so Haiku's $4.98 is the
baseline that rule has to move, not a verdict on it. And the headline open question is one these
numbers can't settle: 10 sessions caused ~⅓ of the month's spend, all living at 149k–386k
*average* context for hundreds of turns. Better indicators make that visible; they don't make it
stop, and with only 20/320 sessions ever compacting, the behavioral lever is still untested.

**Measurement recipe** (~40 lines of Python; this is the whole method):

- Walk `~/.claude/projects/*/*.jsonl` filtered by mtime. **Dedupe by `message.id`** — Claude Code
  writes one record per content block and copies the same `usage` onto every one, so summing
  naively inflates turns/context ~3× and caps observed batch width at 1.
- Per assistant message: `ctx = input + cache_read + cache_creation`; price with Opus 5/0.5/6.25/10/25,
  Sonnet 3/0.3/3.75/6/15, Haiku 1/0.1/1.25/2/5 per 1M (in/read/write5m/write1h/out); unknown → Opus.
- **Subagent transcripts live in `<session-id>/subagents/*.jsonl`**, a sibling directory — NOT
  inlined, and main transcripts only ever contain `"isSidechain":false`. Missing this undercounts
  spend and was the actual `⑃` bug.
- Replay the statusline's own color functions per turn to get *turn-weighted* band occupancy —
  that, not the end-state, is what shows an indicator has become wallpaper.

---

## 8. Self-assessment & revision

This strategy is a starting calibration, not gospel. Tune it against real usage.

- After a session that felt expensive or hit a wall, note what happened in the revision log
  below (what the context was, what would have helped: earlier subagent, earlier compact,
  a handoff).
- Revisit the per-model thresholds (§2) if the model lineup, pricing, or window sizes change.
- If a pattern recurs (e.g. "always should have subagented the file sweep"), promote it into
  the global `CLAUDE.md` ruleset so it applies automatically.

### Revision log

| Date | Change | Why |
|---|---|---|
| 2026-07-12 | Initial strategy | Derived from cost-mechanism analysis + transcript evidence |
| 2026-07-12 | Added turn counter (`N⟳`) to statusline + §7 thresholds | Make §3 "turns matter" visible; 40-turn red anchored on §1's ~$3-to-re-carry example |
| 2026-07-13 | Statusline cost segment now uses Claude Code's `.cost.total_cost_usd` (exact) instead of the turns×ctx×cache-read proxy; documented in §7 | Proxy modeled re-carry/read only — omitted output + cache-creation, so it ran ~⅓ low (saw $2.09 vs actual $3.39). `/spend` remains the subagent-inclusive figure. |
| 2026-07-15 | Split the **stop dial** (main-thread `ctx`/`⟳`/`$`) from the **budget dial** (cumulative `/spend`) in CLAUDE.md thresholds + §7 | Conflating them invited stopping on high total cost — which punishes the desired fan-out state (high spend, lean `ctx`). Restructure gates on main-thread context; cost is a routing-efficiency audit, not a stop trigger. |
| 2026-07-16 | Corrected the "`.cost.total_cost_usd` is main-thread-only / understates true spend" claim across §7, CLAUDE.md, `statusline-command.sh`, `spend-command.sh`, `spend.md`. It is **session-cumulative and includes subagent spend**, and it **resets to $0 on `/clear`** as of Claude Code v2.1.211 (older builds accumulated). Reframed `/spend` as the per-transcript / per-day scope, not the "only subagent-inclusive" number. | Verified against Claude Code docs + a freshly-cleared transcript that summed to $1.68 raw — the prior comments had the scope, the sign of the error, and subagent-inclusion all wrong. |
| 2026-07-24 | **Resolved the "$8 on a freshly `/clear`'d session" anomaly** (statusline-clear-anomaly handoff). Confirmed the `/clear` reset works and reframed the sighting; qualified the resume behavior in §7. Turned the `statusline-debug` logging off. | 8 days of render logging (11,739 renders, 106 sessions) settled it. **(1)** Only one render ever showed a truly-cleared main thread (`pct≤2`): it read `$1.00` — fresh spend since the clear, *not* a stale prior total (the same session's prior $9.02 was gone; `sid`/`tx` unchanged, so a true in-place reset, not a transcript swap). **(2)** The "$8 anomaly" was **subagent fan-out**, not a broken reset or render lag: four sessions showed low `pct` (5–6, lean main thread) with high `$` ($13–$55), cost climbing *monotonically* across hundreds of renders = active subagent-heavy work. Low-`pct`/high-`$` is the **desired fan-out state** (§7 asymmetry), not a bug. **(3)** Bonus: one clean natural experiment (session resumed next day, same `sid`/`tx`) showed `$9.02 → $0` while `pct` held at 15 — cost re-zeroes on a full resume even though the transcript reloads. Corrected the "carries forward on resume" hedge in §7. |
| 2026-07-26 | Added §1 "The session floor" — what every session pays before turn 1, how to measure it from the transcript, and the first measured baseline per project. | Floor had never been measured. Auditing the 2026-07-26 MCP prune surfaced two things worth writing down: the floor had drifted from ~31.7k (Jul 5) to ~50k, and **the prune accounted for only ~1.1k of the ~8k drop** — the Claude Code 2.1.220 upgrade did the other ~7k. Also records the gotcha that cost the first measurement attempt: `/clear` reuses the running process's MCP connections, so config changes don't take effect (and can't be measured) until a full restart. |
| 2026-07-26 | Replaced §1's estimated savings for `disableWorkflows` / `disableArtifact` with a controlled interactive A/B, and re-measured all four project floors after a full restart. | The estimates (~3.5–4k and ~1.4k, eyeballed off the schemas) were **more than 2× low**: `Workflow` is 7,899 tokens and `Artifact` 4,113, exactly additive at **12,012 on every turn**. That makes two settings lines the single largest floor lever by far — bigger than the MCP prune (~1.1k) and the 2.1.220 upgrade (~7k) combined. Two traps worth recording: headless `claude -p` never loads `Artifact` at all (entrypoint gate), so it scores that flag at zero and undercounts `Workflow` at 6,023; and a session opened *by a slash command* carries the command body inside the measured floor. Floors are now 23.6k–30.6k, roughly half the 2026-07-24 readings. |
| 2026-07-26 | Added [session-floor-history.md](session-floor-history.md) and linked it from §1: the floor timeline, the full attribution of the −20.7k cleanup, a component breakdown of the remaining 23.5k, and four measured-but-unapplied levers. | The numbers were scattered across a handoff and two revision-log rows, with no way to tell a measured figure from an eyeballed one — which is exactly how the ~5k estimate survived. Also records two results that went against expectation and are worth not re-deriving: unlinking the 68 third-party skills bought **0** (they were never in the listing), and Opus 4.8 → 5 *raised* the floor ~4.6k. And it retires a strategy assumption: all four MCP servers now cost 1,426 tokens at the floor because schemas sit behind `ToolSearch`, so MCP is a per-call payload problem, not a floor one. |
| 2026-07-27 | **`⑃` inverted into an absence alarm**: red `⑃0` when the context segment is red and zero subagents have been dispatched (the gray `⑃N` count is unchanged) | Settles the design question deferred when the count shipped earlier the same day. A marker that only lights up on good behavior cannot prompt the behavior — and as a positive signal it was near-redundant with `ctx`/`⟳`. Its *absence* at depth is the actionable state, and it is the one flag `/session-audit` finds most predictive, now computed live from two inputs already on hand. Measured before shipping: over 322 sessions in the prior 30 days it fires on 33 (**10%**) — versus the 54% of the `$` red it replaces in the alarm role — and it is not a proxy for `ctx` red, selecting 37% of the 89 sessions that crossed 150k and staying dark for the 56 that did fan out (median 2 subagents). The selected sessions are the target shape: median 93 turns, 195k peak, 9 past 250k; 7 of the 20 costliest sessions were this pattern and cost $308 between them. Gated on the ctx segment's own color rather than a second literal 150000, so it tracks the red line by construction (percentage path on 200K models included) and cannot drift. Perf unchanged (315 ms/render on a 7.5 MB transcript, identical to the prior commit) — the glob was already being run. |
| 2026-07-27 | Git segment now reports the **worktree** the edits land in, not the cwd, when the two differ — guarded by a same-repo prefix match | Under `/iterate` the session's cwd stays in the main checkout while work happens in `<repo>-worktrees/<KEY>`, so `git -C "$cwd"` answered about main and rendered a bold green ✓ over a dirty tree. Measured live: `acme` main clean at 0 changed files against 5 in its ACME-123 worktree; `northwind` main at 2 against 11 in ACME-124. 108 sessions in a 14-day sample had worktree paths throughout while `.cwd` never entered one. The guard is not optional — this very session scraped `/IdeaProjects/acme-worktrees/ACME-123-…` out of its own shell output while sitting in `claude-skills`, and an unguarded redirect would have reported another repo's branch and dirty state. Same guard applied to the claimed-story segment, which had been showing that bogus key. |
| 2026-07-27 | Closed the `/clear` cost carry-forward investigation as **fixed upstream, no action needed** | Bucketing 12,045 logged renders by version showed every carry-forward instance ran 2.1.207/2.1.208 (all 2026-07-16), chaining visibly across `/clear` — `eb65ddd1` → `5a2fa226` → `9f67756c` each inheriting the previous total. Zero instances across 43 sessions on 2.1.211, 25 on 2.1.217, 34 on 2.1.218. Now on 2.1.220. Rejected the tempting "compute `$` from the transcript ourselves" fix: it would add a usage-summing pass plus every subagent file to a render that already costs ~128 ms on a 3 MB transcript, to solve a bug that no longer exists. |
| 2026-07-27 | Second context tier at **250k → `⚠ handoff`**; `$`/`⑃` recolored from SGR 2 (DIM) to fixed gray `38;5;244`; model segment abbreviated (`Opus 4.8` → `O4.8`) and grayed when it *is* Opus | (a) A handoff prompt at 150k would misfire — 28% of crossings end within 10 turns — but 30% pass 250k at an average $42.55, so the escalation belongs there, not at the compact line. (b) DIM is relative to theme foreground, so a light theme can render it invisible and some terminals drop SGR 2 entirely, silently undoing the demotion; a fixed mid-gray clears contrast on both backgrounds. (c) The main thread ran Opus in 305 of 321 sessions, so a prominent model segment restates the default ~95% of the time; coloring by *surprise* makes the 5× rate difference visible only when it's news. |
| 2026-07-27 | **Indicator recalibration from 30 days of transcript evidence** (320 sessions, 16,245 turns, $2,320). Context segment now *prints* tokens instead of `%`; ctx yellow 130k → 100k; `⟳` yellow/red 20/40 → 30/75; `$` demoted to dim/uncolored; `⑃` fan-out glob fixed. | Every alarm threshold sat at or below the median session, so the bar was red about half the time and carried no information: `$` red fired in 54% of sessions (median session = $3.39 vs a $3 line), `⟳` red in 32%, and 37–49% of all turns worked were spent under a red segment. `$` and `⟳` were also ~one signal (corr 0.925). Worse, the ctx segment printed the one number §2 says to ignore — the 150k red line renders as "15%" on a 1M window. Full derivation and the rejected `$/turn` alternative in §7. |
| 2026-07-27 | Fixed the `⑃` fan-out marker in `statusline-command.sh` | It grepped the parent transcript for `"isSidechain":true`; subagent records live in `<transcript-stem>/subagents/*.jsonl` and are never inlined, so the marker could not fire — 0 renders across 377 transcripts despite 622 `Agent` dispatches. Brought in line with `spend-command.sh:94` / `session-audit-command.py:177`, which were already correct. |
| 2026-07-28 | Retitled CLAUDE.md's payload section from MCP to **tool** payloads; added the size×survival measurement to §1 and a `jq` projection to `/iterate` Step 7 | `/session-audit` traced the fat-payload cost and it landed 70% on `Read`, 3.5x all Atlassian traffic — the guidance had been aimed at the wrong tool. Three distinct causes: every fat read was unbounded (`offset`/`limit` never used), the largest single one was an 83k-token PNG, and 6 of 17 were `/iterate` Step 7 loading `review-memory.json` whole at turn ~2 of a hundred-turn loop. The last is self-inflicted and now loads only sub-0.40-acceptance patterns (35k bytes -> 2.9k), which is lossless because Step 11 only ever downgrades on that threshold. Step 13 correspondingly must `jq` in place: rewriting the file from a projection held in context would drop ~88 of 105 patterns and the dropped high-acceptance ones would re-enter at rate 0, wrongly downgrading real findings. Proportion recorded alongside: the entire 25.2M-token payload problem is ~1.5 days of context dwell |
| 2026-07-28 | Added `hooks/context-advisory.sh` on **UserPromptSubmit**: at 150k and again at 250k, once per band per session, it injects the continue-vs-hand-off decision rule into a turn the user was already taking. | The question "hand off, or finish here?" was costing a full turn to *ask*, at exactly the context sizes where turns are most expensive — and asking it is the wrong move on the numbers, since 28% of 150k crossings end within 10 turns (§7). What's missing at the red line isn't a prompt, it's a rule, and the rule is not a threshold: **hand off when the remaining work's inputs live in artifacts** (PR diff, ticket, plan file, green tests — a fresh session rebuilds them for one session floor, ~24k); **finish inline when they live only in this conversation** (a review in progress, a half-derived diagnosis, corrections given mid-session — a handoff doc cannot carry what was noticed, and re-reading the diff next session spends exactly what the handoff was meant to save). The dollar math alone favours handing off after only ~4 remaining turns, so cost is *not* the deciding term here; reconstructibility is. Delivery mechanism is the other half of the answer: the rule text lives in the hook rather than `CLAUDE.md`, so it costs **zero floor tokens** until the one turn it applies to — putting it in the always-loaded file would tax every session under 150k to serve the 27% that cross it. The 150k band explicitly says *don't* surface it unless the answer is hand off; only the 250k band, where the shed ladder has demonstrably failed, asks for a stated recommendation. Reads ctx from the transcript tail (Claude Code's `.context_window` payload goes to the statusline, not to hooks): 16 ms on a 252 KB transcript, 32 ms on 7.5 MB. `/iterate` already had a hard 130k stop with the same shape; this generalises it to sessions outside that loop, which had nothing. |
| 2026-07-28 | Re-measured the floor and found it had drifted 23.5k → 26.1k in 2.5 days; took `skillListingMaxDescChars: 100` (−1,549) to claw it back to 24.5k, trimmed the JVM backend repo's memory index (−1,235), and added the memory-index rent rule to `CLAUDE.md`. | The floor was treated as a thing you fix once. It isn't: with Claude Code pinned at 2.1.220, the same model, and no config change, ~1.8k appeared from Claude Code's own surface — the same unexplained shape as the Jul 5 → Jul 24 climb, so it needs re-measuring on a schedule, not after changes. Two findings worth not re-deriving: a `CLAUDE.md` prose pass is spent as a lever (six commits of growth were new load-bearing rules, and a full rewrite reclaimed ~85 tokens), and the **memory index is now the only controllable item that grows on its own** — one work repo's nearly doubled to ~3,300 tokens in two days on per-ticket entries for shipped work, a bigger regression than the drift itself. The unlinked-file check matters after a trim: a memory file with no index line is recall-invisible, not archived. |
| 2026-07-28 | **Sorted this table chronologically** (six 07-27 rows had landed mid-table, ahead of 07-16/07-24/07-26), and measured whether the 150k–250k band justifies a *hard* stop. It does not; the 250k line is confirmed. | The table was appended at whatever insertion point was nearest, not in date order — drift, not design; rows are now stable-sorted so intra-day order survives. The substantive question: 30 days to 2026-07-28, **376 main sessions, 18,984 turns, $2,428.76 main + $174.09 subagents**, with each turn's cost attributed to the context *that turn carried*. Spend by band: `<100k` 30.4% · `100–150k` 21.9% · `150–250k` 20.8% · `250k+` 26.9%. Grouping by session **peak** is what settles it. **Sessions peaking 150k–250k** (82, med 78 turns, med $8.09, $707 = 29% of the month) carry only **$22.10** of excess re-carry strictly above the line — 3.1% of their own spend. Even the generous counterfactual, where every turn after the first crossing reruns in a fresh session regrowing from a 25k floor, ceilings at **$106.30/month = $1.30 per session**, *before* subtracting the re-derivation turns a stop forces. It is small because **67% of that group's spend happens below 150k** — those sessions are expensive for being long, not for their tail, so a 150k stop can only ever touch the last third of them. **Sessions peaking ≥250k** are the opposite shape: 26 of 376 (**7%**) carrying **$1,106 = 46% of all spend**, med 196 turns, med $36.23, with **59% of their own cost incurred above 250k** and a $217 ceiling saving. The escalation is already aimed at the right population. Two findings sit underneath: compaction is **still essentially untried** — 22 ctx drops across 15 of 377 sessions, and only **2 of the 82** in the 150–250k group — so the untested lever named in the 2026-07-27 baseline is untested for the same reason a year of thresholds hasn't moved it, nothing *happens* at the red line; and zero-fan-out runs 71% of sessions under 150k but only 32%/35% of the two deeper groups, i.e. fan-out is already the habit where depth is felt. Conclusion: the red line gets an advisory, not a stop (`hooks/context-advisory.sh`, same date); the group-B lever is turn count and earlier fan-out, both of which live below any stop line. |
| 2026-07-29 | Characterised the 26 sessions past 250k, and **demoted `/compact` in the §4 ladder** — the advisory hook no longer offers it as a way to buy runway. | Three drivers, none of them the ones the doc had been tuned against. **(1) Ad-hoc openers.** 21 of the 26 (**89% of that $1,106**) begin with a free-form prompt rather than a slash command, and they share a shape — open-ended investigation with no terminal condition ("investigate how many tenants have…", "let's evaluate the outstanding board tasks", "where are we with jira"). The commanded workflows are not immune to *depth* — `/iterate`-family openers appear **28×** in the 150–250k band — but they are near-immune to *runaway*, appearing **once** past 250k, because they carry a stop (the 130k rule) that ad-hoc work does not. The codified stop works where it exists; it just doesn't exist for the sessions that need it most. **(2) Longevity, not density.** These are sessions resumed across days: durations of 1,809 h, 353 h, 134 h, 103 h. The worst is $190.21 / 764k peak / 593 turns / 353 h. Wall-clock age is a signal the token thresholds cannot see. **(3) Not payloads.** All tool_result content across all 26 is 6.5 MB ≈ 1.6M tokens — negligible against 300–764k contexts re-read over hundreds of turns. Runaways are filled by accumulated *conversation*. Concentration is by repo, not by topic: one product's app repo took $493 of it, its backend $282 and its frontend $240, against $31 for this tooling repo — runaways happen where the *work* is, not where the tooling is. **The compaction finding is the actionable one.** §4 ranked `/compact` second and warned only about lossiness and cache invalidation; the record shows a worse failure. **11 of the 26 runaways had already compacted** — and it did not end them, it extended them: the 715k session compacted having spent $6.52, then spent **$102.09 more over 389 turns**; the 444k one $10.74 → **$71.81 over 378 turns**; the 764k one $156.63 → $33.58 over 175. In the shallow and 150–250k groups the same event looks entirely different — 4–20 turns and cents afterwards, i.e. compaction applied to work that was already finishing. So compaction is not a brake; used at depth it is a **runway extender** that supplies the feeling of shedding without the effect. The honest ladder for a session already in trouble is subagent (prevents context entering) → **end the session**, with `/compact` reserved for work genuinely near done. **Fan-out needs no further study.** Subagent spend by tier week-over-week: Opus 100% (Jul 2–12) → 73% (Jul 13–20) → **7%** (Jul 21–27) → **0%** (Jul 28–29), with Sonnet at 88%/80% and Haiku 4%→20%, while total subagent spend rose $35 → $38 → $76. Rising volume on falling tiers is exactly the intended shape; the routing rule landed and the question is closed. |
| 2026-07-29 | Added two signals to `hooks/context-advisory.sh` that the token thresholds are blind to: **wall-clock age** (≥24h) and **cold resume** (the 1h cache TTL having expired while you were away), both floored at 50k of carried context. | Characterising the runaways showed the deepest sessions are not dense, they are *old* — 1,809 h, 353 h, 134 h of wall clock — and age separates the groups better than anything already on the bar: past 24h describes **1%** of sessions peaking under 150k, **6%** of the 150–250k band, and **50%** of those past 250k, firing on ~6% of all sessions overall. A session that old is usually several tasks wearing one context, and the split is cheap precisely because the tasks were separable all along. The resume signal prices the mechanic in §1 that nothing had ever quantified: **every cache write in these transcripts is 1h TTL** (78.1M write tokens over 7 days, zero at 5m), so a break longer than an hour costs a full re-write of the *entire* carried context at $10/1M on Opus instead of a $0.50/1M read — ~20× for one turn, then back to cheap reads. Measured over 30 days: **$245.65, 10.1% of all spend**, across 175 resumes — $0.62 each under 150k, $1.04 in the middle band, **$2.06** past 250k, worst single instance $7.10 (763k carried after 7.8h away). That reframes stepping away: parking a heavy session is not free the way parking a lean one is, and the fix is the same one the depth band already recommends. Both signals are floored at 50k because a session can be a week old and still be nothing to act on if it never accumulated anything — age is only a warning in company with weight. The resume line fires once per *resume* rather than once per session, since each is a separately billed event. Cost of the whole hook: 44 ms on a 7.5 MB transcript (tail-bounded; the age read is a 60-line head). **A measurement correction worth recording:** the first pass at the re-warm figure priced `cache_creation` at the 5-minute write rate and came out at $148.68. Everything here is 1h TTL, so the real premium is 9.5/5.75 higher. Price cache writes off `cache_creation.ephemeral_1h_input_tokens`, not the flat `cache_creation_input_tokens`. |
| 2026-07-29 | Added **§3a: turn count does not predict the context threshold**. **Rejected: a "checkpoint at turn 80" rule in `CLAUDE.md`.** | Proposed off the four most recent sessions, which all crossed 150k at T81–T101 — a real pattern in the last day's work and an artifact of reading the audit table newest-first. Across all 15 crossings in this repo the crossing turn runs **8, 20, 34, 45, 49, 56, 64, 69, 71, 73, 80, 81, 87, 87, 101** (median 69), so a turn-80 gate **misses 10 of 15** — and `corr(crossing turn, peak) = −0.73`, meaning it misses hardest on the worst sessions. **The mechanism is the finding.** The three earliest crossings (T8/T20/T34, peaks 375k/308k/413k) are not gradual at all: each is a **single user paste of ~570–630 KB** (566,831 / 586,556 / 626,774 chars → 213k–234k `cache_creation` tokens on the next turn) against a 1k median jump elsewhere. **No tool_result ≥6k appears in any of the three**, so the §1 `Read` discipline neither explains nor could have prevented them — this class is exogenous and no agent-side rule reaches it. That splits the two indicators cleanly and shows they are not redundant: `ctx` is magnitude-based and fires the same turn a paste lands (turn 8 was already at 279k while `⟳` sat green at 8 turns), whereas `⟳`'s turn line catches the endogenous 1k/turn mode that magnitude alone reaches late. It also confirms the **context gate on `⟳` is load-bearing** rather than belt-and-braces: one session ran 101 turns to a 143k peak and never crossed, and an ungated turn rule would have compacted it for nothing; across the 10 sessions that reached turn 80, ctx there spanned 121k–179k. The rejected rule would have restated the existing turn-75 line at worse precision while adding permanent floor tokens to every session in every project. Scope stated in §3a: one repo, doc-editing workload — the crossing turns won't transfer, the two mechanisms should. |
| 2026-07-29 | **Rejected: auto-handoff after N minutes of idle.** Recorded so it stays rejected. | Three independent reasons, any one sufficient. **(1) The 30-minute threshold is below the TTL.** Cache entries live 1h, so a 30-minute break costs nothing — the toll starts at 60 minutes. An auto-handoff at 30 min would avoid zero re-warm spend by construction. (2) **The trigger does not select what it claims to.** Of 234 idles ≥30 min in 30 days, **79% were followed by ≥10 more turns** and 54% by ≥30 more; only **4%** ended within two turns. **47% of the month's entire spend ($1,151 of $2,449) happens after the first ≥30-min idle in a session** — the largest single continuation was $186.97 over 551 turns *after* a break. A half-hour gap is lunch, not completion. (3) **The timer is available; the ending is not.** Correcting a claim first made here: the binary exposes **30+** hook events, not nine (`TeammateIdle`, `PostCompact`, `SubagentStart`, `FileChanged`, `PermissionRequest`, `TaskCompleted` and others all verified present) — the original count came from grepping only for the nine names already assumed, which is circular. Idle *is* observable: `TeammateIdle` and `Notification`'s `idle_prompt` are edge-triggered when a session becomes idle, and `/loop` and `/schedule` (`CronCreate`, `ScheduleWakeup`) are a genuine wall-clock scheduler that re-submits a prompt with no user activity while the process runs. **What does not exist is a way to end a live session from outside the model.** A hook's `continue:false` ends the current *turn*, not the session; `EndConversation` is model-invoked and cannot be triggered by a hook (`PreToolUse` does not even fire for it); Remote Control can send `/clear`, but it is a user-authenticated remote client, not local IPC. Also unresolved: whether a fully-detached grandchild of an async hook survives that hook's timeout is **unspecified** — the detachment test run here used a plain shell, not a Claude Code hook, so it does not settle the case that matters. So the buildable version is only an auto-*drafted* document (~$41/month on Haiku for these idles) while the session runs on and pays the toll anyway. A subagent is not the mechanism either — they neither persist nor watch a clock. Above all it contradicts the objective: spending live working state to reclaim ~$1.23 optimizes `$/day`, which is the thing explicitly not being optimized. The non-destructive version already shipped — the cold-resume and age lines price the toll at the moment of return and leave the decision alone. |
| 2026-08-03 | Added `hooks/context-press.sh` on **PostToolUse**: the same 150k/250k bands and the same land-vs-continue-vs-hand-off rule as `context-advisory.sh`, but fired mid-run instead of on a user prompt. Shares the advisory's once-per-band state file so the pair never double-presses. | The advisory shipped 2026-07-28 on **UserPromptSubmit**, which fires only when the human types — and a `/session-audit` over 108 sessions of this project showed the dwell it exists for happens in long *autonomous* stretches where no prompt arrives: 17 sessions dwelled ≥150k, and the two worst crossed at turn 81 then ran 35 more assistant turns, and at turn 69 then ran 39 more. Seven of the 17 had zero subagent offload. So the mechanism was structurally blind to exactly the runs it was written for — the same trap `seam-press.sh` had already named in its own header ("UserPromptSubmit would work but only fires when the human types, which IS the manual step being removed"), applied to the window boundary and never carried over to the context threshold. The pathological case is invisible to a per-prompt hook by construction: a `/claude-api` skill invocation took a session **57k → 280k in one turn** (07-16 11:03, peaked 375k), sailing past 150k and 250k with no prompt in between; the three sessions that invoked that skill are the three highest peaks of all 108 (413k / 375k / 308k, nothing else within 79k), which is also why `CLAUDE.md` now routes doc-shaped skills through a subagent. **Cost was the design constraint, since this runs after every tool call**, and it is why this is a sibling rather than an edit to the advisory: the advisory spends ~7 subprocesses, affordable once per user turn and not once per tool call. Two-stage gate — stage 1 is bash-builtin regex on the payload plus one `read` and one integer compare (no subprocess, no `jq`), stage 2 does the `tail`+`jq` at most once per 15s per session. Measured: **18 ms on the every-call path vs 20 ms for `seam-press.sh`** on the same event, and 34 ms on the throttled path against a 12 MB transcript — hook overhead on PostToolUse roughly doubles in relative terms and stays negligible in absolute ones. Three things carried over from `seam-press.sh` rather than rediscovered: the atomic `mkdir` claim (a wide batch fires N concurrent PostToolUse processes, and read-then-write would press N times — verified here at 30 parallel calls → exactly 1 press, which matters because penalising wide batches would penalise the exact behaviour §3 asks for); the attribution block naming the hook and its config path, without which a Sonnet agent correctly refused the press as prompt injection; and `2>` preceding `<` on the stamp-file read, since a PostToolUse hook writing to stderr surfaces as a tool error on every call. **Main thread only, and that is correctness rather than policy:** `transcript_path` is the *parent's* inside a subagent, so pressing there would report someone else's context — the subagent is exempted on `agent_id`, which is the only usable identity key. |
| 2026-08-22 | **Corrected the Read/Bash/Edit batching figures** (32/17/13 → **47.8 / 25.0 / 43.2**), and measured whether the rules in `CLAUDE.md` change behaviour at all, by diffing each rule's own before/after against its commit date across 2,061 transcripts. | The old figures counted transcript **lines**. The recipe above already says to dedupe by `message.id` and names the exact consequence — *"caps observed batch width at 1"* — and the batching measurement did not follow it; hand-verified on one session with 247 assistant lines but 116 distinct `message.id`s, where line-granularity reports **zero** multi-tool turns. Regrouped over **33,919 main-thread turns**: `Read` 47.8%, `Edit` 43.2%, `Bash` 25.0%. Edit is not the laggard; the headline is `Bash` alone, 22,570 calls with 16,917 solo. **The substantive finding is that durability tracks what a rule encodes.** Rules stating an *unguessable fact* held for a month: the omitted-`model` failure mode on `Explore` dispatches went **36% → 0%** (n=323 after) and haiku share 18% → 67%; `mcp__github__list_pull_requests` fell from **14.2% → 1.4%** of PR listings while listing volume grew ~2.5×; per-session `createJiraIssue` dropped 0.445 → 0.244. A rule asking for a *habit* decayed instead: Edit batching stepped from **30.3%** (n=2,903) to **63.5%** (n=2,120) the day after the rule landed, held ~a week, then fell back to **33.3%** (n=558) — baseline. Its sibling clause never moved anything at all: `Bash` batching is flat 19–29% across the whole month on 22,570 calls, before and after. So prose buys about a week on a habit, and if the habit matters it wants a hook, not a sentence. **A rule also gets exactly one imperative** — every headline clause moved and not one sub-clause did, 0 for 3: `minimal_output`/`fields` still passed on 4 of the 6 surviving MCP calls, the mandated `"sonnet: "` reason written on 60% of overrides (43 of 108 skip it), "search first" flat at 38% → 35%. Attach a qualifier and it reads as commentary; if it must bind, it needs to be its own rule or its own gate. Two rules failed the audit outright and were changed in `CLAUDE.md` the same day: `/claude-api` (2 invocations in the entire corpus, both predating the rule) and the absolute image-Read ban (69 reads after it landed, 49 of them in video and graphics work where reading the frame is the task — the rule was wrong, not ignored). **Caveat:** all of this is correlational. The corpus starts 2026-07-23, so July rules have thin before-windows (27 dispatches), and project mix shifts between windows. The Edit step is the one result whose discontinuity is sharp enough to carry real weight on its own. |
| 2026-08-23 | **`/iterate` Step 5.6 now stops unconditionally at PR-open**, replacing the 80k `ctx` gate from 2026-08-01, and stops *without* writing a handoff. §2d amended in place — the measurement is unchanged, the counterfactual it was priced against was wrong. | The 80k number came from comparing two **disciplined** outcomes: split at 50k and re-enter at 54–71k, versus continue and land somewhere modest. Under that comparison splitting loses, which is why the gate was not simply "always split". But that is not what the data shows happening when this seam lets a session through. In the same 144-run sample, **63% ended ≥150k and 21% ≥200k**, and **26% sat under 130k at PR-open, cleared the gate honestly, and crossed anyway**; the 320-session baseline puts session-end `ctx` at p75 **153k**, p90 **213k**; and the 2026-07-28 trio crossed at turns 52/61/32 then ran **81/24/52 more turns above** the threshold, peaking 240k/174k/237k. Priced against the real alternative the split is not a marginal loss — it is what keeps a run out of the quadratic tail. **The gate's shape, not its number, is the failure**: a `ctx` threshold is a judgment call made mid-flow against momentum, i.e. a *habit*, and the 2026-08-22 audit in §8 found habit-shaped rules decay to baseline in about a week while a fact or a fixed procedure step holds for a month. An unconditional stop has no number to read and no call to make, so there is nothing to erode. Secondary reasons it sits at *this* point: PR-open is where state is provably outside the conversation and where a human most often walks away, and the session cannot know how long the break will be — waiting for the first review is the case with no counter-argument at all, since the bot's latency is wall-clock and Step 6 reconstructs the review from the PR regardless. Cost when the split is genuinely unnecessary is bounded: median arrival here is **129k**, already above 80k, so only the light minority changes behaviour, at a wash-to-~20k loss. The handoff was dropped for the reason Step 14 already gives at the merge gate — nothing to re-derive, so it only restates the PR into a file someone later has to sweep. Also added: a `reason` field on deferred/dismissed findings in the session file (status records that a call was made, not what it was, so a resumed session re-litigates it), and a note that if the *reviewer* needs that reason it belongs in the PR thread, since the session file is machine-local and deleted at Step 14. **Placement was chosen so the rule fires**: `commands/iterate.md` only — the per-project wrapper commands delegate to it verbatim and override nothing, so one edit covers every project at zero session-floor cost. **Open check:** post-2026-08-01 compliance with the 80k gate specifically was never measured; the direct test is `ctx` on the turn after `gh pr create` for runs since then. If Session A usually continued into the review loop, the gate was dead on arrival. If a later audit shows Step 5.6 being run past anyway, the fallback is a press hook on that tool call, not more prose. |

| 2026-10-17 | **Opus 5 → 5.5 verdict: stay.** Windows 09-01→09-23 vs 09-24→10-16. $/merged-PR **$14.6 → $8.8**, merged PRs 134 → 266. Priced at Opus 5 rates the after window is $13.9, so the cut is the price ($4/$0.20/$20 vs $5/$0.50/$25 per 1M), not behaviour. Main thread did get leaner per PR: turns −14%, output −22%, cache-read −17%, median ctx at PR-open 146k → 123k. Subagent spend rose $144 → $719, $345 of it 254 Opus adversarial/security reviews (86% carried an `opus:` reason). Quality held on BE/FE; RMM's review coverage fell 84% → 69% and rework rose 12% → ≥21% (§0a re-runs). Also: `spend-command.sh` was pricing 5.5 as Opus 5, overstating it ~57%; fixed. Rework got a mechanical rule. | Confidence is moderate, not A/B. The model, the skills and the repo mix all changed together: BE+FE went from 6 to 53 merged PRs, and 4.5% of after-window turns were still on Opus 5. Opus 5.5 cache reads now cost less than Sonnet's $0.30, so "cache-read scales with tier" is no longer true and a long Opus main thread is relatively cheaper. Routing still favours Sonnet on output and input price. The RMM regression is the §0a pattern (no `pull_request` trigger), not a model effect. |
| 2026-10-29 | **Two rules backed by hooks after a 5-week audit; the BE rework scare was the metric.** 09-22→10-29: $/merged-PR $10.6 → ~$8.5, about 16 PRs/day flat for two weeks, no session over 250k since 10-06, Opus subagent spend $344 → ~$4 after 10-13. Two CLAUDE.md rules did not hold: 39% of Explore dispatches after 10-13 skipped haiku (38 in 7 days, none with a reason), and 86% of main-thread Bash calls were solo (75% at the 08-22 baseline), $493 of $976 in 7 days. `hooks/agent-model-guard.py` now denies the first. `hooks/bash-batch-press.py` adds one line after 3 solo read-only lookups and logs each press. BE rework read ≥16% (14/89). Re-classified, 13 of the 14 were the changelog master or a planned ticket with `fix` in its title. The one real defect was #366 → #394, an audit write in REQUIRES_NEW that couldn't see its uncommitted org. So BE needs no lander, and the rule above now excludes registries. FE catch-ups after /land and the BEHIND fix: 2 in 10 landings (0.20) vs 27/27 on 10-27/28. `bin/usage-windows` was pricing 5.5 as Opus 5 (~47% over); fixed. | The catch-up read is 14 hours, mostly overnight, and can't separate /land from the BEHIND fix; re-read after a full working day. The Bash press targets only read-only runs, so it can move only part of the solo share; judge it from its log against this 86%. |
| 2026-11-16 | **`/iterate` grill gate: keep, triggers unchanged** (`orchestration-rationale.md#iterate-grill`). | 14 runs, median 3 questions (max 4), 0 follow-up fix PRs. Rework vs baseline is confounded by the 10-29 bot-prompt change (findings/PR 0.11 → 0.60), and against the concurrent control the grilled PRs had slightly fewer rounds (1.64 vs 1.88). Too cheap to be worth a controlled re-test. |
