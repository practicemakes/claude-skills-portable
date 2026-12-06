#!/usr/bin/env python3
"""Tests for bin/land-yield: real git repos with refs/pull/N/head, and a stub `gh`.

Run: python3 tests/test-land-yield.py
"""
import json
import os
import pathlib
import subprocess
import tempfile
import unittest

TOOL = pathlib.Path(__file__).resolve().parent.parent / "bin" / "land-yield"
STUB = """#!/usr/bin/env python3
import json, os, sys
d = json.load(open(os.environ["GH_STUB"])); a = sys.argv[1:]
if a[:2] == ["api", "user"]: print(d["me"])
elif a[:2] == ["pr", "view"]: print(json.dumps(next(p for p in d["prs"] if str(p["number"]) == a[2])))
elif a[:2] == ["pr", "list"]: print(json.dumps(d["prs"]))
else: sys.exit(1)
"""
BODY = "".join(f"line {i}\n" for i in range(1, 21))


class LandYield(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        t = pathlib.Path(self.tmp.name)
        self.work, self.origin, self.stub = t / "work", t / "origin.git", t / "gh.json"
        (t / "bin").mkdir()
        (t / "bin" / "gh").write_text(STUB)
        (t / "bin" / "gh").chmod(0o755)
        self.env = {**os.environ, "PATH": f"{t / 'bin'}:{os.environ['PATH']}", "GH_STUB": str(self.stub),
                    "GIT_CONFIG_GLOBAL": "/dev/null", "GIT_CONFIG_SYSTEM": "/dev/null"}
        self.prs = []
        subprocess.run(["git", "init", "-q", "--bare", "-b", "main", self.origin], check=True, env=self.env)
        subprocess.run(["git", "init", "-q", "-b", "main", self.work], check=True, env=self.env)
        self.git("config", "user.name", "Alice")
        self.git("config", "user.email", "alice@example.com")
        self.git("remote", "add", "origin", str(self.origin))
        self.commit({"a.txt": BODY, "b.txt": BODY, ".github/lander.yml": "order: [bob, alice]\n"})
        self.git("push", "-q", "origin", "main")
        self.base = self.git("rev-parse", "HEAD")

    def git(self, *a):
        return subprocess.run(["git", "-C", self.work, *a], check=True, env=self.env,
                              capture_output=True, text=True).stdout.strip()

    def commit(self, files, who="Alice"):
        for f, body in files.items():
            p = self.work / f
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text(body)
        self.git("add", "-A")
        self.git("commit", "-q", "-m", "x", "--author", f"{who} <{who.lower()}@example.com>")

    def pr(self, n, login, files, draft=False, bot=False):
        self.git("checkout", "-q", "-B", f"pr{n}", self.base)
        self.commit(files, login.title())
        self.git("push", "-q", "origin", f"HEAD:refs/pull/{n}/head")
        self.prs.append({"number": n, "title": f"t{n}", "isDraft": draft, "baseRefName": "main",
                         "author": {"login": login, "is_bot": bot}, "headRefOid": self.git("rev-parse", "HEAD")})

    def on_main(self, files, who="Alice"):
        self.git("checkout", "-q", "main")
        self.commit(files, who)
        self.git("push", "-q", "origin", "main")

    def check(self, n, me="alice"):
        self.stub.write_text(json.dumps({"me": me, "prs": self.prs}))
        r = subprocess.run([TOOL, str(n)], cwd=self.work, env=self.env, capture_output=True, text=True)
        return r.returncode, r.stdout

    def edit(self, line, text):
        return BODY.replace(f"line {line}\n", f"{text}\n")

    def test_no_shared_file_is_clear(self):
        self.pr(1, "alice", {"a.txt": self.edit(3, "alice")})
        self.pr(2, "bob", {"b.txt": self.edit(3, "bob")})
        self.assertEqual(self.check(1)[0], 0)

    def test_conflict_with_someone_ahead_yields(self):
        self.pr(1, "alice", {"a.txt": self.edit(3, "alice")})
        self.pr(2, "bob", {"a.txt": self.edit(3, "bob")})
        code, out = self.check(1)
        self.assertEqual(code, 11, out)
        self.assertIn("CONFLICTS in a.txt", out)

    def test_the_one_ahead_never_holds_for_the_one_behind(self):
        self.pr(1, "alice", {"a.txt": self.edit(3, "alice")})
        self.pr(2, "bob", {"a.txt": self.edit(3, "bob")})
        self.assertEqual(self.check(2, me="bob")[0], 10)

    def test_clean_shared_file_asks(self):
        self.pr(1, "alice", {"a.txt": self.edit(2, "alice")})
        self.pr(2, "bob", {"a.txt": self.edit(18, "bob")})
        code, out = self.check(1)
        self.assertEqual(code, 10, out)
        self.assertIn("merges cleanly", out)

    def test_no_order_file_asks_and_never_holds(self):
        self.git("checkout", "-q", "main")
        self.git("rm", "-q", ".github/lander.yml")
        self.git("commit", "-q", "-m", "drop")
        self.git("push", "-q", "origin", "main")
        self.pr(1, "alice", {"a.txt": self.edit(3, "alice")})
        self.pr(2, "bob", {"a.txt": self.edit(3, "bob")})
        code, out = self.check(1)
        self.assertEqual(code, 10, out)
        self.assertIn("no .github/lander.yml", out)

    def test_drafts_bots_and_own_prs_are_ignored(self):
        self.pr(1, "alice", {"a.txt": self.edit(3, "alice")})
        self.pr(2, "bob", {"a.txt": self.edit(3, "bob")}, draft=True)
        self.pr(3, "app/dependabot", {"a.txt": self.edit(3, "bot")}, bot=True)
        self.pr(4, "alice", {"a.txt": self.edit(3, "other")})
        self.assertEqual(self.check(1)[0], 0)

    def test_stale_pr_is_ignored_unless_its_author_is_ahead(self):
        self.env["GIT_COMMITTER_DATE"] = "2026-01-01T00:00:00Z"
        self.pr(2, "zed", {"a.txt": self.edit(3, "zed")})
        del self.env["GIT_COMMITTER_DATE"]
        self.pr(1, "alice", {"a.txt": self.edit(3, "alice")})
        code, out = self.check(1)
        self.assertEqual(code, 0, out)
        self.assertIn("1 stale ignored", out)
        self.prs[0]["author"]["login"] = "bob"
        self.assertEqual(self.check(1)[0], 11)

    def test_stacked_pr_counts(self):
        self.pr(1, "alice", {"a.txt": self.edit(3, "alice")})
        self.pr(2, "bob", {"a.txt": self.edit(3, "bob")})
        self.prs[1]["baseRefName"] = "bob-part-1"
        self.assertEqual(self.check(1)[0], 11)

    def test_teammates_pr_is_not_yours(self):
        self.pr(2, "bob", {"a.txt": self.edit(3, "bob")})
        self.assertEqual(self.check(2)[0], 13)

    def test_bot_pr_is_landable_and_still_yields(self):
        self.pr(3, "app/dependabot", {"a.txt": self.edit(3, "bot")}, bot=True)
        self.pr(2, "bob", {"a.txt": self.edit(3, "bob")})
        self.assertEqual(self.check(3)[0], 11)

    def test_conflict_with_main_marks_teammates_files(self):
        self.pr(1, "alice", {"a.txt": self.edit(3, "alice"), "b.txt": self.edit(3, "alice")})
        self.on_main({"a.txt": self.edit(3, "bob")}, "Bob")
        self.on_main({"b.txt": self.edit(3, "alice2")}, "Alice")
        code, out = self.check(1)
        self.assertEqual(code, 12, out)
        self.assertIn("a.txt  THEIRS: Bob", out)
        self.assertNotIn("b.txt  THEIRS", out)

    def test_their_existing_conflict_with_main_is_not_blamed_on_us(self):
        self.pr(2, "bob", {"a.txt": self.edit(3, "bob")})
        self.on_main({"a.txt": self.edit(3, "main")})
        self.base = self.git("rev-parse", "HEAD")
        self.pr(1, "alice", {"a.txt": self.edit(3, "main").replace("line 18\n", "alice\n")})
        self.assertEqual(self.check(1)[0], 10)

    def test_rename_against_their_edit_is_seen(self):
        self.git("checkout", "-q", "-B", "pr2", self.base)
        self.git("mv", "a.txt", "c.txt")
        self.git("commit", "-q", "-m", "mv")
        self.git("push", "-q", "origin", "HEAD:refs/pull/2/head")
        self.prs.append({"number": 2, "title": "mv", "isDraft": False, "baseRefName": "main",
                         "author": {"login": "bob"}, "headRefOid": self.git("rev-parse", "HEAD")})
        self.pr(1, "alice", {"a.txt": self.edit(3, "alice")})
        self.assertNotEqual(self.check(1)[0], 0)

    def test_gh_failure_is_an_error_not_clear(self):
        self.assertEqual(self.check(99)[0], 2)


if __name__ == "__main__":
    unittest.main()
