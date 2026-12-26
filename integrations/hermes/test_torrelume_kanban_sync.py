#!/usr/bin/env python3
"""Tests for torrelume-kanban-sync.sh.

Runs the real bash script against stub `docker`, `curl` and `flock` executables on PATH, with
the state file in a temp dir. Nothing touches the network or a container.

Run: python3 -m unittest discover -s integrations/hermes
"""

from __future__ import annotations

import json
import os
import stat
import subprocess
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPT = os.path.join(HERE, "torrelume-kanban-sync.sh")

DOCKER_STUB = """\
#!/usr/bin/env python3
import os, sys
args = sys.argv[1:]
with open(os.environ["CLI_LOG"], "a") as fh:
    fh.write(os.path.basename(sys.argv[0]) + " " + " ".join(args) + "\\n")
if "list" in args:
    sys.stdout.write(open(os.environ["FAKE_BOARD"]).read())
elif "show" in args:
    sys.stdout.write("{}")
"""

CURL_STUB = """\
#!/usr/bin/env python3
import json, os, sys
args = sys.argv[1:]
config = sys.stdin.read() if "--config" in args else ""
with open(os.environ["CURL_ARGS"], "a") as fh:
    fh.write(json.dumps({"args": args, "config": config}) + "\\n")
out = args[args.index("-o") + 1]
body = json.loads(args[args.index("--data-binary") + 1])
ref = body["external_ref"]
responses = json.load(open(os.environ["FAKE_RESPONSES"]))
code, payload = responses.get(ref, [200, '{"task_id":"00000000-0000-4000-8000-000000000000"}'])
with open(out, "w") as fh:
    fh.write(payload)
with open(os.environ["CURL_LOG"], "a") as fh:
    fh.write(ref + "\\t" + body["patch"]["status"] + "\\n")
sys.stdout.write(str(code))
"""

NOT_FOUND = '{"error":{"code":"not_found","message":"No task with external_ref \'%s\'"}}'


class SyncScriptTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = self.tmp.name
        stubs = os.path.join(self.dir, "bin")
        os.mkdir(stubs)
        for name, src in (("docker", DOCKER_STUB), ("hermes", DOCKER_STUB), ("curl", CURL_STUB), ("flock", "#!/bin/sh\nexit 0\n")):
            path = os.path.join(stubs, name)
            with open(path, "w") as fh:
                fh.write(src)
            os.chmod(path, os.stat(path).st_mode | stat.S_IXUSR)
        self.board = os.path.join(self.dir, "board.json")
        self.responses = os.path.join(self.dir, "responses.json")
        self.curl_log = os.path.join(self.dir, "curl.log")
        self.state = os.path.join(self.dir, "state.json")
        empty_env = os.path.join(self.dir, "sync.env")
        open(empty_env, "w").close()
        self.env = {
            **os.environ,
            "PATH": stubs + os.pathsep + os.environ.get("PATH", ""),
            "TORRELUME_SYNC_ENV": empty_env,
            "TORRELUME_BASE_URL": "https://torrelume.example.test",
            "TORRELUME_INGEST_KEY": "gsk_placeholder_key_not_a_secret",
            "TORRELUME_SYNC_STATE": self.state,
            "TORRELUME_SYNC_LOCK": os.path.join(self.dir, "sync.lock"),
            "FAKE_BOARD": self.board,
            "FAKE_RESPONSES": self.responses,
            "CURL_LOG": self.curl_log,
            "CURL_ARGS": os.path.join(self.dir, "curl-args.jsonl"),
            "CLI_LOG": os.path.join(self.dir, "cli.log"),
            "HERMES_CONTAINER": "hermes-agent",
        }

    def tearDown(self):
        self.tmp.cleanup()

    def set_board(self, tasks):
        with open(self.board, "w") as fh:
            json.dump(tasks, fh)

    def set_responses(self, responses):
        with open(self.responses, "w") as fh:
            json.dump(responses, fh)

    def run_sync(self):
        if os.path.exists(self.curl_log):
            os.remove(self.curl_log)
        proc = subprocess.run(["bash", SCRIPT], env=self.env, capture_output=True, text=True, timeout=60)
        posted = []
        if os.path.exists(self.curl_log):
            with open(self.curl_log) as fh:
                posted = fh.read().splitlines()
        return proc, posted

    def read_state(self):
        with open(self.state) as fh:
            return json.load(fh)

    def test_kanban_only_card_is_skipped_and_not_retried(self):
        self.set_board([{"id": "t_linked", "status": "done"}, {"id": "t_child", "status": "done"}])
        self.set_responses({"t_child": [404, NOT_FOUND % "t_child"]})
        proc, posted = self.run_sync()
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertEqual(sorted(posted), ["t_child\tdone", "t_linked\tdone"])
        self.assertIn("skip ref=t_child status=done", proc.stderr)
        self.assertIn("done sent=1 skipped=1 failures=0", proc.stderr)
        self.assertEqual(self.read_state(), {"t_child": "done", "t_linked": "done"})
        # second run: nothing changed on the board, so nothing is posted (the old loop re-posted t_child)
        proc, posted = self.run_sync()
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertEqual(posted, [])
        self.assertIn("no status changes", proc.stderr)

    def test_kanban_only_card_is_tried_again_when_its_status_changes(self):
        self.set_board([{"id": "t_child", "status": "running", "started_at": 4102444800}])
        self.set_responses({"t_child": [404, NOT_FOUND % "t_child"]})
        self.run_sync()
        self.set_board([{"id": "t_child", "status": "done"}])
        proc, posted = self.run_sync()
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertEqual(posted, ["t_child\tdone"])

    def test_server_error_is_rolled_back_and_retried(self):
        self.set_board([{"id": "t_x", "status": "blocked"}])
        self.set_responses({"t_x": [500, '{"error":{"code":"internal"}}']})
        proc, posted = self.run_sync()
        self.assertEqual(proc.returncode, 2, proc.stderr)
        self.assertIn("FAIL ref=t_x status=blocked http=500", proc.stderr)
        self.assertNotIn("t_x", self.read_state())
        proc, posted = self.run_sync()
        self.assertEqual(posted, ["t_x\tblocked"])

    def test_route_404_without_not_found_code_is_still_a_failure(self):
        # e.g. a wrong TORRELUME_BASE_URL answering the framework's HTML 404 page
        self.set_board([{"id": "t_y", "status": "done"}])
        self.set_responses({"t_y": [404, "<!DOCTYPE html><title>404: This page could not be found.</title>"]})
        proc, posted = self.run_sync()
        self.assertEqual(proc.returncode, 2, proc.stderr)
        self.assertNotIn("t_y", self.read_state())

    def test_the_key_is_never_an_argument(self):
        self.set_board([{"id": "t_a", "status": "done"}])
        self.set_responses({})
        self.run_sync()
        with open(self.env["CURL_ARGS"]) as fh:
            call = json.loads(fh.readline())
        self.assertNotIn(self.env["TORRELUME_INGEST_KEY"], " ".join(call["args"]))
        self.assertIn(f"Bearer {self.env['TORRELUME_INGEST_KEY']}", call["config"])

    def test_runs_the_cli_on_this_host_without_a_container(self):
        self.set_board([{"id": "t_a", "status": "running"}])
        self.set_responses({})
        self.env.pop("HERMES_CONTAINER")
        proc, posted = self.run_sync()
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertEqual(posted, ["t_a\tin_progress"])
        with open(self.env["CLI_LOG"]) as fh:
            calls = fh.read().splitlines()
        self.assertEqual(calls[0], "hermes kanban --board torrelume list --json")
        self.assertEqual(calls[1], "hermes kanban --board torrelume show --json t_a")

    def test_needs_a_base_url(self):
        self.set_board([])
        self.env.pop("TORRELUME_BASE_URL")
        proc, posted = self.run_sync()
        self.assertEqual(proc.returncode, 1)
        self.assertIn("TORRELUME_BASE_URL not set", proc.stderr)
        self.assertEqual(posted, [])

    def test_dry_run_posts_nothing(self):
        self.set_board([{"id": "t_z", "status": "done"}])
        self.set_responses({})
        proc = subprocess.run(["bash", SCRIPT, "--dry-run"], env=self.env, capture_output=True, text=True, timeout=60)
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertFalse(os.path.exists(self.curl_log))
        self.assertIn("DRY-RUN POST https://torrelume.example.test/api/webhooks/ingest", proc.stderr)
        # The next real run must still see the change.
        self.assertFalse(os.path.exists(self.state))


if __name__ == "__main__":
    unittest.main()
