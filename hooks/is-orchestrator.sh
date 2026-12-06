#!/usr/bin/env bash
# Exit 0 when this session is an /orchestrate orchestrator. Usage: is-orchestrator.sh SESSION TRANSCRIPT
#
# Used by context-press.sh and context-advisory.sh, which press for a shed at 150k but let an
# orchestrator run to 200k (CLAUDE_CONTEXT_PRESS_ORCH_DEEP) before its Step 8 succession. Why the
# raise, measured 2026-10-16 over 9 orchestrators against 57 iterate-family sessions: 5 of the 9
# already ran past 150k, and their tool-error and duplicate-call rates did not rise with context
# (28 → 16 errors per 1k turns from <100k to 150-250k). A succession costs ~50-60k of
# re-orientation and has a record of dropped reports (42817bb, 93bd617, ca64b1b). 250k stays the
# hard line for everyone: 10 orchestrator turns past it, too few to say anything.
#
# The tell is the skill itself: a `/orchestrate` command or a Skill call to it. A successor
# started by `/handoffs continue` loads it by `/orchestrate status` (orchestrate.md Step 8). Not
# "ORCHESTRATOR CHANGE": every peer receives that broadcast. A positive is cached per session; a
# negative is not, since a session can become one later, and the caller only asks in 150-250k.
set -uo pipefail
session="${1:-}"; transcript="${2:-}"
[ -n "$session" ] && [ -f "$transcript" ] || exit 1
mark="${TMPDIR:-/tmp}/claude-orchestrator-${session}"
[ -f "$mark" ] && exit 0
grep -qE '<command-name>/orchestrate</command-name>|"skill": ?"orchestrate"' "$transcript" 2>/dev/null || exit 1
: > "$mark"
