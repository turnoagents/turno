"""Offline proof of the subscription login relay against the installed Hermes source.

Only the network steps are replaced by fakes; the pool write is Hermes' real add path into a
temporary profile. Run with the Hermes environment's Python:
  HERMES_TEST_SOURCE=<hermes source> <venv python> -I server/tests/hermes-model-login.test.py
"""

import importlib.util
import io
import json
import os
import sys
import tempfile
import threading
import unittest
from pathlib import Path

SOURCE = os.environ.get("HERMES_TEST_SOURCE", "")
HELPER = Path(__file__).resolve().parents[1] / "scripts" / "hermes-model-login.py"
SECRET = "fake-access-token-do-not-print"
DEVICE_SECRET = "fake-device-auth-id-do-not-print"


def load_helper():
    spec = importlib.util.spec_from_file_location("hermes_model_login", HELPER)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def codex_creds():
    return {
        "tokens": {"access_token": SECRET, "refresh_token": "fake-refresh"},
        "base_url": "https://chatgpt.com/backend-api/codex",
        "last_refresh": "2026-11-12T10:00:00Z",
        "auth_mode": "chatgpt",
        "source": "device-code",
    }


def nous_creds():
    return {
        "portal_base_url": "https://portal.nousresearch.com",
        "inference_base_url": "https://inference-api.nousresearch.com/v1",
        "client_id": "fake-client",
        "token_type": "Bearer",
        "access_token": SECRET,
        "refresh_token": "fake-refresh",
        "obtained_at": "2026-11-12T10:00:00Z",
        "expires_at": "2026-11-13T10:00:00Z",
        "expires_in": 86400,
    }


