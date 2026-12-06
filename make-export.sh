#!/usr/bin/env bash
# Generate the transplant bundles — self-contained exports of this repo's portable layer.
#
# Two outputs from one manifest:
#   EXPORT.md           everything, including local ground truth (examples/) — for transplanting
#                       this setup to another machine of your own.
#   EXPORT-PORTABLE.md  the work-safe subset — same machinery, zero references to proprietary
#                       projects, plus a gearing step that fits it to whatever repos it lands in.
#
# Both carry VERBATIM file contents, not descriptions of them, so importing reproduces the working
# implementation exactly rather than re-deriving it. (docs/REBUILD_PROMPT.md is the opposite tool:
# it regenerates the doctrine from scratch when you *want* fresh derivation.)
#
# The portable bundle is guarded: generation FAILS if any file in it matches the proprietary
# wordlist below. Purity is mechanical, not remembered — that guard exists because a leak already
# happened once, in a commit that looked like a one-line worktree fix.
#
# Regenerate after changing any listed file:  ./make-export.sh
# The pre-commit hook (hooks/pre-commit-export.sh, wired by install.sh) does this automatically
# when a bundled file is committed — generating from the index, not the worktree, so the bundles
# always match the commit.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")"

# tier|visibility|path — visibility is `both` (in every bundle) or `internal` (never portable).
# Order within a tier is import order.
MANIFEST=$(cat <<'EOF'
1|both|CLAUDE.md
1|both|GUARDRAILS.md
1|both|INTENTION.md
1|both|commands/gear.md
1|both|commands/handoffs.md
1|both|commands/iterate.md
1|both|commands/queue.md
1|both|commands/orchestrate.md
1|both|commands/land.md
1|both|bin/ci-wait
1|both|bin/land-yield
1|both|bin/pr-wait
1|both|bin/companion-run
1|both|bin/verify-run
1|both|docs/iterate-setup.md
1|both|commands/next.md
1|both|commands/plan.md
1|both|commands/plans.md
1|both|commands/worktree.md
1|both|templates/iterate.config.md
1|both|templates/namespaced-command.md
1|both|hooks/surface-context.sh
1|both|hooks/surface-handoffs.sh
1|both|hooks/update-advisory.sh
1|both|bin/claude-skills-update
1|both|bin/wire-hook
1|both|bin/link-claude-md
1|both|hooks/worktree-setup.sh
1|both|worktree-sweep.sh
1|both|make-export.sh
1|both|hooks/pre-commit-export.sh
1|both|hooks/session-name.sh
1|both|install.sh
1|both|uninstall.sh
1|both|tmux-grid.sh
1|both|workstation/README.md
1|both|workstation/templates/spaces.example.toml
2|both|statusline-command.sh
2|both|commands/spend.md
2|both|spend-command.sh
2|both|commands/session-audit.md
2|both|session-audit-command.py
2|both|commands/route.md
2|both|hooks/window-advisory.py
2|both|hooks/seam-press.sh
2|both|hooks/context-advisory.sh
2|both|hooks/context-press.sh
2|both|hooks/is-orchestrator.sh
2|both|hooks/atlassian-payload-guard.py
2|both|tests/test-atlassian-payload-guard.py
2|both|hooks/ci-wait-guard.py
2|both|hooks/verify-gate.py
2|both|tests/test-verify-gate.py
2|both|tests/test-worktree-sweep.sh
2|both|tests/test-ci-wait.sh
2|both|tests/test-link-claude-md.sh
2|both|hooks/pgrep-self-match-guard.py
2|both|tests/test-pgrep-self-match-guard.py
2|both|hooks/companion-press.py
2|both|tests/test-companion-press.py
2|both|hooks/agent-model-guard.py
2|both|tests/test-agent-model-guard.py
2|both|hooks/bash-batch-press.py
2|both|tests/test-bash-batch-press.py
2|both|tests/test-land-risk-hold.sh
2|both|tests/test-land-yield.py
2|both|tests/test-pr-wait.py
3|both|docs/context-cost-strategy.md
3|both|docs/parallel-work-strategy.md
3|both|docs/atlassian-mcp-cost.md
3|both|docs/project-scoped-mcp.md
3|both|docs/plan-gate-rationale.md
3|both|docs/session-floor-history.md
3|both|docs/REBUILD_PROMPT.md
3|both|docs/orchestration.md
3|both|docs/orchestration-rationale.md
4|internal|examples/repo-verdicts.md
4|internal|examples/postmark-scoping.md
4|internal|examples/plan-gate-evidence.md
4|internal|examples/session-floor-decoder.md
4|internal|docs/mcp-servers.md
4|internal|setup-mcp.sh
4|internal|hooks/pr-open-press.sh
4|internal|.export-proprietary
EOF
)

