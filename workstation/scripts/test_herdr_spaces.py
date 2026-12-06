"""python3 -m unittest discover -s scripts -p 'test_*.py'"""
import contextlib
import importlib.util
import io
import json
import pathlib
import tempfile
import unittest

spec = importlib.util.spec_from_file_location("hs", pathlib.Path(__file__).with_name("herdr-spaces.py"))
hs = importlib.util.module_from_spec(spec)
spec.loader.exec_module(hs)


def agent(name, status, session=None):
    return {"name": name, "pane_id": name, "agent_status": status,
            "agent_session": {"value": session} if session else None}


class PickScaleDown(unittest.TestCase):
    active = staticmethod({"old": 100.0, "new": 200.0, "read": 50.0}.get)

    def pick(self, agents, n):
        return [a["name"] for a in hs.pick_scale_down(agents, n, lambda s: self.active(s) or 0.0)]

    def test_never_stops_busy_or_unread(self):
        agents = [agent("w", "working", "old"), agent("b", "blocked", "old"), agent("d", "done", "read")]
        self.assertEqual(self.pick(agents, 3), [])

    def test_fresh_first_then_longest_idle(self):
        agents = [agent("n", "idle", "new"), agent("o", "idle", "old"), agent("f", "done")]
        self.assertEqual(self.pick(agents, 3), ["f", "o", "n"])
        self.assertEqual(self.pick(agents, 1), ["f"])

    def test_negative_count(self):
        self.assertEqual(self.pick([agent("o", "idle", "old")], -2), [])


class LoadProjects(unittest.TestCase):
    def test_dirs_union_seeds_and_jira(self):
        with tempfile.NamedTemporaryFile("w", suffix=".toml", delete=False) as fh:
            fh.write('[vars]\nroot = "/r"\n[[space]]\nlabel = "pm"\ndirs = ["{root}/fe"]\n'
                     'jira = { project = "NW", prompt = "/nw-next {key}" }\n'
                     '[[space.tab]]\nname = "pm"\npanes = [{ cwd = "{root}/be" }, { cwd = "{root}/fe" }]\n')
        [p] = hs.load_projects(fh.name)
        self.assertEqual(p["dirs"], ["/r/fe", "/r/be"])
        self.assertEqual(p["jira"]["project"], "NW")
        self.assertEqual(p["presets"], [])
        self.assertEqual(p["cap"], 16)

    def test_example_template_loads(self):
        projects = hs.load_projects(hs.EXAMPLE_TEMPLATE)
        self.assertTrue(projects)
        self.assertTrue(all(isinstance(p["presets"], list) for p in projects))


class TicketRepos(unittest.TestCase):
    TPL = {"vars": {"root": "/r"},
           "space": [{"label": "acme", "dirs": ["{root}/acme"], "jira": {"project": "ACME"}},
                     {"label": "pm", "dirs": ["{root}/be", "{root}/fe"], "jira": {"project": "NW"}}]}

    def test_space_found_by_key_prefix(self):
        self.assertEqual(hs.ticket_repos("nw-471", self.TPL), ["/r/be", "/r/fe"])

    def test_unknown_prefix_names_it(self):
        with self.assertRaisesRegex(hs.HerdrError, "'NOPE'"):
            hs.ticket_repos("NOPE-1", self.TPL)


