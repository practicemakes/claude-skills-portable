#!/usr/bin/env bash
# SessionStart hook: surface GUARDRAILS + INTENTION into session context.
#
# stdout is injected into session context so hard-stop rules and current priorities
# are present from turn one — on the main thread. Subagents get GUARDRAILS via /route,
# which prepends the file to worker prompts (subagents do NOT inherit CLAUDE.md).
#
# Only the bullet lines are emitted (file preambles are stripped) to keep the per-session
# token tax minimal — the whole point of the strategy this supports. INTENTION is silent
# when it holds only the placeholder, so a stale focus never leaks into context.
#
# Registered in ~/.claude/settings.json under SessionStart. See:
#   claude-skills/docs/context-cost-strategy.md
#   claude-skills/GUARDRAILS.md , claude-skills/INTENTION.md

# Repo root = parent of this hook's directory (resolve symlinks).
src="${BASH_SOURCE[0]}"
while [ -L "$src" ]; do src="$(readlink "$src")"; done
REPO="$(cd "$(dirname "$src")/.." && pwd)"

GUARDRAILS="$REPO/GUARDRAILS.md"
INTENTION="$REPO/INTENTION.md"

# --- Guardrails: emit bullet lines (imperative hard stops), skip the preamble ---
if [ -f "$GUARDRAILS" ]; then
  bullets=$(grep -E '^- ' "$GUARDRAILS" 2>/dev/null)
  if [ -n "$bullets" ]; then
    echo "Guardrails (hard stops — refuse, don't auto-confirm; apply to subagents too):"
    echo "$bullets"
    echo ""
  fi
fi

# --- Intention: emit only real priority bullets (skip placeholder + example) ---
if [ -f "$INTENTION" ]; then
  focus=$(grep -E '^- ' "$INTENTION" 2>/dev/null | grep -vi 'no standing focus')
  if [ -n "$focus" ]; then
    echo "Current focus (INTENTION.md):"
    echo "$focus"
  fi
fi

exit 0
