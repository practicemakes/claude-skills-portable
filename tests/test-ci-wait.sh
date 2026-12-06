#!/usr/bin/env bash
# Tests for bin/ci-wait, against a stub `gh` that replays a scripted PR timeline.
#
# The bug that motivated this file (a work-repo PR, 2026-10-02): seconds after a push,
# ci-wait said "GREEN after 2 checks" — the third workflow hadn't been queued yet, so
# `gh pr checks` showed two finished checks and nothing pending. Case 1 replays that.
#
# The stub advances one step per `gh pr view` (one poll); each scenario file is
# `<kind>.<step>`, falling back to the highest step ≤ the current one. Kinds: view, checks,
# runs, api-<sha> (distinct check-run count for that commit).
#
# Run: bash tests/test-ci-wait.sh

set -u
CIWAIT=$(cd "$(dirname "$0")/.." && pwd)/bin/ci-wait
failures=0
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/bin"
cat > "$tmp/bin/gh" <<'STUB'
#!/usr/bin/env bash
d=$STUB_DIR
pick() { local n; n=$(cat "$d/step"); while [ "$n" -ge 0 ]; do
    [ -f "$d/$1.$n" ] && { cat "$d/$1.$n"; return; }; n=$((n - 1)); done; }
case "$1 $2" in
    "pr view") echo $(( $(cat "$d/step") + 1 )) > "$d/step"; pick view ;;
    "pr checks") pick checks ;;
    "run list") pick runs ;;
    "api repos/{owner}/{repo}/rules/branches/"*) pick rules ;;
    "api repos/{owner}/{repo}/branches/"*) exit 1 ;;
    api*) sha=$(sed -E 's#.*/commits/([^/]+)/.*#\1#' <<<"$2"); pick "api-$sha" || echo 0 ;;
esac
STUB
chmod +x "$tmp/bin/gh"