class IdleShell(unittest.TestCase):
    # w1:p1 runs a dev server, w1:p2 is someone's labelled shell, w1:p3 has an agent,
    # w1:p4 sits at a prompt in another repo; only w1:p5 is free to take.
    INFO = {
        "w1:p1": (10, 11, "/r"), "w1:p2": (20, 20, "/r"), "w1:p3": (30, 30, "/r"),
        "w1:p4": (40, 40, "/other"), "w1:p5": (50, 50, "/r"),
    }

    def find(self, panes, agents=()):
        def fake(*args, **kw):
            group, shell, cwd = self.INFO[args[-1]]
            return {"process_info": {"foreground_process_group_id": group, "shell_pid": shell,
                                     "foreground_processes": [{"cwd": cwd}]}}
        saved, hs.herdr = hs.herdr, fake
        try:
            return hs.idle_shell({"panes": panes}, "w1", "/r", set(agents))
        finally:
            hs.herdr = saved

    def test_only_an_unlabelled_agentless_shell_at_a_prompt_in_cwd(self):
        panes = [{"pane_id": f"w1:p{i}", "workspace_id": "w1"} for i in range(1, 6)]
        panes[1]["label"] = "shell"
        self.assertEqual(self.find(panes, {"w1:p3"}), "w1:p5")
        self.assertIsNone(self.find(panes[:4], {"w1:p3"}))

    def test_another_space_is_not_looked_at(self):
        self.assertIsNone(self.find([{"pane_id": "w1:p5", "workspace_id": "w2"}]))


if __name__ == "__main__":
    unittest.main()


class Seed(unittest.TestCase):
    def run_seed(self, snap):
        started, spawned = [], []
        saved = hs.snapshot, hs.start_agent, hs.spawn, hs.herdr
        hs.snapshot = lambda: snap
        hs.start_agent = lambda name, pane, kind, dry: started.append((name, pane)) or True
        hs.spawn = lambda space, cwd, project=None: spawned.append((space, cwd)) or {"name": space + "1"}
        hs.herdr = lambda *a, **k: None
        try:
            projects = [{"label": "cc", "dirs": ["/cc"]}, {"label": "pm", "dirs": ["/be", "/fe"]},
                        {"label": "new", "dirs": ["/new"]}]
            return hs.seed(projects), started, spawned
        finally:
            hs.snapshot, hs.start_agent, hs.spawn, hs.herdr = saved

    def test_one_per_project_reusing_restored_panes(self):
        snap = {
            "workspaces": [{"label": "cc", "workspace_id": "w1"}, {"label": "pm", "workspace_id": "w2"}],
            "tabs": [{"tab_id": "w1:t1", "number": 1}, {"tab_id": "w2:t1", "number": 1}, {"tab_id": "w2:t2", "number": 2}],
            "panes": [{"pane_id": "w2:p9", "workspace_id": "w2", "tab_id": "w2:t2", "cwd": "/be"},
                      {"pane_id": "w2:p1", "workspace_id": "w2", "tab_id": "w2:t1", "cwd": "/elsewhere"},
                      {"pane_id": "w2:p2", "workspace_id": "w2", "tab_id": "w2:t1", "cwd": "/fe"},
                      {"pane_id": "w1:p1", "workspace_id": "w1", "tab_id": "w1:t1", "cwd": "/cc"}],
            "agents": [{"name": "cc3", "pane_id": "w1:p1", "workspace_id": "w1", "agent": "claude"}],
        }
        out, started, spawned = self.run_seed(snap)
        self.assertEqual([r["seeded"] for r in out], [None, "pm1", "new1"])
        self.assertEqual(started, [("pm1", "w2:p2")])  # first tab, in a project dir
        self.assertEqual(spawned, [("new", "/new")])


class Restart(unittest.TestCase):
    def run_restart(self, name, others=()):
        snap = {"workspaces": [{"label": "cc", "workspace_id": "w1"}],
                "panes": [{"pane_id": "w1:p2", "workspace_id": "w1", "agent_status": "done"}],
                "agents": [{"name": name, "pane_id": "w1:p2"}] + [{"name": n, "pane_id": n} for n in others]}
        started = []
        saved = hs.snapshot, hs.start_agent, hs.herdr, hs._exit_agent, hs._log_session, hs._label_marker
        with tempfile.TemporaryDirectory() as d:
            marker = pathlib.Path(d) / "name-w1_p2"
            marker.write_text(name)
            hs.snapshot = lambda: snap
            hs.start_agent = lambda name, pane, kind, dry: started.append(name) or True
            hs.herdr = hs._exit_agent = lambda *a, **k: None
            hs._log_session = lambda *a: {}
            hs._label_marker = lambda pane: marker
            try:
                hs.restart("w1:p2")
            finally:
                hs.snapshot, hs.start_agent, hs.herdr, hs._exit_agent, hs._log_session, hs._label_marker = saved
            return started, marker.exists()

    def test_a_renamed_session_comes_back_under_a_counter(self):
        self.assertEqual(self.run_restart("fix-login", others=["cc1"]), (["cc2"], False))

    def test_a_counter_name_is_kept(self):
        self.assertEqual(self.run_restart("cc3"), (["cc3"], True))


