# Triage dashboard — next tasks (2026-10-09)

Follow-on to `2026-09-29-triage-dashboard.md`, now that the dashboard lives in this repo as
`workstation/`. These are six tasks. Each one gives the current behaviour, with file references,
and then the proposed change.

**Status (2026-10-09):**
- Done: 1, renamed to **War Room** (`war-room`). The `triage.*` localStorage
  keys and the `claude-control` sidebar-token source were kept on purpose.
  Renamed again the same evening to **Walter** (`walter`); install.sh moves `war-room` config,
  state, launchd and plugin over.
- Done: 2. It was a false spawn failure, not a missed clear.
- Done: 4, 5 and 6.
- Done: 3, as A+B. The detail pane has a History / Screen toggle: `/api/transcript` pages
  through the transcript by byte offset, and `/api/screen` reads Herdr's `recent-unwrapped` output.
- The split-vs-list layout trial ended early: split won, and the list layout is gone.
- Next: the row and detail headers still don't name project, session and what's moving clearly.
  Rework the wording.

## 1. A better name

**Today:** the project is `claude-control` in config and state paths, but the UI and docs call it
the "triage dashboard."

**Proposal:** pick one name and use it everywhere. Candidates:
- **switchboard**: you spawn, route and attend sessions from it.
- **bullpen**: the slots are warm and waiting.
- **helm**

**Rename touches:**
- `install.sh:13-16,50,54,95`: config and state dirs, launchd label, Herdr plugin unlink.
- `herdr-plugin/herdr-plugin.toml:1-9`
- `package.json:2`
- `dashboard/server.js:29,173,184`
- `scripts/herdr-spaces.py:55-57`
- `hooks/statusline-tap.sh:14,25`
- `hooks/notify-prompt.sh:40,78`: `CLAUDE_CONTROL_SOUND_DIR`.
- `README.md`, `EXPORT.md`, and the root `README.md`.

**Migration:** `install.sh` moves `~/.config/claude-control` and `~/.local/state/claude-control`
to the new paths (or symlinks them), boots out the old launchd label, and relinks the plugin.

## 2. Opener details not cleared after they are consumed

**Today:** both spawn forms reset on success. `Spawn.jsx:26` clears name and prompt, and the doc
"Start" form closes (`Docs.jsx:46`). The prompt goes in as argv
(`herdr-spaces.py:391-393`), so no file is written that would need deleting.

**Open question:** which details are being left behind?
- (a) The status line (`started X in pane Y with …`) never clears.
- (b) A handoff or plan that a session was started on stays open or listed in Docs after that
  session has consumed it.
- (c) The `SessionStart` "Unfinished handoffs" list keeps showing a handoff after
  `/handoffs continue`.

**Fix once the case is confirmed:**
- (a) Expire the message after about 10s, or on the next poll that shows the new row.
- (b) and (c) Mark the handoff consumed when a session starts on it, and hide it unless
  "show closed" is on.

## 3. More of the running conversation in the dashboard

**Today:** the server reads the last 512 KB of each transcript (`triage.js:10,18`). The page
shows:
- the last prompt
- the last assistant text
- the pending tool or question
- a 30-line screen capture, only when the session is blocked (`server.js:272-275`)

**Proposal:** add an expandable "conversation" section per row, backed by a lazy endpoint,
`GET /api/transcript?session=<id>&before=<offset>`.
- The endpoint returns the last ~20 turns: user and assistant text, plus one line per tool call,
  for example `Bash: git status` or `Edit: server.js`.
- Older turns page back from there.
- The poll payload stays small, because the full history loads only for the row you open.
- Parsing reuses `triage.js`.
- A later step could tail open rows live with `fs.watch` and SSE instead of polling.

## 4. Copy on select, like Herdr

**Today:** the page is a React web UI on 127.0.0.1:7420. The only copy action is the doc-path
button (`Docs.jsx:83`).

**Proposal:**
- A global `mouseup` handler: if `getSelection()` is non-empty and inside the app, call
  `navigator.clipboard.writeText` and flash a "copied" toast. Localhost counts as a secure
  context and mouseup counts as a user gesture, so no permission prompt appears.
- Guard the row toggle (`Row.jsx:156`) so that a click which ends a selection doesn't
  collapse the row.
- Skip inputs and textareas, so selecting text in the spawn form behaves normally.

## 5. Batch close for stopped slots

**Today:** a slot row offers Close (retire) one at a time (`Row.jsx:121-149`). The only batch
action is "Stop blank (N)" (`App.jsx:74-92` → `server.js:378-399`).

**Proposal:** add a "Close slots (N)" button next to it, using the same shape: post
`close-slots` and retire each slot one at a time, re-checking state before each.
- Slots exist so that spawns land in a warm pane ("started in stopped slot …"). Closing all of
  them gives up that warm layout.
- Retire already refuses to close the last pane in a space, so a space never empties.
- Option: close only slots beyond the board's configured count per space.

## 6. Clear vs restart vs retire, and MCP freshness

**Today** (`herdr-spaces.py`):
- **Clear** (721): sends `/clear`. Context is fresh, but the **process is the same**, so dropped
  MCP connections and stale hooks or skills carry over.
- **Restart** (731): sends `/exit`, then `start_agent(..., resume=False)` in the same pane under
  the same name. Context is fresh **and the process is new**, so MCP, hooks and skills reload.
- **Retire** (712): closes the pane.

**Finding:** Restart already gives a clean MCP state without giving up the pane, so retiring the
window isn't needed for this. The only reason left to use Clear is speed: Restart pays the
10–30s boot.

**Proposal:**
- Drop the Clear button and make Restart the "fresh" action. Label it "Fresh", or keep
  "Restart".
- Alternatively, keep Clear but show a warning dot on the row when the session's MCP servers
  have dropped. Detecting that would need a hook, and that is a bigger job.
- Recommendation: drop Clear. A wasted 20s boot costs less than a session that has quietly lost
  Jira or Sentry.

**Data (2026-10-11, `npm run clicks`, 600 clicks over 44h):** Clear was the most used ending
by far (~95 clicks, so ~45 clears) and Restart was never clicked. Clear stays; Restart and
Stop moved behind More…, and a Clear now opens the next session waiting on you.
