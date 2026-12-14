"""Offline proof of the plan-quota reader against the installed Hermes source.

The Hermes fetchers are replaced by fakes; the helper's own refusals and its output shape are real.
Run with the Hermes environment's Python:
  HERMES_TEST_SOURCE=<hermes source> <venv python> -I server/tests/hermes-account-usage.test.py
"""

import importlib.util
import io
import json
import os
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlsplit

SOURCE = os.environ.get("HERMES_TEST_SOURCE", "")
HELPER = Path(__file__).resolve().parents[1] / "scripts" / "hermes-account-usage.py"
FIXTURES = Path(__file__).resolve().parent / "fixtures" / "commandcode-usage"
SECRET = "fake-secret-token-do-not-print"


def commandcode_fixture(name):
    return json.loads((FIXTURES / name).read_text())


def load_helper():
    spec = importlib.util.spec_from_file_location("hermes_account_usage", HELPER)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@unittest.skipUnless(SOURCE and Path(SOURCE).is_dir(), "set HERMES_TEST_SOURCE to Hermes source")
class PlanQuotaReader(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory(prefix="openbot-usage-")
        cls.home = Path(cls.temp.name) / "profile"
        cls.home.mkdir(mode=0o700)
        (cls.home / "config.yaml").write_text("auth:\n  adopt_external_logins: false\n")
        cls.saved = {key: os.environ.get(key) for key in ("HOME", "HERMES_HOME")}
        os.environ["HOME"] = str(cls.home)
        os.environ["HERMES_HOME"] = str(cls.home)

    @classmethod
    def tearDownClass(cls):
        for key, value in cls.saved.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value
        cls.temp.cleanup()

    def setUp(self):
        import sys

        sys.path.insert(0, SOURCE)
        from agent import account_usage, credential_pool

        self.account_usage = account_usage
        self.credential_pool = credential_pool
        self.helper = load_helper()
        self.original_fetch = account_usage.fetch_account_usage
        self.original_load_pool = credential_pool.load_pool
        self.calls = []
        # Two accounts of one provider, each with its own key and endpoint: the whole point of #38.
        self.entries = [self.pool_entry("acct-1"), self.pool_entry("acct-2")]
        self.addCleanup(self.restore)

    def restore(self):
        self.account_usage.fetch_account_usage = self.original_fetch
        self.credential_pool.load_pool = self.original_load_pool

    def serve_pool(self, *entries):
        """The pool Hermes holds for this profile, as `load_pool` would return it."""
        from types import SimpleNamespace

        self.entries = list(entries)
        self.credential_pool.load_pool = lambda provider: SimpleNamespace(
            entries=lambda: list(self.entries)
        )

    def run_helper(self, provider, account_id="acct-1"):
        out = io.StringIO()
        self.helper.OUT = out
        code = self.helper.main(["hermes-account-usage.py", SOURCE, provider, account_id])
        lines = [line for line in out.getvalue().splitlines() if line.strip()]
        self.assertEqual(len(lines), 1, "exactly one answer line on stdout")
        return code, json.loads(lines[0]), out.getvalue()

    def pool_entry(self, entry_id="acct-1", **overrides):
        """One pool entry, as Hermes holds it: id, its own key and its own endpoint."""
        from types import SimpleNamespace

        fields = dict(
            id=entry_id,
            label="ChatGPT",
            runtime_api_key=f"key-{entry_id}",
            runtime_base_url="https://chatgpt.com/backend-api/codex/",
        )
        fields.update(overrides)
        return SimpleNamespace(**fields)

    def snapshot(self, **overrides):
        from agent.account_usage import AccountUsageSnapshot, AccountUsageWindow

        fields = dict(
            provider="openai-codex",
            source="codex_usage_api",
            fetched_at=datetime(2026, 11, 12, 12, 0, tzinfo=timezone.utc),
            plan="plus",
            windows=(
                AccountUsageWindow(label="Session", used_percent=40.0,
                                   reset_at=datetime(2026, 11, 12, 17, 0, tzinfo=timezone.utc)),
                AccountUsageWindow(label="Weekly", used_percent=62.0,
                                   reset_at=datetime(2026, 11, 15, 0, 0, tzinfo=timezone.utc)),
                AccountUsageWindow(label="Codex model weekly", used_percent=12.0, scope="model"),
            ),
            details=(f"token {SECRET}",),
            raw={"access_token": SECRET},
            identity=SECRET,
        )
        fields.update(overrides)
        return AccountUsageSnapshot(**fields)

    def test_codex_windows_come_back_with_fixed_keys_and_no_secret(self):
        self.serve_pool(*self.entries)
        self.account_usage.fetch_account_usage = lambda provider, **kwargs: (
            self.calls.append((provider, kwargs)) or self.snapshot()
        )
        code, answer, raw = self.run_helper("openai-codex", "acct-1")
        self.assertEqual(code, 0)
        self.assertTrue(answer["ok"])
        self.assertEqual(answer["plan"], "plus")
        self.assertEqual(answer["source"], "codex_usage_api")
        self.assertEqual(answer["accountId"], "acct-1")
        self.assertEqual([w["key"] for w in answer["windows"]], ["session", "week", "week_model"])
        self.assertEqual(answer["windows"][0]["usedPercent"], 40.0)
        self.assertEqual(answer["windows"][2]["scope"], "model")
        # The entry named in argv, by its own credential and endpoint — not whatever is selected.
        self.assertEqual(len(self.calls), 1)
        provider, kwargs = self.calls[0]
        self.assertEqual(provider, "openai-codex")
        self.assertEqual(kwargs["api_key"], "key-acct-1")
        self.assertEqual(kwargs["base_url"], "https://chatgpt.com/backend-api/codex/")
        self.assertTrue(kwargs["read_only"])
        self.assertNotIn(SECRET, raw)
        self.assertNotIn("details", answer)
        self.assertNotIn("raw", answer)

    def test_two_accounts_of_one_provider_are_read_separately(self):
        self.serve_pool(*self.entries)
        self.account_usage.fetch_account_usage = lambda provider, **kwargs: (
            self.calls.append(kwargs["api_key"]) or self.snapshot()
        )
        _, first, _ = self.run_helper("openai-codex", "acct-1")
        _, second, _ = self.run_helper("openai-codex", "acct-2")
        self.assertEqual(self.calls, ["key-acct-1", "key-acct-2"])
        self.assertEqual(first["accountId"], "acct-1")
        self.assertEqual(second["accountId"], "acct-2")

    def test_an_account_the_pool_no_longer_holds_is_not_found(self):
        self.serve_pool(self.pool_entry("acct-1"))
        self.account_usage.fetch_account_usage = lambda provider, **kwargs: (
            self.calls.append(provider) or self.snapshot()
        )
        code, answer, _ = self.run_helper("openai-codex", "acct-gone")
        self.assertEqual(code, 0)
        self.assertEqual(answer, {"ok": False, "unavailableReason": "account_not_found"})
        # A missing account must not read some other account's quota on the way.
        self.assertEqual(self.calls, [])

    def test_opencode_go_uses_its_own_hook_and_maps_its_windows(self):
        from agent.account_usage import AccountUsageWindow

        def fake(provider, **kwargs):
            self.calls.append((provider, kwargs))
            return self.snapshot(
                provider="opencode-go", source="go_usage_api", plan=None,
                windows=(AccountUsageWindow(label="Rolling window", used_percent=10.0),
                         AccountUsageWindow(label="Weekly", used_percent=20.0),
                         AccountUsageWindow(label="Monthly", used_percent=30.0)),
            )

        self.account_usage.fetch_account_usage = fake
        self.serve_pool(*self.entries)
        _, answer, _ = self.run_helper("opencode-go")
        self.assertEqual([w["key"] for w in answer["windows"]], ["session", "week", "month"])
        self.assertEqual(len(self.calls), 1)
        self.assertEqual(self.calls[0][0], "opencode-go")
        self.assertFalse(self.calls[0][1]["read_only"])

    def test_anthropic_is_refused_before_any_fetcher_runs(self):
        def must_not_run(provider, **kwargs):
            self.calls.append(provider)
            raise AssertionError("the platform must never read Anthropic usage")

        self.account_usage.fetch_account_usage = must_not_run
        code, answer, raw = self.run_helper("anthropic")
        self.assertEqual(code, 0)
        self.assertEqual(answer, {"ok": False, "unavailableReason": "unsupported_provider"})
        self.assertEqual(self.calls, [])

    def test_other_providers_are_refused(self):
        self.account_usage.fetch_account_usage = lambda provider, **kwargs: self.snapshot()
        _, answer, _ = self.run_helper("openai-api")
        self.assertEqual(answer["unavailableReason"], "unsupported_provider")

    def test_no_credentials_is_an_unavailable_answer_not_an_error(self):
        self.serve_pool(*self.entries)
        self.account_usage.fetch_account_usage = lambda provider, **kwargs: None
        code, answer, _ = self.run_helper("openai-codex")
        self.assertEqual(code, 0)
        self.assertEqual(answer, {"ok": False, "unavailableReason": "no_credentials_or_fetch_failed"})

    def test_hermes_own_unavailable_reason_is_passed_through_briefly(self):
        self.serve_pool(*self.entries)
        self.account_usage.fetch_account_usage = lambda provider, **kwargs: self.snapshot(
            unavailable_reason="plan_not_entitled", windows=())
        _, answer, _ = self.run_helper("openai-codex")
        self.assertEqual(answer, {"ok": False, "unavailableReason": "plan_not_entitled"})

    def test_a_raising_fetcher_is_an_unavailable_answer(self):
        self.serve_pool(*self.entries)

        def boom(provider, **kwargs):
            raise RuntimeError(f"upstream said {SECRET}")

        self.account_usage.fetch_account_usage = boom
        _, answer, raw = self.run_helper("openai-codex")
        self.assertEqual(answer["ok"], False)
        self.assertNotIn(SECRET, raw)

    def test_commandcode_maps_the_three_alpha_answers(self):
        snapshot = self.helper.commandcode_from_payloads(
            "commandcode",
            commandcode_fixture("credits.json"),
            commandcode_fixture("summary.json"),
            commandcode_fixture("subscription.json"),
            now=datetime(2026, 11, 17, 12, 0, tzinfo=timezone.utc),
        )
        self.assertIsNotNone(snapshot)
        self.assertIsNone(snapshot.unavailable_reason)
        self.assertEqual(snapshot.plan, "goat")
        self.assertEqual(snapshot.source, "commandcode_alpha")
        self.assertEqual(
            [window.label for window in snapshot.windows],
            ["Session", "Weekly", "Monthly"],
        )
        self.assertEqual(
            [window.used_percent for window in snapshot.windows],
            [0.0, 96.69, 48.34],
        )
        self.assertEqual(
            snapshot.windows[0].reset_at,
            datetime(2026, 11, 17, 15, 0, tzinfo=timezone.utc),
        )
        self.assertEqual(
            snapshot.windows[2].reset_at,
            datetime(2026, 12, 13, 0, 0, tzinfo=timezone.utc),
        )

    def test_commandcode_entry_is_read_with_its_own_key_and_maps_the_windows(self):
        self.serve_pool(
            self.pool_entry(
                "acct-1",
                runtime_base_url="https://api.commandcode.ai/provider/v1",
            )
        )
        snapshot = self.helper.commandcode_from_payloads(
            "commandcode",
            commandcode_fixture("credits.json"),
            commandcode_fixture("summary.json"),
            commandcode_fixture("subscription.json"),
        )
        self.helper.commandcode_snapshot = lambda provider, entry: snapshot
        code, answer, raw = self.run_helper("commandcode")
        self.assertEqual(code, 0)
        self.assertTrue(answer["ok"])
        self.assertEqual(answer["plan"], "goat")
        self.assertEqual(
            [window["key"] for window in answer["windows"]],
            ["session", "week", "month"],
        )
        self.assertEqual(answer["windows"][0]["usedPercent"], 0.0)
        self.assertNotIn(SECRET, raw)
        self.assertNotIn("key-acct-1", raw)

    def test_commandcode_reads_the_three_alpha_paths_with_the_accounts_bearer(self):
        calls = []
        payloads = {
            "/alpha/billing/credits": commandcode_fixture("credits.json"),
            "/alpha/usage/summary": commandcode_fixture("summary.json"),
            "/alpha/billing/subscriptions": commandcode_fixture("subscription.json"),
        }

        class Response:
            status = 200

            def __init__(self, body):
                self.body = json.dumps(body).encode()

            def read(self):
                return self.body

            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

        def fake_urlopen(request, timeout):
            calls.append(
                (
                    request.full_url,
                    request.get_header("Authorization"),
                    request.get_header("User-agent"),
                    timeout,
                )
            )
            path = urlsplit(request.full_url).path
            return Response(payloads[path])

        self.helper.urlopen = fake_urlopen
        entry = self.pool_entry(
            "acct-1",
            runtime_api_key="key-acct-1",
            runtime_base_url="https://api.commandcode.ai/provider/v1",
        )
        snapshot = self.helper.commandcode_snapshot("commandcode", entry)
        self.assertIsNone(snapshot.unavailable_reason)
        self.assertEqual(
            [urlsplit(call[0]).path for call in calls],
            [
                "/alpha/billing/credits",
                "/alpha/usage/summary",
                "/alpha/billing/subscriptions",
            ],
        )
        self.assertEqual(
            [call[1] for call in calls],
            ["Bearer key-acct-1", "Bearer key-acct-1", "Bearer key-acct-1"],
        )
        self.assertEqual(
            [call[2] for call in calls],
            ["turno/1.0", "turno/1.0", "turno/1.0"],
        )
        self.assertTrue(
            all("Python-urllib" not in (call[2] or "") for call in calls),
            "the default Python User-Agent is the one CommandCode refuses",
        )

    def test_commandcode_keeps_the_windows_when_a_reset_is_unreadable(self):
        credits = commandcode_fixture("credits.json")
        credits["windowLimits"]["fiveHour"]["resetAt"] = "not-a-date"
        snapshot = self.helper.commandcode_from_payloads(
            "commandcode",
            credits,
            commandcode_fixture("summary.json"),
            commandcode_fixture("subscription.json"),
        )
        self.assertIsNone(snapshot.unavailable_reason)
        self.assertEqual(
            [window.label for window in snapshot.windows],
            ["Session", "Weekly", "Monthly"],
        )
        self.assertIsNone(snapshot.windows[0].reset_at)
        self.assertIsNotNone(snapshot.windows[1].reset_at)
        self.assertIsNotNone(snapshot.windows[2].reset_at)

    def test_commandcode_malformed_or_failed_read_is_no_snapshot(self):
        credits = commandcode_fixture("credits.json")
        summary = commandcode_fixture("summary.json")
        subscription = commandcode_fixture("subscription.json")
        broken = self.helper.commandcode_from_payloads(
            "commandcode", {"credits": {}}, summary, subscription
        )
        self.assertEqual(broken.unavailable_reason, "commandcode_invalid_response")
        self.assertEqual(broken.windows, ())

        def boom(_root, _path, _key):
            raise RuntimeError(f"upstream said {SECRET}")

        self.helper._commandcode_get = boom
        answer = self.helper.commandcode_snapshot(
            "commandcode",
            self.pool_entry("acct-1", runtime_api_key="key-acct-1"),
        )
        self.assertEqual(answer.unavailable_reason, "commandcode_fetch_failed")
        self.assertEqual(answer.windows, ())


if __name__ == "__main__":
    unittest.main()
