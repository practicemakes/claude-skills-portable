# Atlassian MCP: Why It's a Token-Cost Culprit

A companion to [context-cost-strategy.md](context-cost-strategy.md). That doc covers
how session context cost accrues in general; this one is a case study in a single MCP
server — **Atlassian (Jira/Confluence)** — that is disproportionately expensive, why,
and the operating rules that keep it cheap.

The mechanism is the same one from the context-cost doc: **context is a per-turn tax.**
Anything a tool dumps into the thread gets re-read on every subsequent turn at the
cache-read rate. Atlassian is a repeat offender on three axes at once — broad tool
surface, verbose native payloads, and metadata dumps — so it deserves its own note.

---

## 1. Broad tool surface (~35 tools)

The Atlassian server registers ~35 tools: Jira issue CRUD, transitions, worklogs,
issue-type metadata, Confluence pages/comments/spaces, CQL/JQL search, user lookup,
and more. Every tool's name + description + full JSON schema occupies context.

In our setup these are **deferred behind ToolSearch** precisely to avoid loading all of
them — but the moment you fetch a handful, each verbose schema lands in-thread and stays
there for the rest of the session. Compare with a product's own domain server (~12 focused,
read-only tools) or any single-purpose server.

**Rule:** ToolSearch-load only the *specific* Atlassian tools the task needs, not the set.

---

## 2. Verbose native payloads (the real killer)

The response bodies are structurally token-heavy before you've done anything useful:

- **ADF (Atlassian Document Format).** Jira descriptions/comments and Confluence bodies
  come back as deeply-nested JSON node trees. A one-paragraph description is hundreds of
  tokens of `{"type":"paragraph","content":[{"type":"text",...}]}` scaffolding — you pay
  for the wrapper, not the words.
- **Everything-and-the-kitchen-sink fields.** `getJiraIssue` returns *every* field by
  default — custom fields, rendered fields, watchers, votes, changelog, subtasks, links —
  most of which you didn't ask for. A single issue fetch is easily **5–15k tokens.**
- **Confluence storage format.** Page bodies arrive as "storage format" (bulky XHTML-ish
  markup), far heavier than the equivalent plain text or markdown.

Because of the per-turn tax, a 12k-token issue fetch isn't a one-time cost — on Opus at
$0.50/1M cache-read it's ~$0.006 **re-read every turn** for the rest of the session until
you compact it away. Two or three fat issue fetches early in a long session quietly become
the dominant line item.

**`fields` is advisory on `getJiraIssue`, not binding (measured 2026-08-18).** Two calls
passing `fields: ["components","summary"]` came back with the *default* set anyway — summary,
issuetype, components, project, **description**, assignee, status — landing two full ADF
descriptions (~2.5k tokens each) on the main thread from a request that asked for two scalar
fields. Invocations `0b9c598d-9b07-4612-8776-48797edc8943` and
`6b75dbaa-7374-4f49-af92-1e98be574360`, tool `getJiraIssue`, env prod.

This is §4's correction arriving on the single-issue path. There, field width turned out not to
be the lever for *search* because cost tracks result count; here it is not a lever at all,
because the parameter does not bind. The consequence is specific and worth stating plainly: the
guard hook's `main thread, getJiraIssue with no fields -> deny` rule reads the *presence* of a
`fields` list as evidence the fetch is bounded, and that inference does not hold. A narrow
`fields` list is a request, not a guarantee, so the only reliable control on the single-issue
path is the same one search already needed — **run it in a subagent.**

**Rules:**
- On Jira reads, request a narrow `fields` list (key, summary, status, assignee) instead
  of the full issue whenever the tool allows — but treat it as a hint that may be ignored, and
  size the decision to run inline as though the full issue is coming back.
- Fetch the *one* issue in full only after search has narrowed you down to it.
- Treat a raw issue/page fetch as spent context — a good `/compact` or subagent candidate
  (see §5 below and context-cost-strategy §4–5).

---

## 3. Metadata tools are the single biggest hits

`getJiraIssueTypeMetaWithFields` and `listJiraProjectIssueTypesMetadata` (both via `executeRead` on v2) dump the full
field configuration for every issue type — allowed values, custom-field schemas, the
works. These routinely run **20k+ tokens each.**

**Rule:** don't call the `*MetaWithFields` / `*IssueTypesMetadata` tools unless you're
actively building a create/edit payload and need the field schema. Never call them "just
to look."

---

## 4. Search fans out

