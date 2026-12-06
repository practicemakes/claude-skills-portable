# Walter design notes

The measurements and decisions behind Walter, moved out of the README. This is
history and rationale, not setup: it describes the user's own board (the Acme
repos, his sound and sidebar setup) as it was measured. Paths and layouts here are
examples of why, not instructions. Setup is in [`../README.md`](../README.md).

## Origin and names

This is the optional workstation layer of claude-skills (it was the separate
claude-control repo until 2026-10-09; the same day it became War Room, then Walter).

## Boot timing

`herdr agent start` blocks until each agent is interactive, so starts serialise
and the MCP cold starts spread out on their own. A freshly split pane is not yet
"an available shell" — `agent start` rejects it with `agent_pane_busy` every
time — so the builder polls for the prompt (0.5s × 24) and retries only that
error. One measured start took ~5s end to end; transcript-derived boot times are
longer (~28s), so treat that as a floor. The template seeds **one session per
project** (six in all), so a build takes well under a minute; projects widen
from there with `--scale` — see [Autoscale](../README.md#scaling).

## Spaces: one per project, not per repo

The template builds six spaces. That split is measured, not assumed.

Across 12 months of git history the two Acme repos share **53 ARCH-
tickets**, and **52 of those 53 have a literal shared commit day in both repos**
— the single exception is a one-day gap. Full-stack work is same-day work. The
pull is asymmetric and strongest from the frontend: **39% of frontend tickets
also touch the backend**, against **24%** the other way.

So `acme-api` and `acme-web` share one space and are never
separated. `northwind` uses the `RMM-` key namespace with zero `ARCH-` overlap,
so it is a genuinely independent product and gets its own space.

| space            | tabs                               | panes/tab | agents |
|------------------|------------------------------------|-----------|--------|
| `claude-control` | `control`                          | 4         | 4      |
| `pm`             | `bimodal` / `backend` / `frontend` | 4 each    | 12     |
| `rmm`            | `rmm` / `rmm2` / `rmm3` / `rmm4`   | 4 each    | 16     |
| `skills`         | `tooling`                          | 2         | 2      |
| `shotcut`        | `shotcut`                          | 4         | 4      |
| `workouts`       | `workouts`                         | 1         | 1      |

**Order in the file is keyboard order.** `prefix+shift+1..9` jumps by position,
so the table above is also the jump order. Rebuilding is the only cheap moment
to change it; don't reorder casually once the reflex is trained.

`pm` has three tabs because the work comes in two shapes. `bimodal` pairs a
backend and a frontend pane per row for full-stack tickets; `backend` and
`frontend` are single-repo batches. `skills` holds `claude-skills` and
`claude-control` together — both are trunk-based and commit straight to `main`,
and a change spanning the statusline and the hook it calls gets made there.

`claude-control` and `shotcut` are the same shape for the same reason: a single
repo worked directly, no second repo to pair against and no worktree fan-out to
lay out. `claude-control` has a space of its own *and* a pane in `tooling`
because editing the board you are sitting inside wants room to fan out.

`workouts` is the odd one — one pane, and the only space that isn't code. It
inherits the shape a second `claude-control` tab used to carry: the non-code
thing that still wants a repo behind it, because a training program is a
document that changes every few weeks and the history is the only record of what
you were actually running in March.

Sizes are measured too — see
[`2026-08-27-fanout-analysis.md`](2026-08-27-fanout-analysis.md).
Observed peak concurrency is **8** on acme-api (where `>=4` is the normal
state, 37–39% of active time), **5–6** on acme-web, and exactly **4** on
northwind.

Those numbers now size the **cap**, not the build. `rmm` has been run at four
tabs of four, which is exactly the 16-session cap every project shares; the
board starts each project at one and scales to the work (see
[Autoscale](../README.md#scaling)), so the MCP servers
and context of sixteen idle sessions are no longer paid up front.

## Rebuilding the board (the user's procedure)


Killing every pane and building the whole thing back is how you pick up a new
Claude Code release — a running agent keeps the binary it started on, so an
update reaches the board only through a restart. It is also the only cheap
moment to change space order.

**Check what you are about to lose first.** A session stop takes every pane down
at once and nothing comes back:

```bash
# uncommitted work in every repo and worktree the board touches
cd ~/IdeaProjects
for d in acme-api acme-web northwind claude-skills \
         claude-control shotcut workouts; do
  printf '%-18s %s\n' "$d" "$(git -C "$d" status --porcelain | wc -l | tr -d ' ')"
done
for d in *-worktrees/*/; do
  n=$(git -C "$d" status --porcelain | wc -l | tr -d ' ')
  [ "$n" != 0 ] && printf '  %-55s %s\n' "$d" "$n"
done
```

Anything mid-task wants a `/handoffs create` before it dies, and a pane sitting
in `done` or `blocked` usually means a finished turn nobody read yet.

**Steps 1–4 run from a plain terminal outside Herdr.** Stopping the session
kills the pane you would otherwise be typing in.

```bash
claude update                                    # agents keep the binary they started on
mkdir -p ~/IdeaProjects/workouts                 # only if it doesn't exist yet
git -C ~/IdeaProjects/workouts init
herdr session stop default                       # every pane, every space
rm -f ~/.config/herdr/session.json               # forget the saved layout
herdr                                            # relaunch, empty board
```

**`stop` alone is not a reset.** A stopped session keeps its layout in
`~/.config/herdr/session.json` and the next `herdr` restores every space and
pane from it, as bare shells. The builder then finds every template label
already present and skips the lot. Deleting that file while the session is
stopped is what makes the relaunch empty. `herdr session delete` would be the
clean way, but it refuses `default` (`deleting the default session is not
supported`).

Then from the first pane Herdr hands you:

```bash
cd ~/IdeaProjects/claude-skills/workstation
./scripts/herdr-spaces.py --dry-run              # read the plan first
./scripts/herdr-spaces.py                        # one session per project, under a minute
```

**Or skip the rebuild: the plugin seeds on every start.** `herdr-plugin/` is a
local Herdr plugin whose startup hook runs `--seed`: each template project with
no Claude session gets one, in its first restored shell pane in one of its
`dirs` (or a new space). It needs Herdr's agent resume off, or a restart
resumes every Claude pane the old board had:

```bash
herdr plugin link ~/IdeaProjects/claude-skills/workstation/herdr-plugin   # ./install.sh does this
# ~/.config/herdr/config.toml
[session]
resume_agents_on_restore = false
```

The rest of the restored layout stays as bare shells. `--scale` won't reuse
them, because it only fills panes labelled `slot`; close the extra tabs or
leave them. `herdr plugin log list --plugin walter` shows what the hook did.

**The model needs no intervention.** `~/.claude/settings.json` pins
`"model": "opus[1m]"` — an alias, not a version — so every pane resolves to
whatever `opus` currently points at. That is the whole reason `claude update`
goes first. Only a model that ships under a *different* alias needs that line
touched.

**Herdr launches with an initial workspace**, and the builder creates all six
beside it — so you finish with seven, and `prefix+shift+1` is the leftover
rather than `claude-control`. Close it from a pane in another space:

```bash
herdr workspace list                             # the one with no template label
herdr workspace close <id>
```

A `cwd` has to exist before the build: `herdr workspace create` takes the path
directly and will not invent it. That is why the `workouts` `mkdir` is a step
rather than an afterthought.

Re-running the builder on a live board is safe — existing spaces are skipped, so
`--space rmm` brings back exactly the one you closed.

## Notifications: two tones, nothing else

**Disabled.** `hooks/notify-prompt.sh` has exited 0 at the top since 2026-09-19: a tone per
turn end across 12+ agents, debounced only to one a second, was a siren. Everything below is
the design as it was built, kept for the rationale. It was also written for the old `Stop` hook,
which `install.sh` no longer prints.

At a dozen agents the audio channel has room for exactly two meanings, and they
have to be distinguishable without thinking:

| tone | contour | means |
| ---- | ------- | ----- |
| `sounds/request.mp3` | 650 Hz → 450 Hz, falling, long decay | this one has a question |
| `sounds/done.mp3`    | 625 Hz → 825 Hz, rising              | this one finished its turn |

Both are the stock Herdr assets, extracted from the binary and dropped in
`~/.config/herdr/sounds/` so the mapping is *assigned* rather than inherited.
Swap either file to change a tone; `hooks/notify-prompt.sh` encodes no pitch.

**`hooks/notify-prompt.sh`** is the whole mechanism, driven by two Claude Code
hooks that `./install.sh` prints for `~/.claude/settings.json`:

```
Stop          -> notify-prompt.sh done   turn ended
Notification  -> notify-prompt.sh        permission_prompt only
```

Merge that `hooks` section into `~/.claude/settings.json` and `chmod +x
hooks/*.sh`. Requires `jq`, paths are absolute, and everything exits quietly
when `$HERDR_ENV` is unset.

### What it deliberately does not do

**It does not use Herdr's `[ui.sound]`.** That knob sounds on every agent *state
change* in a background workspace, and Herdr infers state by scraping terminal
output — the installed `claude` integration only ever reports session identity:

```bash
$ grep -c 'report_agent\b' ~/.claude/hooks/herdr-agent-state.sh
0
```

So a single turn flips working/idle several times and rings each way. It is off
in `config.toml`. Claude Code's `Stop` hook is the event that actually means
"finished", and nothing was listening to it.

**It does not use `idle_prompt`.** That is Claude Code's "still waiting after
~60s" nag, not a completion — driving the done tone from it meant a finished
agent either chimed a minute late or never.

**It does not go through `herdr notification show`,** which couples sound to
toast delivery. `afplay` plays the file directly.

**It does not raise toasts at all.** Both desktop routes are dead on this
machine: Herdr's `delivery = "system"` shells out to `osascript display
notification` (posting as Script Editor), and Claude Code's Ghostty channel uses
OSC 777. Neither bundle appears among the 105 registered clients in
`com.apple.ncprefs`, so macOS dropped every popup before drawing it. Sound is
the channel that works; the sidebar is the channel for detail.

### Gating

A tone is suppressed when you can already see the pane — its workspace is
focused *and* its tab is that workspace's active tab. Tab granularity, not
workspace: every pane in a split grid is on screen at once, so pane-level focus
is the wrong test, but a background tab of the space you are in should still
speak up.

Tones also coalesce per kind within a second. Two agents finishing half a second
apart make one smeared noise rather than two cues, and the second carries
nothing the first did not. Per *kind*, so a question is never swallowed by a
completion.

### Herdr's own integration

Still worth installing — it is what lets Herdr resume panes into their native
sessions after a server restart, and what feeds `agent_session` to the sidebar:

```bash
herdr integration install claude
herdr integration status
```

Note what it is *not*: as of v8 it hooks `SessionStart` only and sends a single
`pane.report_agent_session` call. It does not report lifecycle state, so
`working`/`blocked`/`done` in the rail remain Herdr's own inference.

## Ticket and context in the sidebar

The sidebar's state icon answers `working / blocked / done`. At this fan-out the
two questions it cannot answer are the ones that actually cost you: *which story
is that pane on*, and *how much context has it burned*. A session quietly
climbing past the 150k compact line in another space looks exactly like a
healthy one until you focus it.

`hooks/herdr-pane-metadata.sh` closes that gap. Herdr's sidebar renders `$name`
tokens from **display-only pane metadata** — a per-pane key/value bag any
process in the pane may write over the socket API. That bag is the only place
Claude Code's view of a session and Herdr's view of a pane can meet: Claude Code
never learns a pane id, Herdr never reads a transcript, and `$HERDR_PANE_ID` in
the pane env supplies the missing half.

```bash
hooks/herdr-pane-metadata.sh "ticket=ACME-123" "ctx=111k"
hooks/herdr-pane-metadata.sh --clear
```

Five tokens ship, rendering as three columns:

| token         | reads      | source                                                |
| ------------- | ---------- | ----------------------------------------------------- |
| `$ticket`     | `ACME-123` | the story this session is working, or nothing          |
| `$space`      | `rmm`      | the Herdr space name — **only** when there's no story  |
| `$ctx_green`  | `54k`      | context tokens used, under 100k                        |
| `$ctx_yellow` | `111k`     | context tokens used, 100k and up                       |
| `$ctx_red`    | `163k`     | context tokens used, past the 150k compact line        |

**An empty value retires a token.** Herdr drops a token pushed with an empty
value rather than reserving a blank column for it, which is what makes the
placeholder work without a conditional in the config: `$ticket` and `$space` are
mutually exclusive by construction, so a row reads `✓ ACME-344 111k` with a
story and `✓ rmm 111k` without one, never both. It is also why every token is
pushed on every render instead of only the ones with a value — a session that
moves off a story has to overwrite the key it published, or the rail keeps
naming a ticket the pane is no longer on.

**The three `$ctx_*` tokens are one value wearing three styles.** A sidebar
token's style is fixed in config, and Herdr strips `ESC` out of metadata values
— push `\033[31m111k` and the pane stores the literal `[31m111k`. So a context
reading cannot color itself in the rail the way it does in the bar, and a token
painted one static color would fight the reading on every pane but one. The way
through is the mutual exclusion again: a token per threshold band, each styled
to match the bar, and the statusline filling exactly one.

The band is named once, at the same `if/elif/else` that picks the bar's color:

```bash
if   ...150000... ; then bar_color="$CTX_RED";    ctx_band="red"
elif ...100000... ; then bar_color="$CTX_YELLOW"; ctx_band="yellow"
else                     bar_color="$CTX_GREEN";  ctx_band="green"
fi
```

Both renderers read `ctx_band`, so the rail can never disagree with the bar
about whether a session is past the compact line — the thresholds exist in one
place, not two. Crossing a band blanks the token the session was previously
filling, or the rail would show the same number twice in two colors. Keep the
hexes in the config in step with `CTX_GREEN`/`CTX_YELLOW`/`CTX_RED`; the point
is that 163k looks the same in the rail as in the bar, including the bold on red.

`$space` is derived **by the hook, not the statusline**, and it is the one value
here Claude Code cannot produce: the pane env carries `HERDR_WORKSPACE_ID=w1`
and nothing else, so the label costs a `herdr workspace get` round trip. It is
deliberately uncached — the derivation runs only after the dedupe below has
found a changed payload and a push is already happening, so the call rides along
with one that was going to be paid anyway, and a space rename lands on the next
turn instead of never. A quiet pane still costs nothing.

Using the built-in `workspace` token instead would not work: it renders on every
row, and the point of the placeholder is that it yields its columns to a story
key whenever one exists.

**The statusline is the producer.** It already computes both values on every
render and is the only thing that runs often enough to keep them honest, so the
push is a dozen guarded lines at the end of
`claude-skills/statusline-command.sh` reusing the variables the bar was drawn
from — same values, same rule, no second source of truth. The ticket in
particular repeats the bar's own condition rather than re-deriving it: the
branch's story key when the session sits on the story branch or in its worktree,
otherwise the transcript's key once it has earned trust (a sibling worktree
path, or an `/iterate` claim record for a key this transcript works). Worktree
redirection is inherited for free.

Renders outnumber changes by a wide margin, so the script remembers the last
payload per pane under `$TMPDIR` and skips the no-ops; a quiet pane costs one
fork and no socket traffic. The push is backgrounded and fully guarded — no
`herdr`, no repo, or a pane outside Herdr all no-op, and nothing in it can delay
or fail a render.

The `SessionEnd` hook `./install.sh` prints clears all five, since the
pane outlives the agent here and a dead session still reading `142k` is worse
than a blank row. It also clears `ctx`, `branch` and `health` — tokens this hook
published in earlier shapes of the rail. Nothing writes them any more, but a
long-lived pane can still be carrying them, and clearing a token that was never
set is free.

### Wiring it up

Rows live in `~/.config/herdr/config.toml`:

```toml
[ui.sidebar.agents]
rows_by_agent.claude = [
  [
    { token = "state_icon" },
    { token = "$ticket", fg = "#b58900", bold = true },
    { token = "$space", fg = "#839496" },
    { token = "$ctx_green", fg = "#859900" },
    { token = "$ctx_yellow", fg = "#b58900" },
    { token = "$ctx_red", fg = "#dc322f", bold = true },
  ],
]
```

`herdr server reload-config` applies it without restarting the session.

**One row, three columns, on purpose.** `tab` repeats what the space
grouping above the row already says; `terminal_title` and `agent` repeat what
the pane border says; turns, cost and dirty flags all render in the bar of
whichever pane you focus, and none of them changes what you do from across the
grid. Eighteen agents means every column is read eighteen times, so the rail
carries the decision inputs and the bar keeps the detail. The config holds the
previous four-row layout commented out as the way back.

Two things worth knowing before you extend this:

- **`report-metadata` takes the pane id as a positional, first.** `herdr pane
  report-metadata --source x <pane>` fails with `unknown option`, and
  `--source=x` parses as a different option entirely — both silently report
  nothing. Put the pane id first and use space-separated values.
- **`--source` scopes a write.** Reports from different sources coexist on one
  pane and each clears only its own, so nothing here can disturb the agent-state
  reports Herdr's own Claude integration writes.

### Colors

Yellow on `$ticket` is the bar's own story color (solarized yellow), so a key
reads the same in both places. `$space` sits one step down in quiet base0 and
unbolded — it is the label you get when there is nothing more specific to say,
and it should not compete with a real story key two rows up. The yellow context
band shares that hue with `$ticket`, which the bar does too: the two never
appear in the same column, and the ticket is bold while the reading is not.

Herdr dims every row under the first one, and on solarized dark that resolves to
base01 (`#586e75`) on base03 (`#002b36`) — about 2.4:1, under the 4.5:1 readable
line, which is why the rail read as switched off rather than merely quiet. At
one row that no longer bites; any row added below this one needs `dim = false`
plus an explicit `fg`, as the commented-out four-row layout shows.
`[theme.custom]` lifts `sidebar_bg` to base02 in the same spirit — the stock
1.2:1 step between rail and panes read as one flat surface.

## Dashboard quirks: screen and transcript

Everything comes from what is already running: `herdr api snapshot` for panes
and status, the session's transcript tail under `~/.claude/projects/` for the
detail, `herdr agent read` for blocked screens. No database, no model. Two
quirks it corrects for: a pending question is sometimes not in the transcript
until answered, so blocked rows fall back to the screen; and Herdr reports a
just-booted pane as `done`, so panes with no turns yet are parked.
