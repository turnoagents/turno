"""Offline proof of the helper's `login_expired` code (#669).

The real Hermes does NOT raise for a renewal the provider refuses: the credentials module logs a
warning and returns None, and `fetch_account_usage` swallows every exception, so the helper used to
see only "no snapshot" and answer `no_credentials_or_fetch_failed` (Atlas' review, rodada 2). The
stand-in below reproduces exactly that — warning, fingerprint in
`agent.anthropic_credentials._DEAD_REFRESH_TOKEN_FINGERPRINTS`, None return, no exception — and runs
`main()` as the platform does, so the proof is the answer the helper prints.

The Hermes import is never reached for real: the bootstrap and the two agent modules are stand-ins,
so this runs on the system Python.

Run: python3 server/tests/hermes-claude-code-usage.test.py
"""

import contextlib
import importlib.util
import io
import json
import logging
import os
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest import mock

HELPER = Path(__file__).resolve().parents[1] / "scripts" / "hermes-claude-code-usage.py"

# The sentence the real runtime logs, measured 02/12 (#669). It must never reach stdout.
REFUSAL = (
    "Claude Code OAuth refresh token is terminally invalid (HTTP 400 invalid_grant); "
    "Hermes cannot use this login."
)


def load_helper():
    spec = importlib.util.spec_from_file_location("hermes_claude_code_usage", HELPER)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class LoginExpired(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.helper = load_helper()

    def test_the_providers_refusal_is_a_login_expired(self):
        self.assertTrue(self.helper.login_expired(REFUSAL))

    def test_a_bare_invalid_grant_counts(self):
        self.assertTrue(self.helper.login_expired('{"error":"invalid_grant"}'))
        self.assertTrue(self.helper.login_expired("invalid_grant"))

    def test_the_case_does_not_matter(self):
        self.assertTrue(self.helper.login_expired("INVALID_GRANT"))

    def test_a_failed_read_is_not_a_login(self):
        for message in (
            "",
            None,
            "timed out",
            "Connection reset by peer",
            "HTTP 500",
            "invalid_client",
            "no credentials",
        ):
            self.assertFalse(self.helper.login_expired(message), message)


class RealRefusal(unittest.TestCase):
    """`main()` against the runtime's real behaviour: warn, remember the fingerprint, return None."""

    @classmethod
    def setUpClass(cls):
        cls.helper = load_helper()

    def setUp(self):
        self.source = tempfile.TemporaryDirectory()
        self.home = tempfile.TemporaryDirectory()

    def tearDown(self):
        self.source.cleanup()
        self.home.cleanup()

    def read(self, *, snapshot=None, raises=None, refused=False, has_set=True):
        """Run the helper once; return its JSON answer and the raw stdout."""
        logger = logging.getLogger(f"agent.anthropic_credentials.test.{id(self)}")
        logger.handlers = [logging.NullHandler()]
        logger.propagate = False

        fingerprints = set()
        credentials = types.ModuleType("agent.anthropic_credentials")
        if has_set:
            credentials._DEAD_REFRESH_TOKEN_FINGERPRINTS = fingerprints

        def fetch(provider):
            if raises is not None:
                raise raises
            if refused:
                # What agent/anthropic_credentials.py does: warning, fingerprint, no exception.
                fingerprints.add("f" * 32)
                logger.warning(REFUSAL)
            return snapshot

        usage = types.ModuleType("agent.account_usage")
        usage.fetch_account_usage = fetch
        agent = types.ModuleType("agent")
        agent.account_usage = usage
        agent.anthropic_credentials = credentials
        modules = {
            "hermes_bootstrap": types.ModuleType("hermes_bootstrap"),
            "agent": agent,
            "agent.account_usage": usage,
            "agent.anthropic_credentials": credentials,
        }

        out = io.StringIO()
        with contextlib.ExitStack() as stack:
            stack.enter_context(mock.patch.dict(sys.modules, modules))
            stack.enter_context(mock.patch.object(self.helper, "OUT", out))
            stack.enter_context(
                mock.patch.dict(
                    os.environ, {"CLAUDE_CONFIG_DIR": self.home.name}, clear=False
                )
            )
            sys.path.insert(0, self.source.name)
            try:
                code = self.helper.main(["helper", self.source.name])
            finally:
                sys.path.remove(self.source.name)
        raw = out.getvalue()
        lines = [line for line in raw.strip().splitlines() if line.strip()]
        self.assertEqual(code, 0)
        self.assertEqual(len(lines), 1, raw)
        return json.loads(lines[0]), raw

    def test_the_real_refusal_is_a_login_expired(self):
        # No exception anywhere: only the warning and the set Hermes leaves behind.
        answer, raw = self.read(raises=None, refused=True)
        self.assertEqual(
            answer, {"ok": False, "unavailableReason": "login_expired"}
        )
        self.assertNotIn("terminally", raw)
        self.assertNotIn("invalid_grant", raw)

    def test_a_failed_read_without_a_refusal_is_not_a_login(self):
        answer, _ = self.read()
        self.assertEqual(
            answer,
            {"ok": False, "unavailableReason": "no_credentials_or_fetch_failed"},
        )

    def test_an_exception_with_invalid_grant_is_still_a_login(self):
        answer, _ = self.read(raises=RuntimeError(REFUSAL))
        self.assertEqual(
            answer, {"ok": False, "unavailableReason": "login_expired"}
        )

    def test_an_unavailable_reason_is_still_read(self):
        snapshot = types.SimpleNamespace(unavailable_reason=REFUSAL)
        answer, _ = self.read(snapshot=snapshot)
        self.assertEqual(
            answer, {"ok": False, "unavailableReason": "login_expired"}
        )

    def test_a_runtime_without_the_set_is_not_a_refusal(self):
        # A missing attribute is a read we cannot learn from, never a dead login.
        answer, _ = self.read(has_set=False)
        self.assertEqual(
            answer,
            {"ok": False, "unavailableReason": "no_credentials_or_fetch_failed"},
        )

    def test_a_good_read_is_still_ok(self):
        snapshot = types.SimpleNamespace(
            unavailable_reason=None,
            windows=[],
            plan="max",
            source="oauth_usage_api",
            details=[],
        )
        answer, _ = self.read(snapshot=snapshot)
        self.assertEqual(answer["ok"], True)
        self.assertEqual(answer["plan"], "max")
        self.assertEqual(answer["windows"], [])


if __name__ == "__main__":
    unittest.main()
