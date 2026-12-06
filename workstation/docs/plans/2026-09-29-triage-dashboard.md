# Triage dashboard — plan of record

**Problem.** Sessions fan out across six Herdr spaces (~40 panes). The work is
fine; the *ordering* is not. Knowing which session needs me next means visiting
every pane. On 2026-09-29 one session had sat blocked on an `AskUserQuestion`
for ~45 hours while its neighbours churned.

**Decision.** Keep the interactive Claude Code sessions in Herdr panes. Build a
local web page that ranks them by what they need from me, shows the ask inline,
and jumps to (or answers) the pane. No runner, no headless sessions, no LLM in
the loop.

Rejected for now — the `HANDOFF-agent-dashboard.md` orchestrator (headless
`claude -p` runners, worktree/build queue, Postgres). It replaces Herdr to solve
a problem Herdr doesn't have; the problem is prioritisation. Revisit only if
UI-launched runs become a real need. Headless sessions share the transcript
format and `--resume`, so nothing here blocks that path.

## Sources — all already on the machine

| need | source |
|---|---|
| pane, name, space, status (`blocked`/`done`/`idle`/`working`/`unknown`) | `herdr api snapshot` → `agents[]` |
| Claude Code session id | `agents[].agent_session.value` |
| title, PR, last prompt, last message, pending tool use, context size | `~/.claude/projects/*/<session>.jsonl` (tail only) |
| the prompt as rendered, for blocked panes | `herdr agent read --source visible` |
| act | `herdr agent focus` / `send-keys` / `prompt` |

## Ordering — deterministic

1. `blocked` — a permission prompt, `AskUserQuestion`, or plan approval.
2. `done` — turn ended, not yet looked at.
3. `unknown`
4. `idle` — seen, parked. Collapsed.
5. `working` — collapsed to a count.

Within a tier: sessions of ≥100k context whose 1h prompt cache expires within
10 minutes first (letting them go cold re-bills the whole context), then oldest
wait first. Wait is measured from the transcript's last assistant entry, so it
survives a dashboard restart.

## Guardrails

Binds `127.0.0.1` only. Rejects foreign `Host` (DNS rebinding) and foreign
`Origin` on writes; writes require `application/json`, so a cross-site form
can't reach them. Pane ids are checked against the live snapshot, keys against
an allowlist, and every `herdr` call is `execFile` with an argv — no shell.
Phone access is out of scope until this is on Tailscale with auth.

## Scaling (added the same day)

`herdr-spaces.py --spawn/--retire` add or remove one session on the live
board; the dashboard calls them. Caps live in the builder — 4 panes per tab,
16 per space — so every caller gets the same ceiling. Jira triggering reuses
the skills rather than a Jira client: `/acme-next` and `/next` already choose and
claim the top ready ticket with an atomic transition, so a one-click spawn with
that first prompt *is* "start the next ready ticket". A ticket picker (read-only
JQL in the dashboard) would need a Jira API token and is deferred.

An orchestrating agent may call `--spawn` for claim-and-plan work. It must not
spawn merge-capable flows (`/iterate`, `/acme-iterate`, `/nw-iterate` run through
merge): launching those stays a human click, per the never-merge-unprompted
guardrail.

**Superseded 2026-10-13** by `commands/orchestrate.md`: an orchestrator may spawn
`/iterate` peers. `/iterate` stops at the merge gate on its own, and the go-ahead
is still the human's, given per PR (Walter's Merge #N, or a named PR that the
orchestrator types into that peer's prompt).

## Page and session lifecycle (2026-10-01)

**React.** The vanilla page rebuilt its list with `innerHTML` every poll; a
"waiting since" clock in the markup meant it never matched, so the page
flickered and lost focus, hover and armed buttons, held together by guards for
typing, selection and scroll. Ported to React + Vite (`dashboard/web/`, built
to a gitignored `dist/` that `server.js` serves). The guards are gone.

**Ways out of a session, short of closing it.** Retire alone threw the pane
away. Now, in `herdr-spaces.py` so every caller shares them:

| action | does | pane |
|---|---|---|
| `--clear` | `agent prompt /clear`; Herdr picks up the new session id | kept |
| `--restart` | `/exit`, wait for Herdr to drop the agent (~1s), `agent start` same name (~3.5s) | kept |
| `--stop` | `/exit`, label the pane `slot` | kept, idle shell |
| `--retire` | close | gone |

All four log the conversation they leave to `retired.jsonl` with its resume
id, and refuse a `working`/`blocked` session without `--force`.

**Slots are on-demand executors.** `--spawn` fills a `slot` in the same space
and directory (`agent start`, clear the label) before splitting, and such a
slot lets a full space accept the spawn. Two boundaries: the label is the
opt-in, since the board has unlabelled shell panes running other things and an
agentless pane is never assumed free; and the directory, since a slot that
`cd`s into another repo would carry one project's shell into another's work.
The action is **Stop**, not Park: "Parked" already names the group of idle
sessions whose Claude is still running. Slots list under **Stopped slots**,
where Close is the only action the server accepts for them.

**Stop all cold** (`POST /api/stop-cold`) stops every `idle` session whose
1h cache has expired: the process holds memory and MCP servers, and keeping it
saves nothing because the next turn re-bills the context regardless. Serial,
re-reading the board before each, and one run at a time.

Replaced the same day by **Stop blank** (`POST /api/stop-blank`): sessions with
a known id and no prompt yet. Cold-but-worked sessions are exactly the ones that
may be unfinished — the first real run stopped an RMM-61 orchestrator — and the
blank ones it should have taken never read as cold (no last turn, no expiry).

## Autoscale, project list, Jira picker (2026-10-01)

**One session per project, scaled to the work.** The template booted 39
sessions; most sat idle holding MCP servers and context. It now seeds one per
project, and `--scale SPACE --to N | --by ±N` moves a project within [1, 16]
(4 tabs × 4 — tabs are now capped too, not just panes). Down stops idle
sessions only, longest idle by transcript mtime first, keeping panes as slots;
busy, blocked and unread-done are never stopped and the shortfall is reported
as `held`. A file lock serialises every board change across processes — the
dashboard's in-process queue never covered two orchestrators. `--status`
gives orchestrators the counts to decide with. Scale sends no prompt, so the
rule above (no merge-capable spawns from an agent) is untouched.

**The template is the project list.** Each `[[space]]` gained `dirs` (where it
may scale — needed now that one seed pane no longer reveals pm's second repo)
and optional `jira = { project, prompt }`. The dashboard reads it through
`--projects`, so TOML parsing stays in Python. Projects not on the board still
appear and can be spawned into; the builder opens the space.

**The deferred ticket picker, built.** Read-only JQL (`/rest/api/3/search/jql`,
To Do category, ORDER BY priority DESC, Rank) with an API token from
`~/.config/claude-control/jira.env`. Start spawns `<key>` with `/next <key>` or
`/acme-next <key>`: the skill still does the claim, so the transition stays the
lock and the dashboard never writes to Jira.

## Later, if it earns it

- Push via `herdr` `events.subscribe` instead of 2s polling.
- A `TL;DR` block convention at the end of each turn, so `done` rows show three
  lines instead of the last message.
- Jira priority and "blocks another in-flight ticket" as tiebreaks.
- Notification when something enters `blocked`.
