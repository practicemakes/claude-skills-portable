#!/bin/bash
# Workstation uninstaller — undoes ./workstation/install.sh: stops the dashboard, removes its
# launchd agent and unlinks the Herdr plugin. Your config and state are left where they are
# (listed at the end), and so are the settings.json entries — remove those by hand.
#
# Usage: ./workstation/uninstall.sh

set -e

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LABEL="com.walter.dashboard"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"

echo "Walter workstation uninstaller"
echo "==============================="
echo ""

launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null && echo "  [stop]   dashboard ($LABEL)" || true
if [ -f "$PLIST" ]; then
    rm "$PLIST"
    echo "  [remove] $PLIST"
fi

if command -v herdr >/dev/null && grep -q '"plugin_id": "walter"' "$HOME/.config/herdr/plugins.json" 2>/dev/null; then
    herdr plugin unlink walter >/dev/null && echo "  [unlink] herdr plugin walter"
fi

echo ""
echo "Left in place — delete them if you're done with Walter:"
echo "  ~/.config/walter       spaces.toml, jira.env, your saved statusline"
echo "  ~/.local/state/walter  dashboard log, usage, snapshots"
echo ""
echo "And remove from ~/.claude/settings.json the entries that point into"
echo "  $DIR/hooks/"
echo "(statusLine, Notification, SessionEnd). If ~/.config/walter/statusline exists, it holds the"
echo "statusLine command you had before — put that back."
