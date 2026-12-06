# Orchestration rationale

The why behind rules in `/orchestrate`, `/iterate`, `/land` and `/queue`: dated incidents and measurements, moved verbatim out of the command files so the commands read as spec.
Each section is anchored by the id in its heading; the command file points here as `docs/orchestration-rationale.md#<id>`. The rules live in the commands. `git log` holds the rest.

## /orchestrate

### orchestrate-origin

Rule: Why the command exists.

> Built from RMM-61 (2026-09-09 → 10-13): eight successive orchestrator sessions and about 1,100
> cross-session messages, each improvised from scratch. The failures that repeated are the rules
> below:

### orchestrate-scope

Rule: Scope is this project's sessions.

> When the user said "go ahead" on acme-api #336, the orchestrator correctly
>   sent it to the acme-api pane that owned #336.

### orchestrate-read-cheaply

Rule: Read state cheaply.

> Pulling diffs here is how RMM-61 orchestrators burned through 180k.

### orchestrate-no-cap

Rule: No fixed cap on peers.

> (A cap of 4 shipped with this skill on 10-13 with nothing behind the number, and peers
> stayed idle while ready tickets waited.)

### orchestrate-file-overlap

Rule: Parallel by the graph isn't parallel on disk.

> One
> a11y wave (2026-10) was nine graph-independent PRs through the same nav and
> settings files: 6 of the 8 merged needed 1–3 merges from main, and one still conflicted.

### orchestrate-stop-before-spawn

Rule: Stop a merged peer, never clear it.

> A clear keeps
> the name it was spawned under, so ACME-121's row said acme-120 and showed acme-120's merged PR
> (2026-10-19).

### orchestrate-lead-and-brief

Rule: Lead as prompt, brief by message.

> flattened, it outruns the
> shell's ~1 KB input line and arrives cut off (2026-10-13, acme-api).

### orchestrate-clear-chain

Rule: Chain clear and prompt with &&.

> in the old context (acme-api, 2026-10-13). Don't pipe

### orchestrate-panes

Rule: Use --panes, not hand-parsed herdr.

