#!/usr/bin/env python3
"""Unit tests for torrelume_kanban.py — stdlib unittest, subprocess fully mocked.

Run: python3 -m unittest discover -s integrations/hermes
"""

from __future__ import annotations

import io
import json
import os
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import torrelume_kanban as gk  # noqa: E402

BASE_ENV = {
    "TORRELUME_BASE_URL": "https://torrelume.example.test",
    "TORRELUME_API_KEY": "gsk_placeholder_key_not_a_secret",
    "TORRELUME_KANBAN_BOARD": "torrelume",
    "TORRELUME_HERMES_BIN": "hermes",
    "TORRELUME_MAX_RUNTIME": "2h",
    "TORRELUME_PRIORITY_MAP": "",
}

CREATE_PAYLOAD = {
    "action": "create",
    "task_id": "11111111-2222-4333-8444-555555555555",
    "title": "Move the ingest worker",
    "description_md": "Details in markdown.",
    "priority": "high",
    "deadline_at": "2026-09-20T10:00:00Z",
    "project": {
        "slug": "torrelume",
        "name": "Website",
        "context_md": "Context.",
        "goals_md": "Goals.",
    },
    "assignee_profile": "dev",
    "max_runtime": "90m",
    "skills": ["torrelume"],
    "external_ref": None,
    "callback": {"ingest_url": "https://torrelume.example.test/api/webhooks/ingest"},
}

REPO_PAYLOAD = dict(
    CREATE_PAYLOAD,
    repo={"url": "https://github.com/example-org/website",
          "name": "example-org/website"},
)


def completed(cmd, returncode=0, stdout="", stderr=""):
    return subprocess.CompletedProcess(cmd, returncode, stdout, stderr)


class EnvMixin(unittest.TestCase):
    def setUp(self):
        patcher = mock.patch.dict(os.environ, BASE_ENV, clear=False)
        patcher.start()
        self.addCleanup(patcher.stop)


class TestCommandConstruction(EnvMixin):
    def test_board_flag_precedes_subcommand(self):
        self.assertEqual(gk.kanban_base(), ["hermes", "kanban", "--board", "torrelume"])

    def test_create_command(self):
        cmd = gk.create_command(CREATE_PAYLOAD, "torrelume-task: x\n# brief")
        self.assertEqual(cmd[:6], ["hermes", "kanban", "--board", "torrelume", "create",
                                   "Move the ingest worker"])
        self.assertIn("--assignee", cmd)
        self.assertEqual(cmd[cmd.index("--assignee") + 1], "dev")
        self.assertEqual(cmd[cmd.index("--priority") + 1], "2")  # high -> 2
        self.assertEqual(cmd[cmd.index("--idempotency-key") + 1],
                         "torrelume:11111111-2222-4333-8444-555555555555")
        self.assertEqual(cmd[cmd.index("--skill") + 1], "torrelume")
        self.assertEqual(cmd[cmd.index("--max-runtime") + 1], "90m")
        self.assertEqual(cmd[cmd.index("--workspace") + 1], "worktree")
        self.assertEqual(cmd[cmd.index("--body") + 1], "torrelume-task: x\n# brief")
        self.assertEqual(cmd[-1], "--json")

    def test_priority_map_override(self):
        with mock.patch.dict(os.environ, {"TORRELUME_PRIORITY_MAP": '{"high": 9}'}):
            cmd = gk.create_command(CREATE_PAYLOAD, "b")
        self.assertEqual(cmd[cmd.index("--priority") + 1], "9")

    def test_max_runtime_falls_back_to_env(self):
        payload = dict(CREATE_PAYLOAD, max_runtime=None)
        cmd = gk.create_command(payload, "b")
        self.assertEqual(cmd[cmd.index("--max-runtime") + 1], "2h")

    def test_other_commands(self):
        self.assertEqual(gk.comment_command("K-7", "hello"),
                         ["hermes", "kanban", "--board", "torrelume", "comment", "K-7", "hello"])
        self.assertEqual(gk.unblock_command("K-7"),
                         ["hermes", "kanban", "--board", "torrelume", "unblock", "K-7"])
        self.assertEqual(gk.block_command("K-7", "cancelled in Torrelume"),
                         ["hermes", "kanban", "--board", "torrelume", "block", "K-7",
                          "cancelled in Torrelume"])
        self.assertEqual(gk.archive_command("K-7"),
                         ["hermes", "kanban", "--board", "torrelume", "archive", "K-7"])
        self.assertEqual(gk.list_command(),
                         ["hermes", "kanban", "--board", "torrelume", "list", "--json"])