class Clear(unittest.TestCase):
    def run_clear(self, status, prompt="/acme-iterate ACME-1033"):
        pane = {"pane_id": "w1:p2", "workspace_id": "w1", "agent_status": status, "agent_session": {"value": "old"}}
        snaps = iter([{"workspaces": [], "panes": [pane], "agents": [{"name": "acme-1033", "pane_id": "w1:p2"}]},
                      {"panes": [{**pane, "agent_session": {"value": "new"}}]}])
        calls = []
        saved = hs.snapshot, hs.herdr, hs._log_session, hs._fresh_name
        hs.snapshot = lambda: next(snaps)
        hs.herdr = lambda *a, **k: calls.append(a)
        hs._log_session = lambda action, p, agent: {"session": "old"}
        hs._fresh_name = lambda snap, p, agent: agent["name"]
        try:
            out = hs.clear("w1:p2", prompt=prompt)
        finally:
            hs.snapshot, hs.herdr, hs._log_session, hs._fresh_name = saved
        return out, calls

    def test_the_prompt_follows_a_clear_that_took(self):
        out, calls = self.run_clear("done")
        self.assertEqual(calls, [("agent", "prompt", "w1:p2", "/clear"), ("agent", "prompt", "w1:p2", "/acme-iterate ACME-1033")])
        self.assertEqual((out["new_session"], out["prompted"]), ("new", True))

    def test_a_refused_clear_types_nothing(self):
        calls = []
        saved = hs.herdr
        hs.herdr = lambda *a, **k: calls.append(a)
        try:
            with self.assertRaises(hs.HerdrError):
                self.run_clear("working")
        finally:
            hs.herdr = saved
        self.assertEqual(calls, [])

    def test_no_prompt_is_a_plain_clear(self):
        out, calls = self.run_clear("idle", prompt=None)
        self.assertEqual((calls, out["prompted"]), ([("agent", "prompt", "w1:p2", "/clear")], False))


lspec = importlib.util.spec_from_file_location(
    "hsl", pathlib.Path(__file__).resolve().parent.parent / "hooks" / "herdr-session-label.py")
hsl = importlib.util.module_from_spec(lspec)
lspec.loader.exec_module(hsl)