now=$(date -u +%Y-%m-%dT%H:%M:%SZ) old=2026-01-01T00:00:00Z
view() { echo "{\"state\":\"OPEN\",\"headRefOid\":\"$1\",\"commits\":[{\"oid\":\"aaaaaaa\"},{\"oid\":\"$1\"}]}"; }
chk()  { local out="[" sep=""; while [ $# -gt 0 ]; do
    out+="$sep{\"name\":\"$1\",\"bucket\":\"$2\",\"link\":\"x\",\"completedAt\":\"$3\"}"; sep=,; shift 3; done
    echo "$out]"; }
run()  { local out="[" sep=""; while [ $# -gt 0 ]; do
    out+="$sep{\"workflowName\":\"$1\",\"status\":\"$2\"}"; sep=,; shift 2; done; echo "$out]"; }

scenario() { d="$tmp/$1"; rm -rf "$d"; mkdir -p "$d"; echo 0 > "$d/step"; }
put() { printf '%s\n' "$2" > "$d/$1"; }
expect() { # name, want-exit, want-substring, ci-wait args...
    local name=$1 want=$2 sub=$3; shift 3
    out=$(STUB_DIR=$d PATH="$tmp/bin:$PATH" CI_WAIT_SETTLE=${SETTLE:-2} CI_WAIT_SHORTFALL=${SHORT:-300} \
          "$CIWAIT" 1 --interval 0.2 --max 1 "$@"); rc=$?
    if [ "$rc" = "$want" ] && [[ "$out" == *"$sub"* ]]; then echo "ok   $name"
    else echo "FAIL $name — exit $rc (want $want): $out"; failures=$((failures + 1)); fi
}

# 1. The #1223 replay: two fresh greens, third workflow not yet queued, previous head had 3.
scenario early
put view.1 "$(view bbbbbbb)"; put api-aaaaaaa.1 3
put checks.1 "$(chk Lint pass "$now" Server pass "$now")"; put runs.1 "$(run Lint completed Server completed)"
put api-bbbbbbb.1 2
put runs.3 "$(run Lint completed Server completed Client queued)"
put checks.6 "$(chk Lint pass "$now" Server pass "$now" Client pending "")"
put runs.6 "$(run Lint completed Server completed Client in_progress)"
put checks.9 "$(chk Lint pass "$now" Server pass "$now" Client pass "$now")"
put runs.9 "$(run Lint completed Server completed Client completed)"; put api-bbbbbbb.9 3
expect "push-then-wait does not go GREEN on 2 of 3 checks" 0 "3 checks passed"

# 2. Invoked long after CI finished: green at once, no settle wait.
scenario late
put view.1 "$(view bbbbbbb)"; put api-aaaaaaa.1 2; put api-bbbbbbb.1 2
put checks.1 "$(chk Lint pass "$old" Server pass "$old")"; put runs.1 "$(run Lint completed Server completed)"
# "0m0", not "0m00s": a first poll that crosses a second boundary reads 0m01s; the settle wait
# this guards against is 60s, which would read 1m00s.
SETTLE=60 expect "finished CI is GREEN on the first poll" 0 "GREEN after 0m0"

# 3. A queued run with no check yet keeps it waiting (until --max here).
scenario queued
put view.1 "$(view bbbbbbb)"; put api-aaaaaaa.1 2; put api-bbbbbbb.1 2
put checks.1 "$(chk Lint pass "$old" Server pass "$old")"; put runs.1 "$(run Lint completed Client queued)"
expect "queued run blocks GREEN" 124 "Client (queued)" --max 0

# 4. Fail-fast still wins.
scenario red
put view.1 "$(view bbbbbbb)"; put checks.1 "$(chk Lint fail "$now" Server pending "")"
expect "red check fails fast" 1 "Lint (fail)"

# 5. Push mid-wait rebinds to the new head.
scenario rebind
put view.1 "$(view bbbbbbb)"; put api-aaaaaaa.1 2; put api-bbbbbbb.1 2; put api-ccccccc.1 2
put checks.1 "$(chk Lint pass "$old" Server pending "")"
put view.3 "$(view ccccccc)"; put checks.3 "$(chk Lint pass "$old" Server pass "$old")"
put runs.3 "$(run Lint completed Server completed)"
expect "push mid-wait rebinds and reports the new head" 0 "ccccccc, rebound 1×"

# 6. A path filter legitimately drops a workflow: accepted after the shortfall window.
scenario filtered
put view.1 "$(view bbbbbbb)"; put api-aaaaaaa.1 3; put api-bbbbbbb.1 2
put checks.1 "$(chk Lint pass "$old" Server pass "$old")"; put runs.1 "$(run Lint completed Server completed)"
SHORT=1 expect "fewer checks than previous head accepted after shortfall window" 0 "accepted after 1s"

# 7. Required mode: required checks green, preview still deploying — GREEN now, preview noted.
scenario required
put view.1 "$(view bbbbbbb)"; put rules.1 "$(printf 'Lint\nTest')"
put checks.1 "$(chk Lint pass "$now" Test pass "$now" 'Deploy Preview' pending "")"
put runs.1 "$(run 'PR Validation' completed web-preview in_progress)"
expect "required green does not wait on a non-required check" 0 "2 required checks passed/skipped — not required: Deploy Preview (pending)"

# 8. A required `needs:` job not registered yet, its workflow still running — keeps waiting.
scenario req-missing
put view.1 "$(view bbbbbbb)"; put rules.1 "$(printf 'Lint\nTest')"
put checks.1 "$(chk Lint pass "$old")"; put runs.1 "$(run 'PR Validation' in_progress)"
expect "unreported required check blocks GREEN" 124 "required not yet reported: Test" --max 0

# 9. A non-required failure does not turn it RED; a required one does.
scenario req-nonreq-red
put view.1 "$(view bbbbbbb)"; put rules.1 "Lint"
put checks.1 "$(chk Lint pass "$old" 'Smoke E2E' fail "$old")"; put runs.1 "$(run a completed)"
expect "non-required failure is reported, not RED" 0 "not required: Smoke E2E (fail)"
scenario req-red
put view.1 "$(view bbbbbbb)"; put rules.1 "Lint"
put checks.1 "$(chk Lint fail "$now" 'Deploy Preview' pending "")"
expect "required failure fails fast" 1 "Lint (fail)"

# 10. --all keeps waiting on the non-required check.
scenario all
put view.1 "$(view bbbbbbb)"; put rules.1 "Lint"; put api-aaaaaaa.1 2; put api-bbbbbbb.1 2
put checks.1 "$(chk Lint pass "$old" 'Deploy Preview' pending "")"; put runs.1 "$(run a in_progress)"
expect "--all waits on every check" 124 "Deploy Preview" --max 0 --all

[ "$failures" -eq 0 ] && echo "all passed" || { echo "$failures failed"; exit 1; }