`searchJiraIssuesUsingJql` and `searchConfluence` return N full-ish objects per
page, so cost scales with result count. A loose query over a big project can return a
wall of issues you'll re-carry for the rest of the session.

**Rule:** tight JQL/CQL, then a single full fetch of the winner — and run any *sweep* in a
subagent (§5), because for search there is no parameter that makes it cheap.

**Field width is not the lever for search — result count is (measured 2026-07-30).** Over 1,131
Atlassian calls in 8 days, 97% of `fields`-bearing calls already passed a narrow list, and the
fattest main-thread results were narrow anyway:

| call (EDT) | tokens | `fields` passed |
|---|---|---|
| 07-29 Wed 15:30 | 10,022 | `summary,status,updated,project` |
| 07-26 Sun 10:37 | 9,776 | `summary,status,issuetype` |
| 07-28 Tue 13:35 | 9,737 | `key,summary,status` |

`key,summary,status` is as narrow as the tool goes and still cost 9,737 tokens — it is 50–100
issues × ~200 tokens each. And on v1 **`maxResults` floored at 50** (schema: "Max (50-100)"; v2 honors it, see the 2026-11-16 log entry), so the
"small result limits" half of the old rule was never achievable. Narrowing fields still matters
for `getJiraIssue`, where a single issue's ADF `description` is the whole cost; it does close to
nothing for a board-wide search.

**Enforced by hook as of 2026-07-30 — `hooks/atlassian-payload-guard.py` (PreToolUse).** Because
the only remaining lever is *where the call runs*, the gate routes by thread rather than by
payload shape:

| context | policy |
|---|---|
| subagent call (`agent_id`/`agent_type` on the payload) | always allow — that is the destination we want |
| main thread, bounded key lookup (`key = X`, `key in (…)`) | allow — the result set is what you typed |
| main thread, any other JQL | **deny**, with instructions to dispatch a haiku subagent |
| main thread, `getJiraIssue`/JQL with no `fields` | **deny** (the default-13 ADF fetch) |
| main thread, `fields=['*all']` | **deny** |
| main thread, ADF field without `responseContentFormat='markdown'` | **deny** |

Escape hatch: `CLAUDE_ATLASSIAN_GUARD=off`. The hook exists because the prose version of this
rule demonstrably did not hold for ad-hoc calls even while the command-wired version held at
97% — model discipline tracked the instructions it was *given at the call site*, not the ones
written in a doc.

**Enforced in the story commands (2026-07-24).** The `/next` family — `/next` and any
project-specific fork of it — now dispatches its `searchJiraIssuesUsingJql` + issue-link blocker
walk to a haiku subagent that returns a compact candidate table — the ADF payload stays in the
subagent window instead of the main thread. The `/iterate` family's Step 1 narrows the
initial `getJiraIssue` to light routing fields only (`summary`, `status`, `assignee`,
`issuelinks`, `components`, `labels`) and defer the ADF-heavy `description`/acceptance
criteria to Step 6's existing subagent. As of 2026-07-28 the `/next` family's own three
`getJiraIssue` sites are narrowed per-site rather than uniformly, because they ask different
questions: Step 1 takes the same light routing list, Step 3's collision pre-check takes
`status` + `assignee`, and Step 4's read-after-write takes `status` alone. So for the loop
commands this rule is wired, not just documented; ad-hoc JQL/`getJiraIssue` calls outside
those commands still rely on following the rules here — and that is now the *only* leak
path left, which is what the 2026-07-28 measurement below found.

**Keep this in proportion.** Measured 2026-07-28 across 215 sessions in two work repos, the
residual re-read cost of every ≥6k tool_result — payload size × turns it survived — totalled
25.2M cache-read tokens (~$12.60 at Opus rates). Atlassian's whole share of that was **$2.53**;
plain `Read` was **$8.80**, 70% of it. Over the same period a *single day* of dwelling above
the compact threshold cost ~$15. Payload narrowing is worth doing because it is nearly free,
not because it moves the number — if you are choosing where to spend effort, the context
threshold in the loop commands outranks everything on this page by two orders of magnitude.

---

## 5. Prefer the lean alternative

If your product exposes its own **read-only** MCP over its domain data, it is a fraction of
the cost — focused tools, plain-JSON responses, no ADF. When the need is "look up an
org / profile / task", reach for the domain server before Atlassian.

When you *do* need Atlassian's data but the intermediate is bulky (search results, a full
page body, metadata), that's a textbook **subagent** case (context-cost-strategy §5): the
token-heavy fetch happens in the subagent's own window, and the parent thread gets back a
small conclusion instead of re-reading ADF on every turn.

