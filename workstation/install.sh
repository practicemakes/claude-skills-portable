#!/bin/bash
# Workstation installer — Walter: the Herdr board and its dashboard.
#
# Stands alone, or layers on ../install.sh (the claude-skills statusline, handoffs and plans, which
# the dashboard picks up when they're there). Needs herdr 0.8.2+, node, yarn, python3 and jq.
# Safe to re-run; undo with ./workstation/uninstall.sh. Like ../install.sh it never edits
# ~/.claude/settings.json — it prints the entries.
#
# Usage: ./workstation/install.sh

set -e

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CONFIG="$HOME/.config/walter"
STATE="$HOME/.local/state/walter"
LABEL="com.walter.dashboard"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
PORT="${DASHBOARD_PORT:-7420}"

echo "Walter workstation installer"
echo "============================="
echo ""

missing=""
for bin in herdr node yarn python3 jq; do
    command -v "$bin" >/dev/null || missing="$missing $bin"
done
if [ -n "$missing" ]; then
    echo "Missing:$missing — install them and re-run."
    exit 1
fi
herdr_version=$(herdr --version 2>/dev/null | awk '{print $NF}')
if ! python3 -c 'import sys; v=tuple(int(x) for x in sys.argv[1].split(".")[:3]); sys.exit(v < (0, 8, 2))' "$herdr_version" 2>/dev/null; then
    echo "herdr $herdr_version is too old — Walter needs 0.8.2+ (https://herdr.dev)."
    exit 1
fi
# Herdr's Claude hook tells each pane its session id. Without it Walter guesses by
# directory, and a new session sharing one with another shows an empty pane.
if herdr integration status 2>/dev/null | grep -q '^claude: current'; then
    echo "  [skip] herdr's Claude integration (current)"
else
    herdr integration install claude && echo "  [ok] herdr's Claude integration"
fi

mkdir -p "$CONFIG" "$STATE"

# --- The board: this machine's spaces.toml ---
if [ -f "$CONFIG/spaces.toml" ]; then
    echo "  [skip] $CONFIG/spaces.toml (exists)"
else
    echo "  [todo] no $CONFIG/spaces.toml — run /gear to write one from your repos, or copy"
    echo "         $DIR/templates/spaces.example.toml there and edit it. Nothing is built until then."
fi

# --- Your statusline, kept: the tap below takes the statusLine slot and runs this after it ---
# Only without the claude-skills statusline, which the tap runs instead.
if [ ! -e "$HOME/.claude/statusline-command.sh" ] && [ ! -e "$CONFIG/statusline" ]; then
    own=$(python3 -c '
import json, os
try:
    s = json.load(open(os.path.expanduser("~/.claude/settings.json"))).get("statusLine") or {}
except (OSError, ValueError):
    s = {}
c = s.get("command", "")
print("" if "statusline-tap.sh" in c else c)')
    if [ -n "$own" ]; then
        printf '%s\n' "$own" > "$CONFIG/statusline"
        echo "  [save] your statusline -> $CONFIG/statusline (the tap runs it)"
    fi
fi

# --- Herdr plugin (seeds the board when the Herdr server starts) ---
# Relinked when it points anywhere else: this used to be its own checkout.
linked=$(python3 -c '
import json, os, sys
try:
    plugins = json.load(open(os.path.expanduser("~/.config/herdr/plugins.json")))
except (OSError, ValueError):
    sys.exit()
print(next((p["plugin_root"] for p in plugins if p.get("plugin_id") == "walter"), ""))')
if [ "$linked" = "$DIR/herdr-plugin" ]; then
    echo "  [skip] herdr plugin (already linked here)"
else
    [ -n "$linked" ] && herdr plugin unlink walter >/dev/null && echo "  [unlink] herdr plugin from $linked"
    herdr plugin link "$DIR/herdr-plugin" >/dev/null
    echo "  [link] herdr plugin -> $DIR/herdr-plugin"
fi

# --- Dashboard: deps, build, and a launchd agent that keeps it up ---
yarn --cwd "$DIR" install --frozen-lockfile --silent
yarn --cwd "$DIR" --silent dashboard:build >/dev/null
echo "  [ok]   dashboard built"

# launchd starts with a bare PATH; the server shells out to herdr and python3, so it gets
# the installing shell's.
mkdir -p "$(dirname "$PLIST")"
cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array><string>$(command -v node)</string><string>$DIR/dashboard/server.js</string></array>
  <key>WorkingDirectory</key><string>$DIR</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>$PATH</string>
    <key>DASHBOARD_PORT</key><string>$PORT</string>
    <key>WALTER_HOSTS</key><string>${WALTER_HOSTS:-}</string>
  </dict>
  <!-- Interactive: the scheduler favours it like an app you're using, so on a
       loaded machine (11-18) the board isn't what starves. -->
  <key>ProcessType</key><string>Interactive</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>$STATE/dashboard.log</string>
  <key>StandardErrorPath</key><string>$STATE/dashboard.log</string>
</dict>
</plist>
EOF
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
# A dashboard started by hand would hold the port and leave this one crash-looping.
holder=$(lsof -nP -tiTCP:"$PORT" -sTCP:LISTEN 2>/dev/null | head -1)
if [ -n "$holder" ]; then
    echo "  [warn] port $PORT is held by pid $holder ($(ps -o command= -p "$holder"))."
    echo "         Stop it, then: launchctl bootstrap gui/$(id -u) $PLIST"
else
    launchctl bootstrap "gui/$(id -u)" "$PLIST"
    echo "  [ok]   dashboard on http://localhost:$PORT (launchd: $LABEL, log: $STATE/dashboard.log)"
fi

echo ""
echo "Hooks, wired into ~/.claude/settings.json ([skip] when already there, [off] when you removed one):"
echo "  hooks.Notification — permission-prompt cue in Herdr:"
"$DIR/../bin/wire-hook" Notification --timeout 10 --async -- bash $DIR/hooks/notify-prompt.sh
echo "  hooks.SessionEnd — clear the pane's sidebar tokens:"
"$DIR/../bin/wire-hook" SessionEnd --timeout 10 --async -- bash $DIR/hooks/herdr-pane-metadata.sh --clear
echo "Add by hand — a slot, not a hook list, so wiring it would replace yours:"
echo "  statusLine — the tap (usage bars, sidebar tokens; then your own statusline):"
echo "    {\"type\":\"command\",\"command\":\"bash $DIR/hooks/statusline-tap.sh\"}"
echo ""
echo "And in ~/.config/herdr/config.toml, so a restored server doesn't double-start agents:"
echo "  [session]"
echo "  resume_agents_on_restore = false"
