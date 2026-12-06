# Fan-out analysis — sizing the Herdr spaces

Measured 2026-08-27, to answer three questions the space template depends on:
which repos belong together, how many agents to provision, and what booting
them all at once costs.

Everything here is re-runnable. Where a number and an intuition disagreed, the
number is recorded alongside what it corrected.

## 1. Which repos share a space

Question: should spaces be split per **repo** or per **project**?

Method — ticket keys from git, not from transcripts (cheaper and complete):

```bash
git -C <repo> log --all --since='12 months ago' --format='%ad|%s' --date=short \
  | grep -oiE 'ARCH-[0-9]+' | sort -u
```

then `comm` the two sets, and for the intersection compare per-repo commit-date
ranges per ticket.

| | count | share |
|---|---|---|
| backend-only | 166 | |
| frontend-only | 82 | |
| **both repos** | **53** | 17.6% of all 301 tickets |
| | | **24.2%** of backend tickets |
| | | **39.3%** of frontend tickets |

**The decisive number: 52 of the 53 shared tickets have a literal shared commit
day in both repos.** The single exception (ACME-82) is a one-day gap. There is
no "touched both repos, months apart" population — full-stack work is same-day
work.

`northwind` uses the `RMM-` namespace with zero `ARCH-` overlap: a genuinely
independent product.

**Conclusion:** project-split. `acme-api` + `acme-web` share the
`pm` space and are never separated; the `bimodal` tab puts a be and fe pane side
by side because the pair is the unit of work. `northwind` gets its own space.

**Correction recorded:** an intermediate pass reported "24% of tickets are
full-stack". That was 53/219, where 219 is the *backend* ticket count, not the
301 distinct tickets. The share of all tickets is 17.6%; the 24% figure is
specifically the backend-side rate. The asymmetry is the interesting part and
was hidden by the mislabel.

## 2. How many agents

Method: for every top-level transcript (`~/.claude/projects/*/*.jsonl`,
excluding `*/subagents/*.jsonl`), take `[first_ts, last_ts]`, then sweep for
maximum overlap. Reported both raw and segmented — segmented splits a session
wherever consecutive records are >60 min apart, and is the trustworthy variant.
Window: 2026-07-27 → 2026-08-27.

| repo | peak | median | p90 | % active time >=4 | % active time >=5 |
|---|---|---|---|---|---|
| acme-api | **8** | 3 | 6 | 37-39% | 18-23% |
| acme-web | 5-6 | 1 | 3 | 1.4-7% | 0.5-0.6% |
| northwind | **4** (never exceeded) | 1 | 1-2 | ~0.02-0.19% | **0%** |
| backend+frontend combined | 10-11 | 3-5 | 7 | 49-68% | 37-57% |

**Against the working estimate of "5 backend / 5 frontend / 4 northwind":**

- **northwind: exactly right.** Peak is 4, never 5.
- **acme-web: right at the peak, wrong about typicality.** 5-6 did
  happen, but >=5 covers under 1% of active time (2-3 days). It is an edge case.
- **acme-api: understated.** Real peak is **8**. Running at >=4 is the
  normal state (37-39% of active time, most active days), and >=5 occurs on 16+
  distinct days. This is routine, not a spike.

The template ships 6 backend agents (2 bimodal + 4 backend tab). Provisioning to
the observed backend peak means 6 in the `backend` tab, which is the per-tab cap.

## 3. What booting them costs

Three axes measured separately, because they have different answers.

### Memory — a non-issue

One agent's whole process tree (the `claude` process plus MCP/plugin children),
measured live via a `ps` walk from the session pid:

```
560.6 MB  one agent session
  x 8 =  4.4 GB      x15 =  8.2 GB      x18 =  9.9 GB
```

On 64 GB with 84% free. You could run 40 before memory mattered.

### Tokens — the real cost, and it is still small