---

## Quick reference

| Do | Instead of |
|---|---|
| ToolSearch-load only the tools you need | Loading the whole Atlassian tool set |
| Subagent any `getJiraIssue` you'd mind paying full price for — `fields` may be ignored | Trusting a narrow `fields` list to bound the payload (measured: it did not) |
| Subagent every JQL sweep; inline only bounded `key in (…)` lookups or a page of ≤20 rows | Any board-wide search over 20 rows on the main thread (default page is 50) |
| Skip `*MetaWithFields` unless building a payload | Calling metadata tools to "look" (20k+ each) |
| The product's own MCP for read-only lookups | Atlassian for data another server already has |
| Subagent the bulky fetch, keep the conclusion | Carrying raw ADF/storage-format in the main thread |

**One-liner:** Atlassian is a broad, chatty API wrapped 1:1 as MCP tools, and its native
payloads (ADF + full-field responses + metadata dumps) are token-heavy *before* they're
useful. Fetch narrow, fetch late, and offload the bulk to a subagent.

---

### Revision log

| Date | Change | Why |
|---|---|---|
| 2026-07-12 | Initial note | Session analysis of why Atlassian MCP dominates token usage |
| 2026-08-18 | §2: `fields` is advisory on `getJiraIssue` — a narrow list came back as the full default set, ADF description included | Spot-checking a component backfill, two calls asking for `["components","summary"]` returned the default-13 shape anyway. Field-narrowing was the one lever §4 left standing for single-issue reads, and it does not bind. The guard hook infers boundedness from the presence of a `fields` list, so its single-issue rule is weaker than written — subagent routing is the only control that has survived measurement on both paths |
| 2026-07-24 | Noted subagent-routing/field-narrowing now enforced in `/next` + `/iterate` families | Session audit caught JQL payloads landing on the main thread; the fix wires §4–5 into the story commands rather than relying on model discipline |
| 2026-07-28 | Narrowed the `/next` family's own three `getJiraIssue` sites per-site; added the proportion note to §4 | The 2026-07-24 entry closed the JQL path but left `getJiraIssue` on default full-fetch at the claim/verify sites. Measuring the fix first showed the whole page is worth ~$2.53 against ~$15/day of context dwell — recorded so the next reader tunes payloads only because they are cheap, not because they are the lever |
| 2026-07-30 | Corrected §4: field width is not the lever for *search*; added `hooks/atlassian-payload-guard.py` to enforce the subagent routing the prose could not | Measuring before fixing (1,131 calls / 8 days) killed the intended fix: `fields` compliance was already 97%, and the fattest results were narrow — `key,summary,status` cost 9,737 tokens because search cost is result **count**, and `maxResults` floors at 50. The old rule's "small result limits" clause was never achievable. Since the only lever left is which thread the call runs on, the gate routes by thread. Note the shape of the failure: the command-wired rule held at 97% while the identical rule in prose did not bind ad-hoc calls at all — put rules at the call site, not in a doc |
| 2026-11-16 | v2 endpoint: `maxResults` is honored and rows are ~4× lighter; the guard now passes main-thread pages of ≤20 rows and also covers `executeRead` → `getJiraBoardIssueData` | Re-measured on RMM with `fields=summary,status`: 50 rows ~2.6k tokens (v1 ~9.7k for the same width), 10 rows ~570, default page still 50; `getJiraIssue` with no `fields` ~635 on one ticket. The v1 "floors at 50" premise in §4 no longer holds, so a 20-row cap (~1.1k tokens) replaces the blanket deny. `executeRead` adds a second JQL path the old name-matched gate could not see |
| 2026-07-30 | Fixed the guard's subagent exemption: detect `agent_id`/`agent_type` on the payload, not `/subagents/` in `transcript_path`. Added `tests/test-atlassian-payload-guard.py` | The exemption shipped same-day and was unreachable for **every** subagent: a subagent's payload reports the *parent session's* transcript, so the `/subagents/` substring never appeared. The gate therefore denied the board sweep *and* denied the haiku subagent its own deny text tells you to dispatch — a closed loop with no legal path, which is worse than having no gate. Caught only because a story-loop run needed a board listing and the dispatched agent came back asking permission instead of data. Two lessons: an allow-branch needs a test as much as a deny-branch does (all the hand-verification went into the denies), and a hook's payload contract is an empirical fact to be dumped and read, not inferred from where the files happen to live |