class SessionLabel(unittest.TestCase):
    def test_slug(self):
        self.assertEqual(hsl.slug("Herdr single Claude instance per project"), "herdr-single-claude-instance-per")
        self.assertEqual(hsl.slug("ACME-61 durable plan doc"), "acme-61-durable-plan-doc")
        self.assertEqual(hsl.slug("  ¿Why?  "), "why")
        self.assertEqual(hsl.slug("2026-10-19 arch board"), "arch-board")

    def test_counters_and_unnamed_get_a_name(self):
        for name in ("", "acme7", "be1", "cc1", "claude-control1", "pair2-fe"):
            self.assertEqual(hsl.desired_name(name, "", "Fix the login", ""), "fix-the-login", name)
        self.assertEqual(hsl.desired_name("acme7", "ACME-61", "Fix the login", ""), "acme-61")

    def test_chosen_names_are_kept(self):
        for name in ("acme-61", "zz-dash", "orchestrator"):
            self.assertIsNone(hsl.desired_name(name, "", "Fix the login", ""), name)
        self.assertIsNone(hsl.desired_name("zz-dash", "ACME-61", "x", "fix-the-login"))

    def test_our_slug_upgrades_to_a_ticket_only(self):
        self.assertEqual(hsl.desired_name("fix-the-login", "ACME-61", "x", "fix-the-login"), "acme-61")
        self.assertIsNone(hsl.desired_name("fix-the-login", "", "Now about logout", "fix-the-login"))

    def test_no_title_no_name(self):
        self.assertIsNone(hsl.desired_name("", "", "Claude Code", ""))

    def run_main(self, name, mark, ticket="", title="Fix the login", taken=()):
        """main() on pane w4:p1 named `name`, its marker holding `mark`: the renames it makes and the marker after."""
        renames = []

        def herdr(*args):
            if args[:2] == ("agent", "get"):
                return {"agent": {"name": name, "terminal_title_stripped": title, "workspace_id": "w4"}}
            if args[:2] == ("agent", "rename"):
                if args[3] in taken:
                    raise RuntimeError("taken")
                renames.append(args[3])
            return {"pane": {}}
        with tempfile.TemporaryDirectory() as d:
            saved = hsl.herdr, hsl.CACHE, hsl.peer_name
            hsl.herdr, hsl.CACHE, hsl.peer_name = herdr, pathlib.Path(d), lambda pid: ""
            marker = pathlib.Path(d) / "name-w4_p1"
            if mark is not None:
                marker.write_text(mark)
            try:
                with contextlib.redirect_stdout(io.StringIO()):
                    hsl.main("w4:p1", ticket)
            finally:
                hsl.herdr, hsl.CACHE, hsl.peer_name = saved
            return renames, marker.read_text() if marker.exists() else None

    def test_a_name_herdr_dropped_comes_back(self):
        # Someone else's name (a spawn's, or --name) is remembered, and restored once Herdr drops it.
        self.assertEqual(self.run_main("nw-orch", None), ([], "=nw-orch"))
        self.assertEqual(self.run_main("", "=nw-orch"), (["nw-orch"], "=nw-orch"))
        # So is one this script gave.
        self.assertEqual(self.run_main("", "fix-the-login"), (["fix-the-login"], "fix-the-login"))
        # Taken meanwhile: named from its work instead.
        self.assertEqual(self.run_main("", "=nw-orch", taken=("nw-orch",)), (["fix-the-login"], "fix-the-login"))

    def test_the_older_bare_mark_learns_the_name_or_is_forgotten(self):
        self.assertEqual(self.run_main("rmm-301", "-"), ([], "=rmm-301"))
        self.assertEqual(self.run_main("", "-"), (["fix-the-login"], "fix-the-login"))

    def test_a_later_rename_is_the_one_kept(self):
        self.assertEqual(self.run_main("walter-picked", "=nw-orch"), ([], "=walter-picked"))

    def test_peer_name_is_the_nearest_ancestor_session(self):
        parents = {900: 800, 800: 700, 700: 600, 600: 1}
        records = {700: {"name": "acme-df"}, 600: {"name": "outer"}}
        self.assertEqual(hsl.peer_name(900, parents.get, records.get), "acme-df")
        self.assertEqual(hsl.peer_name(900, parents.get, {}.get), "")