Sample of 41 recent top-level sessions, all `claude-opus-5`. "Floor" is
`input + cache_creation + cache_read` on the first assistant message: everything
loaded before any work happens (system prompt, CLAUDE.md, hook output, skill
listings, MCP tool schemas).

| repo | median floor | p90 | max |
|---|---|---|---|
| acme-api | 38,880 | 40,235 | 54,561 |
| acme-web | **30,811** | 31,953 | 47,045 |
| northwind | 36,322 | 39,094 | 39,161 |
| all | **38,392** | 40,169 | 54,561 |

Median split: **68.3% cache_creation, 31.7% cache_read**; `input_tokens` is ~2.
The floor is essentially all context, not prompt.

The 68% matters: cache *creation* is charged at a premium and **does not
amortise across separate sessions**. Eighteen agents means eighteen independent
caches, each paying its own creation cost. There is no shared-prefix discount
between panes.

At 18 agents: ~691k tokens of floor before a single instruction is typed.
Going 8 -> 15 agents is ~228-266k extra one-off, roughly **$3-3.50** at metered
Opus list pricing. Trivial in dollars. The binding constraint is the rolling
usage window, not marginal spend.

`costUSD` does not exist in transcripts (0/42 records) — Claude Code does not log
per-turn dollar cost, so all dollar figures here are derived from token counts
and list pricing.

### Wall clock — the cost you actually feel

Two different measurements, and they disagree — usefully.

*From transcripts*, time-to-interactive restricted to plausible fresh boots
(<120s; 19/41 of the sample) has **median ~28s**. The unrestricted median of
143.8s is contaminated by resumed sessions whose first timestamp belongs to a
much older turn.

*Measured live*, one `herdr agent start` returned in **~5s** wall clock,
including workspace creation and the pane-ready poll below. These measure
different things: Herdr returns when the agent accepts input, while the
transcript delta also spans the first API round-trip. The Herdr number is the
one that governs how long the launcher blocks.

`herdr agent start` blocks until the agent is interactive, so the launcher's
starts serialise. At the observed ~5s the full 18-agent board is **~1.5-2
minutes**; if boots behave more like the 28s transcript figure under load it is
closer to 8-9 minutes. Only n=1 was measured live, so treat the fast number as
indicative, not established. `--space pm` remains the usual move.

### Pane readiness is a separate, real failure

A pane exists before its shell has drawn a prompt, and `agent start` rejects one
that is not yet "an available shell":

```
agent_pane_busy: agent target pane wG:p1 is not an available shell
```

A freshly split pane fails this **every time**, immediately. The builder polls
(0.5s x 24) rather than sleeping a fixed guess, and retries only on
`agent_pane_busy` — a bad agent name or unknown kind will not fix itself and
should fail fast. The previous launcher's `sleep 0.3` after pane creation was
covering this same hazard; dropping it on the grounds that `agent start` blocks
was wrong, because that blocking begins only *after* the pane is accepted.

**Contention: no signal found, and that is not the same as none.** Sessions with
zero other starts within +/-60s had a *higher* median TTI (35.8s) than those with
1-2 concurrent starts (6.7s). No case with 3+ simultaneous starts was observed,
so a burst of 18 is genuinely unmeasured territory.

## Caveats

1. Q1 excludes Task-tool subagent transcripts. Including them puts peak
   concurrency at 20-21, but that is in-session fan-out, not separate panes —
   the wrong unit for sizing a terminal layout.
2. Raw first/last spans overstate concurrency for idle sessions; the segmented
   figures are the ones to trust.
3. Git history is 12 months and uses author dates, not "when work happened".
   Multi-day tickets in the shared set suggest the same-day clustering is real
   rather than a squash-merge artifact.
4. The token sample is the 20 most recent files per repo, so it reflects current
   CLAUDE.md/MCP config rather than an August average.
5. If billing is a subscription rather than metered API, the dollar figures do
   not apply; the usage window is the constraint either way.