> `--status` only counts sessions per space; three orchestrators reached past it to parse
> `herdr agent list` by hand (2026-10-14). To see what a peer's screen says, `herdr pane read
> <pane> | tail -25`; acme-api read `herdr --help` and `herdr pane --help` to find that.

### orchestrate-name-the-clear

Rule: Say so when you clear a peer.

> ("clearing acme-api-df and -3f;
> leave them"). Otherwise the user clears it too, after your prompt has gone in, and wipes it
> (acme-api, 2026-10-13: two `/handoffs continue` prompts lost that way).

### orchestrate-later-ask

Rule: Later: versus Ask:.

> An optional ask written as `Ask:` led Needs you on 10-23 and was passed over 7
> times. With no

### orchestrate-one-decision

Rule: One decision per Ask:.

> (`say "merge #1377" and/or "merge #1378"` was answered verbatim in a minute on 2026-10-22)

> or
> five numbered questions with a go-ahead tacked on (acme-api, 2026-10-20, answered with one blanket
> yes 8h later) are not:

### orchestrate-ask-dropped

Rule: An ask passed over twice is dropped.

>  acme-api
> repeated a "Still yours to decide" list on four messages that were never answered.

### orchestrate-companion-run

Rule: Repeat the companion-run lines.

> don't
> write "still yours from earlier" (2026-10-26).

>  The acme-api orchestrator queued
> three of them mid-report on 2026-10-14, where they scrolled away.

### orchestrate-succession-name

Rule: Keep the succession sentence word for word.

>  Without it rmm-306
>    sat outside northwind-orch's fleet (2026-10-23).

### orchestrate-broadcast-once

Rule: Only the outgoing orchestrator broadcasts.

> When both
>    sent it, every peer got two (acme-api, 2026-10-14).

### orchestrate-spawn-allowed

Rule: Spawning /iterate is allowed.

>   replaces the 2026-09-29 rule that kept spawning merge-capable flows a human click (see
>   `workstation/docs/plans/2026-09-29-triage-dashboard.md`).

### orchestrate-fleet-notes

Rule: Peers read and append to one notes file per epic (`fleets/<EPIC>.notes.md`). Step 9 offers
lasting lines to the user and does not write them anywhere.

> Added 2026-11-06, **unmeasured**. It's borrowed from Cursor Projects (beta 2026-09-10), whose
> Project files let one agent's discovery ("how to test service X") reach every later agent.
> Before this, our peers shared what they learned only through the orchestrator's `SendMessage`
> or not at all, so each one could rediscover the same test setup or trap. The notes are pull,
> not push: each peer reads them once, at start. They're scoped to the fleet and die with it,
> unlike memory, which is rent paid every session.
>
> Verdict criterion, over at least 2 fleets:
> - **Contribution:** lines per fleet and distinct contributing tickets.
> - **Exposure:** the share of peers that read the file.
> - **Effect:** "repeated stumbles," meaning the same failing command or the same discovery in
>   2 or more peers of one epic, before vs after.
>
> If there are fewer than 3 lines per fleet, or the reads are under half the peers, the brief
> line is being ignored. Remove it, or make the append an explicit `/iterate` step. If stumbles
> don't fall, remove it.

## /iterate

### iterate-context

Rule: Context discipline and the two-session split.

> `/session-audit` shows context balloons during the iterations, not during discovery, so offloading
> reads is necessary but not sufficient. The failure is noticing the 130k crossing after the fact:
> you are already above it when you decide to act. Session floor ~46k before the first prompt
> (`docs/context-cost-strategy.md` §2e, 146 runs), plan work ~15k, implementation 60k to 180k, and
> review/fix is a loop that re-enters implementation. Splitting between plan and implement moves
> ~15k against a 46k floor, a net loss. Findings and diffs are re-fetched on resume, so the loop is
> cheapest whole. A `ctx` threshold at PR-open would be a judgment call made mid-flow against
> momentum, the shape of rule that decays; the runs that cleared such a gate ended at 150-240k.

### iterate-step5-measurements

Rule: Step 5's four reading rules.

> Measured 2026-08-01/02, 146 runs: 46k floor before turn 1, the remaining ~83k at ~750 tokens/turn
> across a median 110 turns to PR-open. 46% of pre-PR reads passed no `offset`/`limit` and ran 2.1x
> larger (801 vs 376 median tokens). 52% of runs re-read paths already in context, 135k tokens in
> all. Two screenshots cost 96k tokens, one of them 83k. Bash results were 19% of pre-PR context.

### iterate-sibling-sites

Rule: The sibling-site search is a subagent dispatch, not conditional.

> Past runs added an ownership check to one of two parallel controllers, and normalized a field at
> the write site but not in the three denormalized copies it fanned out to: an auth gap and a
> data-consistency bug, two to three extra review cycles each. When the dispatch read "if it spans
> more than a couple of files," 29% of measured runs dispatched nothing before opening a PR. Results
> come back at a median of 269 tokens. The comment check: four PRs from one orchestrated wave
> over-commented alike, at 29%+ added-comment density against a 12.7% repo baseline. Size split: the
> 2026-10 mobile-parity wave shipped four PRs of 1300-1700 non-test lines with the shared refactors
> that parallel siblings needed buried inside them.

### iterate-pattern-tickets

Rule: Sites left out of scope go to the lead in a fleet, and are filed without asking when `pattern_tickets: file`.

> 2026-11-25/26, one org-lockdown epic: at least 11 sibling or pattern asks across 10 sessions,
> each one `AskUserQuestion` round and one turn from the user. One role-gate pattern was raised
> 5 times by 3 implementers and sat as the orchestrator's `Later: file the role-check pattern ticket`
> for ~32h and ~20 status lines before it was filed. Another ticket's siblings were "out; report to
> lead" and never filed. Every ask got the answer "file it" or "include it", so the ask was cost
> with no decision in it. The user granted `pattern_tickets: file` for that project on 2026-11-26.

### orchestrate-pattern-tickets

Rule: A PATTERN report is deduped against the fleet notes and filed on arrival, never parked as a Later.

> Same incident as `#iterate-pattern-tickets`: a pattern parked as `Later:` keeps being found by
> every later peer that touches its package, and each finding is another report and another ask.

### refine-pattern-sweep

Rule: An ask that applies a rule gets a structural search at refine time; the sites go in Scope.

> The 2026-11-25 ARCH org-lockdown epic (17 tickets, one session) named one controller per ticket.
> Five of the seven patterns its implementers found mid-PR could each be listed by one search:
> write mappings under `controller/sports` (role gate), `log.*(email|recipient)` (email in logs),
> `// delete org invites?` (invite cleanup), `courierService.send*` in a loop (sync send),
> `loadAndAuthorize` SYSADMIN waivers. `/iterate` Step 5.1 found them all, but only after scope was
> fixed, so each one became a fork or a pattern ticket.

### iterate-arm-the-stop

Rule: Arm the stop at yellow.

> Measured
> 2026-07-28, three concurrent runs: crossed compact at turns 52/61/32, then ran **81/24/52 more
> turns above it**, peaking 240k/174k/237k; each ended correctly and the fresh sessions came back
> at 54–71k. The seam was right, reached one story late. So check

### iterate-story-boundary

Rule: A story boundary is a stop.

>  Measured 2026-08-01: *half* the post-PR
>   growth in the worst runs was the next ticket starting, not the review loop.

### iterate-companion-run

Rule: Companion-run lines go last.

> peer's pane may be cleared a minute later (2026-10-14).

### iterate-companion-press

Rule: companion-press hook.

>  Through 2026-10-26 the user had to ask for a runnable
> form in nine sessions, and a week of turn endings had 140 of these.

### iterate-orchestrated-next

Rule: Orchestrated Next: line.

> a copyable `/clear` in Walter
>    had the user clear the pane first (2026-10-19).

### iterate-review-memory

Rule: Load the projection, not the file.