# Names that must never reach the portable bundle — read from a file rather than hardcoded,
# because a literal list here would name the very repos the portable bundle exists to exclude,
# and this script would trip its own guard on its own source. That is why make-export.sh could
# not previously ship in the bundle it generates.
#
# One extended-regex alternative per line; blank lines and # comments ignored. The file is
# 4|internal| in the MANIFEST, so it reaches your other machines and never a work repo. It must
# stay TRACKED: the pre-commit hook regenerates from the staged tree, so an untracked wordlist
# would leave the guard silently disarmed inside the hook.
#
# No file, or an empty one, means no guard — the correct default on a fresh machine that has
# nothing proprietary to leak yet. Add your own names before the first work-repo commit.
PROPRIETARY_FILE="${PROPRIETARY_FILE:-.export-proprietary}"
PROPRIETARY=$(grep -vE '^[[:space:]]*(#|$)' "$PROPRIETARY_FILE" 2>/dev/null | paste -sd'|' - || true)

tier_name() {
  case "$1" in
    1) echo "Tier 1 — Core" ;;
    2) echo "Tier 2 — Instrumentation" ;;
    3) echo "Tier 3 — Rationale" ;;
    4) echo "Tier 4 — Local ground truth" ;;
  esac
}
tier_blurb() {
  case "$1" in
    1) echo "The 0-60 minimum: doctrine, guardrails, the story loop, handoffs, gearing, the installer, and the tmux grid the fan-out actually runs in." ;;
    2) echo "Makes the doctrine legible instead of theoretical — the statusline is the dial the thresholds refer to." ;;
    3) echo "The reasoning behind the rules. CLAUDE.md links to these by path; without them those links dangle." ;;
    4) echo "The measured, named specifics behind the doctrine — this machine's repos. Never portable." ;;
  esac
}
lang_for() {
  case "$1" in
    *.md) echo markdown ;;
    *.sh) echo bash ;;
    *.py) echo python ;;
    *)    echo "" ;;
  esac
}
purpose_for() {
  case "$1" in
    CLAUDE.md) echo "Always-loaded ruleset — context/cost doctrine, the two dials, thresholds" ;;
    GUARDRAILS.md) echo "Hard-stop refusals, injected into every session and every subagent" ;;
    INTENTION.md) echo "Editable current-focus file surfaced at session start; silent when empty" ;;
    commands/gear.md) echo "/gear — inspect the repos on this machine and fit the setup to them" ;;
    commands/handoffs.md) echo "/handoffs — save and resume session state across contexts" ;;
    commands/iterate.md) echo "/iterate — front-to-back story loop, config-driven" ;;
    docs/iterate-setup.md) echo "/iterate's first-run branch — bootstrap iterate.config.md; Read only when the config is missing" ;;
    commands/orchestrate.md) echo "/orchestrate — runs a fleet of peer sessions from one pane: spawn, route, gate merges" ;;
    commands/land.md) echo "/land — one lander per repo merges the queue in order, catching each PR up first" ;;
    hooks/agent-model-guard.py) echo "PreToolUse gate — denies a subagent dispatch whose model breaks the routing rule" ;;
    tests/test-agent-model-guard.py) echo "Test suite for the model gate" ;;
    hooks/bash-batch-press.py) echo "PostToolUse hook — one line after 3 solo read-only Bash lookups in a row" ;;
    tests/test-bash-batch-press.py) echo "Test suite for the batch press" ;;
    bin/land-yield) echo "Says whether merging a PR would conflict a teammate's open PR, by trial merge" ;;
    bin/pr-wait) echo "Waits in the background for a teammate's push, merge, review or review-ready PR" ;;
    tests/test-pr-wait.py) echo "Test suite for pr-wait, against a stub gh" ;;
    tests/test-land-yield.py) echo "Test suite for land-yield, on real git repos" ;;
    tests/test-land-risk-hold.sh) echo "Consistency check — the /land head-green grant keeps its risky-path hold everywhere it is described" ;;
    docs/orchestration.md) echo "Orchestration overview — where /orchestrate, /land, /queue and Walter fit; start here" ;;
    docs/orchestration-rationale.md) echo "The incidents behind the orchestrate and land rules, linked from those commands" ;;
    commands/next.md) echo "/next — atomic story claim so parallel agents don't collide" ;;
    commands/plan.md) echo "/plan — read-only epic dependency map: ready set, critical path, parallel-safe groups" ;;
    commands/plans.md) echo "/plans — durable per-epic decisions-of-record; no terminal state, unlike /handoffs" ;;
    commands/worktree.md) echo "/worktree — usable git worktree in seconds" ;;
    templates/iterate.config.md) echo "Per-project config template for /iterate, /next, /plan — identity, per-repo stack, verify, review bot" ;;
    templates/namespaced-command.md) echo "Wrapper template /gear renders into /<ns>-iterate etc — pins one project's config, delegates the loop" ;;
    hooks/surface-context.sh) echo "SessionStart hook — surfaces GUARDRAILS.md and INTENTION.md" ;;
    hooks/surface-handoffs.sh) echo "SessionStart hook — surfaces durable plans and open handoffs" ;;
    hooks/worktree-setup.sh) echo "Worktree bootstrap — node_modules, secrets, generated files" ;;
    worktree-sweep.sh) echo "Manual batch teardown — reports which worktrees have landed; removes only with --yes" ;;
    make-export.sh) echo "Generates both bundles from the MANIFEST — the script that produced the file you are reading" ;;
    hooks/pre-commit-export.sh) echo "git pre-commit hook — regenerates the bundles when a bundled file is committed" ;;
    .export-proprietary) echo "The purity wordlist — names that must never reach the portable bundle" ;;
    hooks/session-name.sh) echo "Session naming — derives <repo>/<story> MM-DD HH:MM from worktree, branch, transcript" ;;
    install.sh) echo "Symlinks commands, CLAUDE.md, and wires SessionStart hooks" ;;
    uninstall.sh) echo "Reverses install.sh" ;;
    hooks/update-advisory.sh) echo "SessionStart hook — one line when this clone is behind upstream" ;;
    bin/link-claude-md) echo "Links CLAUDE.md into ~/.claude only where none exists; never touches yours" ;;
    bin/wire-hook) echo "Wires one hook into settings.json — idempotent, and a hook you removed stays removed" ;;
    bin/claude-skills-update) echo "Fast-forwards the clone, re-runs whichever installer the pull touched, lists unwired hooks" ;;
    workstation/README.md) echo "Walter — the Herdr board and triage dashboard. Its code ships by clone, not in this bundle" ;;
    workstation/templates/spaces.example.toml) echo "Walter's board config template — /gear writes ~/.config/walter/spaces.toml in this shape" ;;
    tmux-grid.sh) echo "Starts the workstation: a tiled tmux session, N columns x M rows, every pane in one directory" ;;
    statusline-command.sh) echo "Statusline — context by token count, turn counter, session cost" ;;
    commands/spend.md) echo "/spend — per-transcript or per-day cost from actual usage" ;;
    spend-command.sh) echo "Backing script for /spend" ;;
    commands/session-audit.md) echo "/session-audit — grade a session against the doctrine" ;;
    session-audit-command.py) echo "Backing script for /session-audit" ;;
    commands/route.md) echo "/route — dispatch planner: inline vs subagent vs worktree, which model" ;;
    hooks/window-advisory.py) echo "SessionStart + UserPromptSubmit hook — the 5h usage window you are in, and what that implies" ;;
    hooks/seam-press.sh) echo "PostToolUse hook — presses whoever is working to a seam before the window closes" ;;
    hooks/context-advisory.sh) echo "UserPromptSubmit hook — the land-vs-continue-vs-hand-off rule, priced once at depth" ;;
    hooks/context-press.sh) echo "PostToolUse hook — presses for a shed when context crosses a band mid-run, without waiting for a prompt" ;;
    hooks/is-orchestrator.sh) echo "Helper for both context hooks — an /orchestrate session's deep band is 200k, not 150k" ;;
    hooks/atlassian-payload-guard.py) echo "PreToolUse gate — denies unbounded Atlassian sweeps on the main thread; subagents exempt" ;;
    tests/test-atlassian-payload-guard.py) echo "Test suite for the Atlassian gate — run it after importing to prove the guard survived" ;;
    tests/test-worktree-sweep.sh) echo "Test suite for the sweep — hermetic scratch repo; proves fresh worktrees are never reaped" ;;
    docs/context-cost-strategy.md) echo "Full rationale: the per-turn tax, thresholds, subagents as a cost lever" ;;
    docs/parallel-work-strategy.md) echo "Two axes: subagent context isolation vs worktree filesystem isolation" ;;
    docs/atlassian-mcp-cost.md) echo "Case study: why MCP payloads dominate token cost" ;;
    docs/project-scoped-mcp.md) echo "Credential isolation for MCP servers that act on a product's behalf" ;;
    docs/plan-gate-rationale.md) echo "Why the approval gate is in the loop rather than plan mode, and why the plan isn't a document" ;;
    examples/repo-verdicts.md) echo "Worktree verdicts and install sizes for the real repos" ;;
    examples/postmark-scoping.md) echo "The real product/env mapping behind the project-scoped-MCP pattern" ;;
    examples/plan-gate-evidence.md) echo "The named runs behind the plan-gate doctrine — tickets, findings, cycle counts" ;;
    docs/session-floor-history.md) echo "The audit trail behind the floor numbers — what moved it, what didn't, and the traps already paid for" ;;
    docs/REBUILD_PROMPT.md) echo "The opposite of this bundle — regenerates the doctrine from scratch when you want fresh derivation" ;;
    examples/session-floor-decoder.md) echo "Maps the floor history's placeholder names back to the real repos and tickets" ;;
    docs/mcp-servers.md) echo "Which MCP servers are wired to which real products, and with whose credentials" ;;
    *) echo "" ;;
  esac
}

