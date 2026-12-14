"""Offline proof of the proxy's four API shapes against the installed Hermes pool and fake providers.

Each provider is a local aiohttp server that records what it received (headers, body) and answers in the
shape of the real API. Run with the Hermes environment's Python:
  HERMES_TEST_SOURCE=<hermes source> <venv python> -I server/tests/hermes-profile-proxy-protocols.test.py
"""

import base64
import importlib.util
import json
import os
import secrets
import tempfile
import unittest
from pathlib import Path

SOURCE = os.environ.get("HERMES_TEST_SOURCE", "")
PROXY = Path(__file__).resolve().parents[1] / "scripts" / "hermes-profile-proxy.py"
PROFILE_TOKEN = secrets.token_urlsafe(40)
ANTHROPIC_KEY_A = "sk-ant-fake-key-A-do-not-print"
ANTHROPIC_KEY_B = "sk-ant-fake-key-B-do-not-print"
OPENCODE_KEY = "fake-opencode-key-do-not-print"
OPENAI_KEY_A = "sk-openai-fake-key-A-do-not-print"
OPENAI_KEY_B = "sk-openai-fake-key-B-do-not-print"
MISTRAL_KEY = "fake-mistral-key-do-not-print"
DEEPSEEK_KEY = "fake-deepseek-key-do-not-print"


def jwt_with_account(account_id: str) -> str:
    def b64(data) -> str:
        return base64.urlsafe_b64encode(json.dumps(data).encode()).decode().rstrip("=")

    claims = {"https://api.openai.com/auth": {"chatgpt_account_id": account_id}}
    return f"{b64({'alg': 'none'})}.{b64(claims)}.signature-do-not-print"


def load_proxy():
    spec = importlib.util.spec_from_file_location("hermes_profile_proxy_protocols", PROXY)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@unittest.skipUnless(SOURCE and Path(SOURCE).is_dir(), "set HERMES_TEST_SOURCE to Hermes source")