class TestBrief(EnvMixin):
    def test_brief_carries_marker_context_and_rules(self):
        brief = gk.build_brief(CREATE_PAYLOAD)
        self.assertIn("torrelume-task: 11111111-2222-4333-8444-555555555555", brief)
        self.assertIn("Context.", brief)
        self.assertIn("Goals.", brief)
        self.assertIn("torrelume report", brief)
        self.assertIn("torrelume ask-human", brief)
        self.assertIn("torrelume complete", brief)

    def test_no_default_host(self):
        """Without TORRELUME_BASE_URL the brief names no server, and nothing is posted anywhere."""
        with mock.patch.dict(os.environ, {"TORRELUME_BASE_URL": ""}):
            brief = gk.build_brief(dict(CREATE_PAYLOAD, callback={}))
            self.assertNotIn("http", brief)
            with mock.patch.object(gk.urllib.request, "urlopen") as urlopen, \
                    self.assertRaises(gk.ScriptError):
                gk.post_external_ref("task-1", "K-42")
            urlopen.assert_not_called()

    def test_brief_without_project(self):
        brief = gk.build_brief(dict(CREATE_PAYLOAD, project=None))
        self.assertIn("No project (inbox).", brief)


class TestIdExtraction(unittest.TestCase):
    def test_flat_id(self):
        self.assertEqual(gk.extract_kanban_id('{"id": "K-42"}'), "K-42")

    def test_nested_task(self):
        self.assertEqual(gk.extract_kanban_id('{"task": {"id": 17}}'), "17")

    def test_log_line_before_json(self):
        self.assertEqual(gk.extract_kanban_id('INFO booting\n{"id":"K-9"}'), "K-9")

    def test_garbage(self):
        self.assertIsNone(gk.extract_kanban_id("not json"))
        self.assertIsNone(gk.extract_kanban_id(""))