> (measured
> 2026-07-28: 105 patterns / 8.9k tokens in one work repo, 96 / 7.2k in another — 6 of the 17
> largest `Read` payloads observed)

### iterate-review-pending

Rule: Pending-review branch ordering.

> **Latent, not observed:** measured 2026-08-02 over 24
>      PRs, the bot posts ~30s after open while the earliest trigger any run produced was **8
>      minutes** in, so bullet 1 has been catching every case. It would surface

### iterate-max-rounds

Rule: Stop re-triggering after max_rounds.

> , which is
>    how RMM-61 ran passes 4 through 16. At the cap

### iterate-behind-not-reason

Rule: BEHIND is not a reason to update from main.

>  On 10-27/28 one frontend repo with
> three orchestrators took 26 catch-up merges for 27 landings; one branch merged main four times,
> and three did it twice within 15 minutes. Update from main only when:

### iterate-chained-admin-merge

Rule: Chain the checks into the admin merge.

> Unchained, the classifier
>    refused a typed `merge #N` as Merge Without Review (2026-10-19).

### iterate-promotion-owes

Rule: Record what promotion still owes.

> and that is where RMM-61's 14 orphaned items came
>    from:

### iterate-grill

Rule: Step 5.2 grills (decision tree, no 3-question cap) on underspecified or contract-changing
work.

> Added 2026-11-02. It adapts the "grill me" interview technique. As a standalone
> skill it would never fire: 68 installed third-party skills drew 0 invocations in 263 sessions,
> because a second command rarely gets invoked mid-flow. So it lives inside the gate that runs on
> every ticket. The bet: a wrong assumption caught at the plan costs one question, while one caught
> in review costs a rework cycle. The triggers (no criteria, schema/contract change, multi-repo,
> plan line without a criterion) are the shapes that already drive multi-round reviews. Verdict
> criterion: review rounds and follow-up fix PRs per ticket on triggered runs, before vs after. If
> rounds don't fall, or grilling runs more than ~8 questions per ticket, narrow the triggers.
>
> **Read 2026-11-16: keep, triggers unchanged. The benefit is unproven.** It fires: 14 GRILL
> runs (13 in one product's backend and frontend, 1 in another). It is cheap: 1 to 4 questions, median 3, far under
> the 8 cap. No run fired on multi-repo alone. Of 36 answers, 31 took the recommended option
> verbatim. 3 or 4 grills could have been decided without asking.
> 10 changed the plan. The rework comparison is confounded. Bot findings per merged PR went 0.11 →
> 0.21 → 0.60 over 10-19..11-08, in step with the 10-29 review-prompt change, so post-11-02 PRs all
> look worse than the baseline. Against the concurrent control (trigger-shaped PRs since 11-02 with
> no GRILL), grilled PRs had slightly fewer finding rounds: mean 1.64 vs 1.88, backend 2.09 vs 3.29.
> Neither group had a follow-up fix PR (the two flagged were planned second PRs), against 11% in the
> baseline. Human CHANGES_REQUESTED was 0 everywhere. n=14, all merged 11-03..04 on hand-picked
> large tickets. At 3 questions the cost doesn't justify another experiment, so none is scheduled.
> Revisit only if a grill runs past 8 questions or answers stop changing plans. `/plans create`'s
> grill hasn't run: no plan made since 11-02 has a `Decisions of record`. `/iterate` appended
> grill answers to `server-notes.md`, and the next grill on that epic didn't re-ask them.

## /land

### land-why

Rule: Lander plan of record.

> (`/land`; plan: `~/.claude/plans/walter-lander.md`.)

> every merge puts every
> other open PR `BEHIND`. With three orchestrators each ordering only their own gate, peers caught
> up in parallel and main moved again before they merged: on 10-27/28 one frontend repo took 26
> catch-up merges for 27 landings, and each one was a full CI run plus a dismissed approval. Nobody
> owned `main` across orchestrators. This session does. It's the merge queue GitHub only sells on
> Enterprise, with conflicts handled by agents. Plan of record: `~/.claude/plans/walter-lander.md`.

### land-batch-dependabot

Rule: One batch go-ahead for Dependabot.

>  Eight bumps
>   asked one at a time cluttered acme-web's lander on 10-29.

### land-head-green

Rule: The head-green grant.

> The user granted it on 2026-10-29 for unattended landing (plan phase 5). Only

> and CI is the evidence
>     (the user, 2026-10-29). A Dependabot

### land-measuring

Rule: Catch-up baseline.

> The 10-27/28 baseline without a lander was
> 26 catch-ups for 27 landings.

## /queue

### queue-general-purpose

Rule: Use general-purpose, not Explore.

> — tried 2026-08-18: the `Explore` agent could not
>   invoke the Atlassian MCP tools (it fell back to asking for credentials); `general-purpose` ran
>   them fine.

### queue-branch-sweep

Rule: Branch sweep catches unpushed-PR sessions.

>  Verified 2026-08-18: two of the six recent branches on one repo had no PR.

### queue-nothing-cached

Rule: Nothing is cached.

>  — 5 tickets were claimed inside a single conversation on 2026-08-18. A
