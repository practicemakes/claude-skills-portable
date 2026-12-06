# Walter

Walter runs Claude Code at fan-out on [Herdr](https://herdr.dev). A TOML template
describes your projects as Herdr spaces, tabs and panes, and one command builds
them. A triage dashboard on localhost ranks every Claude Code pane by what it needs
from you, and launchd keeps it up.

**Safety.** The dashboard sends keystrokes and prompts to your sessions and can
close panes, and the sessions have access to your repos. It binds `127.0.0.1` only
and refuses requests whose `Host` or `Origin` it does not know. Don't put it behind
anything that opens it to other people.

```
workstation/
├── install.sh                  checks requirements, links the plugin, builds the dashboard, sets up launchd
├── uninstall.sh                undoes that
├── scripts/herdr-spaces.py     the builder, and the scaling/session commands
├── templates/spaces.example.toml   the template's shape (yours: ~/.config/walter/spaces.toml)
├── hooks/                      Claude Code -> Herdr: statusline tap, sidebar tokens
├── herdr-plugin/               seeds one session per project when Herdr starts
├── dashboard/                  the server (server.js) and the React page (web/src)
└── docs/                       design notes, measurements, plans
```

How the parts fit (data flow, every `/api/*` route, every state file, the fleet and lander layer, a glossary): [`docs/architecture.md`](docs/architecture.md).
Why it is shaped this way (the measurements, the history): [`docs/design-notes.md`](docs/design-notes.md).

## Requirements

- macOS (the dashboard is kept up with launchd)
- Herdr 0.8.2+ (`herdr --version`); `install.sh` refuses anything older
- Node.js and `yarn`
- Python 3 (3.11+, the builder uses `tomllib`)
- `jq`: `brew install jq`
- `gh`, optional: PR and CI state on each row. Without it rows show none.

You do not need the rest of claude-skills. `../install.sh` is optional: it adds
the statusline, handoffs and plans, and the dashboard picks those up if they are
present (the handoffs and plans pane is empty without them).

## Install

```bash
git clone <this repo> ~/claude-skills        # wherever you keep it
cd ~/claude-skills
./workstation/install.sh
```

The installer checks the requirements, then:

- saves your current `statusLine` command to `~/.config/walter/statusline`, so the
  tap can run it afterwards (skipped if `~/.claude/statusline-command.sh` exists,
  which the tap runs instead)
- links the Herdr plugin (`herdr plugin link workstation/herdr-plugin`)
- runs `yarn install --frozen-lockfile` and builds the dashboard
- writes `~/Library/LaunchAgents/com.walter.dashboard.plist` and starts it, with
  `DASHBOARD_PORT` and `WALTER_HOSTS` from the shell you ran it in

It never edits `~/.claude/settings.json` or your Herdr config. It prints what to add.
Re-running is safe. If something already holds the port, it warns and does not start
the agent (see [Troubleshooting](#troubleshooting)).

### 1. settings.json

Three entries go in `~/.claude/settings.json`; the installer prints them with your
real paths:

```jsonc
{
  "hooks": {
    "Notification": [{ "hooks": [{ "type": "command", "command": "bash <checkout>/workstation/hooks/notify-prompt.sh", "timeout": 10, "async": true }] }],
    "SessionEnd":   [{ "hooks": [{ "type": "command", "command": "bash <checkout>/workstation/hooks/herdr-pane-metadata.sh --clear", "timeout": 10, "async": true }] }]
  },
  "statusLine": { "type": "command", "command": "bash <checkout>/workstation/hooks/statusline-tap.sh" }
}
```

- **`statusLine`** is the one that matters. `hooks/statusline-tap.sh` saves your plan
  usage (the 5-hour and 7-day windows) to `~/.local/state/walter/usage.json` for the
  dashboard's usage bars. Then, if `~/.claude/statusline-command.sh` exists, it runs
  that. Otherwise it pushes the ticket (from the branch name, `acme-61-fix` becomes
  `ACME-61`) and the context band tokens to the Herdr sidebar itself, and runs the
  statusline you had before (`~/.config/walter/statusline`), or prints a minimal
  `model · ctx · ticket` bar if there was none.
- **`SessionEnd`** clears the pane's sidebar tokens when a session ends.
- **`Notification`** points at `notify-prompt.sh`, which is disabled: it has exited 0
  at the top since 2026-09-19 (a tone per turn across a dozen agents was noise). You don't need
  to wire it, and the entry above can be left out; `install.sh` still wires it, which does
  nothing. See the design notes for what it was.

### 2. Herdr config

In `~/.config/herdr/config.toml`, so a restored Herdr doesn't resume every old Claude
pane and then double-start the plugin's sessions:

```toml
[session]
resume_agents_on_restore = false
```

Apply it with `herdr server reload-config`, or restart Herdr.

### 3. Write your spaces.toml

**Nothing is built until `~/.config/walter/spaces.toml` exists.** The example holds
placeholder ACME paths, so the builder and the plugin refuse to seed or build from
it: they print `No ~/.config/walter/spaces.toml yet` and stop. (`--dry-run`,
`--status`, `--projects` and an explicit `--template` still read the example.) Either:

- run `/gear` in Claude Code (it comes with the root `../install.sh`), which writes one from
  the repos and Jira projects it finds, or
- copy the generic example and edit:

```bash
mkdir -p ~/.config/walter
cp workstation/templates/spaces.example.toml ~/.config/walter/spaces.toml
```

The template is documented key by key in
[`templates/spaces.example.toml`](templates/spaces.example.toml). In short:

- `[vars]` holds substitutions (`root = "~/src"`) usable as `{root}` in `cwd` and `dirs`.
- Each `[[space]]` is a project: a Herdr space, a filter chip on the dashboard, and an
  autoscale target. The example has two: `acme` (a backend and a frontend repo that
  ship together, so one space with both in `dirs`, plus a Jira project) and `tools`
  (a single trunk-based repo, no Jira).
- `label` is the space name and the default agent-name prefix (`acme1`, `acme2`).
- `dirs` is where the project may scale into. The builder also searches these for a
  ticket's worktrees (`--ticket`).
- `jira = { project = "ACME", prompt = "/acme-next {key}" }` (optional) lists that
  project's To Do tickets on the dashboard; `prompt` is what **Start** sends, with
  `{key}` replaced.
- `presets` (optional) are first prompts **+ session**'s `/command…` lists ahead of the installed commands.
- `[[space.tab]]` is the seed layout; `panes` entries take a `cwd` and an `agent` name.
  Panes lay out row-major (1-2 make a row, 3-4 a 2x2, 5-6 a 3x2) and more than 6 in a
  tab is refused; add a tab instead.
- **Order in the file is keyboard order**: `prefix+shift+1..9` jumps to spaces by position.

Each project is seeded with **one** session. More come from scaling.

### 4. Optional: Jira

The dashboard's Jira section and ticket links read `~/.config/walter/jira.env`
(`chmod 600`). It is read-only; Walter never writes to Jira. The keys, as `jira.js`
reads them (the environment also works):

```
JIRA_SITE=yourcompany.atlassian.net
JIRA_EMAIL=you@example.com
JIRA_API_TOKEN=...      # id.atlassian.com/manage-profile/security/api-tokens
```

Without it the section shows as unconfigured and nothing else changes.

## Daily use

Run these from inside a Herdr pane: building needs the Herdr environment. The
session commands only need the Herdr socket.

The dashboard is already up after install, at `http://localhost:7420`. To run it by
hand or rebuild after pulling:

```bash
yarn dashboard          # vite build, then serve on DASHBOARD_PORT (default 7420)
yarn dashboard:build    # build only
yarn dashboard:dev      # hot-reloading page on :5173; needs a server running too
```

Open pages reload themselves when a new build lands (the server watches the built
`index.html`), but not over a half-written reply.

The builder, `scripts/herdr-spaces.py` (`scripts/herdr-start.sh` is a shim that execs it):

```bash
./scripts/herdr-spaces.py                      # build every space in your spaces.toml
./scripts/herdr-spaces.py --space acme         # one space; repeatable
./scripts/herdr-spaces.py --no-agents          # layout only, panes stay at a shell
./scripts/herdr-spaces.py --dry-run            # print the plan, change nothing
./scripts/herdr-spaces.py --template mine.toml # another template
./scripts/herdr-spaces.py --ticket ACME-471    # one space with that ticket's worktrees
```

Existing spaces are skipped, so re-running is safe. `--ticket` only opens worktrees
that already exist under `<repo>-worktrees/<branch>/`; if a side is missing it prints
the `git worktree add` to run (`/worktree` creates them). The Herdr plugin also runs
`--seed` every time the Herdr server starts: each project with no Claude session gets one.

<a id="scaling"></a>
Scaling and per-session commands. The dashboard calls these too, so they share one
ceiling: **16 sessions per space** (4 tabs x 4 panes, or more tabs of fewer on a short window), and `--scale` clamps to 0-16.

```bash
./scripts/herdr-spaces.py --status --json                  # per project: sessions, statuses, slots, cap
./scripts/herdr-spaces.py --projects --json                # the project list from the template
./scripts/herdr-spaces.py --scale acme --to 4              # toward a count
./scripts/herdr-spaces.py --scale acme --by -1             # or relative to now
./scripts/herdr-spaces.py --spawn acme --cwd ~/src/acme-frontend --name acme-512 --prompt "/acme-next"
./scripts/herdr-spaces.py --seed                           # one session in every project with none
./scripts/herdr-spaces.py --clear w4:pE                    # send /clear
./scripts/herdr-spaces.py --clear w4:pE --prompt "/acme-iterate ACME-231"  # ... then the lead, only if the clear took
./scripts/herdr-spaces.py --restart w4:pE                  # exit and restart Claude in the pane
./scripts/herdr-spaces.py --stop w4:pE                     # exit Claude cleanly, then close the pane
./scripts/herdr-spaces.py --retire w4:pE                   # close the pane
./scripts/herdr-spaces.py --snapshot                       # record live sessions
./scripts/herdr-spaces.py --restore                        # resume the last boot's sessions
```

- `--clear`, `--restart`, `--stop` and `--retire` refuse a working or blocked session
  unless you add `--force`. Each logs the conversation it leaves, with its resume
  command, to `~/.local/state/walter/retired.jsonl`.
- Scaling up refills a leftover slot first (a pane an older `--stop` labelled `slot`, in
  the same space and directory), otherwise splits a new pane in the first of the project's `dirs` (`--cwd`
  picks), and opens the space if it isn't on the board. Scaling down **stops** (and closes) only
  `idle` sessions, longest idle first; `working`, `blocked` and unread `done` are never
  touched and a shortfall is reported as `held`. Scaling sends no prompt.
- Board changes take a lock (`~/.local/state/walter/board.lock`), so scripts, agents and
  the dashboard can scale at once.
- Sessions fill the first tab with room (1, 2 columns, 2x2) and open a new tab past 4 per tab, or sooner when a split would leave a pane under 28x80.

Rebuilding from nothing (killing every pane to pick up a new Claude Code release, say)
is a stop, delete of Herdr's saved layout, and relaunch. The procedure and its traps
are in the [design notes](docs/design-notes.md#rebuilding-the-board-johns-procedure).
Check for uncommitted work first: a session stop takes every pane down at once.

## The dashboard

`dashboard/` ranks every Claude Code pane by what it needs from you. Everything comes
from what is already running: `herdr api snapshot` for panes and status, each
session's transcript tail under `~/.claude/projects/` for the detail, and
`herdr agent read` for blocked screens. No database, no model.

### The list

Groups, in order:

- **Needs you** (`blocked`): a permission prompt, a question or a plan approval
- **Merged**: settled sessions whose PR merged with nothing else open or still out, shown
  only when there are some; **Stop merged (N)** stops them all
- **Ready for review** (`done`): a dot marks one that finished since you last opened it in
  Walter or moved to its pane in Herdr, and the header counts them as new
- **Working**, collapsed until opened, then **Waiting on agents**: below the two that want
  you, since a working session is opened for about 3% of list clicks
- **Unknown**: shown only when it holds a session. There is no Idle group: a session whose
  pane you visited in Herdr (Herdr's `idle`) joins Ready for review at the foot, since it is
  still to cycle through; Park is for setting one aside
- **Blank**: idle sessions never sent a prompt; collapsed
- **Leftover slots**: panes an older Stop left at a bare shell; they drain as spawns fill them
- **Shells left running**: Walter shells whose session has gone and that still run
  something. One back at a bare prompt closes itself after 2 minutes

Needs you and Ready for review are queues, longest waiting first, with an orchestrator at
the head of either since its turn moves a whole fleet; while it works it sits in Working
with its fleet folded under it. Pinned (right-click a row) is only for rows you pin.
While the pointer moves over the list, rows hold their places (`order held · N pending`);
resting it 2s or leaving the list lets them settle, so a row doesn't jump as you aim at it.

Rows keep their group until their status changes, never on a clock: a session over
100k tokens whose 1h cache expires within 10 minutes gets a `cache Nm` badge instead,
because letting it go cold re-bills the whole context. The header's **?** opens a
legend of every mark a row, the header and an open session show
(`web/src/Help.jsx`). The browser tab title carries the blocked and done counts. A **project bar** under the header has one chip per
project: the name filters rows, slots, Jira and the spawn form (remembered across
reloads), and the number is its running sessions. Sessions start from **+ session**, not the chip
(orchestrators spawn their own now, so the chip's + and − went).

A row shows the ask itself: the `AskUserQuestion` options, the command awaiting
permission, or the last message. It also shows the PR number with its CI verdict
(`gh pr checks`, refreshed each minute), the Jira key as a link with the ticket's
title when `jira.env` is set, the turn count, how long it has been waiting, and a count
of subagents while any are out. A session whose model family differs from the default
(`model` in `~/.claude/settings.json`, shown in the header) carries its model, `S5.5`;
the detail pane always shows it. Clicking a row opens it in a split view: the list on
one side, a detail pane on the other.

### The detail pane

Tabs:

- **history**: the conversation from the transcript. What you send shows dimmed until
  the transcript confirms it. A message queued behind a working turn stays dimmed with
  a **Put back** button that moves it back into the reply box. **↑ mine**, at the
  bottom corner, scrolls to your last message so what the session did since reads
  top-down; each press goes one of yours further up, paging back when it has to. **↓**
  returns to the latest. A
  table of four or more columns shows on a phone as a card per row.
- **screen**: the pane's rendered terminal. Blocked sessions open here. It shows which
  permission mode Claude is in.
- **diff**: what the session changed, from its PR's diff, else its directory's (a branch
  since it left the default branch, the default branch since the session started, plus
  untracked files). Click a line to comment; **Send** delivers every comment as one
  prompt anchored to `file:line`; **Discard** drops them.
- **agents**: only when the session started subagents. Each is listed with its model, whether
  it is running or done and for how long, and opens read-only to its own transcript.

Below the tabs, the reply box: **Reply**, or **Queue a follow-up** while the session is
working. `↩` sends and `⇧↩` is a new line, as in Slack (**More → ⌘↩ sends** makes it `⌘↩` only, kept
per browser; a phone's return is always a new line), `Esc` while it works is **Cancel**, which puts the prompt that started the turn back in the box, `!` at the start runs the line as a shell command, and you can paste
an image or drop one anywhere in the window — the whole window lights up as the target (saved under `~/.local/state/walter/images` for a week, its path goes into the
prompt). When Claude Code suggests a next reply, it's the box's placeholder and Tab
takes it; on a phone it's a chip above the box, one tap to fill it. A **MCP servers** disclosure lists what that session has loaded, each with
where it was configured (`user`, `local`, `project`, `claude.ai`, `plugin`) and its
tool count, and flags the ones that failed or are still connecting. Below it,
**not loaded here** names servers configured for the session's directory that it
doesn't have: switched off, never approved, or scoped to another repo. A session's
servers are fixed by the directory it started in, so this is where a session started
in the wrong repo shows.

### Actions

- **Go to pane** focuses the pane in Herdr and zooms it, so a terminal window only needs
  to fit one session.
- On a blocked row: press the prompt's keys (number options, Enter, Esc, arrows).
  **Type something** opens a box for your own answer; it's sent as the option's digit,
  the text, then Enter (`/api/answer`). In a multi-select the cursor is walked onto the
  field instead, and ↓ then Enter follow (the text ticks the field; Enter on the
  in-list Submit moves to the next question or the review). For a
  multi-question prompt **← Prev** and **Next →** move between questions; Next reads
  **Submit →** after the last question, which is the step that sends the answers.
- **Cancel** (working sessions) sends Esc to interrupt the turn.
- **Mode ⇧⇥** (under More…) sends Shift+Tab to cycle Claude's permission mode; the screen tab shows which one.
- **Rename** a session (click its name): sets Claude Code's title and the Herdr pane's
  slug. Enter or clicking away sends, Esc cancels.
- **Shell** opens a shell in the session's directory next to it, for logins and commands
  the session needs you to run. **Hide shell** leaves it running; `Shell ●` means one is.
  On a phone a line under it takes what xterm can't (a long-press there has nothing to
  paste into): paste or type, and Enter runs it; empty, Enter is Return.
  It follows the pane through Clear and Restart, and closes with Stop or once its
  session is gone and it sits idle.
- **Clear** on a parked or finished session, two clicks; the next session waiting on you
  opens in its place. **More…** holds **Mode ⇧⇥**, **Restart** and **Stop** (and a parsed
  menu's arrow keys), which the click log shows going unused. Each ending is two clicks.
  Clear sends `/clear` (same process, fresh context). Restart exits and starts Claude
  again in the pane under a fresh name, picking up new skills, hooks and MCP config.
  Stop exits Claude, then closes the pane.
  A space's last pane closing closes the space, and **+ session** in it reopens it.
- **Stop blank** on the Blank heading stops every session that was never sent a
  prompt, one at a time. **Close all** on Leftover slots closes every one shown.
- **+ session** opens a modal to start a session: the first prompt (optional, as long as you
  like; the box has the cursor, and it starts as the reply box sends, and `/command…` puts the space's `presets` or any
  command at its front), then project and folder. While it boots the session goes by the
  prompt's first line, clipped to 60 characters. Esc
  or a click outside closes it. A space holds 16 panes (`herdr-spaces.py`), so a
  full one is greyed out. Start is fire-and-forget: it clears and closes the modal at
  once, ready for the next, and leaves the pane on what you were looking at — the new
  session joins the queue once it's up, and the message line offers **Open** it. Starts that overlap share one message line. A new session fills a leftover slot in the same
  space and directory before it splits a new pane. Only panes labelled `slot` are reused;
  an unlabelled shell may be a dev server. It only offers directories the space's sessions
  already use.
- **Orchestrator lists**: when a session's reply says which sessions to clear, close or
  keep waiting on, the named ones are badged `clear` or `waiting` on their rows, and a
  **Clear N named here** button clears them (it asks twice).

### Panes beside the list

- **Jira to do**: the To Do tickets (no epics or subtasks) of every project with a
  `jira` key in the template, grouped by priority and filtered by the project bar.
  Refreshed every 60s. **Start** spawns a session named after the ticket (`acme-512`)
  and sends the project's `prompt`, which claims it. When several spaces share a Jira
  project (a frontend and a backend space, say), the ticket lists once with a
  **Start in <space>** per space, so you pick the repo it starts in. A ticket with a session shows
  **Go to** instead.
- **Handoffs and plans**: lists `~/.claude/handoffs/<project>/*.md` and `~/.claude/plans/*.md`
  (the files `/handoffs` and `/plans` write; empty without them), rendered as markdown. An
  epic's evidence under `~/.claude/plans/archive/<KEY>/` isn't listed, but opens when a plan
  links it.
  **Start session** launches a session from a doc: a handoff resumes with
  `/handoffs continue <name>` in the repo of that name, a plan named for a ticket goes to
  that Jira project's space. You can instead **Send to** a running session.
- **Usage bars**: the 5-hour and 7-day windows, as `/usage` shows them. They are as fresh
  as the last statusline render (that is the tap's job) and are marked stale after 15 minutes.
- **Snapshot/restore**: resumable sessions are snapshotted every minute. After a reboot a
  **Restore N sessions** button offers to resume them (it asks twice); the snapshot button
  saves now.

On a narrow screen (a phone, via `WALTER_HOSTS`) the page switches to a single column with
icon buttons; opening a row is a history entry, so the back swipe returns to the list.

On a link that drops (plane WiFi), open **`/go.html`** instead: one small plain page that
queues prompts for new sessions in the browser and resends them until the server answers.
Each carries an id, and the server starts one session per id (`spawn-ids.json` in
`~/.local/state/walter/`), so a resend whose first try landed starts nothing new. It caches
the space list, so it works from a page loaded once on the ground. Read results in Walter
when the link is up.

### Click tracking

Every click on a control is logged to `~/.config/walter/clicks.jsonl`; `yarn clicks [days]`
(default 14) prints a table of which controls you actually use, so you can tell what is
dead weight.

### Send monitoring

Every reply Walter sends is logged to `~/.config/walter/sends.jsonl` with its kind (`/command`,
`!` shell, multiline, long, short) and whether it got the typed lead-in. `yarn sends [days]`
(default 7) finds each one in its session's transcript and counts how it landed: ran as a
command, plain text, folded into `<pasted_content>`. It flags the failures: a fold with no
lead-in, a `/command` that didn't run as one, a reply the session questioned instead of acting
on, and a send that never showed up.

## Sidebar tokens

Herdr's sidebar can render `$name` tokens from per-pane metadata. `hooks/herdr-pane-metadata.sh`
writes them; the statusline (the tap, or the claude-skills statusline) calls it on each render,
and `SessionEnd` clears them. Seven tokens:

| token | shows |
| ----- | ----- |
| `$ticket` | the story key from the branch name (`NW-123`), or nothing |
| `$space` | the Herdr space name, only when there is no ticket and no topic |
| `$topic` | the session's title, when there is no ticket |
| `$peer` | Claude Code's own name for the session, which orchestrating sessions list when messaging peers |
| `$ctx_green` | context tokens used, under 100k (`54k`) |
| `$ctx_yellow` | context tokens used, 100k and up |
| `$ctx_red` | context tokens used, 150k and up |

An empty value retires a token, which is how `$ticket`/`$topic`/`$space` take turns and how
exactly one `$ctx_*` is filled. A token's style is fixed in config, hence one per band. Add
the tokens to a row in `~/.config/herdr/config.toml`, then `herdr server reload-config`:

```toml
[ui.sidebar.agents]
rows_by_agent.claude = [
  [
    { token = "state_icon" },
    { token = "$ticket", fg = "#b58900", bold = true },
    { token = "$topic" },
    { token = "$space", fg = "#839496" },
    { token = "$peer", fg = "#839496" },
    { token = "$ctx_green", fg = "#859900" },
    { token = "$ctx_yellow", fg = "#b58900" },
    { token = "$ctx_red", fg = "#dc322f", bold = true },
  ],
]
```

Pick your own colours. The reasoning for one row, the colours and the quirks of
`report-metadata` is in the [design notes](docs/design-notes.md#ticket-and-context-in-the-sidebar).
You can set them by hand to test: `hooks/herdr-pane-metadata.sh "ticket=NW-123" "ctx_green=54k"`.

## Configuration reference

Files (who writes and reads each, formats, and whether it is safe to delete:
[`docs/architecture.md`](docs/architecture.md#state-files)):

| path | what |
| ---- | ---- |
| `~/.config/walter/spaces.toml` | your template; nothing is built without it |
| `~/.config/walter/jira.env` | Jira credentials (`JIRA_SITE`, `JIRA_EMAIL`, `JIRA_API_TOKEN`) |
| `~/.config/walter/statusline` | the `statusLine` command you had before; the tap runs it |
| `~/.config/walter/clicks.jsonl` | click log, read by `yarn clicks` |
| `~/.config/walter/sends.jsonl` | send log, read by `yarn sends` |
| `~/.local/state/walter/dashboard.log` | the dashboard's stdout and stderr under launchd |
| `~/.local/state/walter/usage.json` | plan usage saved by the tap |
| `~/.local/state/walter/retired.jsonl` | sessions cleared, restarted, stopped or retired, with resume commands |
| `~/.local/state/walter/snapshots/` | reboot snapshots |
| `~/.local/state/walter/images/` | images dropped into replies; pruned after 7 days |
| `~/.local/state/walter/board.lock` | serialises board changes |
| `~/.local/state/walter/spawn-ids.json` | spawn ids already started, for `/go.html` resends; kept a week |
| `~/.local/state/walter/pins.json`, `parks.json`, `parked-off.json`, `doc-pins.json` | what you pinned and parked, per session or doc |
| `~/.local/state/walter/looked.json` | when each session was last looked at (phone and desk agree) |
| `~/.local/state/walter/transitions.jsonl` | every status change, for judging the groups |
| `~/.local/state/walter/fleets/<EPIC>.json` | an epic's ticket order and dependencies, written by `/orchestrate` |
| `~/.local/state/walter/landers/<repo>.json` | a repo's landing queue, written by `/land` |
| `~/Library/LaunchAgents/com.walter.dashboard.plist` | the launchd agent (`com.walter.dashboard`) |
| `~/.config/herdr/config.toml` | Herdr's own config: `[session]`, sidebar rows |

The dashboard's HTTP routes (`/api/state`, `/api/prompt`, `/api/spawn`, ...) are listed in
[`docs/architecture.md`](docs/architecture.md#http-api).

Environment variables:

| var | default | effect |
| --- | ------- | ------ |
| `DASHBOARD_PORT` | `7420` | the dashboard's port. `install.sh` bakes the value from its shell into the plist, so re-run it to change. |
| `WALTER_HOSTS` | none | comma-separated extra `Host` names the dashboard accepts (for example a tailnet name that `tailscale serve` proxies from). The server still binds `127.0.0.1`. Also baked in by `install.sh`. |
| `JIRA_SITE` `JIRA_EMAIL` `JIRA_API_TOKEN` | none | override or replace `jira.env` |

## Troubleshooting

**A new session's right pane stays empty.** Walter learns each pane's session from Herdr's
Claude hook. Check `herdr integration status` shows `claude: current`; if not, re-run
`install.sh` (or `herdr integration install claude`) and restart the session.

**The dashboard is empty, or the API returns 500 `spawn herdr ENOENT`.** The server
shells out to `herdr` and `python3` and could not find `herdr`. launchd starts with a bare
`PATH`, so `install.sh` copies yours into the plist. Re-run `./workstation/install.sh` from a
shell where `herdr` resolves (`command -v herdr`). An empty list with no error means Herdr
isn't running.

**The page won't load, or `install.sh` warns "port 7420 is held".** Something else holds
the port, often a dashboard you started by hand (which also leaves launchd crash-looping).
Find it with `lsof -nP -iTCP:7420 -sTCP:LISTEN`, stop it, then
`launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.walter.dashboard.plist`. To
use another port, `DASHBOARD_PORT=7500 ./workstation/install.sh`.

**421 `bad host`, or 403 `bad origin`, from another name or device.** The server checks `Host`
and `Origin`. Add the name to `WALTER_HOSTS` (as it appears in the URL, with the port if it has
one) and re-run `install.sh`.

**Where is the log?** `~/.local/state/walter/dashboard.log`. Is the agent loaded:
`launchctl print gui/$(id -u)/com.walter.dashboard`. The Herdr plugin's output:
`herdr plugin log list --plugin walter`.

**Nothing is built, or the plugin starts nothing.** There is no
`~/.config/walter/spaces.toml`, so the builder prints `No ... yet` and exits (the plugin
exits 0 quietly). Write one: see [Install](#3-write-your-spacestoml). Then `./scripts/herdr-spaces.py --dry-run`.

**The builder says to run it in a Herdr pane.** Building needs the Herdr environment; run
it from a Herdr pane. `--spawn`, `--scale`, `--status` and the per-session commands don't.

**The `ctx` tokens are blank in the sidebar and on the dashboard, or usage bars are empty.**
The statusline isn't wired to the tap. Check `statusLine` in `~/.claude/settings.json`
points at `hooks/statusline-tap.sh`, that `jq` is installed, and that the session was
started after you changed it (a running session keeps its settings; use **Restart**).
Tokens only exist for panes inside Herdr. The usage bars need one statusline render
that carries rate limits, which `usage.json` records.

**A restart brings back old sessions, or the seed finds every project "already running".**
Herdr resumed the agents it had. Set `resume_agents_on_restore = false` in the `[session]`
section of `~/.config/herdr/config.toml`.

**A rebuild does nothing.** A stopped Herdr session keeps its layout in
`~/.config/herdr/session.json`, and relaunching restores bare shells that the builder then
sees as already built. See the rebuild procedure in the design notes.

**`--ticket` opens only one repo.** A worktree is missing. The builder prints the
`git worktree add` for it; creating one is `/worktree`'s job, not the builder's.

## Uninstall

```bash
./workstation/uninstall.sh
```

This stops the launchd agent, removes the plist and unlinks the Herdr plugin. It leaves
`~/.config/walter` and `~/.local/state/walter` in place and lists them. Remove the
`statusLine`, `Notification` and `SessionEnd` entries from `~/.claude/settings.json`
yourself; if `~/.config/walter/statusline` exists it holds the `statusLine` command you had
before, so put that back. The `[session]` line in the Herdr config is yours to keep or drop.

## Development

```bash
yarn install            # yarn only; there is no package-lock.json
yarn test               # tsc, node --test dashboard/*.test.js, then the builder's python tests
yarn typecheck          # tsc -p dashboard/jsconfig.json
yarn dashboard          # build the page, then serve it
yarn dashboard:build    # build the page only (vite, into dashboard/web/dist, gitignored)
yarn dashboard:dev      # vite dev server on :5173; needs the server running too
yarn clicks [days]      # which dashboard controls get used
```

The page is React built by Vite from `dashboard/web/`; `server.js` serves the build alongside
the API. After changing the server, restart the agent:
`launchctl kickstart -k gui/$(id -u)/com.walter.dashboard`. Decisions and what was deferred:
[`docs/plans/2026-09-29-triage-dashboard.md`](docs/plans/2026-09-29-triage-dashboard.md) and
[`docs/plans/2026-10-09-dashboard-next.md`](docs/plans/2026-10-09-dashboard-next.md). Sizing
measurements: [`docs/2026-08-27-fanout-analysis.md`](docs/2026-08-27-fanout-analysis.md).