class TestDispatch(EnvMixin):
    def setUp(self):
        super().setUp()
        self.runner = gk.Runner()
        run_patch = mock.patch.object(gk.subprocess, "run")
        self.run = run_patch.start()
        self.addCleanup(run_patch.stop)
        post_patch = mock.patch.object(gk, "post_external_ref")
        self.post = post_patch.start()
        self.addCleanup(post_patch.stop)

    def test_unknown_action_raises(self):
        with self.assertRaises(gk.ScriptError):
            gk.dispatch({"action": "explode"}, self.runner)

    def test_non_object_payload_raises(self):
        with self.assertRaises(gk.ScriptError):
            gk.dispatch(["nope"], self.runner)

    def test_create_writes_back_external_ref(self):
        self.run.return_value = completed(["hermes"], 0, '{"id": "K-42"}')
        result = gk.dispatch(dict(CREATE_PAYLOAD), self.runner)
        self.assertEqual(result["external_ref"], "K-42")
        self.post.assert_called_once_with(CREATE_PAYLOAD["task_id"], "K-42")
        cmd = self.runner.commands[0]
        self.assertIn("--idempotency-key", cmd)
        # the brief is passed inline and starts with the torrelume marker
        self.assertTrue(cmd[cmd.index("--body") + 1].startswith("torrelume-task: "))

    def test_create_falls_back_to_marker_search_when_cli_fails(self):
        board = json.dumps(
            {"tasks": [
                {"id": "K-1", "body": "something else"},
                {"id": "K-77", "body": "torrelume-task: 11111111-2222-4333-8444-555555555555"},
            ]}
        )
        self.run.side_effect = [
            completed(["hermes"], 2, "", "error: no such option: --idempotency-key"),
            completed(["hermes"], 0, board),
        ]
        result = gk.dispatch(dict(CREATE_PAYLOAD), self.runner)
        self.assertEqual(result, {"external_ref": "K-77", "reused": True})
        self.post.assert_called_once_with(CREATE_PAYLOAD["task_id"], "K-77")

    def test_create_raises_when_cli_fails_and_nothing_found(self):
        self.run.side_effect = [
            completed(["hermes"], 2, "", "boom"),
            completed(["hermes"], 0, "[]"),
        ]
        with self.assertRaises(gk.ScriptError):
            gk.dispatch(dict(CREATE_PAYLOAD), self.runner)
        self.post.assert_not_called()

    def test_unblock_comments_then_unblocks(self):
        self.run.return_value = completed(["hermes"], 0, "")
        payload = {
            "action": "unblock",
            "task_id": CREATE_PAYLOAD["task_id"],
            "external_ref": "K-42",
            "answer_md": "Yes, go with plan B.",
            "callback": CREATE_PAYLOAD["callback"],
        }
        gk.dispatch(payload, self.runner)
        self.assertEqual(len(self.runner.commands), 2)
        self.assertEqual(self.runner.commands[0][4], "comment")
        self.assertIn("Yes, go with plan B.", self.runner.commands[0][6])
        self.assertEqual(self.runner.commands[1][4:], ["unblock", "K-42"])

    def test_unblock_requires_answer(self):
        with self.assertRaises(gk.ScriptError):
            gk.dispatch({"action": "unblock", "external_ref": "K-42"}, self.runner)

    def test_comment(self):
        self.run.return_value = completed(["hermes"], 0, "")
        gk.dispatch({"action": "comment", "external_ref": "K-5", "note_md": "a note"}, self.runner)
        self.assertEqual(self.runner.commands, [
            ["hermes", "kanban", "--board", "torrelume", "comment", "K-5", "a note"]
        ])

    def test_cancel_blocks_then_archives(self):
        self.run.return_value = completed(["hermes"], 0, "")
        gk.dispatch({"action": "cancel", "external_ref": "K-5"}, self.runner)
        self.assertEqual(self.runner.commands[0][4:],
                         ["block", "K-5", "cancelled in Torrelume"])
        self.assertEqual(self.runner.commands[1][4:], ["archive", "K-5"])


class TestMain(EnvMixin):
    def test_success_prints_silent_and_exits_zero(self):
        with mock.patch.object(gk, "dispatch", return_value={"external_ref": "K-1"}), \
                mock.patch("sys.stdout", new=io.StringIO()) as out, \
                mock.patch("sys.stderr", new=io.StringIO()) as err:
            code = gk.main(argv=[], stdin=io.StringIO(json.dumps(CREATE_PAYLOAD)))
        self.assertEqual(code, 0)
        self.assertIn("[SILENT]", out.getvalue())
        logged = json.loads(err.getvalue().strip().splitlines()[-1])
        self.assertEqual(logged["level"], "info")
        self.assertEqual(logged["action"], "create")

    def test_failure_exits_non_zero_and_logs_json(self):
        with mock.patch("sys.stdout", new=io.StringIO()) as out, \
                mock.patch("sys.stderr", new=io.StringIO()) as err:
            code = gk.main(argv=[], stdin=io.StringIO('{"action":"nope"}'))
        self.assertEqual(code, 1)
        self.assertNotIn("[SILENT]", out.getvalue())
        logged = json.loads(err.getvalue().strip().splitlines()[-1])
        self.assertEqual(logged["level"], "error")
        self.assertIn("unknown action", logged["error"])

    def test_empty_stdin_fails(self):
        with mock.patch("sys.stdout", new=io.StringIO()), \
                mock.patch("sys.stderr", new=io.StringIO()):
            self.assertEqual(gk.main(argv=[], stdin=io.StringIO("   ")), 1)

    def test_dry_run_touches_nothing(self):
        with mock.patch.object(gk.subprocess, "run") as run, \
                mock.patch.object(gk.urllib.request, "urlopen") as urlopen, \
                mock.patch("sys.stdout", new=io.StringIO()) as out, \
                mock.patch("sys.stderr", new=io.StringIO()):
            code = gk.main(argv=["--dry-run"], stdin=io.StringIO(json.dumps(CREATE_PAYLOAD)))
        self.assertEqual(code, 0)
        run.assert_not_called()
        urlopen.assert_not_called()
        printed = out.getvalue()
        self.assertIn("DRY-RUN cmd: hermes kanban --board torrelume create", printed)
        self.assertIn("--idempotency-key torrelume:", printed)
        self.assertIn("DRY-RUN http: POST https://torrelume.example.test/api/agent/tasks/", printed)
        self.assertIn("external-ref", printed)
        self.assertNotIn(BASE_ENV["TORRELUME_API_KEY"], printed)
        self.assertIn("[SILENT]", printed)


