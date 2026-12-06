# Handoffs

One command to **create, list, resume, and clean up** handoff documents — state snapshots that
let the next session (or a fresh context after `/compact`) resume without re-deriving. Part of
the context/cost strategy (`claude-skills/docs/context-cost-strategy.md`).

Handoffs live in `~/.claude/handoffs/<project>/YYYY-MM-DD-<slug>.md` and are **never
auto-deleted** — this command surfaces stale ones so you decide what to continue, keep, or
remove.

> **A handoff is not a plan.** `/plans` holds the per-epic decisions-of-record in
> `~/.claude/plans/` — undated, global, and with **no terminal state**, because an epic's
> semantics and traps stay true after its last PR merges. A handoff is a dated snapshot that is
> *designed to die* on `resolve`. The rule that keeps both honest: **durable material goes in
> the plan and is linked from the handoff, never copied into it.** Copying is what produces
> several independently-ageing statements of the same fact — and a handoff that outlives its
> accuracy is what put two sessions on one ticket on 2026-09-19. See `/plans` §Plan vs handoff.

**Lifecycle — three states, and only the terminal one is safe to sweep blindly:**

| status | meaning | set by |
|--------|---------|--------|
| `open` | created, not yet resumed | `create` |
| `consumed` | a session **picked it up** — work may or may not be done | `continue`, on pickup |
| `resolved` | the work is **verified complete** — safe to delete | the resolving session / iterate loop, on genuine completion |

The key distinction: `consumed` marks that someone *started*, not that the work *finished* —
`continue` sets it the instant a handoff is read. So `consumed` is **not** a trustworthy
deletion signal; `resolved` is. When you actually finish a handoff's Next steps, mark it
`resolved` (or delete it outright). `clean` trusts `resolved` and still hand-checks `consumed`.

## Usage

```
/handoffs                     # LIST across ALL projects (default), open/recent first
/handoffs here                # list only the current project's handoffs
/handoffs create [task]       # write a handoff for the current task (was /handoff)
/handoffs continue            # resume the most recent OPEN handoff in this project (no scan)
/handoffs continue <slug>     # resume a specific handoff (loads it, marks consumed)
/handoffs resolve [slug]      # mark a handoff resolved (work done) — or delete it outright
/handoffs clean               # sweep resolved freely; hand-check consumed/>7d, delete w/ confirm
```

## Addressing a handoff — the slug is the ONLY ID. Never number the rows.

**A handoff is addressed by its slug**: the filename with the `YYYY-MM-DD-` prefix and `.md`
stripped — `acme-123-www-redirect`, `payment-digest-oom`. Match a **unique, case-insensitive
substring** of it, so `continue drift` and `continue acme-456-spec-drift-ci` both work.

**Do not render an index column, and do not accept an ordinal as an argument.** This is a
deliberate reversal — `/handoffs` used to number its rows and take `continue <n>`, and that
silently sent sessions to the wrong handoff.

> **Why ordinals were removed.** An index is a *render-time position over a mutable directory*,
> not an identity. It shifts when any handoff is created, deleted, or resolved — by this session
> or another one — and a new project directory sorting early shifts every row at once. Observed
> 2026-08-12: a handoff was row 9 at session start and row 8 twenty minutes later, mid-`clean`.
>
> The reordering isn't the real damage; the **failure mode** is. A stale ordinal fails *open* —
> it resolves to a different real handoff, `continue` marks it consumed, and the session starts
> working the wrong task with no signal anything went wrong. A stale slug fails *closed*: it
> matches nothing and the command stops. Slugs are not merely more stable, they are wrong in a
> **safe direction**, which is why this holds even for a list rendered one turn ago.

**Resolution rules — none of them mutate without naming the target first:**
- **Exactly one slug match** → that's the target. Echo `project/slug` before mutating.
- **Two or more slug matches** → list them (project, slug, status, age) and ask. Don't pick.
  Near-collisions are real: two live handoffs once shared the `acme-123-endpoint-` prefix
  across two projects, so a short substring resolved to both.
- **No slug match → treat the argument as a *description*, then ask.** This is the common
  case in practice, not the exception. Measured over the sessions after slugs shipped, the
  argument was a phrase — `continue the rls work`, `continue the jira board one`, `continue
  the blue sky resolution handoff` — far more often than it was an ID. Match the phrase's
  words against each handoff's slug **and** its `task:` line, then **name the single best
  candidate and ask before touching it**, or list the top few when it's genuinely close.
  A description is a hint, never an address: it does not authorize a silent write.
