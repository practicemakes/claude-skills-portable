#!/bin/bash
# Claude Code Setup Installer
#
# Creates symlinks from ~/.claude/commands/ to this repo's commands/
# so all commands stay in sync across every project on this machine.
#
# Portable commands install under their own names. Project-specific commands live alongside
# them prefixed by project (e.g. acme-*), from either source: hand-written ones committed to
# this checkout's commands/ (symlinked here), or wrappers /gear generates directly into
# ~/.claude/commands/ (regular files, never touched by this script — no name in commands/
# matches them). Run ./install.sh first, then /gear.
#
# Usage: ./install.sh

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
COMMANDS_SOURCE="$SCRIPT_DIR/commands"
COMMANDS_TARGET="$HOME/.claude/commands"

echo "Claude Code Setup Installer"
echo "==========================="
echo ""
echo "Source: $COMMANDS_SOURCE"
echo "Target: $COMMANDS_TARGET"
echo ""

# Create target directory if it doesn't exist
mkdir -p "$COMMANDS_TARGET"

# The hooks and bin/ci-wait shell out to these; nothing fails here without them, but the
# hooks fail silently later, which is worse.
missing=""
for bin in python3 jq gh git; do
    command -v "$bin" >/dev/null || missing="$missing $bin"
done
[ -n "$missing" ] && echo "Warning — not on PATH:$missing (the hooks and ci-wait need them)" && echo ""

# Track results
installed=0
skipped=0

# A command name another skill set already holds is left to it. "Ours" is a link into a
# claude-skills copy (this one, or an older import elsewhere: its parent holds install.sh and
# make-export.sh); anything else is foreign. A foreign name is skipped and named, or installed
# under CLAUDE_SKILLS_PREFIX (e.g. cs- gives /cs-plan) — commands still refer to each other by
# their plain names, so prefer removing the foreign one if you use both. CLAUDE_SKILLS_FORCE=1
# restores the old behaviour: back up a regular file and replace any link.
PREFIX="${CLAUDE_SKILLS_PREFIX:-}"
ours_link() {
    local dest; dest=$(readlink "$1") || return 1
    local root; root=$(dirname "$(dirname "$dest")")
    [ -f "$root/install.sh" ] && [ -f "$root/make-export.sh" ]
}
collided=""

# The overlay: a folder the machine's owner keeps outside this checkout (e.g. a company repo of
# skills) whose commands/*.md are linked alongside ours and win on a name clash. That's where a
# machine's own integrations go (Spec Kit glue, team commands), so this checkout is never edited
# in place and keeps pulling clean. Set it once with CLAUDE_SKILLS_OVERLAY=<dir>; it's remembered
# in ~/.config/claude-skills/overlay. If the overlay has an executable install.sh, it runs last.
OVERLAY_FILE="${XDG_CONFIG_HOME:-$HOME/.config}/claude-skills/overlay"
if [ -n "${CLAUDE_SKILLS_OVERLAY:-}" ]; then
    OVERLAY="$(cd "$CLAUDE_SKILLS_OVERLAY" && pwd)"
    mkdir -p "$(dirname "$OVERLAY_FILE")"; echo "$OVERLAY" > "$OVERLAY_FILE"
elif [ -f "$OVERLAY_FILE" ]; then
    OVERLAY="$(cat "$OVERLAY_FILE")"
else
    OVERLAY=""
fi
[ -n "$OVERLAY" ] && [ ! -d "$OVERLAY" ] && echo "  [warn] overlay $OVERLAY is gone; skipping it" && OVERLAY=""
OVERLAY_CMDS="${OVERLAY:+$OVERLAY/commands}"