# Every `both` file must exist — those are the bundle. A missing `internal` file is dropped with
# a notice instead: a machine that imported the portable bundle has no local ground truth yet,
# and that must not stop it regenerating its own bundles on the first run.
missing_internal=""
while IFS='|' read -r _ vis path; do
  [ -f "$path" ] && continue
  [ "$vis" = "internal" ] || { echo "make-export: missing $path" >&2; exit 1; }
  missing_internal="$missing_internal $path"
done <<< "$MANIFEST"
if [ -n "$missing_internal" ]; then
  echo "make-export: no local ground truth here, skipping:$missing_internal" >&2
  for p in $missing_internal; do
    MANIFEST=$(awk -F'|' -v skip="$p" '$3 != skip' <<< "$MANIFEST")
  done
fi

# --- Purity guard: the portable set may not name a proprietary project ---
leaks=0
if [ -n "$PROPRIETARY" ]; then
  while IFS='|' read -r _ vis path; do
    [ "$vis" = "both" ] || continue
    if hits=$(grep -niE "$PROPRIETARY" "$path" 2>/dev/null); then
      while IFS= read -r line; do
        echo "  ! $path:$line" >&2
        leaks=$((leaks + 1))
      done <<< "$hits"
    fi
  done <<< "$MANIFEST"
