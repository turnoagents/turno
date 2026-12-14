"""Offline integration proof against the installed Hermes pool; no real credentials are read."""
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SOURCE = os.environ.get("HERMES_TEST_SOURCE", "")
HELPER = Path(__file__).resolve().parents[1] / "scripts" / "hermes-model-accounts.py"


@unittest.skipUnless(SOURCE and Path(SOURCE).is_dir(), "set HERMES_TEST_SOURCE to Hermes source")
class HermesPoolIsolation(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="openbot-hermes-accounts-")
        self.root = Path(self.temp.name)
        self.addCleanup(self.temp.cleanup)
        for name in ("alice", "bob"):
            home = self.root / name
            home.mkdir(mode=0o700)
            (home / "config.yaml").write_text("auth:\n  adopt_external_logins: false\n")

    def invoke(self, owner, op, body, provider="openrouter"):
        home = self.root / owner
        env = {"PATH": os.defpath, "HOME": str(home), "HERMES_HOME": str(home)}
        result = subprocess.run([sys.executable, "-I", str(HELPER), SOURCE, provider, op],
                                input=json.dumps(body), text=True, capture_output=True,
                                env=env, timeout=30, start_new_session=True)
        self.assertNotIn("fake-private-key", result.stdout + result.stderr)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        return json.loads(result.stdout)

    def test_two_person_pool_and_strategy(self):
        first = self.invoke("alice", "add", {"label": "One", "apiKey": "fake-private-key-one"})
        self.assertEqual(len(first["accounts"]), 1)
        self.assertEqual(self.invoke("bob", "list", {})["accounts"], [])

        second = self.invoke("alice", "add", {"label": "Two", "apiKey": "fake-private-key-two"})
        self.assertEqual([item["label"] for item in second["accounts"]], ["One", "Two"])
        moved = self.invoke("alice", "move", {"accountId": second["accounts"][1]["id"], "priority": 0})
        self.assertEqual(moved["accounts"][0]["label"], "Two")
        self.assertEqual(self.invoke("alice", "strategy", {"strategy": "round_robin"})["strategy"], "round_robin")
        remaining = self.invoke("alice", "remove", {"accountId": first["accounts"][0]["id"]})
        self.assertEqual([item["label"] for item in remaining["accounts"]], ["Two"])
        self.assertEqual(self.invoke("bob", "list", {})["accounts"], [])

    def test_refuses_external_adoption(self):
        (self.root / "alice" / "config.yaml").write_text("auth:\n  adopt_external_logins: true\n")
        home = self.root / "alice"
        env = {"PATH": os.defpath, "HOME": str(home), "HERMES_HOME": str(home)}
        result = subprocess.run([sys.executable, "-I", str(HELPER), SOURCE, "openrouter", "list"],
                                input="{}", text=True, capture_output=True,
                                env=env, timeout=30, start_new_session=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(json.loads(result.stdout)["error"], "external_login_adoption_forbidden")

    @unittest.skipUnless(hasattr(os, "mkfifo"), "requires named pipes")
    def test_anthropic_key_does_not_read_oauth_file(self):
        # Reading this FIFO would block; the helper must never inspect Anthropic OAuth.
        os.mkfifo(self.root / "alice" / ".anthropic_oauth.json")
        result = self.invoke("alice", "add", {"label": "API", "apiKey": "fake-private-key-anthropic"},
                             provider="anthropic")
        self.assertEqual([item["label"] for item in result["accounts"]], ["API"])


if __name__ == "__main__":
    unittest.main()