- **Still nothing** → say so plainly and stop. **Never fall back to the newest handoff, or to
  the one this session already has open** — a miss usually means the handoff was swept, and
  silently retargeting recreates the exact bug this design removes.
- **A bare number** → don't resolve it, and don't just error. Ordinals are gone for the
  reasons above, but the habit outlives them; render the current list with slugs and ask
  which one they meant.

Match across **all projects** by default; `here` scopes to the current one. Slugs are unique
within a project by construction and near-unique across them; when two projects do collide,
disambiguate as `<project>/<slug>`.

## Instructions

> The `SessionStart` hook already prints this project's open handoffs at session start for
> ~free. To resume the one it named, go straight to `continue` — don't re-scan.

### `create [task]`  (replaces the old `/handoff`)

Capture the current task's state so a future session resumes cheaply. If no task argument is
given, infer it from the branch, open PRs/tickets, and what this session has been doing.

> **First, check it isn't merge-stranded.** If the only thing left is "this PR is green and
> needs a human to merge it," **don't write a handoff** — see §*Awaiting merge* below. A handoff
> earns its keep by carrying state that is expensive to re-derive; a green PR re-derives itself
> in one `gh pr view`. Write the handoff when something *else* is also unfinished.

> **Then check it isn't the next link in a chain — supersede, never append.** Scan this project
> for an `open` or `consumed` handoff on the same thread (same ticket key in the slug or `refs`,
> or the same task line). If one exists, the new handoff **replaces** it: carry every one of its
> still-open Next steps and open questions forward into the new file (rewritten, not pasted),
> set `supersedes: <old-slug>` in the new frontmatter, and set the old one `status: resolved`.
> **Never append an "Update (session N)" section to an existing handoff** — rewrite its Current
> state instead. RMM-61 ran through ~7 successive handoffs plus appended session sections, and
> items dropped between links until `RMM-61-open-items.md` had to be rebuilt by hand on
> 2026-10-11 and found 14 that nothing tracked. One live handoff per thread is what makes
> "nothing dropped" checkable.
>
> **Epic work: finish-line items go in the plan's ledger, not here.** If the ticket's epic has a
> plan, anything that must happen before the *epic* is done — a promotion script, an external
> reply, an approval, a ticket that still needs filing — is a row in the plan's `Finish-line
> ledger` with an owner (see `/plans` §Finish-line ledger). The handoff links the plan and
> carries only this session's half-done work.

1. **Project name** = `basename` of the git top-level (`git rev-parse --show-toplevel`), else
   the cwd basename.
2. **Target path** = `~/.claude/handoffs/<project>/YYYY-MM-DD-<short-slug>.md` (slug from the
   ticket key or a 2–4 word task name, kebab-case). Create the `<project>/` dir if needed.
3. **Write it tight** — a handoff, not a novel. Capture what a future session genuinely can't
   re-derive cheaply. **Carry distilled state, not just pointers**: the resuming session pays
   context to re-read whatever this file makes it chase, so write down the *fact* you'd
   otherwise re-derive (the value, the decision, the signature, the wrong line) first, and keep
   `path:line` pointers only for depth fetched on demand. **If the ticket belongs to an epic
   with a plan (`~/.claude/plans/<KEY>-*.md`), link it and delete anything you were about to
   restate from it** — the plan is the one copy, and a handoff that paraphrases it will drift
   from it. Shape:

   ```markdown
   ---
   status: open
   created: <YYYY-MM-DD>
   project: <project>
   task: <one-line task name>
   refs: [<PR #>, <ticket>, ...]
   supersedes: <old-slug>   # only when replacing a predecessor on the same thread
   ---

   > Plan: `~/.claude/plans/<KEY>-<slug>.md` — epic decisions of record, read first.
   > (omit this line entirely when the epic has no plan)

   ## Goal
   <one or two lines — what "done" looks like>

   ## Current state
   <what's implemented, what's verified, what's NOT yet done or confirmed>

   ## Next steps
   1. <concrete next action>
   2. ...

   ## Key facts / files / commands
   - <distilled fact the next session would otherwise re-derive> (`path:line` for depth)
   - `<command>` — what it does / when to run

   ## Gotchas / open questions
   - <traps, decisions still open, things that surprised you>
   ```

4. **Set `status: open`.** The `SessionStart` hook surfaces open handoffs; `continue` later
   marks them `consumed`, and `resolve` (or finishing the work) marks them `resolved`.
5. **Confirm** the path and give a one-line summary. Do **not** dump the file back into the
   conversation — the point is to move state *out* of context. End with
   ``Next: `/handoffs continue <slug>` `` (the `/iterate` Step 5.6 form): Walter's Hand off is
   followed by Clear, and the fresh session in that pane needs the exact slug, not the newest.

### Awaiting merge — a queue, not a handoff

Merge always waits for an explicit human instruction, so "code done, review clean, not merged"
is a routine end state for every iterate loop. It has been the single most common thing in this
directory — and it is the *worst* fit for a handoff document, because a green PR carries its own
state: the diff, the review thread, the CI result, and the mergeable flag are all one `gh pr
view` away. Writing 40 lines to say "merge #942" costs more to produce and re-read than it saves.

**Instead of `create`, report and stop.** Two or three lines: PR number, mergeable status, and
what remains (human approval, promotion, Jira transition).

**Write a handoff only when something besides the merge is unfinished** — an open decision, a
half-applied fix, or a promotion sequence with ordering constraints (index-before-query,
migration ordering, deploy-before-flag). Then the handoff is about *that*, and the merge is one
line inside it.

**Surfacing the queue is cheap** — read it from the source rather than from files:

```sh
gh search prs --author=@me --state=open --json repository,number,title,url \
  --template '{{range .}}{{.repository.nameWithOwner}}#{{.number}} {{.title}}{{"\n"}}{{end}}'
```

When listing handoffs (below), if a handoff's body is *only* a merge block, say so in the row
and suggest resolving it rather than continuing it.

### Default (no subcommand) — list across ALL projects

1. **Scan in ONE command.** Don't `ls` → read-each-frontmatter as separate turns. Emit all row
   data in a single call, then render — no per-file follow-up reads:

   ```sh
   d=~/.claude/handoffs
   for f in "$d"/*/*.md; do [ -e "$f" ] || continue
     s=$(grep -m1 '^status:'  "$f" | sed 's/status:[[:space:]]*//')
     t=$(grep -m1 '^task:'    "$f" | sed 's/task:[[:space:]]*//')
     c=$(grep -m1 '^created:' "$f" | sed 's/created:[[:space:]]*//')
     p=$(basename "$(dirname "$f")")
     g=$(basename "$f" .md); g=${g#[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]-}
     echo "$g|$s|$c|$p|$t|$f"; done
   ```

   `$g` is the **slug** — the addressable ID. There is deliberately no counter in this loop.

   For `here` (current project only), replace the first line with
   `d=~/.claude/handoffs/$(basename "$(git rev-parse --show-toplevel 2>/dev/null || pwd)")`
   and glob `"$d"/*.md` (drop the `$p`/project column).

2. **Render** as a compact table (`slug | task | status | age | project`). **The first column is
   the slug — never an index.** Compute `age` from `created`. Flag sweepability in two tiers:
   **`resolved` = safe to sweep** (work verified done); **stale = needs a look** —
   `status: consumed`, or `status: open` and older than **7 days**. Past **14 days** an
   unresolved handoff is almost never resumed — mark those rows `STALE` (the `SessionStart` hook
   tags them the same way) and suggest `resolve` or delete rather than `continue`. Show open/recent first. None →
   say so in one line. If any are sweepable, note that `clean` sweeps `resolved` freely and
   hand-checks the rest, `continue` resumes this project's newest open, and `continue <slug>` a
   specific one. Keep it brief; don't dump full bodies.

   Keep the slug column readable — it's what the user types back, possibly days later, and it is
   the only handle the table hands them.

### `continue` — resume work

- **No arg** — the fast path: resume the **most recent open** handoff *in the current project*
  without scanning or rendering the list. Find it in one command, then `Read` only that file:

  ```sh
  d=~/.claude/handoffs/$(basename "$(git rev-parse --show-toplevel 2>/dev/null || pwd)")
  for f in $(ls -t "$d"/*.md 2>/dev/null); do
    grep -qE '^status:[[:space:]]*(consumed|resolved)' "$f" || { echo "$f"; break; }
  done
  ```

  (`ls -t` = newest first; first still-`open` handoff is the target.) Prints nothing → none
  open; say so in one line.

- **`<slug>`** — resolve the substring against the scan per §*Addressing a handoff* (one match →
  go; zero or many → report and change nothing). `Read` that one file. Then, for either form:
  **echo the resolved `project/slug` and the task line before you write anything**, summarize its
  Goal + Next steps, mark it `status: consumed` (edit frontmatter in place — resuming marks
  pickup, not completion; never delete here), and pick up the work.

  Echoing matters because `continue` is the one read-shaped command that *mutates*: it flips
  status and then commits a whole session to that task. Naming the target first is what lets the
  user catch a wrong resolution in the second before the work starts, not an hour into it.

  **Close the loop when you finish.** `consumed` only records that you started. When the
  handoff's Next steps are genuinely done and verified, mark it `resolved` (or delete it) —
  don't leave it `consumed`, because that's the ambiguous state a later `clean` can't sweep
  without re-investigating whether the work actually landed. See `resolve` below.

  **Re-orient via a subagent, not this thread.** If getting oriented needs reading the
  handoff's Key files / refs / a PR diff, dispatch **one** `Explore` (or `general-purpose`)
  agent with the handoff body as its brief and have it return a compact map. **Pin it to Haiku**
  (`model: haiku`) — re-orientation is a mechanical read-and-summarize sweep, and an unpinned
  subagent inherits the parent's model (Opus), i.e. the "Opus subagent on a mechanical sweep"
  waste the cost strategy warns against. Bump to Sonnet only if the re-orient needs real
  reasoning over a large/ambiguous diff. Do **not** read those files inline here — that re-loads
  the exact context the handoff existed to move *out*. Read inline only the 1–2 files you're
  about to edit.

### `resolve [slug]` — mark work complete (the missing "done" signal)

The terminal transition: the handoff's Next steps are finished and verified, so record that
durably instead of leaving it `consumed`.

1. **Target** — with `<slug>`, resolve it per §*Addressing a handoff*. With no arg, the handoff
   this session consumed (or the current project's newest `consumed` one). **Echo the resolved
   `project/slug` before writing** — same reasoning as `continue`, and more so here, because
   `resolved` is what later licenses a blind delete.
2. **Verify it's actually done** — glance at the Next steps / open loops. If any are still
   open (like a config left dirty in another repo), *don't* resolve — say what's still open and
   leave it `consumed`. Resolving is a claim that the work landed; don't rubber-stamp it.
3. **Set `status: resolved`** (edit frontmatter in place), or **delete outright** if you want no
   lingering record — both are terminal. A one-line confirmation; don't dump the body.

> **Automated callers** (the `/iterate` loops) call this at end-of-run against the handoff they
> consumed, once the loop's own completion criteria are met — never on mere session end, since a
> `consumed` handoff routinely outlives one session.

### `clean` — sweep finished + surface stale

**Re-scan first, and again after deleting.** This directory is *cross-session mutable state* —
other sessions and `/iterate` loops `continue` and `resolve` these same files while you work, so
a table rendered earlier in the conversation (even one turn ago) is a snapshot, not a live view.
Statuses flip underneath you, and `consumed → resolved` is exactly the flip that changes what's
sweepable. Run the §*Default* scan command at the start of `clean`, and run it once more after
the tier-1 deletions before rendering the hand-check list — that second scan is one cheap call
and it's what catches handoffs resolved mid-conversation. Never sweep or render from a stale
in-context table.

Then two tiers, because `consumed ≠ done`:

1. **`resolved` → sweep freely.** The done-judgment was already made when it was resolved, so
   delete these without re-investigating. Show what you're removing (**slug** + task + age) and
   go; a batch confirmation is enough, no per-item interrogation.
2. **`consumed` or `open >7d` → hand-check.** These are *not* known-done. List them with **slug**
   + task + age and ask which to delete. For a `consumed` one whose doneness is unclear, offer to
   investigate (or `resolve`) rather than blind-delete. Only delete after explicit confirmation.
   Never delete an `open` handoff younger than 7 days without the user naming it directly.

**`clean` is where ordinals did the most damage, and why they're gone.** It is the one command
that deletes rows *and* re-renders the survivors, so the old index shifted twice inside a single
invocation — every row below a tier-1 deletion moved up before the user was asked which tier-2
ones to sweep. Answering that question with a number from the pre-sweep table pointed at the
wrong file. Ask for slugs, take back slugs (§*Addressing a handoff*); an answer of "delete the
`payment-digest-oom` one" survives any amount of reordering.

> The same staleness applies to any handoff list you've already shown the user. If they say a
> table looks outdated, just re-run the scan — it's one command, and re-scanning is always
> cheaper than acting on a wrong row. Slugs make a stale *table* survivable, not a stale
> *status*: the row still points at the right file, but its status may have flipped underneath
> you, so re-scan before you sweep.
