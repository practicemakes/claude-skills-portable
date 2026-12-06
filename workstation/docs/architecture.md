# Walter architecture

For someone (or their agent) who has never seen Walter. The user manual is
[`../README.md`](../README.md); the history and measurements are in
[`design-notes.md`](design-notes.md). This file is the map: what the parts are, how data moves,
and what lives on disk. It names routes by HTTP path and behaviour by module, not by line number.

## What Walter is, and isn't

Walter is a local triage board for many Claude Code sessions running as panes in
[Herdr](https://herdr.dev). A TOML template (`~/.config/walter/spaces.toml`) is built into Herdr
spaces, tabs and panes by `scripts/herdr-spaces.py`; a Node server on `127.0.0.1:7420` reads those
panes, the sessions' transcripts, `gh` and Jira, ranks every session by what it needs from you
(Needs you / Ready / Working), and serves a React page that can answer, prompt, spawn, park and stop
them. It is a thin layer over Herdr: Herdr owns the terminals and the agent status
(`working`/`blocked`/`done`/`idle`), Claude Code owns the sessions, and Walter only reads them and
types into them. It is not a multi-user service (it binds loopback, checks `Host` and `Origin`, and
the page can type into your shells), not an agent framework (the orchestration lives in prompts,
`../commands/*.md`, run by Claude sessions), and not a database: its state is a few small files
you can delete.

## Data flow

```
 Claude Code session (one per Herdr pane)
   |  statusLine --> hooks/statusline-tap.sh --> usage.json         (plan usage bars)
   |                       '--> hooks/herdr-pane-metadata.sh        (ticket, ctx band, peer, topic)
   |  SessionEnd --> herdr-pane-metadata.sh --clear                  via herdr-session-label.py
   |  transcript  ~/.claude/projects/**/<session>.jsonl  (tail read by the server)
   v
 Herdr (panes, status, sidebar tokens)  <--- scripts/herdr-spaces.py builds spaces from
   ^   |                                      ~/.config/walter/spaces.toml; plugin runs --seed at start
   |   | `herdr api snapshot` / `herdr agent read|get`  (execFile, 5s timeout)
   |   v
 dashboard/server.js  --- buildState(): snapshot + transcripts + gh + Jira + state files
   |        triage.js ranks; fleet.js / fleetfile.js / landers.js / mergeorder.js add the fleet layer
   |        gh pr list/view/checks (cached 1-10 min)        jira.js (read-only JQL, jira.env)
   |
   |-- GET /api/state  <-- page polls every 2s (web/src/App.jsx, POLL_MS)
   |-- GET /api/events <-- SSE; carries only the build id, so open pages reload on a new build
   |-- WS  /api/shell  <-- per-session PTY (shell.js)
   v
 web page (dashboard/web/src, built to web/dist)  and  web/public/go.html (offline-tolerant spawn queue)
   |
   '-- POST /api/{answer,keys,prompt,spawn,...}
          -> server.act() -> `herdr agent prompt|send-keys|focus`, `herdr pane send-text`
          -> or `herdr-spaces.py --spawn|--scale|--clear|--restart|--stop|--retire|--restore --json`
             (these take the board lock; the script is the only thing that changes the board)
```

Notes a newcomer will trip on:

- **State is polled, not pushed.** The page asks `/api/state` every 2 seconds. SSE (`/api/events`)
  only announces a new build.
- **Status comes from Herdr, not from hooks.** The Claude Code hooks only publish display tokens
  (ticket, context band, peer name) and plan usage. Whether a pane is `blocked` or `done` is Herdr's
  call; the server adds the question text by reading the transcript tail and the visible screen.
- **Walter never writes to Jira or merges a PR itself.** "Merge" sends a prompt to the session (or
  to the repo's lander) that does it. Claiming a ticket stays with `/next`.
- A snapshot of live sessions is saved every 60 s (`herdr-spaces.py --snapshot`) so a reboot can be
  restored with `/api/restore`.

## Components

| file | responsibility |
| ---- | -------------- |
| `dashboard/server.js` | bootstrap, `buildState()`, polling caches (gh, CI, screens); hands the route modules a `ctx` of live getters |
| `dashboard/routes/` | one module per area: `index.js` (dispatch table, Host/Origin gates, static files), `read.js`, `actions.js` (`act()`), `pane.js`, `fleet.js` (spawn/stop/hand-off, fleets, landers), `image.js`, `events.js` (SSE); `respond.js` holds the JSON helpers; tests in `routes.test.js` |
| `dashboard/triage.js` | pure: read a transcript tail, describe what a blocked session asks (question, plan, permission, menu), rank rows |
| `dashboard/fleet.js` | who is an orchestrator, whose peer is whose, ask/later/waiting lines parsed from status messages |
| `dashboard/fleetfile.js` | read `fleets/*.json` into explicit "merges after" edges |
| `dashboard/landers.js` | read `landers/*.json`; which lander is live; where a PR stands in its queue |
| `dashboard/mergeorder.js` | the order a repo's open PRs must merge in (stacked branches, fleet-file edges, else opened-first) |
| `dashboard/jira.js` | read-only JQL per template project, cached; reads `jira.env` |
| `dashboard/docs.js` | list/read plans and handoffs under `~/.claude`, and markdown/svg/png/pdf/html in session directories, for the viewer |
| `dashboard/diff.js` | a finished session's PR diff, else its directory's changes |
| `dashboard/shell.js` | per-session PTY over WebSocket (`/api/shell`), outlives the page, reaped when its session ends |
| `dashboard/sends.js`, `clicks.js`, `track.js`, `redact.js` | send log, click log and their reports (`yarn sends`, `yarn clicks`); redaction of secrets before logging |
| `dashboard/web/src/` | React page: `App.jsx` (groups, polling, layout), `Row.jsx` (a session row and its actions; `Markdown`, `Menu`, `Mcp`, `SideRows`, `Meta` split out of it), `Spawn.jsx`, `Fleets.jsx`, `Jira.jsx`, `Docs.jsx`, `Shell.jsx`, `Usage.jsx`, `Reboot.jsx`, `Update.jsx` |
| `dashboard/web/public/go.html` | tiny plain page for flaky links: queues new-session prompts in localStorage, resends with an id |
| `scripts/herdr-spaces.py` | builds spaces from the template; `--spawn/--scale/--seed/--status/--snapshot/--restore/--clear/--restart/--stop/--retire`; board lock; retired log |
| `hooks/statusline-tap.sh` | statusLine wrapper: saves `usage.json`, pushes sidebar tokens, runs your own statusline |
| `hooks/herdr-pane-metadata.sh` | writes `ticket`, `space`, `ctx_*`, peer tokens onto the pane; `--clear` on SessionEnd |
| `hooks/herdr-session-label.py` | names a pane's session after its work; finds the session's peer name |
| `hooks/notify-prompt.sh` | disabled audible cue (exits 0 at the top) |
| `herdr-plugin/herdr-plugin.toml` | at Herdr start runs `herdr-spaces.py --seed` (one session per project that has none) |
| `install.sh` / `uninstall.sh` | requirement check, plugin link, build, launchd agent `com.walter.dashboard` |
| `templates/spaces.example.toml` | the template's shape, documented key by key |

## HTTP API

All on `127.0.0.1:PORT`. Mutating routes need a JSON body and an allowed `Origin`; every route
needs an allowed `Host` (`WALTER_HOSTS` adds names). Module is where the work happens.

| method | path | purpose | module |
| ------ | ---- | ------- | ------ |
| GET | `/` and static paths | the built page from `web/dist` (503 if unbuilt) | server |
| GET | `/api/state` | everything the page draws: rows, spaces, usage, fleets, landers, shells | server (`buildState`) |
| GET | `/api/events` | SSE: build id, 25 s pings; page reloads on a new build | server |
| GET | `/api/jira` | To Do tickets per template project; `?refresh` bypasses the cache | jira.js |
| GET | `/api/docs` | list plans and handoffs | docs.js |
| GET | `/api/doc?id=` | one plan/handoff by id, or a markdown file in a session directory | docs.js |
| GET | `/api/file?path=` | an svg/png/pdf/html file from a session directory, served sandboxed; `info` for type | docs.js |
| GET | `/api/transcript?pane=` | paged conversation history (`before`/`from`, `agent=` for a subagent) | triage.js |
| GET | `/api/mcp?pane=` | MCP servers the session loaded, with where each is configured | server |
| GET | `/api/screen?pane=` | the pane's current screen text (`lines` 20-2000) | herdr via server |
| GET | `/api/diff?pane=` | PR diff or directory changes for review | diff.js |
| WS | `/api/shell?pane=` or `?key=` | attach to the session's shell | shell.js |
| POST | `/api/shell-close` | end a shell by key | shell.js |
| POST | `/api/image` | save a dropped image under `images/`, return its path for a prompt | server |
| POST | `/api/update` | run `bin/claude-skills-update` (409 if one runs) | server |
| POST | `/api/track` | record one UI click to `clicks.jsonl` | track.js |
| POST | `/api/focus` | focus (and zoom) the pane in Herdr | server `act` |
| POST | `/api/keys` | send up to 10 allowed keys, one at a time | server `act` |
| POST | `/api/answer` | answer a blocked prompt: option digit, text, Enter, multi-question navigation | server `act` |
| POST | `/api/prompt` | send text to a session (lead-in typed first for pastes and long text) | server `act` |
| POST | `/api/rename` | set Claude Code's title (`/rename`) and the Herdr slug | server `act` |
| POST | `/api/spawn` | new session in a space and directory; with an `id` it is idempotent (`spawn-ids.json`) | server -> `herdr-spaces.py --spawn` |
| POST | `/api/scale` | scale a space to a count or by a delta | herdr-spaces.py |
| POST | `/api/clear` `/restart` `/stop` `/retire` | `/clear`; exit and restart Claude; exit then close pane; close pane | herdr-spaces.py |
| POST | `/api/stop-blank` | stop every idle session that never got a prompt | server |
| POST | `/api/stop-fleet` | end a settled fleet together | server, fleet.js |
| POST | `/api/close-slots` | close leftover `slot` shells | server |
| POST | `/api/snapshot` `/restore` | save live sessions now; restore after a reboot | herdr-spaces.py |
| POST | `/api/resume` | start a session continuing a stored conversation id | herdr-spaces.py |
| POST | `/api/hand-off` | send `/handoffs create` to a session, stop it once written | server |
| POST | `/api/seen` | mark sessions looked at (`looked.json`) | server |
| POST | `/api/pin` `/park` `/doc-pin` `/parked-off` | pin or park a session; pin a doc; continue or drop a parked-handed-off entry | server |

## State files

Everything is plain JSON, re-created on demand. "Server" means `dashboard/server.js` (or the helper
named). Paths under `~/.local/state/walter` unless noted.

| file | writer | reader | format | safe to delete |
| ---- | ------ | ------ | ------ | -------------- |
| `~/.config/walter/spaces.toml` | you (or `/gear`) | herdr-spaces.py, server, plugin | TOML template | no: nothing builds without it |
| `~/.config/walter/jira.env` | you | jira.js | `KEY=value` lines (`JIRA_SITE/EMAIL/API_TOKEN`) | yes: Jira panel goes empty |
| `~/.config/walter/statusline` | install.sh | statusline-tap.sh | the prior `statusLine` command | yes, if you accept the minimal bar |
| `~/.config/walter/clicks.jsonl` | track.js | `yarn clicks` | one JSON line per click | yes |
| `~/.config/walter/sends.jsonl` | server | `yarn sends` | one JSON line per send | yes |
| `usage.json` | statusline-tap.sh | server | `{five_hour,seven_day:{used_percentage,resets_at},at}` | yes: bars blank until next render |
| `usage-history.jsonl` | statusline-tap.sh | `bin/usage-windows` | a `usage.json` line each time the reading moves | no: the only record of what each window peaked at |
| `dashboard.log` | launchd | you | stdout/stderr | yes (`.pre-rename` is a stale copy) |
| `update.log` | server (update run) | you | text | yes |
| `retired.jsonl` | herdr-spaces.py | server (Stopped list), you | line per cleared/stopped/retired session with resume info | yes: loses resume commands |
| `snapshots/` | herdr-spaces.py | herdr-spaces.py `--restore` | one file per snapshot, named by timestamp | yes: no reboot restore |
| `board.lock` | herdr-spaces.py | herdr-spaces.py | `flock` file | yes |
| `images/` | server | the sessions (by path) | dropped images; pruned after 7 days | yes |
| `spawn-ids.json` | server | server | spawn id -> result, kept a week | yes: a resend after a restart could double-spawn |
| `looked.json` | server | server | `{sessionKey: ms}`, 30-day keep | yes: all rows count as seen |
| `pins.json` | server | server | `{sessionKey: true|false}` (false = explicitly unpinned) | yes |
| `parks.json` | server | server | `{sessionKey: ms parked}` | yes: parked sessions return to groups |
| `parked-off.json` | server | server | `[{session,name,title,space,cwd,handoff,at}]` | yes: loses the Continue entries; handoff docs stay |
| `doc-pins.json` | server | server | `["doc id", ...]` in pin order | yes |
| `transitions.jsonl` | server | analysis only | `{at,pane,name,space,from,to,idleMs,ctx}` per status change | yes |
| `fleets/<EPIC>.json` | `/orchestrate` (its orchestrator session) | fleetfile.js | see below | yes: only loses extra merge edges |
| `landers/<repo>.json` | `/land` (the lander session) | landers.js, `/iterate` | see below | no while a lander is live: it is the queue |

Session keys in pins/parks/looked are Claude session ids, so they hold through Restart but not Clear.

## The fleet and lander layer

Walter does no orchestrating itself. Two slash commands, run by ordinary Claude sessions, write
small files, and the dashboard reads them to reshape the board.

**Fleet file** (`fleets/<EPIC>.json`, written by [`/orchestrate`](../../commands/orchestrate.md) at
its Step 1 and rewritten whenever order or dependencies change):

```json
{ "epic": "ACME-499", "lead": "acme-be1", "tickets": [
  { "key": "ACME-503" },
  { "key": "ACME-504", "after": ["ACME-503"], "why": "uses ACME-503's upload API" } ] }
```

`fleetfile.js` turns each `after` into a hard edge. `mergeorder.js` merges those with the edges it
derives itself (stacked branches; else opened-first), so the later PR's Merge reads
`after #<PR>` until the earlier lands. `fleet.js` separately finds orchestrators and their peers
from the sessions' prompts, titles and the `Ask:` / `Later:` / `Waiting on:` / `Clear:` lines at the
end of an orchestrator's status message (orchestrate Step 7). That is how an orchestrator with peers
leaves Needs you for Waiting on agents, how its `Ask:` becomes the row's gist, and how its peers
fold under it in the list.

**Lander file** (`landers/<repo last segment>.json`, written by [`/land`](../../commands/land.md),
one live lander session per repo):

```json
{ "repo": "o/fe", "name": "<lander peer name>", "queue": [ { "pr": 533, "ticket": "ACME-638",
  "peer": "...", "state": "queued" } ], "merged": [], "skipped": [] }
```

`queue` is in landing order and `state` is `queued | catching-up | ci | asking | returned`.
`landers.js` counts a lander as live only if its `name` matches a live row's peer tag or pane name.
When live, the lander's row carries the one Merge button (for the queue's front), and each queued
PR's own row shows `landing 2/5 · state` in place of its own Merge. If the lander is gone, its PRs
fall back to their own Merge. A space with `lander = true` in the template gets a lander spawned
automatically (with a 10 minute retry) once two or more of its sessions have PRs touching the
same repo. `/iterate` checks for this file before merging, so a repo with a lander never has a
peer merge on its own.

The third command, [`/iterate`](../../commands/iterate.md), is the per-ticket loop each peer runs
(implement, review, fix). It does not write Walter state; it reads the lander file at merge time and
leaves its PR, which Walter sees through `gh`.

## Glossary

- **Space**: a project. One Herdr workspace (up to 16 sessions: 4 tabs of 4, or more tabs on a window too short for a 2x2), one filter
  chip on the page, one autoscale target; defined by a `[[space]]` in `spaces.toml`.
- **Preset**: a command shortcut declared on a space (`presets`) that the + session modal puts at
  the front of a first prompt.
- **Pane**: one Herdr terminal, id like `w4:pE`. A session row is a pane running Claude. A bare
  shell pane labelled `slot` is a leftover slot, reused before a new split.
- **Peer**: the name Claude Code gives a session for cross-session messaging (folder plus two hex
  characters, e.g. `acme-df`). Orchestrators and landers address sessions by peer name; Walter
  matches rows to them through the sidebar token the label hook writes.
- **Fleet**: an orchestrator session plus the peers it leads for one epic.
- **Lander**: the one session per repo that takes ready PRs to main one at a time (`/land`).
- **Triage bands**: the list groups, in order: **Needs you** (`blocked`, plus a settled
  orchestrator with an `Ask:`), **Merged**, **Ready for review** (`done`), **Working**, **Waiting
  on agents** (an orchestrator with peers), **Unknown**, **Blank** (idle, never prompted). Groups
  split on what a session did, never on a clock.
- **Park**: set a session aside, out of the groups and counts, into a Parked section, until you
  unpark it. Hand off while parked writes a handoff and stops it, leaving a Continue/Resume entry.
- **Pin**: lift a session (or a doc) above the groups. An orchestrator pins itself; your own
  pin/unpin overrides that.
- **Retire**: close the pane without ending the conversation politely (`/api/retire`), logging it to
  `retired.jsonl` with its resume command. Clear, Restart and Stop log there too; Stop exits
  Claude cleanly first.