class TestExternalRefPost(EnvMixin):
    def test_posts_bearer_json(self):
        captured = {}

        class FakeResponse:
            status = 200

            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

        def fake_urlopen(request, timeout=None):
            captured["url"] = request.full_url
            captured["body"] = json.loads(request.data.decode())
            captured["auth"] = request.get_header("Authorization")
            return FakeResponse()

        with mock.patch.object(gk.urllib.request, "urlopen", fake_urlopen):
            gk.post_external_ref("task-1", "K-42")

        self.assertEqual(
            captured["url"], "https://torrelume.example.test/api/agent/tasks/task-1/external-ref"
        )
        self.assertEqual(captured["body"], {"external_ref": "K-42"})
        self.assertEqual(captured["auth"], f"Bearer {BASE_ENV['TORRELUME_API_KEY']}")

    def test_missing_env_raises(self):
        with mock.patch.dict(os.environ, {"TORRELUME_API_KEY": ""}):
            with self.assertRaises(gk.ScriptError):
                gk.post_external_ref("task-1", "K-42")


class TestRepoPayload(EnvMixin):
    def test_parse_repo_absent(self):
        self.assertIsNone(gk.parse_repo(CREATE_PAYLOAD))

    def test_parse_repo_accepts_github(self):
        self.assertEqual(gk.parse_repo(REPO_PAYLOAD),
                         {"name": "example-org/website",
                          "url": "https://github.com/example-org/website"})

    def test_parse_repo_rejects_traversal_and_non_github(self):
        for name in ("../evil", "a/..", "a/.", "-x/repo", "a/-x", "a/b/c", "a"):
            with self.subTest(name=name), self.assertRaises(gk.ScriptError):
                gk.parse_repo(dict(CREATE_PAYLOAD,
                                   repo={"name": name, "url": f"https://github.com/{name}"}))
        with self.assertRaises(gk.ScriptError):  # the URL must be the named repository
            gk.parse_repo(dict(CREATE_PAYLOAD,
                               repo={"name": "a/b", "url": "https://github.com/other/repo"}))
        with self.assertRaises(gk.ScriptError):
            gk.parse_repo(dict(CREATE_PAYLOAD, repo={"name": "a/b", "url": "https://gitlab.com/a/b"}))
        with self.assertRaises(gk.ScriptError):
            gk.parse_repo(dict(CREATE_PAYLOAD, repo="not-an-object"))

    def test_clone_path_uses_double_underscore(self):
        with mock.patch.dict(os.environ, {"TORRELUME_REPOS_ROOT": "/srv/repos"}):
            self.assertEqual(gk.repo_clone_path("example-org/website"),
                             "/srv/repos/example-org__website")

    def test_create_command_with_repo_workspace(self):
        cmd = gk.create_command(REPO_PAYLOAD, "brief", "worktree:/srv/repos/o__r")
        self.assertEqual(cmd[cmd.index("--workspace") + 1], "worktree:/srv/repos/o__r")

    def test_brief_includes_repo_section(self):
        info = {"url": "https://github.com/o/r", "name": "o/r",
                "clone": "/srv/repos/o__r", "readme": "# Hello\nline"}
        brief = gk.build_brief(REPO_PAYLOAD, info)
        self.assertIn("## GitHub repository", brief)
        self.assertIn("o/r", brief)
        self.assertIn("/srv/repos/o__r", brief)
        self.assertIn("line", brief)
        # No repo_info → no section .
        self.assertNotIn("## GitHub repository", gk.build_brief(CREATE_PAYLOAD))


