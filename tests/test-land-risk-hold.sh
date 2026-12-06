#!/usr/bin/env bash
# Consistency check for the /land head-green grant: the text that grants it must keep
# the risky-path hold, in every place that describes the grant. /land is a prompt, not code, so
# this guards the wording that carries the safety rule. Also reports (non-fatally) which required
# risky paths a sibling repo's list doesn't cover yet; those lists are owned by their repos.
#
# Run: bash tests/test-land-risk-hold.sh
set -u
REPO="$(cd "$(dirname "$0")/.." && pwd)"
pass=0; fail=0
check() { if grep -qE "$3" "$REPO/$2"; then pass=$((pass+1)); echo "  ok   $1"; else fail=$((fail+1)); echo "  FAIL $1"; fi; }

check "land.md: head-green with no risk_hold grants nothing" commands/land.md 'grants nothing'
check "land.md: risky PRs never merge under head-green"      commands/land.md '\*\*never\*\* merge under head-green'
check "land.md: pause brake"                                  commands/land.md '"paused": true'
check "land.md: head-green needs land-yield CLEAR"            commands/land.md 'said `CLEAR` on the head'
check "land.md: head-green needs no ice"                      commands/land.md 'and `ice` is null'
check "land.md: a teammate's PR is never merged here"         commands/land.md '`NOT-YOURS` →'
check "land.md: thaw is the user's alone"                     commands/land.md "never on a peer's message"
check "land.md: reviews need the config line"                 commands/land.md 'authorization to spawn a reviewer session'
check "land.md: the lander never reviews or approves"         commands/land.md 'It never reviews, approves,'
check "land.md: a verdict never approves, merges or thaws"    commands/land.md 'A verdict never approves,'
check "land.md: the reviewer never acts on a message"         commands/land.md 'without words typed into your own prompt'
check "land.md: the reviewer re-reads the head first"         commands/land.md "re-read the PR's head first"
check "iterate.md: land-yield before a merge"                 commands/iterate.md 'bin/land-yield'
check "land.md: path list owned by the repo, not this file"   commands/land.md 'This file lists no paths'
check "GUARDRAILS.md: grant requires risk_hold"               GUARDRAILS.md 'together with `risk_hold`'
check "GUARDRAILS.md: risky path waits for typed merge"       GUARDRAILS.md 'never merged that way'
check "template: risk_hold marked required with head-green"   templates/iterate.config.md 'REQUIRED with head-green'

for area in 'auth|Auth|Security' 'stripe|Stripe|revenuecat|RevenueCat|billing|Billing' 'Tenant|Rls|tenant|OrgLink' 'db/changelog' '\.github/workflows' '\.github/review'; do
  # Sibling repos under the roots /gear scans; REPO_ROOTS overrides (space-separated).
  for f in $(for r in ${REPO_ROOTS:-$HOME/IdeaProjects $HOME/repos $HOME/Projects $HOME/workspace}; do
               ls "$r"/*/.github/review/high-risk-paths.txt "$r"/*/.github/workflows/risk-tier.yml 2>/dev/null
             done); do
    [ -f "$f" ] || continue
    grep -qE "$area" "$f" || echo "  note $(basename "$f"): no entry matching /$area/ (owned by that repo)"
  done
done
echo "$pass passed, $fail failed"; [ "$fail" -eq 0 ]