@unittest.skipUnless(SOURCE and Path(SOURCE).is_dir(), "set HERMES_TEST_SOURCE to Hermes source")
class SubscriptionLoginRelay(unittest.TestCase):
    def setUp(self):
        self.helper = load_helper()
        self.temp = tempfile.TemporaryDirectory(prefix="openbot-login-")
        self.addCleanup(self.temp.cleanup)
        root = Path(self.temp.name)
        self.home = root / "alice"
        self.home.mkdir(mode=0o700)
        (self.home / "config.yaml").write_text("auth:\n  adopt_external_logins: false\n")
        self.saved = {key: os.environ.get(key) for key in ("HOME", "HERMES_HOME")}
        os.environ["HOME"] = str(self.home)
        os.environ["HERMES_HOME"] = str(self.home)
        self.addCleanup(self.restore_env)
        self.original_flows = dict(self.helper.FLOWS)
        self.addCleanup(self.restore_flows)

    def restore_env(self):
        for key, value in self.saved.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value

    def restore_flows(self):
        self.helper.FLOWS.clear()
        self.helper.FLOWS.update(self.original_flows)

    def run_main(self, provider, label, stdin_text=None):
        out = io.StringIO()
        self.helper.OUT = out
        if stdin_text is not None:
            # The flow reads one line back, as it does when the platform writes the pasted code.
            self.helper.INPUT = io.StringIO(stdin_text)
        try:
            code = self.helper.main(["hermes-model-login.py", SOURCE, provider, label])
        except SystemExit as exit_request:
            code = exit_request.code
        events = [json.loads(line) for line in out.getvalue().splitlines() if line.strip()]
        return code, events, out.getvalue()

    def pool_labels(self, provider):
        from agent.credential_pool import load_pool

        return [entry.label for entry in load_pool(provider).entries()]

    def test_codex_relay_shows_code_then_writes_one_pool_entry(self):
        def fake_codex():
            self.helper.emit({"event": "code", "url": "https://auth.openai.com/codex/device",
                              "code": "ABCD-1234", "expiresIn": 900})
            return codex_creds()

        self.helper.FLOWS["openai-codex"] = fake_codex
        code, events, raw = self.run_main("openai-codex", "ChatGPT Pessoal")
        self.assertEqual(code, 0)
        self.assertEqual([event["event"] for event in events], ["code", "done"])
        self.assertEqual(events[0]["code"], "ABCD-1234")
        self.assertEqual(events[1]["label"], "ChatGPT Pessoal")
        self.assertNotIn(SECRET, raw)
        self.assertEqual(self.pool_labels("openai-codex"), ["ChatGPT Pessoal"])

    def test_two_accounts_of_one_provider_in_one_profile(self):
        self.helper.FLOWS["openai-codex"] = codex_creds
        self.run_main("openai-codex", "Conta A")
        self.run_main("openai-codex", "Conta B")
        self.assertEqual(sorted(self.pool_labels("openai-codex")), ["Conta A", "Conta B"])

    def test_nous_relay_writes_one_pool_entry(self):
        def fake_nous():
            self.helper.emit({"event": "code", "url": "https://portal.nousresearch.com/device",
                              "code": "NOUS-1234", "expiresIn": 900})
            return nous_creds()

        self.helper.FLOWS["nous"] = fake_nous
        code, events, raw = self.run_main("nous", "Nous Pessoal")
        self.assertEqual(code, 0)
        self.assertEqual([event["event"] for event in events], ["code", "done"])
        self.assertEqual(events[1]["label"], "Nous Pessoal")
        self.assertNotIn(SECRET, raw)
        self.assertEqual(self.pool_labels("nous"), ["Nous Pessoal"])

    def test_qwen_relay_imports_the_cli_credential(self):
        def fake_qwen():
            return {"api_key": SECRET, "base_url": "https://portal.qwen.ai/v1"}

        self.helper.FLOWS["qwen-oauth"] = fake_qwen
        code, events, raw = self.run_main("qwen-oauth", "Qwen Pessoal")
        self.assertEqual(code, 0)
        self.assertEqual(events[-1]["event"], "done")
        self.assertEqual(events[-1]["label"], "Qwen Pessoal")
        self.assertNotIn(SECRET, raw)
        self.assertEqual(self.pool_labels("qwen-oauth"), ["Qwen Pessoal"])

    def test_fixed_error_code_is_relayed_without_message(self):
        def expired():
            raise self.helper.LoginError("device_code_expired")

        self.helper.FLOWS["openai-codex"] = expired
        code, events, _ = self.run_main("openai-codex", "Expirado")
        self.assertEqual(code, 1)
        self.assertEqual(events, [{"event": "failed", "error": "device_code_expired"}])

    def test_provider_text_with_secrets_never_reaches_the_relay(self):
        def leaky():
            raise RuntimeError(f"upstream said token={SECRET} device_auth_id={DEVICE_SECRET}")

        self.helper.FLOWS["openai-codex"] = leaky
        code, events, raw = self.run_main("openai-codex", "Vazado")
        self.assertEqual(code, 1)
        self.assertEqual(events, [{"event": "failed", "error": "login_failed"}])
        self.assertNotIn(SECRET, raw)
        self.assertNotIn(DEVICE_SECRET, raw)

    def test_done_event_carries_the_sign_in_email_but_never_the_token(self):
        import base64

        def b64url(data):
            return base64.urlsafe_b64encode(json.dumps(data).encode()).decode().rstrip("=")

        token = f"{b64url({'alg': 'none'})}.{b64url({'email': 'pessoa@example.com'})}.sig-do-not-print"

        def fake_codex():
            creds = codex_creds()
            creds["tokens"]["access_token"] = token
            return creds

        self.helper.FLOWS["openai-codex"] = fake_codex
        code, events, raw = self.run_main("openai-codex", "Com e-mail")
        self.assertEqual(code, 0)
        self.assertEqual(events[-1]["identifier"], "pessoa@example.com")
        self.assertNotIn(token, raw)
        self.assertNotIn("sig-do-not-print", raw)

    def test_opaque_token_gives_no_identifier(self):
        self.helper.FLOWS["openai-codex"] = codex_creds
        _, events, _ = self.run_main("openai-codex", "Opaco")
        self.assertIsNone(events[-1]["identifier"])

    def test_refuses_external_login_adoption(self):
        (self.home / "config.yaml").write_text("auth:\n  adopt_external_logins: true\n")
        self.helper.FLOWS["openai-codex"] = codex_creds
        code, events, _ = self.run_main("openai-codex", "Adotado")
        self.assertEqual(code, 1)
        self.assertEqual(events, [{"event": "failed", "error": "external_login_adoption_forbidden"}])
        self.assertEqual(self.pool_labels("openai-codex"), [])


if __name__ == "__main__":
    unittest.main()