fi
if [ "$leaks" -gt 0 ]; then
  cat >&2 <<EOF
make-export: refusing to generate a leaky portable bundle — $leaks proprietary reference(s) above.

Fix by one of:
  • rewrite the line generically (placeholders: acme, northwind, ACME-123), or
  • move the specifics to examples/<topic>.md and mark it 4|internal| in the MANIFEST, or
  • if the match is a false positive, narrow the pattern in $PROPRIETARY_FILE.
EOF
  exit 1
fi

# Pick a fence longer than any run of backticks in any payload, so files that themselves
# contain fenced blocks (most of them) nest safely. One fence for both bundles.
longest=0
while IFS='|' read -r _ _ path; do
  n=$(grep -oE '^`+' "$path" | awk '{print length($0)}' | sort -rn | head -1 || true)
  [ -n "${n:-}" ] && [ "$n" -gt "$longest" ] && longest=$n
done <<< "$MANIFEST"
FENCE=$(printf '`%.0s' $(seq $((longest + 1))))
[ ${#FENCE} -lt 4 ] && FENCE='````'

# --- Bundle writer: $1 = out path, $2 = mode (internal|portable) ---
write_bundle() {
  local out="$1" mode="$2"
  local rows
  rows=$(if [ "$mode" = portable ]; then grep '|both|' <<< "$MANIFEST"; else echo "$MANIFEST"; fi)

  {
    if [ "$mode" = portable ]; then
      cat <<EOF
# Claude Code Setup — Portable Transplant Bundle

Self-contained export of a working Claude Code configuration: context/cost doctrine, hard-stop
guardrails, the story-iteration loop, handoffs, and cost instrumentation. Every file below is
**verbatim**, not a description — importing reproduces the working setup rather than
reinventing it.

This is the **portable** bundle. It carries no reference to any particular product or codebase,
and it ships with \`/gear\`, which inspects the repos on the destination machine and fits the
setup to them — project grouping, build system, verify commands, ticket prefix, review bot,
worktree traps.

It assumes **Jira and GitHub**, and nothing else about your stack. Those two are structural: the
parallel claim in \`/next\` *is* an atomic Jira status transition, and \`/iterate\` drives a
GitHub PR through review. Everything language-specific is discovered at gearing time and
**recorded** — \`stack\` is a per-repo field, because one project routinely spans a TypeScript
frontend and a JVM backend, and \`/iterate\` briefs its reviewer per repo from it.

**Many repos, many stacks, many projects is the expected shape.** \`/gear\` groups the repos it
finds into projects, writes one config per project, and — when there is more than one — generates
namespaced wrappers (\`/acme-iterate\`, \`/northwind-next\`) that pin each project's config by
absolute path so the commands work from any directory. The wrappers delegate; the loop itself
exists once.

Generated by \`make-export.sh\`. Do not hand-edit; edit the source files and regenerate.

## How to import

You are a fresh Claude Code instance. To install this setup:

1. Create a repo to hold it (e.g. \`~/src/claude-setup\`) and \`git init\`.
2. For every \`### <path>\` section below, write the fenced contents to that path, **byte for
   byte**. Do not summarize, reformat, "improve", or skip files. Create parent directories as
   needed. Note the outer fence is \`${FENCE}\` because the payloads contain their own code fences.
3. \`chmod +x\` every \`.sh\` and \`.py\` file.
4. Run \`./install.sh\` — it symlinks \`commands/*.md\` into \`~/.claude/commands/\`, symlinks
   \`CLAUDE.md\` to \`~/.claude/CLAUDE.md\` (only if you have none; yours is never touched), creates \`~/.claude/handoffs/\`, and wires the
   hooks into \`~/.claude/settings.json\` via \`bin/wire-hook\` (skipping any already there).
5. Set the statusline: point \`statusLine.command\` in \`~/.claude/settings.json\` at
   \`statusline-command.sh\`.
6. **Run \`/gear\`** — the step that makes this yours. It inventories the repos on this machine,
   groups them into projects, detects each repo's stack and verify commands (from CI, not the
   README), finds the ticket prefix and review bot, flags git-ignored generated files that break
   fresh checkouts, and writes \`<repo>/.claude/iterate.config.md\` after you approve it. On a
   machine with more than one project it also generates \`/<namespace>-iterate\`, \`-next\`, and
   \`-plan\` wrappers into \`~/.claude/commands/\`. Without this, \`/iterate\` and \`/next\` have
   nothing to read.
7. Verify: \`/handoffs\` lists nothing without error, and the statusline shows context, turn,
   and cost segments.
8. Optional, and the point of the doctrine: open the workstation. Edit the \`# ---- config ----\`
   block at the top of \`tmux-grid.sh\` (columns, rows, the directory panes open in), then
   \`./tmux-grid.sh 5 2 --claude --attach\` for a 5x2 grid with a session in every pane. It only
   ever creates a new named session, so it is safe to run next to one you already have.
   The fuller workstation is Walter (\`workstation/README.md\`): a Herdr board plus a triage
   dashboard. Its ~60 files of dashboard code are not in this bundle — clone the source repo and
   run \`workstation/install.sh\` from the clone, since it runs from there and updates with it.

Then read \`CLAUDE.md\` — it is the always-loaded ruleset and the entry point to everything else.

## Upgrading over a previous import

Import into the **same path** as before, but not on top of it: move the old copy aside first
(\`mv ~/src/claude-setup ~/src/claude-setup.prev\`), write this bundle fresh at the old path, then
run \`./install.sh\`. Same path means every link and hook already points at the new files; a fresh
tree means files upstream deleted are gone rather than left behind. The installer then drops
command links that point at nothing (\`[drop]\`) and unwires hooks whose script is gone
(\`[prune]\`), whether an older installer or you wired them. Copy any local edits you made to the
old copy across by hand, then delete \`.prev\`. Your \`~/.claude/settings.json\` is backed up once,
to \`settings.json.claude-skills.bak\`, before the first write.

**Alongside other skill sets.** A command name another skill set already holds (a Spec Kit
\`/plan\`, a team's \`/next\`) is left to it and listed as \`[held]\`. Re-run with
\`CLAUDE_SKILLS_PREFIX=cs-\` to install those as \`/cs-plan\` and so on. The commands still refer to
each other by plain name, so where you use both, removing the other one is cleaner.

## Prerequisites

| Needed for | Requirement |
|---|---|
| \`/iterate\`, \`/next\` | Atlassian MCP (Jira) — the parallel-agent lock **is** an atomic Jira status transition |
| \`/iterate\`, \`/next\` | GitHub MCP or authenticated \`gh\` CLI |
| \`/iterate\` | A PR review bot (\`claude[bot]\`, \`cursor[bot]\`, \`coderabbitai[bot]\`) — or none, which falls back to a local reviewer subagent |
| \`/worktree\` | A git repo; \`/gear\` decides per repo whether a worktree is worth it |

## What is deliberately NOT here

Project-specific commands encode knowledge about particular codebases — entity hierarchies,
framework internals, deploy pipelines. They are excellent in their home repo and meaningless
outside it. \`/iterate\` + \`/next\` are that same machinery with the specifics moved into a
per-project config file, which is what makes them portable; \`/gear\` is what fills that file in.

If you want per-project *names* for those commands, take the wrappers \`/gear\` generates rather
than forking the loop. A wrapper is ~25 lines naming a config; a fork is 400 lines that drifts
from the original the first time either is edited, and the drift stays invisible until one of
them misbehaves.

Also omitted: the source repo's measured per-repo data and worked examples (they name real
codebases), the MCP server roster, and every credential. The *pattern* for isolating credentialed,
action-taking MCP servers is portable doctrine, so \`docs/project-scoped-mcp.md\` is included —
with placeholder product names.

A few docs link to files that live only in the source repo (\`mcp-servers.md\`,
\`session-floor-history.md\`, \`examples/\`). Those links dangle here by design; the doctrine
around them stands on its own.

## Manifest

| Tier | Path | Purpose |
|------|------|---------|
EOF
    else
      cat <<EOF
# Claude Code Setup — Transplant Bundle

Self-contained export of a working Claude Code configuration: context/cost doctrine, hard-stop
guardrails, the story-iteration loop, handoffs, and cost instrumentation. Every file below is
**verbatim**, not a description — importing reproduces the working setup rather than
reinventing it.

This is the **full** bundle: it includes \`examples/\` — the measured, named ground truth for this
machine's repos. For a work project or anyone outside it, use \`EXPORT-PORTABLE.md\`, which drops
those files and ships \`/gear\` to re-derive the equivalent from the destination repos.

Generated by \`make-export.sh\`. Do not hand-edit; edit the source files and regenerate.

## How to import

You are a fresh Claude Code instance. To install this setup:

1. Create a repo to hold it (e.g. \`~/IdeaProjects/claude-skills\`) and \`git init\`.
2. For every \`### <path>\` section below, write the fenced contents to that path, **byte for
   byte**. Do not summarize, reformat, "improve", or skip files. Create parent directories as
   needed. Note the outer fence is \`${FENCE}\` because the payloads contain their own code fences.
3. \`chmod +x\` every \`.sh\` and \`.py\` file.
4. Run \`./install.sh\` — it symlinks \`commands/*.md\` into \`~/.claude/commands/\`, symlinks
   \`CLAUDE.md\` to \`~/.claude/CLAUDE.md\` (only if you have none; yours is never touched), creates \`~/.claude/handoffs/\`, and wires the
   hooks into \`~/.claude/settings.json\` via \`bin/wire-hook\` (skipping any already there).
5. Set the statusline: point \`statusLine.command\` in \`~/.claude/settings.json\` at
   \`statusline-command.sh\`.
6. Run \`/gear\` to write \`<repo>/.claude/iterate.config.md\` for each repo in the rotation —
   \`/iterate\` and \`/next\` read it and will not run without it.
7. Verify: \`/handoffs\` lists nothing without error, and the statusline shows context, turn,
   and cost segments.
8. Optional, and the point of the doctrine: open the workstation. Edit the \`# ---- config ----\`
   block at the top of \`tmux-grid.sh\` (columns, rows, the directory panes open in), then
   \`./tmux-grid.sh 5 2 --claude --attach\` for a 5x2 grid with a session in every pane. It only
   ever creates a new named session, so it is safe to run next to one you already have.
   The fuller workstation is Walter (\`workstation/README.md\`): a Herdr board plus a triage
   dashboard. Its ~60 files of dashboard code are not in this bundle — clone the source repo and
   run \`workstation/install.sh\` from the clone, since it runs from there and updates with it.

Then read \`CLAUDE.md\` — it is the always-loaded ruleset and the entry point to everything else.

## Upgrading over a previous import

Import into the **same path** as before, but not on top of it: move the old copy aside first
(\`mv ~/src/claude-setup ~/src/claude-setup.prev\`), write this bundle fresh at the old path, then
run \`./install.sh\`. Same path means every link and hook already points at the new files; a fresh
tree means files upstream deleted are gone rather than left behind. The installer then drops
command links that point at nothing (\`[drop]\`) and unwires hooks whose script is gone
(\`[prune]\`), whether an older installer or you wired them. Copy any local edits you made to the
old copy across by hand, then delete \`.prev\`. Your \`~/.claude/settings.json\` is backed up once,
to \`settings.json.claude-skills.bak\`, before the first write.

**Alongside other skill sets.** A command name another skill set already holds (a Spec Kit
\`/plan\`, a team's \`/next\`) is left to it and listed as \`[held]\`. Re-run with
\`CLAUDE_SKILLS_PREFIX=cs-\` to install those as \`/cs-plan\` and so on. The commands still refer to
each other by plain name, so where you use both, removing the other one is cleaner.

## Prerequisites

| Needed for | Requirement |
|---|---|
| \`/iterate\`, \`/next\` | Atlassian MCP (Jira) — the parallel-agent lock **is** an atomic Jira status transition |
| \`/iterate\`, \`/next\` | GitHub MCP or authenticated \`gh\` CLI |
| \`/iterate\` | A PR review bot (\`claude[bot]\`, \`cursor[bot]\`, \`coderabbitai[bot]\`) — or none, which falls back to a local reviewer subagent |
| \`/worktree\` | A git repo; Node projects get \`node_modules\` symlinked automatically |

## What is deliberately NOT here

Project-specific commands (\`pm-*\`, \`rmm-*\` in the source repo) encode knowledge about
particular codebases — entity hierarchies, framework internals, deploy pipelines. They are
excellent tools in their home repo and meaningless outside it. \`/iterate\` + \`/next\` are the
same machinery with those specifics moved into a per-project config file, which is what makes
them portable. The MCP server roster and the credentials themselves are excluded as
machine-specific — but the *pattern* for isolating credentialed, action-taking MCP servers is
portable doctrine, so \`docs/project-scoped-mcp.md\` is included.

## Manifest

| Tier | Path | Purpose |
|------|------|---------|
EOF
    fi

    while IFS='|' read -r tier _ path; do
      printf '| %s | `%s` | %s |\n' "$tier" "$path" "$(purpose_for "$path")"
    done <<< "$rows"

    for t in 1 2 3 4; do
      grep -q "^$t|" <<< "$rows" || continue
      printf '\n---\n\n## %s\n\n%s\n' "$(tier_name $t)" "$(tier_blurb $t)"
      while IFS='|' read -r tier _ path; do
        [ "$tier" = "$t" ] || continue
        printf '\n### %s\n\n%s%s\n' "$path" "$FENCE" "$(lang_for "$path")"
        cat "$path"
        printf '%s\n' "$FENCE"
      done <<< "$rows"
    done

    printf '\n---\n\n_End of bundle. %s files._\n' "$(wc -l <<< "$rows" | tr -d ' ')"
  } > "$out"

  # Belt and braces: the assembled portable bundle, header text included, must also be clean.
  if [ "$mode" = portable ] && [ -n "$PROPRIETARY" ] && grep -qiE "$PROPRIETARY" "$out"; then
    echo "make-export: $out is leaky after assembly (check the portable header text):" >&2
    grep -niE "$PROPRIETARY" "$out" | sed 's/^/  ! /' >&2
    rm -f "$out"
    exit 1
  fi

  echo "Wrote $out — $(wc -l < "$out" | tr -d ' ') lines, ~$(( $(wc -w < "$out") * 4 / 3 )) tokens"
}

write_bundle "EXPORT.md" internal
write_bundle "EXPORT-PORTABLE.md" portable
