"""Offline proof of the per-profile proxy against the installed Hermes pool and a fake provider.

The provider is a local aiohttp server that answers by key: a 402 for one account, a normal answer
for the other, and a stream with a usage line. Run with the Hermes environment's Python:
  HERMES_TEST_SOURCE=<hermes source> <venv python> -I server/tests/hermes-profile-proxy.test.py
"""

import importlib.util
import json
import os
import secrets
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SOURCE = os.environ.get("HERMES_TEST_SOURCE", "")
PROXY = Path(__file__).resolve().parents[1] / "scripts" / "hermes-profile-proxy.py"
KEY_A = "fake-key-A-do-not-print"
KEY_B = "fake-key-B-do-not-print"
PROFILE_TOKEN = secrets.token_urlsafe(40)
ROUTED_PROVIDERS = ("openrouter", "deepseek", "groq", "mistral", "commandcode")


def load_proxy():
    spec = importlib.util.spec_from_file_location("hermes_profile_proxy", PROXY)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@unittest.skipUnless(SOURCE and Path(SOURCE).is_dir(), "set HERMES_TEST_SOURCE to Hermes source")
class ProfileProxy(unittest.IsolatedAsyncioTestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory(prefix="openbot-proxy-")
        cls.home = Path(cls.temp.name) / "profile"
        cls.home.mkdir(mode=0o700)
        (cls.home / "config.yaml").write_text("auth:\n  adopt_external_logins: false\n")
        cls.token_file = Path(cls.temp.name) / "token"
        cls.token_file.write_text(PROFILE_TOKEN)
        cls.token_file.chmod(0o600)
        cls.saved = {key: os.environ.get(key) for key in ("HOME", "HERMES_HOME")}
        os.environ["HOME"] = str(cls.home)
        os.environ["HERMES_HOME"] = str(cls.home)
        sys.path.insert(0, SOURCE)
        import hermes_bootstrap  # noqa: F401
        from hermes_cli.config import load_config, save_config

        config = load_config()
        config.setdefault("credential_pool_strategies", {})
        for provider in ("openrouter", "deepseek", "groq", "commandcode"):
            config["credential_pool_strategies"][provider] = "fill_first"
        save_config(config)
        cls.proxy = load_proxy()

    @classmethod
    def tearDownClass(cls):
        for key, value in cls.saved.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value
        cls.temp.cleanup()

    async def asyncSetUp(self):
        from aiohttp import web
        from aiohttp.test_utils import TestServer

        self.seen = []  # (key, body) for every call the fake provider receives
        self.model_403s = {}  # model -> (status, body) the fake provider refuses

        async def upstream(request):
            body = await request.read()
            key = request.headers.get("Authorization", "").replace("Bearer ", "")
            payload = json.loads(body)
            self.seen.append((key, payload))
            refused = self.model_403s.get(payload.get("model"))
            if refused is not None:
                status, error_body = refused
                return web.json_response(error_body, status=status)
            if key == KEY_A:
                return web.json_response({"error": {"message": "no credit"}}, status=402)
            if payload.get("stream"):
                async def sse(resp):
                    await resp.prepare(request)
                    await resp.write(b'data: {"choices":[{"delta":{"content":"ol"}}]}\n\n')
                    await resp.write(b'data: {"choices":[{"delta":{"content":"a"}}],"usage":{"prompt_tokens":11,"completion_tokens":2}}\n\n')
                    await resp.write(b"data: [DONE]\n\n")
                    await resp.write_eof()
                    return resp
                return await sse(web.StreamResponse())
            if payload.get("tools"):
                return web.json_response({
                    "id": "x", "choices": [{"message": {"role": "assistant", "content": None, "tool_calls": [
                        {"id": "call_1", "type": "function", "function": {"name": "lookup", "arguments": "{}"}}]}}],
                    "usage": {"prompt_tokens": 40, "completion_tokens": 9},
                })
            return web.json_response({"id": "y", "choices": [{"message": {"role": "assistant", "content": "oi"}}],
                                      "usage": {"prompt_tokens": 5, "completion_tokens": 1}})

        async def models(request):
            key = request.headers.get("Authorization", "").replace("Bearer ", "")
            self.seen.append((key, {"models": True}))
            return web.json_response({"data": [
                {"id": "deepseek/deepseek-v4.1-flash"},
                {"id": "moonshotai/Kimi-K2.6"},
            ]})

        fake_app = web.Application()
        fake_app.router.add_post("/v1/chat/completions", upstream)
        fake_app.router.add_get("/v1/models", models)
        self.upstream = TestServer(fake_app, port=0)
        await self.upstream.start_server()
        self.upstream_base = f"http://127.0.0.1:{self.upstream.port}/v1"
        self.upstreams_file = Path(self.temp.name) / f"upstreams-{self.id()}.json"
        self.upstreams_file.write_text(json.dumps({
            provider: self.upstream_base for provider in ROUTED_PROVIDERS
        }))
        self.ledger = self.home / "openbot-proxy-usage.jsonl"
        if self.ledger.exists():
            self.ledger.unlink()
        self.client_server = None

    async def asyncTearDown(self):
        await self.upstream.close()
        if self.client_server is not None:
            await self.client_server.close()

    def add_account(self, provider, account_id, label, key, priority):
        from agent.credential_pool import PooledCredential, load_pool

        pool = load_pool(provider)
        entry = pool.add_entry(PooledCredential(
            provider=provider, id=account_id, label=label, auth_type="api_key", priority=priority,
            source="manual:api_key", access_token=key,
        ))
        return entry.id

    async def start_proxy(self, provider):
        from aiohttp.test_utils import TestServer

        app = self.proxy.make_app(
            token=PROFILE_TOKEN,
            upstreams={provider: self.upstream_base for provider in ROUTED_PROVIDERS},
            ledger=self.ledger,
            pool_for=self.proxy_pool_for,
            touch=lambda: None,
            session_factory=self.session_factory,
        )
        self.client_server = TestServer(app, port=0)
        await self.client_server.start_server()
        return f"http://127.0.0.1:{self.client_server.port}"

    def proxy_pool_for(self, provider):
        from agent.credential_pool import load_pool

        return load_pool(provider)

    def session_factory(self):
        import aiohttp

        return aiohttp.ClientSession()

    def ledger_rows(self, provider):
        if not self.ledger.exists():
            return []
        rows = [json.loads(line) for line in self.ledger.read_text().splitlines() if line.strip()]
        return [row for row in rows if row["provider"] == provider]

    async def test_bearer_must_be_the_profile_token(self):
        import aiohttp

        base = await self.start_proxy("groq")
        async with aiohttp.ClientSession() as http:
            url = f"{base}/p/groq/v1/chat/completions"
            body = {"model": "m", "messages": []}
            for header in (None, "Bearer wrong-token", f"Basic {PROFILE_TOKEN}"):
                headers = {} if header is None else {"Authorization": header}
                async with http.post(url, json=body, headers=headers) as res:
                    self.assertEqual(res.status, 401)
                    self.assertNotIn(PROFILE_TOKEN, await res.text())
            self.assertEqual(self.seen, [])

    async def test_commandcode_lists_deepseek_through_the_proxy(self):
        import aiohttp

        provider = "commandcode"
        self.add_account(provider, "acc-commandcode-list", "CommandCode", KEY_B, 0)
        base = await self.start_proxy(provider)
        async with aiohttp.ClientSession() as http:
            async with http.get(
                f"{base}/p/commandcode/v1/models",
                headers={"Authorization": f"Bearer {PROFILE_TOKEN}"},
            ) as res:
                self.assertEqual(res.status, 200)
                listing = await res.json()
        self.assertEqual(
            [row["id"] for row in listing["data"]],
            ["deepseek/deepseek-v4.1-flash", "moonshotai/Kimi-K2.6"],
        )
        # The listing went upstream with the account's key, and the ledger names the provider.
        self.assertEqual(self.seen, [(KEY_B, {"models": True})])
        rows = self.ledger_rows(provider)
        self.assertEqual(len(rows), 1)
        self.assertFalse(rows[0]["stream"])

    async def test_commandcode_deepseek_chat_carries_reasoning_effort(self):
        import aiohttp

        provider = "commandcode"
        self.add_account(provider, "acc-commandcode", "CommandCode", KEY_B, 0)
        base = await self.start_proxy(provider)
        body = {
            "model": "deepseek/deepseek-v4.1-flash",
            "messages": [{"role": "user", "content": "Oi"}],
            "reasoning_effort": "max",
        }
        async with aiohttp.ClientSession() as http:
            async with http.post(
                f"{base}/p/commandcode/v1/chat/completions",
                json=body,
                headers={"Authorization": f"Bearer {PROFILE_TOKEN}"},
            ) as res:
                self.assertEqual(res.status, 200)
                answer = await res.json()
        self.assertEqual(answer["choices"][0]["message"]["content"], "oi")
        # The body the upstream is handed is the caller's: the DeepSeek id and the team's max.
        self.assertEqual(len(self.seen), 1)
        key, sent = self.seen[0]
        self.assertEqual(key, KEY_B)
        self.assertEqual(sent["model"], "deepseek/deepseek-v4.1-flash")
        self.assertEqual(sent["reasoning_effort"], "max")
        rows = self.ledger_rows(provider)
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["model"], "deepseek/deepseek-v4.1-flash")

    async def test_failover_past_a_402_and_pause_the_account(self):
        import aiohttp

        provider = "openrouter"
        a = self.add_account(provider, "acc-a-openrouter", "Conta A", KEY_A, 0)
        b = self.add_account(provider, "acc-b-openrouter", "Conta B", KEY_B, 1)
        base = await self.start_proxy(provider)
        async with aiohttp.ClientSession() as http:
            url = f"{base}/p/{provider}/v1/chat/completions"
            async with http.post(url, json={"model": "m", "messages": [{"role": "user", "content": "oi"}]},
                                 headers={"Authorization": f"Bearer {PROFILE_TOKEN}"}) as res:
                self.assertEqual(res.status, 200)
                self.assertEqual(res.headers["X-OpenBot-Account-Id"], b)
                self.assertEqual(res.headers["X-OpenBot-Account-Label"], "Conta B")
                self.assertEqual(json.loads(res.headers["X-OpenBot-Usage"]),
                                 {"promptTokens": 5, "completionTokens": 1})
                text = await res.text()
            self.assertNotIn(KEY_A, text)
            self.assertNotIn(KEY_B, text)
            # The second request skips the paused account: it never reaches A again.
            async with http.post(url, json={"model": "m", "messages": []},
                                 headers={"Authorization": f"Bearer {PROFILE_TOKEN}"}) as res:
                self.assertEqual(res.headers["X-OpenBot-Account-Id"], b)
        keys_seen = [key for key, _ in self.seen]
        self.assertEqual(keys_seen.count(f"{KEY_A}"), 1)
        statuses = {entry.id: entry.last_status for entry in self.proxy_pool_for(provider).entries()}
        self.assertEqual(statuses[a], "exhausted")
        rows = self.ledger_rows(provider)
        self.assertEqual([(row["accountId"], row["status"], row["answered"]) for row in rows[:2]],
                         [(a, 402, False), (b, 200, True)])
        self.assertEqual(rows[1]["promptTokens"], 5)
        for row in rows:
            self.assertNotIn(KEY_A, json.dumps(row))
            self.assertNotIn(KEY_B, json.dumps(row))

    async def test_a_commandcode_model_403_cools_only_that_model(self):
        import aiohttp

        provider = "commandcode"
        account = self.add_account(provider, "acc-commandcode-model", "CommandCode", KEY_B, 0)
        self.model_403s["gpt-6-astra"] = (
            403,
            {
                "code": "permission-denied",
                "error": "The model gpt-6-astra is not available for this account.",
            },
        )
        base = await self.start_proxy(provider)
        async with aiohttp.ClientSession() as http:
            async with http.post(
                f"{base}/p/{provider}/v1/chat/completions",
                json={"model": "gpt-6-astra", "messages": [{"role": "user", "content": "oi"}]},
                headers={"Authorization": f"Bearer {PROFILE_TOKEN}"},
            ) as res:
                # The model's own refusal, forwarded rather than turned into "no account" (#381 R03).
                self.assertEqual(res.status, 403)
            entry = next(item for item in self.proxy_pool_for(provider).entries() if item.id == account)
            self.assertNotEqual(entry.last_status, "exhausted")
            self.assertIn("gpt-6-astra", entry.model_cooldowns or {})
            async with http.post(
                f"{base}/p/{provider}/v1/chat/completions",
                json={"model": "deepseek/deepseek-v4.1-flash", "messages": []},
                headers={"Authorization": f"Bearer {PROFILE_TOKEN}"},
            ) as res:
                self.assertEqual(res.status, 200)
                self.assertEqual(res.headers["X-OpenBot-Account-Id"], account)
        rows = self.ledger_rows(provider)
        states = [(row["model"], row["status"], row["answered"]) for row in rows]
        self.assertIn(("gpt-6-astra", 403, False), states)
        self.assertIn(("deepseek/deepseek-v4.1-flash", 200, True), states)
        self.assertNotIn(("gpt-6-astra", 200, True), states)
        for row in rows:
            self.assertNotIn("gpt-6-astra is not available", json.dumps(row))

    async def test_a_commandcode_plan_403_cools_only_that_model(self):
        """The real CommandCode body for a model outside the plan (#371 R01) must not bench the key,
        and must reach the client as the plan refusal itself (#381 R03)."""
        import aiohttp

        provider = "commandcode"
        account = self.add_account(provider, "acc-commandcode-plan", "CommandCode", KEY_B, 0)
        self.model_403s["gpt-6-astra"] = (
            403,
            {
                "type": "permission_error",
                "error": "MODEL_NOT_IN_PLAN: GPT-6 Astra available in Provider and above plans or extra on demand usage",
            },
        )
        base = await self.start_proxy(provider)
        async with aiohttp.ClientSession() as http:
            async with http.post(
                f"{base}/p/{provider}/v1/chat/completions",
                json={"model": "gpt-6-astra", "messages": [{"role": "user", "content": "oi"}]},
                headers={"Authorization": f"Bearer {PROFILE_TOKEN}"},
            ) as res:
                # THE MODEL'S OWN 403, not the 503 that rotation used to answer with: the latter
                # reached the screen as "provider unavailable, try again" (#381 R03).
                self.assertEqual(res.status, 403)
                body = await res.json()
                self.assertEqual(body["error"]["type"], "model_not_in_plan")
                self.assertIn("MODEL_NOT_IN_PLAN", body["error"]["message"])
            # NOT RETRIED: the one upstream call happened, and no other credential was spent on a
            # model this plan refuses. Counted for this model, because the suite shares `seen`.
            astra_calls = [
                body for _, body in self.seen
                if isinstance(body, dict) and body.get("model") == "gpt-6-astra"
            ]
            self.assertEqual(len(astra_calls), 1)
            entry = next(item for item in self.proxy_pool_for(provider).entries() if item.id == account)
            self.assertNotEqual(entry.last_status, "exhausted")
            self.assertIn("gpt-6-astra", entry.model_cooldowns or {})
            async with http.post(
                f"{base}/p/{provider}/v1/chat/completions",
                json={"model": "deepseek/deepseek-v4.1-flash", "messages": []},
                headers={"Authorization": f"Bearer {PROFILE_TOKEN}"},
            ) as res:
                self.assertEqual(res.status, 200)

    async def test_a_pinned_route_in_a_model_cooldown_answers_the_plan_403(self):
        """A pinned account benched for one model is not an outage: the retry says so (#381 R03)."""
        import aiohttp

        provider = "commandcode"
        account = self.add_account(provider, "acc-commandcode-pinned", "CommandCode", KEY_B, 0)
        self.model_403s["gpt-6-astra"] = (
            403,
            {
                "type": "permission_error",
                "error": "MODEL_NOT_IN_PLAN: GPT-6 Astra available in Provider and above plans or extra on demand usage",
            },
        )
        base = await self.start_proxy(provider)
        async with aiohttp.ClientSession() as http:
            async with http.post(
                f"{base}/p/{provider}/a/{account}/b/agent_test/v1/chat/completions",
                json={"model": "gpt-6-astra", "messages": [{"role": "user", "content": "oi"}]},
                headers={"Authorization": f"Bearer {PROFILE_TOKEN}"},
            ) as res:
                self.assertEqual(res.status, 403)
            # The SECOND ask, which is what the SDK's retry made: the cooldown answers the same
            # reason instead of "a conta não está disponível".
            async with http.post(
                f"{base}/p/{provider}/a/{account}/b/agent_test/v1/chat/completions",
                json={"model": "gpt-6-astra", "messages": [{"role": "user", "content": "oi"}]},
                headers={"Authorization": f"Bearer {PROFILE_TOKEN}"},
            ) as res:
                body = await res.json()
                self.assertEqual(body["error"]["type"], "model_not_in_plan")
            # The same account keeps answering every other model.
            async with http.post(
                f"{base}/p/{provider}/a/{account}/b/agent_test/v1/chat/completions",
                json={"model": "deepseek/deepseek-v4.1-flash", "messages": []},
                headers={"Authorization": f"Bearer {PROFILE_TOKEN}"},
            ) as res:
                self.assertEqual(res.status, 200)

    async def test_a_generic_403_still_exhausts_the_account(self):
        import aiohttp

        provider = "commandcode"
        account = self.add_account(provider, "acc-commandcode-generic", "CommandCode", KEY_B, 0)
        self.model_403s["generic-403"] = (403, {"error": "forbidden"})
        base = await self.start_proxy(provider)
        async with aiohttp.ClientSession() as http:
            async with http.post(
                f"{base}/p/{provider}/v1/chat/completions",
                json={"model": "generic-403", "messages": []},
                headers={"Authorization": f"Bearer {PROFILE_TOKEN}"},
            ) as res:
                self.assertEqual(res.status, 503)
        entry = next(item for item in self.proxy_pool_for(provider).entries() if item.id == account)
        self.assertEqual(entry.last_status, "exhausted")
        self.assertEqual(entry.model_cooldowns or {}, {})

    async def test_tools_and_tool_calls_are_relayed_unchanged(self):
        import aiohttp

        provider = "deepseek"
        self.add_account(provider, "acc-b-deepseek", "Conta tools", KEY_B, 0)
        base = await self.start_proxy(provider)
        request = {"model": "m", "messages": [{"role": "user", "content": "procure"}],
                   "tools": [{"type": "function", "function": {"name": "lookup", "parameters": {"type": "object"}}}]}
        async with aiohttp.ClientSession() as http:
            async with http.post(f"{base}/p/{provider}/v1/chat/completions", json=request,
                                 headers={"Authorization": f"Bearer {PROFILE_TOKEN}"}) as res:
                self.assertEqual(res.status, 200)
                answer = await res.json()
        self.assertEqual(answer["choices"][0]["message"]["tool_calls"][0]["function"]["name"], "lookup")
        forwarded = [payload for key, payload in self.seen if key == KEY_B][-1]
        self.assertEqual(forwarded["tools"], request["tools"])
        self.assertEqual(forwarded["messages"], request["messages"])

    async def test_streaming_is_relayed_and_its_usage_is_recorded(self):
        import aiohttp

        provider = "groq"
        self.add_account(provider, "acc-b-groq", "Conta stream", KEY_B, 0)
        base = await self.start_proxy(provider)
        async with aiohttp.ClientSession() as http:
            async with http.post(f"{base}/p/{provider}/v1/chat/completions",
                                 json={"model": "m", "stream": True, "messages": []},
                                 headers={"Authorization": f"Bearer {PROFILE_TOKEN}"}) as res:
                self.assertEqual(res.status, 200)
                body = (await res.read()).decode()
        self.assertIn("data: [DONE]", body)
        self.assertIn('"content":"ol"', body)
        rows = self.ledger_rows(provider)
        self.assertEqual(rows[-1]["stream"], True)
        self.assertEqual((rows[-1]["promptTokens"], rows[-1]["completionTokens"]), (11, 2))

    async def test_no_available_account_is_a_503_and_is_recorded(self):
        import aiohttp

        provider = "mistral"
        self.add_account(provider, "acc-only-a", "Só A", KEY_A, 0)
        base = await self.start_proxy(provider)
        async with aiohttp.ClientSession() as http:
            async with http.post(f"{base}/p/{provider}/v1/chat/completions", json={"model": "m", "messages": []},
                                 headers={"Authorization": f"Bearer {PROFILE_TOKEN}"}) as res:
                self.assertEqual(res.status, 503)
                payload = await res.json()
        self.assertEqual(payload["error"]["type"], "no_available_account")
        self.assertEqual(self.ledger_rows(provider)[-1]["status"], 503)

    async def test_bot_route_attributes_the_call_to_that_bot(self):
        import aiohttp

        provider = "groq"
        self.add_account(provider, "acc-b-groq-bot", "Conta bot", KEY_B, 0)
        base = await self.start_proxy(provider)
        async with aiohttp.ClientSession() as http:
            async with http.post(f"{base}/p/{provider}/b/bot-7/v1/chat/completions",
                                 json={"model": "m", "messages": []},
                                 headers={"Authorization": f"Bearer {PROFILE_TOKEN}"}) as res:
                self.assertEqual(res.status, 200)
            async with http.post(f"{base}/p/{provider}/v1/chat/completions",
                                 json={"model": "m", "messages": []},
                                 headers={"Authorization": f"Bearer {PROFILE_TOKEN}"}) as res:
                self.assertEqual(res.status, 200)
        rows = self.ledger_rows(provider)
        self.assertEqual(rows[-2]["botId"], "bot-7")
        self.assertIsNone(rows[-1]["botId"])

    async def test_unknown_provider_path_is_refused(self):
        import aiohttp

        base = await self.start_proxy("groq")
        async with aiohttp.ClientSession() as http:
            async with http.post(f"{base}/p/anthropic/v1/chat/completions", json={},
                                 headers={"Authorization": f"Bearer {PROFILE_TOKEN}"}) as res:
                self.assertEqual(res.status, 404)

    def test_entry_point_reports_ready_on_stdout_only_and_refuses_bad_config(self):
        import urllib.request

        upstreams = self.upstreams_file
        env = {
            "PATH": os.environ.get("PATH", "/usr/bin:/bin"),
            "HOME": str(self.home),
            "HERMES_HOME": str(self.home),
            "OPENBOT_PROXY_SOURCE": SOURCE,
            "OPENBOT_PROXY_TOKEN_FILE": str(self.token_file),
            "OPENBOT_PROXY_UPSTREAMS": str(upstreams),
            "OPENBOT_PROXY_PORT": "0",
            "OPENBOT_PROXY_IDLE_SECONDS": "30",
        }
        process = subprocess.Popen([sys.executable, "-I", str(PROXY)], env=env,
                                   stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        try:
            first = json.loads(process.stdout.readline())
            self.assertEqual(first["event"], "ready")
            self.assertIsInstance(first["port"], int)
            with urllib.request.urlopen(f"http://127.0.0.1:{first['port']}/health", timeout=5) as res:
                self.assertEqual(json.loads(res.read())["status"], "ok")
        finally:
            process.terminate()
            process.wait(timeout=10)
        stdout_rest = process.stdout.read()
        self.assertEqual(stdout_rest.strip(), "")
        bad = dict(env, OPENBOT_PROXY_TOKEN_FILE=str(Path(self.temp.name) / "short"))
        Path(bad["OPENBOT_PROXY_TOKEN_FILE"]).write_text("short")
        refused = subprocess.run([sys.executable, "-I", str(PROXY)], env=bad, capture_output=True, text=True, timeout=30)
        self.assertNotEqual(refused.returncode, 0)
        self.assertIn("token_too_short", refused.stderr)
        self.assertNotIn(PROFILE_TOKEN, refused.stdout + refused.stderr)


if __name__ == "__main__":
    unittest.main()