class ProxyProtocols(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        import sys

        from aiohttp import web
        from aiohttp.test_utils import TestServer

        self.temp = tempfile.TemporaryDirectory(prefix="openbot-proxy-proto-")
        self.addCleanup(self.temp.cleanup)
        self.home = Path(self.temp.name) / "profile"
        self.home.mkdir(mode=0o700)
        (self.home / "config.yaml").write_text("auth:\n  adopt_external_logins: false\n")
        self.token_file = Path(self.temp.name) / "token"
        self.token_file.write_text(PROFILE_TOKEN)
        self.token_file.chmod(0o600)
        self.saved = {key: os.environ.get(key) for key in ("HOME", "HERMES_HOME")}
        os.environ["HOME"] = str(self.home)
        os.environ["HERMES_HOME"] = str(self.home)
        self.addCleanup(self.restore_env)
        sys.path.insert(0, SOURCE)
        import hermes_bootstrap  # noqa: F401
        from hermes_cli.config import load_config, save_config

        config = load_config()
        config.setdefault("credential_pool_strategies", {})
        for provider in ("anthropic", "openai-codex", "opencode-go", "openai-api", "mistral", "deepseek",
                         "qwen-oauth", "zai", "kimi-coding", "nous", "minimax-oauth"):
            config["credential_pool_strategies"][provider] = "fill_first"
        save_config(config)
        self.proxy = load_proxy()

        self.received = []  # (path, headers, body bytes)
        self.queries = []  # the query the upstream was asked with, one per request
        self.answers = {}  # path -> callable(request, body) -> web.StreamResponse | web.Response

        async def record(request):
            body = await request.read()
            self.received.append((request.path, dict(request.headers), body))
            self.queries.append(dict(request.query))
            return await self.answers[request.path](request, body)

        fake = web.Application()
        for path in ("/v1/messages", "/backend-api/codex/responses", "/inference/go/openai/v1/chat/completions",
                     "/v1/chat/completions", "/v1/embeddings", "/provider/v1/chat/completions"):
            fake.router.add_post(path, record)
        fake.router.add_get("/v1/models", record)
        fake.router.add_get("/backend-api/codex/models", record)
        self.upstream = TestServer(fake, port=0)
        await self.upstream.start_server()
        root = f"http://127.0.0.1:{self.upstream.port}"
        self.upstreams = Path(self.temp.name) / "upstreams.json"
        self.upstreams.write_text(json.dumps({
            "anthropic": f"{root}/v1",
            "openai-codex": f"{root}/backend-api/codex",
            "opencode-go": f"{root}/inference/go/openai/v1",
            "openai-api": f"{root}/v1",
            "mistral": f"{root}/v1",
            "deepseek": f"{root}/v1",
            "qwen-oauth": f"{root}/v1",
            "zai": f"{root}/v1",
            "kimi-coding": f"{root}/v1",
            "nous": f"{root}/v1",
            "minimax-oauth": f"{root}/v1",
            "commandcode": f"{root}/provider/v1",
        }))
        self.ledger = self.home / "openbot-proxy-usage.jsonl"
        self.client = None
        self.addAsyncCleanup(self.upstream.close)

    def restore_env(self):
        for key, value in self.saved.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value

    def add_account(self, provider, account_id, label, key, auth_type="api_key"):
        from agent.credential_pool import PooledCredential, load_pool

        entry = load_pool(provider).add_entry(PooledCredential(
            provider=provider, id=account_id, label=label, auth_type=auth_type, priority=0,
            source="manual:api_key", access_token=key,
        ))
        return entry.id

    async def start_proxy(self):
        from aiohttp.test_utils import TestServer
        from agent.credential_pool import load_pool

        upstreams = {provider: value for provider, value in json.loads(self.upstreams.read_text()).items()}
        app = self.proxy.make_app(
            token=PROFILE_TOKEN,
            upstreams=upstreams,
            ledger=self.ledger,
            pool_for=load_pool,
            touch=lambda: None,
            session_factory=self.session_factory,
        )
        self.client = TestServer(app, port=0)
        await self.client.start_server()
        self.addAsyncCleanup(self.client.close)
        return f"http://127.0.0.1:{self.client.port}"

    def session_factory(self):
        import aiohttp

        return aiohttp.ClientSession()

    def rows(self):
        if not self.ledger.exists():
            return []
        return [json.loads(line) for line in self.ledger.read_text().splitlines() if line.strip()]

    async def test_anthropic_messages_accepts_x_api_key_and_passes_the_body_through(self):
        import aiohttp
        from aiohttp import web

        self.add_account("anthropic", "acc-ant-a", "Anthropic A", ANTHROPIC_KEY_A)
        base = await self.start_proxy()

        async def answer(request, body):
            return web.json_response({
                "id": "msg_1", "type": "message", "role": "assistant",
                "content": [{"type": "text", "text": "oi"}],
                "usage": {"input_tokens": 12, "output_tokens": 3},
            })

        self.answers["/v1/messages"] = answer
        request = {"model": "claude", "max_tokens": 50, "messages": [{"role": "user", "content": "oi"}]}
        async with aiohttp.ClientSession() as http:
            async with http.post(f"{base}/p/anthropic/b/bot-3/v1/messages", json=request,
                                 headers={"x-api-key": PROFILE_TOKEN, "anthropic-version": "2023-06-01"}) as res:
                self.assertEqual(res.status, 200)
                answer_body = await res.json()
                self.assertEqual(res.headers["X-OpenBot-Account-Id"], "acc-ant-a")
        self.assertEqual(answer_body["content"][0]["text"], "oi")
        path, headers, body = self.received[-1]
        self.assertEqual(headers["x-api-key"], ANTHROPIC_KEY_A)
        self.assertEqual(headers["anthropic-version"], "2023-06-01")
        self.assertEqual(json.loads(body), request)
        row = self.rows()[-1]
        self.assertEqual((row["botId"], row["promptTokens"], row["completionTokens"]), ("bot-3", 12, 3))
        self.assertNotIn(ANTHROPIC_KEY_A, json.dumps(self.rows()))

    async def test_anthropic_oauth_is_forwarded_as_bearer(self):
        import aiohttp
        from aiohttp import web

        token = "sk-ant-oat-fake-do-not-print"
        self.add_account("anthropic", "acc-ant-oauth", "Plan", token, auth_type="oauth")
        base = await self.start_proxy()

        async def answer(request, body):
            return web.json_response({"content": [], "usage": {"input_tokens": 1, "output_tokens": 1}})

        self.answers["/v1/messages"] = answer
        async with aiohttp.ClientSession() as http:
            async with http.post(f"{base}/p/anthropic/v1/messages", json={"model": "claude", "messages": []},
                                 headers={"x-api-key": PROFILE_TOKEN}) as res:
                self.assertEqual(res.status, 200)
        headers = self.received[-1][1]
        self.assertEqual(headers["Authorization"], f"Bearer {token}")
        self.assertNotIn("x-api-key", headers)
        self.assertIn("oauth-2025-04-20", headers["anthropic-beta"])
        self.assertNotIn(token, json.dumps(self.rows()))

    async def test_anthropic_oauth_adapts_tools_and_restores_streamed_names(self):
        import aiohttp
        from aiohttp import web

        self.add_account("anthropic", "acc-plan", "Plan", "sk-ant-oat-fake", auth_type="oauth")
        base = await self.start_proxy()

        async def answer(request, body):
            response = web.StreamResponse(headers={"Content-Type": "text/event-stream"})
            await response.prepare(request)
            wire_name = json.loads(body)["tools"][0]["name"]
            event = json.dumps({"type": "content_block_start", "content_block": {"type": "tool_use", "name": wire_name}})
            wire = f"event: content_block_start\ndata: {event}\n\n".encode()
            await response.write(wire[:31])
            await response.write(wire[31:])
            await response.write_eof()
            return response

        self.answers["/v1/messages"] = answer
        payload = {"model": "claude", "stream": True, "messages": [],
                   "tools": [{"name": "memory", "description": "look up", "input_schema": {"type": "object"}}]}
        async with aiohttp.ClientSession() as http:
            async with http.post(f"{base}/p/anthropic/v1/messages", json=payload,
                                 headers={"x-api-key": PROFILE_TOKEN}) as res:
                self.assertEqual(res.status, 200)
                result = await res.text()
        sent = json.loads(self.received[-1][2])
        self.assertNotEqual(sent["tools"][0]["name"], "memory")
        self.assertEqual(sent["system"][0]["type"], "text")
        self.assertIn('"name":"memory"', result)

    async def test_named_oauth_refreshes_only_selected_and_fails_closed(self):
        from dataclasses import replace
        from agent.credential_pool import load_pool

        self.add_account("anthropic", "acc-plan-a", "A", "sk-ant-oat-old", auth_type="oauth")
        self.add_account("anthropic", "acc-plan-b", "B", "sk-ant-oat-other", auth_type="oauth")
        pool = load_pool("anthropic")
        requested = []
        pool._entry_needs_refresh = lambda entry: entry.id == "acc-plan-a"
        def refresh(entry, *, force):
            requested.append(entry.id)
            return replace(entry, access_token="sk-ant-oat-refreshed")
        pool._refresh_entry = refresh
        selected = self.proxy.select_named_credential(pool, "acc-plan-a", "claude")
        self.assertEqual(selected.id, "acc-plan-a")
        self.assertEqual(selected.runtime_api_key, "sk-ant-oat-refreshed")
        self.assertEqual(requested, ["acc-plan-a"])
        pool._refresh_entry = lambda entry, *, force: None
        self.assertIsNone(self.proxy.select_named_credential(pool, "acc-plan-a", "claude"))
        self.assertIsNone(self.proxy.select_named_credential(pool, "missing", "claude"))

    async def test_named_oauth_refresh_persists_only_its_grant(self):
        import time
        from unittest.mock import patch
        from agent.credential_pool import PooledCredential, load_pool

        pool = load_pool("anthropic")
        for account in ("a", "b"):
            pool.add_entry(PooledCredential(provider="anthropic", id=f"acc-plan-{account}", label=account,
                auth_type="oauth", priority=0, source="manual:hermes_pkce", access_token=f"sk-ant-oat-old-{account}",
                refresh_token=f"fake-refresh-{account}", expires_at_ms=int((time.time() - 60) * 1000)))
        refreshed = {"access_token": "sk-ant-oat-new-a", "refresh_token": "fake-refresh-new-a",
                     "expires_at_ms": int((time.time() + 3600) * 1000)}
        with patch("agent.anthropic_credentials.refresh_anthropic_oauth_pure", return_value=refreshed) as refresh:
            selected = self.proxy.select_named_credential(pool, "acc-plan-a", "claude")
        self.assertEqual(selected.id, "acc-plan-a")
        self.assertEqual(selected.runtime_api_key, "sk-ant-oat-new-a")
        self.assertEqual(refresh.call_count, 1)
        reloaded = {entry.id: entry for entry in load_pool("anthropic").entries()}
        self.assertEqual(reloaded["acc-plan-a"].runtime_api_key, "sk-ant-oat-new-a")
        self.assertEqual(reloaded["acc-plan-b"].runtime_api_key, "sk-ant-oat-old-b")

    async def test_named_credential_refuses_dead_or_cooldown(self):
        from dataclasses import replace
        from agent.credential_pool import load_pool
        self.add_account("anthropic", "acc-plan-a", "A", "sk-ant-oat-fake", auth_type="oauth")
        pool = load_pool("anthropic")
        entry = pool.entries()[0]
        pool.entries = lambda: [replace(entry, last_status="dead")]
        self.assertIsNone(self.proxy.select_named_credential(pool, entry.id, "claude"))
        pool.entries = lambda: [replace(entry, last_status="exhausted", last_error_reset_at=9999999999)]
        self.assertIsNone(self.proxy.select_named_credential(pool, entry.id, "claude"))

    async def test_anthropic_named_account_uses_that_account(self):
        import aiohttp
        from aiohttp import web

        self.add_account("anthropic", "acc-ant-a", "A", ANTHROPIC_KEY_A)
        self.add_account("anthropic", "acc-ant-b", "B", ANTHROPIC_KEY_B)
        base = await self.start_proxy()

        async def answer(request, body):
            return web.json_response({"content": [], "usage": {"input_tokens": 1, "output_tokens": 1}})

        self.answers["/v1/messages"] = answer
        async with aiohttp.ClientSession() as http:
            async with http.post(f"{base}/p/anthropic/a/acc-ant-b/b/bot-3/v1/messages",
                                 json={"model": "claude", "messages": []},
                                 headers={"x-api-key": PROFILE_TOKEN}) as res:
                self.assertEqual(res.status, 200)
                self.assertEqual(res.headers["X-OpenBot-Account-Id"], "acc-ant-b")
        self.assertEqual(self.received[-1][1]["x-api-key"], ANTHROPIC_KEY_B)

    async def test_anthropic_stream_usage_comes_from_message_start_and_delta(self):
        import aiohttp
        from aiohttp import web

        self.add_account("anthropic", "acc-ant-s", "Anthropic S", ANTHROPIC_KEY_B)
        base = await self.start_proxy()

        async def stream(request, body):
            response = web.StreamResponse(status=200, headers={"Content-Type": "text/event-stream"})
            await response.prepare(request)
            await response.write(b'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":21,"output_tokens":1}}}\n\n')
            await response.write(b'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"o"}}\n\n')
            await response.write(b'data: {"type":"message_delta","usage":{"output_tokens":7}}\n\n')
            await response.write_eof()
            return response

        self.answers["/v1/messages"] = stream
        async with aiohttp.ClientSession() as http:
            async with http.post(f"{base}/p/anthropic/v1/messages",
                                 json={"model": "claude", "stream": True, "messages": []},
                                 headers={"x-api-key": PROFILE_TOKEN}) as res:
                text = (await res.read()).decode()
        self.assertIn("message_delta", text)
        row = self.rows()[-1]
        self.assertEqual((row["stream"], row["promptTokens"], row["completionTokens"]), (True, 21, 7))
        self.assertIsNone(row["botId"])

    async def test_a_deepseek_answer_records_the_context_cache_it_reports(self):
        import aiohttp
        from aiohttp import web

        self.add_account("deepseek", "acc-ds-c", "DeepSeek C", DEEPSEEK_KEY)
        base = await self.start_proxy()

        async def answer(request, body):
            return web.json_response({
                "id": "c",
                "choices": [{"message": {"role": "assistant", "content": "ok"}}],
                "usage": {
                    "prompt_tokens": 900, "completion_tokens": 40,
                    "prompt_cache_hit_tokens": 800, "prompt_cache_miss_tokens": 100,
                },
            })

        self.answers["/v1/chat/completions"] = answer
        async with aiohttp.ClientSession() as http:
            async with http.post(f"{base}/p/deepseek/v1/chat/completions",
                                 json={"model": "deepseek-flash", "messages": []},
                                 headers={"Authorization": f"Bearer {PROFILE_TOKEN}"}) as res:
                self.assertEqual(res.status, 200)
        row = self.rows()[-1]
        # DeepSeek has no `prompt_tokens_details` at all; reading only the OpenAI shape loses this.
        self.assertEqual(row["cacheReadTokens"], 800)
        self.assertEqual(row["promptTokens"], 900)

    async def test_anthropic_stream_records_the_cache_it_read_and_wrote(self):
        import aiohttp
        from aiohttp import web

        self.add_account("anthropic", "acc-ant-c", "Anthropic C", ANTHROPIC_KEY_A)
        base = await self.start_proxy()

        async def stream(request, body):
            response = web.StreamResponse(status=200, headers={"Content-Type": "text/event-stream"})
            await response.prepare(request)
            # Anthropic reports `input_tokens` as the part that was NOT cached, with the two cache
            # counts beside it. The ledger keeps the whole prompt, so the three are added.
            await response.write(b'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":20,"cache_read_input_tokens":1400,"cache_creation_input_tokens":300}}}\n\n')
            await response.write(b'data: {"type":"message_delta","usage":{"output_tokens":9}}\n\n')
            await response.write_eof()
            return response

        self.answers["/v1/messages"] = stream
        async with aiohttp.ClientSession() as http:
            async with http.post(f"{base}/p/anthropic/v1/messages",
                                 json={"model": "claude", "stream": True, "messages": []},
                                 headers={"x-api-key": PROFILE_TOKEN}) as res:
                await res.read()
        row = self.rows()[-1]
        self.assertEqual(row["cacheReadTokens"], 1400)
        self.assertEqual(row["cacheWriteTokens"], 300)
        self.assertEqual(row["promptTokens"], 1720)

    async def test_an_openai_shaped_cache_write_is_recorded(self):
        import aiohttp
        from aiohttp import web

        self.add_account("openai-api", "acc-openai-w", "OpenAI W", OPENAI_KEY_A)
        base = await self.start_proxy()

        async def answer(request, body):
            # Measured on Command Code's OpenAI-compatible route: a cache write, in the OpenAI shape.
            return web.json_response({
                "id": "c",
                "choices": [{"message": {"role": "assistant", "content": "ok"}}],
                "usage": {
                    "prompt_tokens": 2653, "completion_tokens": 5,
                    "prompt_tokens_details": {"cache_write_tokens": 2650},
                },
            })

        self.answers["/v1/chat/completions"] = answer
        async with aiohttp.ClientSession() as http:
            async with http.post(f"{base}/p/openai-api/b/bot-c/v1/chat/completions",
                                 json={"model": "gpt", "messages": []},
                                 headers={"Authorization": f"Bearer {PROFILE_TOKEN}"}) as res:
                self.assertEqual(res.status, 200)
        row = self.rows()[-1]
        self.assertEqual(row["cacheWriteTokens"], 2650)
        self.assertNotIn("cacheReadTokens", row)

    async def test_anthropic_failover_past_a_402(self):
        import aiohttp
        from aiohttp import web

        first = self.add_account("anthropic", "acc-ant-1", "Primeira", ANTHROPIC_KEY_A)
        second = self.add_account("anthropic", "acc-ant-2", "Segunda", ANTHROPIC_KEY_B)

        async def answer(request, body):
            if request.headers.get("x-api-key") == ANTHROPIC_KEY_A:
                return web.json_response({"error": {"type": "billing"}}, status=402)
            return web.json_response({"type": "message", "usage": {"input_tokens": 1, "output_tokens": 1}})

        self.answers["/v1/messages"] = answer
        base = await self.start_proxy()
        async with aiohttp.ClientSession() as http:
            async with http.post(f"{base}/p/anthropic/v1/messages", json={"model": "c", "messages": []},
                                 headers={"x-api-key": PROFILE_TOKEN}) as res:
                self.assertEqual(res.status, 200)
                self.assertEqual(res.headers["X-OpenBot-Account-Id"], second)
        self.assertEqual([row["accountId"] for row in self.rows() if row["answered"]], [second])
        self.assertEqual(self.rows()[0]["accountId"], first)

    async def test_wrong_key_is_refused_and_a_provider_on_the_wrong_route_is_not_served(self):
        import aiohttp
        from aiohttp import web

        self.add_account("anthropic", "acc-ant-w", "Anthropic W", ANTHROPIC_KEY_A)
        self.answers["/v1/messages"] = lambda request, body: web.json_response({})
        base = await self.start_proxy()
        async with aiohttp.ClientSession() as http:
            async with http.post(f"{base}/p/anthropic/v1/messages", json={},
                                 headers={"x-api-key": "wrong-key"}) as res:
                self.assertEqual(res.status, 401)
            async with http.post(f"{base}/p/anthropic/v1/chat/completions", json={},
                                 headers={"x-api-key": PROFILE_TOKEN}) as res:
                self.assertEqual(res.status, 404)
        self.assertEqual(self.received, [])

    async def test_codex_responses_carry_the_account_header_a_zstd_body_and_usage(self):
        import aiohttp
        from aiohttp import web
        from compression import zstd

        account = self.add_account("openai-codex", "acc-codex", "ChatGPT", jwt_with_account("acct-7"), auth_type="oauth")
        base = await self.start_proxy()

        async def answer(request, body):
            return web.json_response({"id": "resp_1", "object": "response",
                                      "usage": {"input_tokens": 30, "output_tokens": 4}})

        self.answers["/backend-api/codex/responses"] = answer
        request = {"model": "gpt-codex", "input": [{"role": "user", "content": "oi"}]}
        async with aiohttp.ClientSession() as http:
            async with http.post(f"{base}/p/openai-codex/b/bot-5/v1/responses", json=request,
                                 headers={"Authorization": f"Bearer {PROFILE_TOKEN}"}) as res:
                self.assertEqual(res.status, 200)
                self.assertEqual(res.headers["X-OpenBot-Account-Id"], account)
        path, headers, body = self.received[-1]
        self.assertEqual(headers["ChatGPT-Account-ID"], "acct-7")
        self.assertEqual(headers["Content-Encoding"], "zstd")
        # The fake server decodes zstd itself before reading the body, so what it reads is the request.
        self.assertEqual(json.loads(body), request)
        row = self.rows()[-1]
        self.assertEqual((row["botId"], row["promptTokens"], row["completionTokens"]), ("bot-5", 30, 4))
        self.assertNotIn("signature-do-not-print", json.dumps(self.rows()))

    async def test_codex_stream_usage_comes_from_response_completed(self):
        import aiohttp
        from aiohttp import web

        self.add_account("openai-codex", "acc-codex-s", "ChatGPT S", jwt_with_account("acct-8"), auth_type="oauth")
        base = await self.start_proxy()

        async def stream(request, body):
            response = web.StreamResponse(status=200, headers={"Content-Type": "text/event-stream"})
            await response.prepare(request)
            await response.write(b'data: {"type":"response.output_text.delta","delta":"o"}\n\n')
            await response.write(b'data: {"type":"response.completed","response":{"usage":{"input_tokens":50,"output_tokens":9}}}\n\n')
            await response.write_eof()
            return response

        self.answers["/backend-api/codex/responses"] = stream
        async with aiohttp.ClientSession() as http:
            async with http.post(f"{base}/p/openai-codex/v1/responses", json={"model": "g", "stream": True, "input": []},
                                 headers={"Authorization": f"Bearer {PROFILE_TOKEN}"}) as res:
                await res.read()
        row = self.rows()[-1]
        self.assertEqual((row["stream"], row["promptTokens"], row["completionTokens"]), (True, 50, 9))

    async def test_opencode_go_sends_its_session_and_user_agent_for_the_bot(self):
        import aiohttp
        from aiohttp import web

        self.add_account("opencode-go", "acc-go", "OpenCode Go", OPENCODE_KEY)
        base = await self.start_proxy()

        async def answer(request, body):
            return web.json_response({"id": "c", "choices": [], "usage": {"prompt_tokens": 2, "completion_tokens": 1}})

        self.answers["/inference/go/openai/v1/chat/completions"] = answer
        async with aiohttp.ClientSession() as http:
            async with http.post(f"{base}/p/opencode-go/b/bot-7/v1/chat/completions",
                                 json={"model": "go", "messages": []},
                                 headers={"Authorization": f"Bearer {PROFILE_TOKEN}"}) as res:
                self.assertEqual(res.status, 200)
        path, headers, body = self.received[-1]
        self.assertEqual(headers["x-opencode-session"], "openbot-bot-7")
        self.assertEqual(headers["User-Agent"], "OpenBot-Profile-Proxy/1")
        self.assertEqual(headers["Authorization"], f"Bearer {OPENCODE_KEY}")
        self.assertEqual(self.rows()[-1]["botId"], "bot-7")


    async def test_commandcode_sends_the_turno_user_agent(self):
        import aiohttp
        from aiohttp import web

        self.add_account("commandcode", "acc-cc", "CommandCode", OPENCODE_KEY)
        base = await self.start_proxy()

        async def answer(request, body):
            return web.json_response({"id": "c", "choices": [], "usage": {"prompt_tokens": 2, "completion_tokens": 1}})

        self.answers["/provider/v1/chat/completions"] = answer
        async with aiohttp.ClientSession() as http:
            async with http.post(f"{base}/p/commandcode/v1/chat/completions",
                                 json={"model": "deepseek/deepseek-v4.1-flash", "messages": []},
                                 headers={"Authorization": f"Bearer {PROFILE_TOKEN}"}) as res:
                self.assertEqual(res.status, 200)
        path, headers, body = self.received[-1]
        self.assertEqual(headers["User-Agent"], "turno/1.0")
        self.assertEqual(headers["Authorization"], f"Bearer {OPENCODE_KEY}")

    async def test_embeddings_pass_the_openai_body_and_record_the_prompt_tokens(self):
        import aiohttp
        from aiohttp import web

        account = self.add_account("openai-api", "acc-openai-e", "OpenAI E", OPENAI_KEY_A)
        base = await self.start_proxy()
        answer = {
            "object": "list",
            "data": [{"object": "embedding", "index": 0, "embedding": [0.1, 0.2]}],
            "model": "text-embedding-3-small",
            "usage": {"prompt_tokens": 12, "total_tokens": 12},
        }

        async def embed(request, body):
            return web.json_response(answer)

        self.answers["/v1/embeddings"] = embed
        request = {
            "model": "text-embedding-3-small",
            "input": ["primeiro", "segundo"],
            "dimensions": 256,
            "encoding_format": "float",
        }
        async with aiohttp.ClientSession() as http:
            async with http.post(f"{base}/p/openai-api/v1/embeddings", json=request,
                                 headers={"x-api-key": PROFILE_TOKEN}) as res:
                self.assertEqual(res.status, 200)
                self.assertEqual(res.headers["X-OpenBot-Account-Id"], account)
                self.assertEqual(json.loads(res.headers["X-OpenBot-Usage"]),
                                 {"promptTokens": 12, "completionTokens": 0})
                self.assertEqual(await res.json(), answer)
        path, headers, body = self.received[-1]
        self.assertEqual(path, "/v1/embeddings")
        self.assertEqual(headers["Authorization"], f"Bearer {OPENAI_KEY_A}")
        self.assertEqual(json.loads(body), request)
        row = self.rows()[-1]
        self.assertEqual((row["kind"], row["botId"], row["stream"]), ("embeddings", None, False))
        self.assertEqual((row["promptTokens"], row["completionTokens"]), (12, 0))
        self.assertNotIn(OPENAI_KEY_A, json.dumps(self.rows()))

    async def test_embeddings_rotate_past_a_402_on_the_bot_route(self):
        import aiohttp
        from aiohttp import web

        first = self.add_account("openai-api", "acc-openai-1", "Primeira", OPENAI_KEY_A)
        second = self.add_account("openai-api", "acc-openai-2", "Segunda", OPENAI_KEY_B)

        async def embed(request, body):
            if request.headers.get("Authorization") == f"Bearer {OPENAI_KEY_A}":
                return web.json_response({"error": {"type": "billing"}}, status=402)
            return web.json_response({"object": "list", "data": [],
                                      "usage": {"prompt_tokens": 4, "total_tokens": 4}})

        self.answers["/v1/embeddings"] = embed
        base = await self.start_proxy()
        async with aiohttp.ClientSession() as http:
            async with http.post(f"{base}/p/openai-api/b/bot-9/v1/embeddings",
                                 json={"model": "text-embedding-3-small", "input": "oi"},
                                 headers={"Authorization": f"Bearer {PROFILE_TOKEN}"}) as res:
                self.assertEqual(res.status, 200)
                self.assertEqual(res.headers["X-OpenBot-Account-Id"], second)
                self.assertEqual(res.headers["X-OpenBot-Attempts"], "2")
        rows = self.rows()
        self.assertEqual(
            [(row["accountId"], row["status"], row["answered"]) for row in rows],
            [(first, 402, False), (second, 200, True)],
        )
        self.assertTrue(all(row["kind"] == "embeddings" and row["botId"] == "bot-9" for row in rows))

    async def test_mistral_serves_embeddings_and_openai_still_serves_chat(self):
        import aiohttp
        from aiohttp import web

        mistral = self.add_account("mistral", "acc-mistral-e", "Mistral E", MISTRAL_KEY)
        openai = self.add_account("openai-api", "acc-openai-c", "OpenAI C", OPENAI_KEY_A)

        async def chat(request, body):
            return web.json_response({"choices": [{"message": {"role": "assistant", "content": "oi"}}],
                                      "usage": {"prompt_tokens": 5, "completion_tokens": 1}})

        async def embed(request, body):
            return web.json_response({"object": "list", "data": [],
                                      "usage": {"prompt_tokens": 3, "total_tokens": 3}})

        self.answers["/v1/chat/completions"] = chat
        self.answers["/v1/embeddings"] = embed
        base = await self.start_proxy()
        async with aiohttp.ClientSession() as http:
            async with http.post(f"{base}/p/openai-api/v1/chat/completions",
                                 json={"model": "gpt", "messages": []},
                                 headers={"Authorization": f"Bearer {PROFILE_TOKEN}"}) as res:
                self.assertEqual(res.status, 200)
                self.assertEqual(json.loads(res.headers["X-OpenBot-Usage"]),
                                 {"promptTokens": 5, "completionTokens": 1})
            async with http.post(f"{base}/p/mistral/v1/embeddings",
                                 json={"model": "mistral-embed", "input": "oi"},
                                 headers={"Authorization": f"Bearer {PROFILE_TOKEN}"}) as res:
                self.assertEqual(res.status, 200)
                self.assertEqual(res.headers["X-OpenBot-Account-Id"], mistral)
        self.assertEqual([row["kind"] for row in self.rows()], ["chat", "embeddings"])
        self.assertEqual(json.loads(self.received[0][2])["model"], "gpt")
        self.assertIn(openai, [row["accountId"] for row in self.rows()])

    async def test_models_lists_the_pinned_account_without_a_cost(self):
        import aiohttp
        from aiohttp import web

        account = self.add_account("openai-api", "acc-openai-m", "OpenAI M", OPENAI_KEY_A)
        base = await self.start_proxy()

        async def models(request, body):
            self.assertIn("Bearer " + OPENAI_KEY_A, request.headers.get("Authorization", ""))
            return web.json_response({
                "object": "list",
                "data": [{"id": "gpt-6.1-terra", "object": "model", "created": 1700000000}],
            })

        self.answers["/v1/models"] = models
        async with aiohttp.ClientSession() as http:
            async with http.get(
                f"{base}/p/openai-api/v1/models?account={account}",
                headers={"Authorization": f"Bearer {PROFILE_TOKEN}"},
            ) as res:
                self.assertEqual(res.status, 200)
                self.assertEqual(res.headers["X-OpenBot-Account-Id"], account)
                self.assertEqual((await res.json())["data"][0]["id"], "gpt-6.1-terra")
        path, headers, body = self.received[-1]
        self.assertEqual(path, "/v1/models")
        self.assertEqual(headers["Authorization"], f"Bearer {OPENAI_KEY_A}")
        row = self.rows()[-1]
        self.assertEqual((row["kind"], row["accountId"], row["stream"]), ("models", account, False))
        self.assertTrue(row["answered"])
        self.assertNotIn("promptTokens", row)
        self.assertNotIn(OPENAI_KEY_A, json.dumps(self.rows()))

    async def test_models_refuses_an_unknown_pinned_account(self):
        import aiohttp

        self.add_account("openai-api", "acc-openai-only", "OpenAI only", OPENAI_KEY_A)
        base = await self.start_proxy()
        async with aiohttp.ClientSession() as http:
            async with http.get(
                f"{base}/p/openai-api/v1/models?account=missing",
                headers={"Authorization": f"Bearer {PROFILE_TOKEN}"},
            ) as res:
                self.assertEqual(res.status, 404)
                payload = await res.json()
        self.assertEqual(payload["error"]["type"], "account_not_found")
        self.assertEqual(self.received, [])

    async def test_a_chat_only_provider_does_not_serve_embeddings(self):
        import aiohttp

        base = await self.start_proxy()
        async with aiohttp.ClientSession() as http:
            async with http.post(f"{base}/p/deepseek/v1/embeddings",
                                 json={"model": "m", "input": "oi"},
                                 headers={"Authorization": f"Bearer {PROFILE_TOKEN}"}) as res:
                self.assertEqual(res.status, 404)
                payload = await res.json()
        self.assertEqual(payload["error"]["type"], "provider_not_served")
        self.assertEqual(self.received, [])
        self.assertEqual(self.rows(), [])


    async def test_new_chat_subscriptions_relay_with_their_own_key(self):
        import aiohttp
        from aiohttp import web

        keys = {
            "qwen-oauth": "qwen-fake-key-do-not-print",
            "zai": "zai-fake-key-do-not-print",
            "kimi-coding": "kimi-fake-key-do-not-print",
            # Nous' pool exposes a NAS invoke JWT, not the raw access token; give the fake one the
            # claims Hermes checks so the proxy receives it as the runtime key.
            "nous": "{}.{}.signature-do-not-print".format(
                base64.urlsafe_b64encode(b'{"alg":"none"}').decode().rstrip("="),
                base64.urlsafe_b64encode(json.dumps({
                    "scope": "inference:invoke",
                    "exp": 9999999999,
                }).encode()).decode().rstrip("="),
            ),
        }
        for provider, key in keys.items():
            self.add_account(provider, f"acc-{provider}", provider, key, auth_type="oauth")

        async def answer(request, body):
            return web.json_response({
                "choices": [{"message": {"role": "assistant", "content": "oi"}}],
                "usage": {"prompt_tokens": 5, "completion_tokens": 2},
            })

        self.answers["/v1/chat/completions"] = answer
        base = await self.start_proxy()
        async with aiohttp.ClientSession() as http:
            for provider, key in keys.items():
                with self.subTest(provider=provider):
                    async with http.post(
                        f"{base}/p/{provider}/b/bot-chat/v1/chat/completions",
                        json={"model": f"{provider}-model", "messages": []},
                        headers={"Authorization": f"Bearer {PROFILE_TOKEN}"},
                    ) as res:
                        self.assertEqual(res.status, 200)
                        await res.json()
                    _, headers, body = self.received[-1]
                    self.assertEqual(headers["Authorization"], f"Bearer {key}")
                    self.assertEqual(json.loads(body)["model"], f"{provider}-model")
                    row = self.rows()[-1]
                    self.assertEqual((row["provider"], row["kind"], row["botId"]), (provider, "chat", "bot-chat"))
                    self.assertNotIn(key, json.dumps(self.rows()))

    async def test_minimax_oauth_speaks_anthropic_messages(self):
        import aiohttp
        from aiohttp import web

        key = "minimax-fake-key-do-not-print"
        self.add_account("minimax-oauth", "acc-minimax", "MiniMax", key, auth_type="oauth")

        async def answer(request, body):
            return web.json_response({
                "id": "msg_1", "type": "message", "role": "assistant",
                "content": [{"type": "text", "text": "oi"}],
                "usage": {"input_tokens": 8, "output_tokens": 3},
            })

        self.answers["/v1/messages"] = answer
        base = await self.start_proxy()
        async with aiohttp.ClientSession() as http:
            async with http.post(
                f"{base}/p/minimax-oauth/b/bot-mini/v1/messages",
                json={"model": "MiniMax-M3", "max_tokens": 50, "messages": []},
                headers={"x-api-key": PROFILE_TOKEN},
            ) as res:
                self.assertEqual(res.status, 200)
                await res.json()
        _, headers, body = self.received[-1]
        self.assertEqual(headers["x-api-key"], key)
        self.assertEqual(headers["anthropic-version"], "2023-06-01")
        self.assertEqual(json.loads(body)["model"], "MiniMax-M3")
        row = self.rows()[-1]
        self.assertEqual((row["provider"], row["kind"], row["promptTokens"]), ("minimax-oauth", "messages", 8))
        self.assertNotIn(key, json.dumps(self.rows()))

    async def test_models_carries_the_client_query_forward_and_versions_the_plan(self):
        """The plan's `/models` needs the client's own query.

        A ChatGPT plan's Codex backend answers 404 to `/models` without `client_version`, which is
        how a connected plan contributed no models and the picker stayed on one. The proxy used to
        drop every query but its own `account` selector; now the client's query goes on, and the
        plan gets the Codex client version when the caller sent none.
        """
        import aiohttp
        from aiohttp import web

        account = self.add_account("openai-codex", "acc-codex-m", "ChatGPT M",
                                   jwt_with_account("acct-9"), auth_type="oauth")
        base = await self.start_proxy()

        async def models(request, body):
            return web.json_response({"models": [{"slug": "gpt-6.1-terra", "visibility": "list"}]})

        self.answers["/backend-api/codex/models"] = models
        async with aiohttp.ClientSession() as http:
            async with http.get(
                f"{base}/p/openai-codex/v1/models?account={account}",
                headers={"Authorization": f"Bearer {PROFILE_TOKEN}"},
            ) as res:
                self.assertEqual(res.status, 200)
                self.assertEqual(res.headers["X-OpenBot-Account-Id"], account)
                self.assertEqual((await res.json())["models"][0]["slug"], "gpt-6.1-terra")
        # The account selector is the proxy's, not the provider's: it never leaves.
        self.assertEqual(self.received[-1][0], "/backend-api/codex/models")
        self.assertNotIn("account", self.queries[-1])
        self.assertEqual(self.queries[-1]["client_version"], self.proxy.CODEX_CLIENT_VERSION)

        # A client that names its own version is asked as that client, not as ours.
        async with aiohttp.ClientSession() as http:
            async with http.get(
                f"{base}/p/openai-codex/v1/models?account={account}&client_version=0.99.0&other=1",
                headers={"Authorization": f"Bearer {PROFILE_TOKEN}"},
            ) as res:
                self.assertEqual(res.status, 200)
        self.assertEqual(self.queries[-1], {"client_version": "0.99.0", "other": "1"})

    async def test_models_of_another_provider_keeps_its_query_too(self):
        import aiohttp
        from aiohttp import web

        account = self.add_account("openai-api", "acc-openai-q", "OpenAI Q", OPENAI_KEY_A)
        base = await self.start_proxy()

        async def models(request, body):
            return web.json_response(
                {"object": "list", "data": [{"id": "gpt-6.1-terra"}]})

        self.answers["/v1/models"] = models
        async with aiohttp.ClientSession() as http:
            async with http.get(
                f"{base}/p/openai-api/v1/models?account={account}&limit=5",
                headers={"Authorization": f"Bearer {PROFILE_TOKEN}"},
            ) as res:
                self.assertEqual(res.status, 200)
        self.assertEqual(self.queries[-1], {"limit": "5"})

if __name__ == "__main__":
    unittest.main()