class TestEnsureRepo(EnvMixin):
    def setUp(self):
        super().setUp()
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        patcher = mock.patch.dict(os.environ, {"TORRELUME_REPOS_ROOT": self.tmp.name})
        patcher.start()
        self.addCleanup(patcher.stop)
        self.runner = gk.Runner(dry_run=True)

    def test_clones_then_fetches_when_missing(self):
        info = gk.ensure_repo(gk.parse_repo(REPO_PAYLOAD), self.runner)
        self.assertEqual(info["clone"], os.path.join(self.tmp.name, "example-org__website"))
        self.assertEqual(self.runner.commands[0][:5],
                         ["gh", "repo", "clone", "example-org/website",
                          info["clone"]])
        self.assertIn("--depth", self.runner.commands[0])
        self.assertEqual(self.runner.commands[1],
                         ["git", "-C", info["clone"], "fetch", "--depth", "50", "origin"])

    def test_skips_clone_when_already_cached(self):
        clone = os.path.join(self.tmp.name, "example-org__website")
        os.makedirs(os.path.join(clone, ".git"))
        gk.ensure_repo(gk.parse_repo(REPO_PAYLOAD), self.runner)
        self.assertEqual(len(self.runner.commands), 1)
        self.assertEqual(self.runner.commands[0][0], "git")

    def test_read_readme_excerpt(self):
        clone = self.tmp.name
        with open(os.path.join(clone, "README.md"), "w", encoding="utf-8") as handle:
            handle.write("\n".join(f"line {i}" for i in range(50)))
        excerpt = gk.read_readme_excerpt(clone)
        self.assertIn("line 0", excerpt)
        self.assertIn(f"line {gk.README_MAX_LINES - 1}", excerpt)
        self.assertNotIn(f"line {gk.README_MAX_LINES}", excerpt)
        self.assertEqual(gk.read_readme_excerpt(os.path.join(clone, "nope")), "")

    def test_gh_env_exports_token_without_persisting(self):
        with mock.patch.dict(os.environ, {"TORRELUME_GITHUB_TOKEN": "ghp_placeholder"}):
            merged = gk.gh_env()
        self.assertEqual(merged["GH_TOKEN"], "ghp_placeholder")
        self.assertEqual(merged["GITHUB_TOKEN"], "ghp_placeholder")

    def test_gh_env_none_without_token(self):
        with mock.patch.dict(os.environ, {"TORRELUME_GITHUB_TOKEN": ""}):
            self.assertIsNone(gk.gh_env())


class TestCreateWithRepo(EnvMixin):
    def setUp(self):
        super().setUp()
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        patcher = mock.patch.dict(os.environ, {"TORRELUME_REPOS_ROOT": self.tmp.name})
        patcher.start()
        self.addCleanup(patcher.stop)
        self.runner = gk.Runner()
        self.run = mock.patch.object(gk.subprocess, "run").start()
        self.addCleanup(mock.patch.stopall)
        post_patch = mock.patch.object(gk, "post_external_ref")
        self.post = post_patch.start()
        self.addCleanup(post_patch.stop)

    def test_create_pins_worktree_and_brief(self):
        self.run.return_value = completed(["hermes"], 0, '{"id": "K-42"}')
        result = gk.dispatch(dict(REPO_PAYLOAD), self.runner)
        self.assertEqual(result["external_ref"], "K-42")

        creates = [c for c in self.runner.commands if "create" in c]
        self.assertEqual(len(creates), 1)
        workspace = creates[0][creates[0].index("--workspace") + 1]
        self.assertTrue(workspace.startswith("worktree:"),
                        f"expected a pinned worktree, got {workspace!r}")
        brief = creates[0][creates[0].index("--body") + 1]
        self.assertIn("## GitHub repository", brief)
        self.assertIn("example-org/website", brief)

    def test_clone_failure_exits_non_zero(self):
        self.run.side_effect = lambda *a, **k: completed(a[0], 1, "", "clone failed")
        with self.assertRaises(gk.ScriptError):
            gk.dispatch(dict(REPO_PAYLOAD), self.runner)
        self.post.assert_not_called()


if __name__ == "__main__":  # pragma: no cover
    unittest.main()