class Snapshot(unittest.TestCase):
    snap = {
        "workspaces": [{"label": "acme", "workspace_id": "w4"}],
        "agents": [
            {"name": "acme1", "pane_id": "w4:p1", "workspace_id": "w4", "cwd": "/acme", "agent": "claude",
             "agent_status": "working", "agent_session": {"value": "ran"}},
            {"name": "acme2", "pane_id": "w4:p2", "workspace_id": "w4", "cwd": "/acme", "agent": "claude",
             "agent_status": "idle", "agent_session": {"value": "blank"}},
            {"name": "acme3", "pane_id": "w4:p3", "workspace_id": "w4", "cwd": "/acme", "agent": "claude"},
            {"name": "cx", "pane_id": "w4:p4", "workspace_id": "w4", "cwd": "/acme", "agent": "codex",
             "agent_session": {"value": "ran"}},
        ],
    }

    def test_only_claude_sessions_with_a_transcript(self):
        out = hs.snapshot_sessions(self.snap, active={"ran": 1.0}.get)
        self.assertEqual([(s["name"], s["pane"], s["space"], s["status"]) for s in out],
                         [("acme1", "w4:p1", "acme", "working")])

    def test_restorable_is_the_newest_earlier_unrestored_boot(self):
        saved = hs.SNAPSHOTS
        with tempfile.TemporaryDirectory() as d:
            hs.SNAPSHOTS = pathlib.Path(d)
            try:
                for boot, extra in ((10000, {}), (20000, {}), (30000, {})):
                    (hs.SNAPSHOTS / f"{boot}.json").write_text(
                        json.dumps({"boot": boot, "at": boot, "sessions": [{}] * (boot // 10000), **extra}))
                self.assertEqual(hs.restorable(30000)["boot"], 20000)
                self.assertEqual(hs.restorable(30000)["sessions"], 2)
                self.assertIsNone(hs.restorable(10000))
                (hs.SNAPSHOTS / "20000.json").write_text(json.dumps({"boot": 20000, "at": 1, "sessions": [], "restoredAt": 5}))
                self.assertIsNone(hs.restorable(30000))  # restored once is done, not fall back to 10000
            finally:
                hs.SNAPSHOTS = saved

    def test_a_drifted_boot_time_is_the_same_boot(self):
        saved = hs.SNAPSHOTS
        with tempfile.TemporaryDirectory() as d:
            hs.SNAPSHOTS = pathlib.Path(d)
            try:
                for boot in (1000, 5000, 5002):
                    (hs.SNAPSHOTS / f"{boot}.json").write_text(json.dumps({"boot": boot, "at": boot, "sessions": [{}]}))
                # 5002 drifted from 5000: neither is an earlier boot of 5003; 1000 is.
                self.assertEqual(hs.restorable(5003)["boot"], 1000)
                self.assertEqual(hs._this_boot(5003).stem, "5002")
                self.assertIsNone(hs._this_boot(9000))
            finally:
                hs.SNAPSHOTS = saved

    def test_ran_a_turn_needs_a_reply_not_just_a_transcript(self):
        saved = hs.CLAUDE_PROJECTS
        with tempfile.TemporaryDirectory() as d:
            hs.CLAUDE_PROJECTS = pathlib.Path(d)
            try:
                (hs.CLAUDE_PROJECTS / "p").mkdir()
                (hs.CLAUDE_PROJECTS / "p" / "blank.jsonl").write_text('{"type":"user"}\n{"type":"user"}\n')
                (hs.CLAUDE_PROJECTS / "p" / "ran.jsonl").write_text('{"type":"user"}\n{"type":"assistant"}\n')
                self.assertEqual(hs.ran_a_turn("blank"), 0.0)
                self.assertGreater(hs.ran_a_turn("ran"), 0)
                self.assertEqual(hs.ran_a_turn(None), 0.0)
            finally:
                hs.CLAUDE_PROJECTS = saved


class LaunchArgs(unittest.TestCase):
    def test_a_named_spawn_names_the_claude_session_too(self):
        self.assertEqual(hs.launch_args("rmm-266", "/nw-iterate RMM-266", None),
                         ("--name", "rmm-266", "--", "/nw-iterate RMM-266"))

    def test_a_counter_spawn_leaves_claude_its_own_name(self):
        self.assertEqual(hs.launch_args(None, "go", None), ("--", "go"))
        self.assertEqual(hs.launch_args(None, None, None), ())

    def test_a_resume_keeps_the_name_it_had(self):
        self.assertEqual(hs.launch_args("rmm-266", None, "abc"), ("--resume", "abc"))


class TypedLine(unittest.TestCase):
    def test_a_line_at_the_tty_limit_passes_and_one_byte_more_fails(self):
        # A bare word isn't quoted: "claude -- " is 10 bytes before the prompt.
        fits = ("--", "x" * (hs.MAX_TYPED_LINE - 10))
        self.assertIsNone(hs.typed_line_too_long("claude", fits))
        self.assertIsNotNone(hs.typed_line_too_long("claude", ("--", "x" * (hs.MAX_TYPED_LINE - 9))))

    def test_quoting_counts_toward_the_limit(self):
        # Each ' becomes '"'"' when quoted: 5 bytes on the line, not 1.
        prompt = "it's " * 150
        self.assertLess(len(prompt), hs.MAX_TYPED_LINE)
        self.assertIsNotNone(hs.typed_line_too_long("claude", ("--", prompt)))

    def test_the_10_29_release_brief_is_refused(self):
        # No repo name in it: the 33 characters are what matter, and a renamed repo would change them.
        brief = "Cut the frontend's release now. " * 31
        self.assertIsNotNone(hs.typed_line_too_long("claude", hs.launch_args("fe-release", brief, None)))


class GivenName(unittest.TestCase):
    def test_a_taken_name_gets_a_suffix(self):
        self.assertEqual(hs.given_name("acme-499", {"acme-499"}), "acme-499-2")
        self.assertEqual(hs.given_name("acme-499", {"acme-499", "acme-499-2"}), "acme-499-3")

    def test_a_typed_name_is_put_in_herdr_form(self):
        self.assertEqual(hs.given_name("ACME-499 orchestrator", set()), "acme-499-orchestrator")
        self.assertEqual(hs.given_name("--", set()), None)
        self.assertEqual(hs.given_name(None, set()), None)
        # Herdr refused a dated plan's name: a name starts with a letter.
        self.assertEqual(hs.given_name("2026-04-05-stream-deck-plugin", set()), "stream-deck-plugin")
        self.assertEqual(hs.given_name("2026", set()), None)

    def test_a_suffix_keeps_it_inside_32(self):
        long = "acme-573-frontend-and-orphan-sql"
        n = hs.given_name(long, {long})
        self.assertEqual(n, "acme-573-frontend-and-orphan-2")
        self.assertTrue(hs.AGENT_NAME_RE.match(n))


class StartAgent(unittest.TestCase):
    def run_start(self, agents, agent_args):
        saved = hs.herdr, hs.snapshot

        def fake(*args, **k):
            raise hs.HerdrError("agent did not become ready for input within 30000ms")
        hs.herdr, hs.snapshot = fake, lambda: {"agents": agents}
        try:
            return hs.start_agent("cc1", "w1:p2", "claude", False, agent_args)
        finally:
            hs.herdr, hs.snapshot = saved

    def test_busy_with_first_prompt_counts_as_started(self):
        # The label hook may already have renamed it, so the pane is what matches.
        self.assertTrue(self.run_start([{"name": "fix-the-thing", "pane_id": "w1:p2"}], ("--", "go")))

    def test_no_agent_in_pane_is_a_failure(self):
        self.assertFalse(self.run_start([{"name": "cc2", "pane_id": "w1:p3"}], ("--", "go")))

    def test_without_a_prompt_a_readiness_timeout_still_fails(self):
        self.assertFalse(self.run_start([{"name": "cc1", "pane_id": "w1:p2"}], ()))


def rect(pid, w, h):
    return {"pane_id": pid, "rect": {"width": w, "height": h}}


class PickSplit(unittest.TestCase):
    def test_full_window_keeps_the_2x2(self):
        # A 214x62 tab: halve across, then each column down to 31 rows.
        self.assertEqual(hs.pick_split([rect("a", 214, 62)]), ("a", "right"))
        self.assertEqual(hs.pick_split([rect("a", 107, 62), rect("b", 107, 62)]), ("a", "down"))

    def test_short_window_never_splits_under_the_floor(self):
        # 45 rows halves to 22; 107 columns halves to 53: no room.
        self.assertIsNone(hs.pick_split([rect("a", 107, 45), rect("b", 107, 45)]))

    def test_falls_back_to_the_other_side(self):
        # Taller than wide, but too short to halve down: split across instead.
        self.assertEqual(hs.pick_split([rect("a", 170, 50)]), ("a", "right"))

    def test_tries_the_next_pane(self):
        # The biggest can't split either way; a smaller, taller one can.
        self.assertEqual(hs.pick_split([rect("big", 150, 40), rect("tall", 90, 60)]), ("tall", "down"))


class SpawnRoom(unittest.TestCase):
    """A tab under the pane cap with no split that fits counts as full."""

    def run_spawn(self, layouts, tabs=1, idle=None):
        calls = []
        snap = {"agents": [], "workspaces": [{"label": "be", "workspace_id": "w1"}],
                "tabs": [{"workspace_id": "w1", "tab_id": f"w1:t{i}", "number": i, "pane_count": 2,
                          "label": f"be{i}"} for i in range(1, tabs + 1)],
                "panes": [{"pane_id": f"w1:t{i}p", "tab_id": f"w1:t{i}", "workspace_id": "w1"}
                          for i in range(1, tabs + 1)]}

        def herdr(*args, timeout=60):
            calls.append(args)
            if args[:2] == ("pane", "layout"):
                return {"layout": {"panes": layouts[args[3]]}}
            if args[:2] == ("pane", "split"):
                return {"pane": {"pane_id": "split-" + args[3]}}
            if args[:2] == ("tab", "create"):
                return {"root_pane": {"pane_id": "newtab"}}
            if args[:2] == ("pane", "process-info"):
                return {"process_info": {"shell_pid": 1, "foreground_process_group_id": 1 if args[3] == idle else 2,
                                         "foreground_processes": [{"cwd": d}]}}
            if args[:2] == ("pane", "rename"):
                return None
            raise AssertionError(args)

        saved = hs.herdr, hs.snapshot, hs.start_agent
        hs.herdr, hs.snapshot, hs.start_agent = herdr, lambda: snap, lambda *a, **k: 1
        try:
            with tempfile.TemporaryDirectory() as d:
                return hs.spawn("be", d, name="x")["pane"], calls
        finally:
            hs.herdr, hs.snapshot, hs.start_agent = saved

    def test_short_tab_opens_a_new_one(self):
        pane, calls = self.run_spawn({"w1:t1p": [rect("a", 107, 45), rect("b", 107, 45)]})
        self.assertEqual(pane, "newtab")
        self.assertFalse(any(c[:2] == ("pane", "split") for c in calls))

    def test_skips_to_a_tab_with_room(self):
        pane, _ = self.run_spawn({"w1:t1p": [rect("a", 107, 45), rect("b", 107, 45)],
                                  "w1:t2p": [rect("c", 107, 62), rect("d", 107, 62)]}, tabs=2)
        self.assertEqual(pane, "split-c")

    def test_all_tabs_short_opens_a_tab_past_four(self):
        # 12-03: a 54-row window held acme-fe to 4 tabs of 2, 8 of its 16.
        short = [rect("a", 107, 45), rect("b", 107, 45)]
        pane, calls = self.run_spawn({f"w1:t{i}p": short for i in range(1, 5)}, tabs=4)
        self.assertEqual(pane, "newtab")
        self.assertIn("be5", next(c for c in calls if c[:2] == ("tab", "create")))

    def test_short_tabs_stop_at_the_pane_cap(self):
        short = [rect("a", 107, 45), rect("b", 107, 45)]
        with self.assertRaisesRegex(hs.HerdrError, "16/16 panes"):
            self.run_spawn({f"w1:t{i}p": short for i in range(1, 9)}, tabs=8)

    def test_all_tabs_short_at_the_tab_cap_takes_an_idle_shell(self):
        # 12-03: acme-fe was refused as full at 10/16 panes, three of them idle shells.
        short = [rect("a", 107, 45), rect("b", 107, 45)]
        pane, _ = self.run_spawn({f"w1:t{i}p": short for i in range(1, 5)}, tabs=4, idle="w1:t3p")
        self.assertEqual(pane, "w1:t3p")