# Links that point at nothing, into this copy or the overlay: a command either one stopped
# shipping. Dropped before linking, so a name the overlay gave up falls back to ours below.
for link in "$COMMANDS_TARGET"/*.md; do
    [ -L "$link" ] && [ ! -e "$link" ] || continue
    dest="$(readlink "$link")"
    case "$dest" in
        "$COMMANDS_SOURCE"/*) rm "$link"; echo "  [drop] $(basename "$link") (no longer shipped)" ;;
        *) [ -n "$OVERLAY_CMDS" ] && [ "${dest#"$OVERLAY_CMDS"/}" != "$dest" ] \
               && rm "$link" && echo "  [drop] $(basename "$link") (gone from the overlay)" ;;
    esac
done

for file in "$COMMANDS_SOURCE"/*.md; do
    filename=$(basename "$file")
    target="$COMMANDS_TARGET/$filename"

    if [ -n "$OVERLAY_CMDS" ] && [ -f "$OVERLAY_CMDS/$filename" ]; then
        echo "  [overlay] $filename (the overlay's version wins)"
        continue
    fi

    if [ -L "$target" ] && [ "$(readlink "$target")" = "$file" ]; then
        echo "  [skip] $filename (already linked)"
        skipped=$((skipped + 1))
        continue
    fi

    if [ -e "$target" ] || [ -L "$target" ]; then
        if [ -L "$target" ] && ours_link "$target"; then
            :   # an older claude-skills copy — relink to this one
        elif [ -n "${CLAUDE_SKILLS_FORCE:-}" ]; then
            [ -L "$target" ] || { echo "  [backup] $filename -> $filename.bak"; mv "$target" "$target.bak"; }
        elif [ -n "$PREFIX" ]; then
            target="$COMMANDS_TARGET/$PREFIX$filename"
            if [ -L "$target" ] && [ "$(readlink "$target")" = "$file" ]; then
                echo "  [skip] $PREFIX$filename (already linked; /${filename%.md} belongs to another skill set)"
                skipped=$((skipped + 1))
                continue
            fi
            if [ -e "$target" ] && ! { [ -L "$target" ] && ours_link "$target"; }; then
                echo "  [held] $filename — /${filename%.md} and /$PREFIX${filename%.md} both belong to another skill set"
                collided="$collided ${filename%.md}"
                continue
            fi
        else
            echo "  [held] $filename — /${filename%.md} belongs to another skill set; left alone"
            collided="$collided ${filename%.md}"
            continue
        fi
    fi

    ln -sf "$file" "$target"
    echo "  [link] $(basename "$target")"
    installed=$((installed + 1))
done

# The overlay's commands: replace a link of ours, never a foreign command.
if [ -n "$OVERLAY_CMDS" ] && [ -d "$OVERLAY_CMDS" ]; then
    for file in "$OVERLAY_CMDS"/*.md; do
        [ -f "$file" ] || continue
        filename=$(basename "$file")
        target="$COMMANDS_TARGET/$filename"
        if [ -L "$target" ] && [ "$(readlink "$target")" = "$file" ]; then
            skipped=$((skipped + 1)); continue
        fi
        if [ -e "$target" ] || [ -L "$target" ]; then
            dest="$(readlink "$target" 2>/dev/null || true)"
            if ! { [ -L "$target" ] && { ours_link "$target" || [ "${dest#"$OVERLAY_CMDS"/}" != "$dest" ]; }; }; then
                echo "  [held] $filename (overlay) — /${filename%.md} belongs to another skill set; left alone"
                collided="$collided ${filename%.md}"
                continue
            fi
        fi
        ln -sf "$file" "$target"
        echo "  [link] $filename (overlay)"
        installed=$((installed + 1))
    done
fi
[ -n "$collided" ] && echo "" && echo "Held back (name taken by another skill set):$collided" \
    && echo "  Re-run with CLAUDE_SKILLS_PREFIX=cs- to install those as /cs-<name>, or remove the other one."

echo ""
echo "Done! $installed installed, $skipped already up-to-date."
echo ""

# --- Global CLAUDE.md (context & cost strategy — loads in every session) ---
# Never touches a CLAUDE.md that isn't this repo's link; see bin/link-claude-md.
bash "$SCRIPT_DIR/bin/link-claude-md" "$SCRIPT_DIR/CLAUDE.md"

# --- bin/ (helpers the hooks point at by a stable path) ---
mkdir -p "$HOME/.claude/bin"
for file in "$SCRIPT_DIR"/bin/*; do
    ln -sf "$file" "$HOME/.claude/bin/$(basename "$file")"
    echo "  [link] bin/$(basename "$file") -> ~/.claude/bin/"
done

# --- Statusline (directory/git/ctx/turns/cost indicator — wired via settings.json) ---
STATUSLINE_SOURCE="$SCRIPT_DIR/statusline-command.sh"
STATUSLINE_TARGET="$HOME/.claude/statusline-command.sh"
if [ -e "$STATUSLINE_SOURCE" ]; then
    if [ -f "$STATUSLINE_TARGET" ] && [ ! -L "$STATUSLINE_TARGET" ]; then
        echo "  [backup] statusline-command.sh -> statusline-command.sh.bak"
        mv "$STATUSLINE_TARGET" "$STATUSLINE_TARGET.bak"
    fi
    chmod +x "$STATUSLINE_SOURCE"
    ln -sf "$STATUSLINE_SOURCE" "$STATUSLINE_TARGET"
    echo "  [link] statusline-command.sh -> ~/.claude/statusline-command.sh"
    echo "         If not already set, add to ~/.claude/settings.json:"
    echo "           {\"statusLine\":{\"type\":\"command\",\"command\":\"bash ~/.claude/statusline-command.sh\"}}"
fi

# --- Spend command script (accurate per-session/day spend; invoked by /spend) ---
SPEND_SOURCE="$SCRIPT_DIR/spend-command.sh"
SPEND_TARGET="$HOME/.claude/spend-command.sh"
if [ -e "$SPEND_SOURCE" ]; then
    if [ -f "$SPEND_TARGET" ] && [ ! -L "$SPEND_TARGET" ]; then
        echo "  [backup] spend-command.sh -> spend-command.sh.bak"
        mv "$SPEND_TARGET" "$SPEND_TARGET.bak"
    fi
    chmod +x "$SPEND_SOURCE"
    ln -sf "$SPEND_SOURCE" "$SPEND_TARGET"
    echo "  [link] spend-command.sh -> ~/.claude/spend-command.sh (used by /spend)"
fi

# --- Session audit script (retrospective delegation/context scorecard; invoked by /session-audit) ---
AUDIT_SOURCE="$SCRIPT_DIR/session-audit-command.py"
AUDIT_TARGET="$HOME/.claude/session-audit-command.py"
if [ -e "$AUDIT_SOURCE" ]; then
    if [ -f "$AUDIT_TARGET" ] && [ ! -L "$AUDIT_TARGET" ]; then
        echo "  [backup] session-audit-command.py -> session-audit-command.py.bak"
        mv "$AUDIT_TARGET" "$AUDIT_TARGET.bak"
    fi
    chmod +x "$AUDIT_SOURCE"
    ln -sf "$AUDIT_SOURCE" "$AUDIT_TARGET"
    echo "  [link] session-audit-command.py -> ~/.claude/session-audit-command.py (used by /session-audit)"
fi

# --- tmux grid launcher (starts the multi-pane workstation the fan-out doctrine assumes) ---
GRID_SOURCE="$SCRIPT_DIR/tmux-grid.sh"
GRID_TARGET="$HOME/.claude/tmux-grid.sh"
if [ -e "$GRID_SOURCE" ]; then
    if [ -f "$GRID_TARGET" ] && [ ! -L "$GRID_TARGET" ]; then
        echo "  [backup] tmux-grid.sh -> tmux-grid.sh.bak"
        mv "$GRID_TARGET" "$GRID_TARGET.bak"
    fi
    chmod +x "$GRID_SOURCE"
    ln -sf "$GRID_SOURCE" "$GRID_TARGET"
    echo "  [link] tmux-grid.sh -> ~/.claude/tmux-grid.sh"
    echo "         Set your grid in the config block at the top, then: ~/.claude/tmux-grid.sh"
fi

# --- EXPORT.md drift guard (git pre-commit hook, this repo only) ---
# EXPORT.md bundles source files verbatim; editing one without regenerating leaves a stale
# bundle. The hook regenerates and re-stages it whenever a bundled file is committed.
PRECOMMIT_SOURCE="$SCRIPT_DIR/hooks/pre-commit-export.sh"
GIT_DIR="$(git -C "$SCRIPT_DIR" rev-parse --git-dir 2>/dev/null || true)"
if [ -n "$GIT_DIR" ] && [ -e "$PRECOMMIT_SOURCE" ]; then
    case "$GIT_DIR" in /*) ;; *) GIT_DIR="$SCRIPT_DIR/$GIT_DIR" ;; esac
    PRECOMMIT_TARGET="$GIT_DIR/hooks/pre-commit"
    mkdir -p "$GIT_DIR/hooks"
    if [ -e "$PRECOMMIT_TARGET" ] && [ ! -L "$PRECOMMIT_TARGET" ]; then
        echo "  [backup] pre-commit -> pre-commit.bak"
        mv "$PRECOMMIT_TARGET" "$PRECOMMIT_TARGET.bak"
    fi
    chmod +x "$PRECOMMIT_SOURCE"
    ln -sf "$PRECOMMIT_SOURCE" "$PRECOMMIT_TARGET"
    echo "  [link] pre-commit-export.sh -> .git/hooks/pre-commit (keeps EXPORT.md in sync)"
fi

# --- Handoffs + plans directories, SessionStart hooks ---
mkdir -p "$HOME/.claude/handoffs"
# Plans are global (one folder, not per-project): an epic outlives any single checkout and is
# read from every worktree working it. See commands/plans.md.
mkdir -p "$HOME/.claude/plans"
chmod +x "$SCRIPT_DIR"/hooks/*.sh "$SCRIPT_DIR"/hooks/*.py 2>/dev/null || true
chmod +x "$SCRIPT_DIR/worktree-sweep.sh" 2>/dev/null || true
echo "  [ok]   ~/.claude/handoffs + ~/.claude/plans ready; hooks/*.{sh,py} executable"
echo "  [ok]   GUARDRAILS.md + INTENTION.md present (surfaced by surface-context.sh; injected into subagents by /route)"
echo ""
echo "Hooks — wired into ~/.claude/settings.json by bin/wire-hook: [wire] added, [skip] already there,"
echo "[off] removed by you and left removed. CLAUDE_SKILLS_NO_WIRE=1 prints them instead."
echo ""
echo "SessionStart hooks:"
echo "  surface plans + open handoffs:  $SCRIPT_DIR/hooks/surface-handoffs.sh"
"$SCRIPT_DIR/bin/wire-hook" SessionStart -- bash $SCRIPT_DIR/hooks/surface-handoffs.sh
echo "  surface guardrails+focus: $SCRIPT_DIR/hooks/surface-context.sh"
"$SCRIPT_DIR/bin/wire-hook" SessionStart -- bash $SCRIPT_DIR/hooks/surface-context.sh
echo "  updates from this repo:   $SCRIPT_DIR/hooks/update-advisory.sh"
echo "    (one line when this clone is behind upstream; bin/claude-skills-update applies it)"
"$SCRIPT_DIR/bin/wire-hook" SessionStart -- bash $SCRIPT_DIR/hooks/update-advisory.sh
echo "  (NOT a hook: worktree teardown. $SCRIPT_DIR/worktree-sweep.sh is a manual batch"
echo "   command — '/worktree sweep', or run it directly. It used to live here as a SessionStart"
echo "   hook and must not be re-registered: it fires once per session against worktrees other"
echo "   live sessions own, which multiplies any wrong verdict by the number of sessions.)"
echo "  5h usage-window state:  $SCRIPT_DIR/hooks/window-advisory.py"
"$SCRIPT_DIR/bin/wire-hook" SessionStart --timeout 10 -- python3 $SCRIPT_DIR/hooks/window-advisory.py
echo "    (shows whether a window is open and what phase a new one commits you to;"
echo "     silent when there is nothing to decide — context-cost-strategy.md §2c)"
echo "  permanent usage ledger:  $SCRIPT_DIR/hooks/usage-ledger.py"
"$SCRIPT_DIR/bin/wire-hook" SessionStart -- python3 $SCRIPT_DIR/hooks/usage-ledger.py --detach
echo "    (token counts per message into ~/.claude/usage-ledger, outliving transcript deletion;"
echo "     pair with top-level \"cleanupPeriodDays\": 180 — read it with bin/usage-windows)"
echo ""
echo "UserPromptSubmit hook — REQUIRED alongside the SessionStart one above, not optional."
echo "A window opens on a MESSAGE, which SessionStart runs strictly before, so without this a"
echo "cold session is told what its next message WILL open and then never hears that it did:"
echo "  window-open announcement: $SCRIPT_DIR/hooks/window-advisory.py --prompt"
"$SCRIPT_DIR/bin/wire-hook" UserPromptSubmit -- python3 $SCRIPT_DIR/hooks/window-advisory.py --prompt
echo "    (one file read on the common path; announces once per session per window)"
echo ""
echo "PreToolUse hook — keeps bulky Atlassian payloads off the main thread. Denies board-wide"
echo "JQL sweeps and default-field issue fetches on the main thread; subagents are exempt:"
echo "  atlassian payload guard: $SCRIPT_DIR/hooks/atlassian-payload-guard.py"
"$SCRIPT_DIR/bin/wire-hook" PreToolUse --matcher 'mcp__atlassian__.*' -- python3 $SCRIPT_DIR/hooks/atlassian-payload-guard.py
echo "    (escape hatch: CLAUDE_ATLASSIAN_GUARD=off — atlassian-mcp-cost.md §4)"
echo ""
echo "PreToolUse hook — the one way to wait on CI. Denies hand-rolled sleep+gh poll loops,"
echo "\`gh pr checks --watch\`, and \`timeout … gh\` (a no-op on macOS), and points at"
echo "~/.claude/bin/ci-wait, which exits the moment CI is decided so a backgrounded wait wakes you:"
echo "  ci-wait guard: $SCRIPT_DIR/hooks/ci-wait-guard.py"
"$SCRIPT_DIR/bin/wire-hook" PreToolUse --matcher 'Bash' -- python3 $SCRIPT_DIR/hooks/ci-wait-guard.py
echo "    (subagents included, told to wait in the foreground. Escape: CLAUDE_CI_WAIT_GUARD=off)"
echo ""
echo "PreToolUse hook — denies \`gh pr create\` until ~/.claude/bin/verify-run has passed on exactly"
echo "the code in HEAD, for repos whose iterate config lists \`verify\` commands:"
echo "  verify gate: $SCRIPT_DIR/hooks/verify-gate.py"
"$SCRIPT_DIR/bin/wire-hook" PreToolUse --matcher 'Bash' -- python3 $SCRIPT_DIR/hooks/verify-gate.py
echo "    (per PR: VERIFY_GATE_SKIP=\"<reason>\" gh pr create ..., logged. All off: CLAUDE_VERIFY_GATE=off)"
echo ""
echo "PreToolUse hook — denies \`pgrep -f\`/\`pkill -f\` inside \`ssh\` / \`docker|kubectl exec\`, where Linux"
echo "pgrep matches the remote shell carrying the pattern (a waiter that never exits, a pkill that"
echo "kills its own session). Points at \`pgrep -x\`, the [b]racket trick, or a PID file:"
echo "  pgrep self-match guard: $SCRIPT_DIR/hooks/pgrep-self-match-guard.py"
"$SCRIPT_DIR/bin/wire-hook" PreToolUse --matcher 'Bash' -- python3 $SCRIPT_DIR/hooks/pgrep-self-match-guard.py
echo "    (escape hatch: CLAUDE_PGREP_GUARD=off)"
echo ""
echo "PreToolUse hook — runs heavy Bash commands (Gradle/Maven, Xcode/device builds, JS test/build/"
echo "typecheck/lint, a push whose pre-push hook runs one) through ~/.claude/bin/heavy, a queue with"
echo "fixed slots per class across every session, so a fleet can't all build at once (11-18 freeze):"
echo "  heavy gate: $SCRIPT_DIR/hooks/heavy-gate.py   (who holds what: heavy status)"
"$SCRIPT_DIR/bin/wire-hook" PreToolUse --matcher 'Bash' -- python3 $SCRIPT_DIR/hooks/heavy-gate.py
echo "    (slots: ~/.config/heavy/slots.json; off: HEAVY=off)"
echo ""
echo "PreToolUse hook — denies an Agent dispatch that breaks the model-routing rule: Explore with"
echo "no model or a reasonless sonnet, or opus with no \"opus: ...\" reason (fork exempt):"
echo "  agent model guard: $SCRIPT_DIR/hooks/agent-model-guard.py"
"$SCRIPT_DIR/bin/wire-hook" PreToolUse --matcher 'Agent' -- python3 $SCRIPT_DIR/hooks/agent-model-guard.py
echo "    (escape hatch: CLAUDE_AGENT_MODEL_GUARD=off)"
echo ""
echo "PreToolUse hook — saves the reply above an AskUserQuestion for Walter (the transcript can"
echo "hold it back until the answer) and logs whether it was on disk. Never blocks:"
echo "  question tail: $SCRIPT_DIR/hooks/question-tail.py"
"$SCRIPT_DIR/bin/wire-hook" PreToolUse --matcher 'AskUserQuestion' -- python3 $SCRIPT_DIR/hooks/question-tail.py
echo ""
echo "PostToolUse hook — after 3 solo read-only Bash lookups in a row, one line asking to batch"
echo "the next independent ones. Main thread only; presses logged for audit:"
echo "  bash batch press: $SCRIPT_DIR/hooks/bash-batch-press.py"
"$SCRIPT_DIR/bin/wire-hook" PostToolUse --matcher 'Bash' -- python3 $SCRIPT_DIR/hooks/bash-batch-press.py
echo "    (escape hatch: CLAUDE_BASH_BATCH_PRESS=off)"
echo ""
echo "PostToolUse hook — presses whoever is working to a seam 3 minutes before the window closes,"
echo "so the wrap stops being a thing you broadcast by hand to every running agent:"
echo "  seam press: $SCRIPT_DIR/hooks/seam-press.sh"
"$SCRIPT_DIR/bin/wire-hook" PostToolUse -- bash $SCRIPT_DIR/hooks/seam-press.sh
echo "    (silent unless the tree is dirty AND the boundary is <3m away; fires once per agent"
echo "     per window, subagents included. CLAUDE_SEAM_PRESS=off disables, =test forces the band)"
echo ""
echo "PostToolUse hook — presses the stop-at-ready-for-review rule the moment a PR is opened"
echo "(same group as seam press — no matcher):"
echo "  pr-open press: $SCRIPT_DIR/hooks/pr-open-press.sh"
"$SCRIPT_DIR/bin/wire-hook" PostToolUse -- bash $SCRIPT_DIR/hooks/pr-open-press.sh
echo ""
echo "Stop hook — a turn that hands you a command as \`! cmd\`, a bare block, or a pointer to where"
echo "it is gets sent back once to make it a ~/.claude/bin/companion-run script, which you run in a"
echo "companion shell and which saves its output where the session reads it back:"
echo "  companion press: $SCRIPT_DIR/hooks/companion-press.py"
"$SCRIPT_DIR/bin/wire-hook" Stop -- python3 $SCRIPT_DIR/hooks/companion-press.py
echo "    (once per turn; a false positive ends unchanged on the re-stop. CLAUDE_COMPANION_PRESS=off)"
echo ""
echo "UserPromptSubmit hook — delivers the continue-vs-hand-off rule at 150k/250k, once per band,"
echo "riding on a turn you were already taking (costs no turn, and no floor tokens below 150k):"
echo "  context advisory: $SCRIPT_DIR/hooks/context-advisory.sh"
"$SCRIPT_DIR/bin/wire-hook" UserPromptSubmit -- bash $SCRIPT_DIR/hooks/context-advisory.sh
echo ""
echo "PostToolUse hook — the same 150k/250k rule, but fired MID-RUN. The advisory above only"
echo "fires when you type, and the dwell it exists for happens in autonomous stretches where"
echo "you don't (measured: crossings at turn 69-81, then 30-40 more turns with no prompt):"
echo "  context press: $SCRIPT_DIR/hooks/context-press.sh"
"$SCRIPT_DIR/bin/wire-hook" PostToolUse -- bash $SCRIPT_DIR/hooks/context-press.sh
echo "    (shares its once-per-band state file with context-advisory.sh, so the pair never"
echo "     double-presses. Main thread only — transcript_path is the parent's inside a subagent,"
echo "     so a subagent would be pressed with someone else's number. Two-stage gate keeps the"
echo "     every-call path subprocess-free: ~18ms, vs ~20ms for seam-press.sh on the same event."
echo "     CLAUDE_CONTEXT_PRESS=off disables, =test forces the band)"
echo ""
# Retired 2026-10-16: the tmux-only Stop renamer logged no-tmux on every Stop after the move to
# Herdr. A Herdr spawn names its session at launch (herdr-spaces.py launch_args); its wiring would
# now call a deleted script, so take it out.
"$SCRIPT_DIR/bin/wire-hook" Stop --retire -- bash $SCRIPT_DIR/hooks/session-rename.sh
# Any other hook wired to a script under this checkout that is gone — an import over an older
# copy, whose hooks were wired by an installer (or by hand) that knew scripts this one dropped.
"$SCRIPT_DIR/bin/wire-hook" --prune "$SCRIPT_DIR"
if [ -n "$OVERLAY" ] && [ -x "$OVERLAY/install.sh" ]; then
    echo ""
    echo "Overlay — running $OVERLAY/install.sh:"
    "$OVERLAY/install.sh" || echo "  [warn] the overlay's install.sh failed (exit $?)"
fi
echo ""
echo "Optional workstation — the Herdr board and triage dashboard (needs herdr, node, yarn):"
echo "  $SCRIPT_DIR/workstation/install.sh"
echo ""
echo "Available skills:"
for file in "$COMMANDS_SOURCE"/*.md; do
    filename=$(basename "$file" .md)
    echo "  /$filename"
done
echo ""
echo "MCP servers are NOT installed by this script — they need credentials only you can"
echo "supply (OAuth browser flows, PATs, per-project email tokens), so they can't be"
echo "symlinked into place the way skills are. That is a separate, interactive step:"
echo "  $SCRIPT_DIR/setup-mcp.sh"
echo "    (walks the OAuth servers, then the per-project ones. Roster and per-server detail:"
echo "     docs/mcp-servers.md. Why some are per-project: docs/project-scoped-mcp.md)"
if [ -f "$HOME/.claude.json" ] && grep -q '"mcpServers"' "$HOME/.claude.json" 2>/dev/null; then
    echo "    You already have MCP servers configured — run it only to add or repair one."
else
    echo "    You have no MCP servers configured yet. Run it when you need one; nothing here"
    echo "    depends on them."
fi
echo ""
echo "Run 'git pull' in this repo to get skill updates from the team."
