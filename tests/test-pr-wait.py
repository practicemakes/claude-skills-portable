#!/usr/bin/env python3
"""Tests for bin/pr-wait, against a stub `gh` that replays a scripted timeline.

Run: python3 tests/test-pr-wait.py
"""
import json
import os
import pathlib
import subprocess
import sys
import tempfile

TOOL = pathlib.Path(__file__).resolve().parent.parent / "bin" / "pr-wait"
# Each key is a gh call; its list is one answer per call, the last one repeating. null = gh fails.
STUB = r'''#!/usr/bin/env python3
import json, os, sys
a = sys.argv[1:]
d = os.environ["STUB_DIR"]
script = json.load(open(f"{d}/script.json"))
if a[:2] == ["api", "user"]: print("bob"); sys.exit()
if a[0] == "api" and "/protection/" in a[1]: sys.exit(1)
if a[0] == "api":
    print("Lint" if "rules/branches" in a[1] else "0"); sys.exit()
key = " ".join(a[:3]) if a[:2] == ["pr", "view"] else " ".join(a[:2])
if key.startswith("pr view") and "baseRefName" in " ".join(a):
    print(json.dumps({"state": "OPEN", "headRefOid": "aaaa1111", "baseRefName": "main", "commits": []})); sys.exit()
steps = script.get(key, [[]])
f = f"{d}/{key.replace(' ', '_')}"
i = int(open(f).read()) if os.path.exists(f) else 0
open(f, "w").write(str(i + 1))
out = steps[min(i, len(steps) - 1)]
if out is None: sys.exit("offline")
print(json.dumps(out))
'''
failures = 0


def rev(who, state, t="2026-01-01T00:00:00Z"):
    return {"author": {"login": who}, "state": state, "submittedAt": t}


def view(head="aaaa1111", state="OPEN", reviews=()):
    return {"state": state, "headRefOid": head, "reviews": list(reviews)}


def pr(n=5, head="aaaa1111", draft=False, reviews=()):
    return {"number": n, "isDraft": draft, "headRefOid": head, "reviews": list(reviews)}


def check(b):
    return [{"name": "Lint", "bucket": b, "link": "x", "completedAt": "2026-01-01T00:00:00Z", "workflow": "ci"}]


def expect(name, script, args, code, *subs):
    global failures
    with tempfile.TemporaryDirectory() as d:
        gh = pathlib.Path(d, "gh")
        gh.write_text(STUB)
        gh.chmod(0o755)
        pathlib.Path(d, "script.json").write_text(json.dumps(script))
        r = subprocess.run([str(TOOL), *args, "--interval", "0.05", "--max", "0.05" if code == 124 else "0.5"], capture_output=True,
                           text=True, env={**os.environ, "STUB_DIR": d, "PATH": f"{d}:{os.environ['PATH']}"})
    ok = r.returncode == code and all(s in r.stdout for s in subs)
    failures += not ok
    print(f"{'ok  ' if ok else 'FAIL'} {name}" + ("" if ok else f": exit {r.returncode}: {r.stdout}{r.stderr}"))


V = "pr view 5"
OK = rev("bob", "APPROVED")
expect("merged", {V: [view(), view(state="MERGED")]}, ["5"], 0, "MERGED #5")
expect("already closed at launch", {V: [view(state="CLOSED")]}, ["5"], 0, "CLOSED #5")
expect("push while waiting", {V: [view(), view("bbbb2222")]}, ["5"], 0, "PUSHED #5 @bbbb2222 (was aaaa1111)")
expect("push before launch is caught by @sha", {V: [view("bbbb2222")]}, ["5@aaaa"], 0, "PUSHED #5")
expect("approved", {V: [view(), view(reviews=[OK])]}, ["5"], 0, "APPROVED #5 @aaaa1111 by bob")
expect("changes requested", {V: [view(), view(reviews=[rev("bob", "CHANGES_REQUESTED")])]}, ["5"], 0, "CHANGES #5")
expect("approval dismissed", {V: [view(reviews=[OK]), view(reviews=[rev("bob", "DISMISSED")])]}, ["5"], 0, "DISMISSED #5")
expect("a comment after an approval is not a change",
       {V: [view(reviews=[OK]), view(reviews=[OK, rev("bob", "COMMENTED", "2026-01-02T00:00:00Z")])]},
       ["5"], 124, "TIMEOUT")
expect("an approval there at launch is not a change", {V: [view(reviews=[OK])]}, ["5"], 124, "TIMEOUT")
expect("two PRs, the second moves", {V: [view()], "pr view 6": [view(), view(state="MERGED")]}, ["5", "#6"], 0, "MERGED #6")
expect("a few failed polls don't end it", {V: [view(), None, None, None, view(state="MERGED")]}, ["5"], 0, "MERGED")
expect("gh failing for good is an error", {V: [None]}, ["5"], 2, "ERROR")

NR = ["--needs-review", "alice"]
G = {"pr checks": [check("pass")], "run list": [[]]}
expect("green and unreviewed", {**G, "pr list": [[], [pr()]]}, NR, 0, "NEEDS-REVIEW #5 @aaaa1111 by alice")
expect("draft is skipped", {**G, "pr list": [[pr(draft=True)]]}, NR, 124, "TIMEOUT")
expect("standing approval is skipped", {**G, "pr list": [[pr(reviews=[OK])]]}, NR, 124)
expect("someone else's approval doesn't count", {**G, "pr list": [[pr(reviews=[rev("carol", "APPROVED")])]]}, NR, 0, "NEEDS-REVIEW")
expect("seen head is skipped", {**G, "pr list": [[pr()]]}, [*NR, "--seen", "5@aaaa"], 124)
expect("a new head on a seen PR", {**G, "pr list": [[pr()]]}, [*NR, "--seen", "5@bbbb"], 0, "NEEDS-REVIEW")
expect("pending checks hold it", {**G, "pr checks": [check("pending")], "pr list": [[pr()]]}, NR, 124)
expect("red checks hold it", {**G, "pr checks": [check("fail")], "pr list": [[pr()]]}, NR, 124)
expect("no target is a usage error", {}, [], 2)

print(f"{failures} failed" if failures else "all passed")
sys.exit(bool(failures))
