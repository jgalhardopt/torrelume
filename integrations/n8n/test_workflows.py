#!/usr/bin/env python3
"""Checks on the n8n workflow files: they name no server and hold no secret.

Run: python3 -m unittest discover -s integrations/n8n
"""

from __future__ import annotations

import glob
import json
import os
import re
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
FILES = sorted(glob.glob(os.path.join(HERE, "*.workflow.json")))
TELEGRAM = "api.telegram.org"


def load(path):
    with open(path, encoding="utf-8") as fh:
        return json.load(fh)


class WorkflowTest(unittest.TestCase):
    def test_all_three_are_here(self):
        self.assertEqual([os.path.basename(f) for f in FILES], [
            "torrelume-archive-purge.workflow.json",
            "torrelume-error-alert.workflow.json",
            "torrelume-uptime-monitor.workflow.json",
        ])

    def test_no_host_is_built_in(self):
        """The purge sends the cron secret, so its address must come from the installer's own
        environment: an imported file must never call somebody else's server."""
        for path in FILES:
            with self.subTest(os.path.basename(path)), open(path, encoding="utf-8") as fh:
                hosts = set(re.findall(r"https?://([A-Za-z0-9.-]+)", fh.read()))
                self.assertLessEqual(hosts, {TELEGRAM})

    def test_requests_go_to_the_configured_base_url_or_telegram(self):
        for path in FILES:
            for node in load(path)["nodes"]:
                if node["type"] != "n8n-nodes-base.httpRequest":
                    continue
                with self.subTest(f"{os.path.basename(path)}: {node['name']}"):
                    self.assertRegex(
                        node["parameters"]["url"],
                        r"^=(\{\{ \$env\.TORRELUME_BASE_URL \}\}/api/|https://api\.telegram\.org/bot\{\{ \$env\.)",
                    )

    def test_no_credential_ids(self):
        for path in FILES:
            for node in load(path)["nodes"]:
                for credential in node.get("credentials", {}).values():
                    self.assertEqual(credential["id"], "REPLACE_WITH_CREDENTIAL_ID")

    def test_connections_name_existing_nodes(self):
        for path in FILES:
            flow = load(path)
            names = {node["name"] for node in flow["nodes"]}
            for source, outputs in flow["connections"].items():
                self.assertIn(source, names)
                for branch in outputs["main"]:
                    for link in branch:
                        self.assertIn(link["node"], names)


if __name__ == "__main__":
    unittest.main()
