"""Per-profile model proxy: one local endpoint that spends the profile's pooled accounts.

It relays four API shapes for one profile. It does not edit Hermes: it uses the installed Hermes
credential pool (failover, cool-downs, rotation) as a library. Each request:

  POST /p/<provider>/[b/<bot>/]v1/chat/completions   OpenAI chat: openai-api, xai, xai-oauth, openrouter,
                                                    deepseek, groq, mistral, opencode-go, qwen-oauth, zai,
                                                    kimi-coding, nous
  POST /p/<provider>/[b/<bot>/]v1/embeddings         OpenAI embeddings: openai-api, mistral
  POST /p/anthropic/[b/<bot>/]v1/messages           Anthropic Messages (passed through as is)
  POST /p/minimax-oauth/[b/<bot>/]v1/messages       MiniMax's Anthropic-compatible Messages
  POST /p/openai-codex/[b/<bot>/]v1/responses       OpenAI Responses on the ChatGPT Codex backend

  * the bearer (Authorization) or x-api-key must equal the profile token, read from a 0600 file; any
    other value is 401;
  * the account is picked by the pool's own strategy; a 401, 402, 403 or 429 pauses that account and the
    next one is tried, while a 5xx or a broken connection is returned as it is;
  * the body, tools and tool calls are forwarded unchanged, and streamed as they arrive; the Codex body
    is zstd-compressed the way Hermes' own client sends it to that backend;
  * the response says which account answered: X-OpenBot-Account-Id and X-OpenBot-Account-Label
    (percent-encoded), so a run's cost is recorded against that account;
  * every attempt is appended to <HERMES_HOME>/openbot-proxy-usage.jsonl with the token counts that came
    back, and the Bot it was made for (botId, from the route). The ledger never holds a key, a prompt or a
    completion.

Environment (paths and numbers, never a secret value):
  OPENBOT_PROXY_TOKEN_FILE    the profile token file (0600), required
  OPENBOT_PROXY_UPSTREAMS     a JSON map {provider: base_url}, written by the platform, required
  OPENBOT_PROXY_SOURCE        the Hermes source directory, required
  OPENBOT_PROXY_PORT          port on 127.0.0.1; 0 (the default) picks a free one
  OPENBOT_PROXY_IDLE_SECONDS  exit after this long without a request (default 600)
  HERMES_HOME                 the profile home, absolute; HOME is set the same by the platform

stdout carries one JSON line when ready: {"event":"ready","port":N}. Hermes' own prints go to stderr.
"""

import asyncio
import hmac
import json
import os
import re
import sys
import time
from contextlib import redirect_stdout
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import quote, urlencode

MAX_BODY_BYTES = 10_000_000
# A provider's refusal body is quoted only for classification; never for the ledger or a log.
MAX_ERROR_BODY_BYTES = 4_096
TOKEN_MIN_CHARS = 32
ALLOWED_PROVIDER = re.compile(r"[a-z0-9][a-z0-9_-]{0,63}")
BOT_ID = re.compile(r"[A-Za-z0-9_.-]{1,64}")
# A pool entry id, when the catalogue asks one account instead of whatever the pool picks.
ACCOUNT_ID = re.compile(r"[A-Za-z0-9_.:-]{1,128}")
# CommandCode's 403 for a model the account does not serve. The words name the model, not the
# account: treating it as an account failure benches a healthy key for every other model (#290).
MODEL_403_PATTERNS = (
    # The provider may put the model id between the words: "model gpt-6-astra is not available".
    "not available",
    "not allowed",
    "unknown model",
    "unsupported model",
    "model not supported",
    "model is not supported",
    "does not support this model",
    "does not serve this model",
    "no access to this model",
    "not have access to this model",
    "model_not_found",
    "invalid model",
    "no such model",
    # CommandCode's plan refusal: "MODEL_NOT_IN_PLAN: <model> available in <plan> and above plans"
    # (#371 R01). The key is fine; only that model is outside the plan.
    "model_not_in_plan",
    "not in plan",
    "and above plans",
)
# 401 and 403 are refused credentials, 402 is no credit, 429 is rate-limited: each pauses the account for
# the pool, and the next account is tried.
ROTATE_STATUSES = frozenset({401, 402, 403, 429})
# Which API shapes each provider speaks, and the path that shape adds to the provider's base URL.
# A provider can serve more than one route: openai-api and mistral answer both chat and embeddings.
PROTOCOLS_OF = {
    "openai-api": frozenset({"chat", "embeddings", "models"}),
    "xai": frozenset({"chat", "models"}),
    "xai-oauth": frozenset({"chat", "models"}),
    "openrouter": frozenset({"chat", "models"}),
    "deepseek": frozenset({"chat", "models"}),
    "groq": frozenset({"chat", "models"}),
    "mistral": frozenset({"chat", "embeddings", "models"}),
    "opencode-go": frozenset({"chat", "models"}),
    "qwen-oauth": frozenset({"chat", "models"}),
    "zai": frozenset({"chat", "models"}),
    "kimi-coding": frozenset({"chat", "models"}),
    "nous": frozenset({"chat", "models"}),
    # CommandCode's key speaks the OpenAI-compatible chat line; Bearer is the proxy's default.
    "commandcode": frozenset({"chat", "models"}),
    "anthropic": frozenset({"messages", "models"}),
    "minimax-oauth": frozenset({"messages", "models"}),
    "openai-codex": frozenset({"responses", "models"}),
}
SUFFIX_OF = {
    "chat": "/chat/completions",
    "messages": "/messages",
    "responses": "/responses",
    "embeddings": "/embeddings",
    "models": "/models",
}
# The client's request path after /v1, per shape.
ROUTE_OF = {
    "chat": "chat/completions",
    "messages": "messages",
    "responses": "responses",
    "embeddings": "embeddings",
    "models": "models",
}
# The Codex client version a plan's `/models` is asked as. The backend refuses the listing without
# one, and holds back a model from a client older than the model's own minimum, so this follows the
# latest Codex release and can move without a rebuild of the proxy.
CODEX_CLIENT_VERSION = os.environ.get("OPENBOT_CODEX_CLIENT_VERSION", "").strip() or "0.167.0"
# Headers a client may send that are passed on; everything else is ours to set.
COMMANDCODE_USER_AGENT = "turno/1.0"
PASS_HEADERS = ("content-type", "accept", "openai-beta", "originator", "session_id",
                "anthropic-version", "anthropic-beta")
OUT = sys.stdout


def emit(event: dict) -> None:
    OUT.write(json.dumps(event, separators=(",", ":")) + "\n")
    OUT.flush()


def fail(code: str) -> None:
    sys.stderr.write(f"hermes-profile-proxy: {code}\n")
    raise SystemExit(1)


def load_token(path: str) -> str:
    token = Path(path).read_text(encoding="utf-8").strip()
    if len(token) < TOKEN_MIN_CHARS:
        fail("token_too_short")
    return token


def load_upstreams(path: str) -> dict:
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    if not isinstance(data, dict):
        fail("upstreams_invalid")
    cleaned = {}
    for provider, base in data.items():
        if not isinstance(provider, str) or not ALLOWED_PROVIDER.fullmatch(provider):
            fail("upstreams_invalid")
        if not isinstance(base, str) or not (
            base.startswith("https://") or base.startswith("http://127.0.0.1:")
        ):
            fail("upstreams_invalid")
        cleaned[provider] = base.rstrip("/")
    return cleaned


def _count(value) -> "int | None":
    """A token count, when the provider sent one as a whole number."""
    return value if isinstance(value, int) and not isinstance(value, bool) else None


def cache_of(usage: dict) -> dict:
    """
    The prompt-cache counts a provider reported, in the one shape the ledger keeps.

    THREE SPELLINGS, ONE FACT, and none of them is optional to read: a provider that reports cache
    and one that does not look identical if this returns nothing, and the numbers then read as "no
    cache was used" instead of "nobody asked". Each shape below is the provider's own:

    - OpenAI-compatible: `prompt_tokens_details.cached_tokens`, which is what the chat route of
      every provider behind this proxy reports when it caches at all.
    - DeepSeek: `prompt_cache_hit_tokens` at the top of `usage`, with `prompt_cache_miss_tokens`
      beside it. There is no `prompt_tokens_details` in that API at all, so a reader of only the
      OpenAI shape drops the whole answer. A hit is a read; a miss is ordinary input, never a write.
    - Anthropic Messages: `cache_read_input_tokens` and `cache_creation_input_tokens`, which are
      reads and writes respectively.

    A provider that reports no cache field at all yields `{}` rather than zeros, so a deployment
    measuring cache can tell "the provider does not say" from "the cache was cold".
    """
    details = usage.get("prompt_tokens_details")
    details = details if isinstance(details, dict) else {}
    cached = _count(details.get("cached_tokens"))
    # Measured on Command Code's OpenAI-compatible route: an OpenAI-shaped body that also reports the
    # write, as `prompt_tokens_details.cache_write_tokens`. Without it the first call of every cached
    # prefix is priced as ordinary input, which is what a cache write costs 1.25x of anyway.
    written = _count(details.get("cache_write_tokens"))
    read = _count(usage.get("cache_read_input_tokens"))
    write = _count(usage.get("cache_creation_input_tokens"))
    hit = _count(usage.get("prompt_cache_hit_tokens"))
    if read is None:
        read = hit if hit is not None else cached
    if write is None:
        write = written
    found = {}
    if read is not None:
        found["cacheReadTokens"] = read
    if write is not None:
        found["cacheWriteTokens"] = write
    return found


def usage_of(kind: str, obj) -> "dict | None":
    """The token counts of one complete answer, in the shape the ledger keeps."""
    if not isinstance(obj, dict):
        return None
    usage = obj.get("usage")
    if not isinstance(usage, dict):
        return None
    if kind == "chat":
        prompt, completion = usage.get("prompt_tokens"), usage.get("completion_tokens")
    elif kind == "embeddings":
        # OpenAI and Mistral report the embedded input as prompt_tokens and no completion. The
        # contract with the knowledge base keeps completionTokens at 0 rather than absent.
        prompt = usage.get("prompt_tokens")
        if not isinstance(prompt, int):
            return None
        return {"promptTokens": prompt, "completionTokens": 0}
    else:
        prompt, completion = usage.get("input_tokens"), usage.get("output_tokens")
    if not isinstance(prompt, int) or not isinstance(completion, int):
        return None
    cache = cache_of(usage)
    if kind != "chat":
        # ANTHROPIC COUNTS DIFFERENTLY, and the difference has to be undone here.
        #
        # Its `input_tokens` is what was NOT cached: `cache_read_input_tokens` and
        # `cache_creation_input_tokens` come on top. OpenAI and DeepSeek both report `prompt_tokens`
        # as the whole prompt with the cached part inside it. The cost calculation subtracts the
        # cache counts from the prompt to find the fresh part, so leaving Anthropic's number as it
        # arrives would subtract 1,400 cached tokens from a 20-token prompt, clamp the fresh part to
        # zero, and bill a long cached conversation as almost nothing.
        prompt += cache.get("cacheReadTokens", 0) + cache.get("cacheWriteTokens", 0)
    return {"promptTokens": prompt, "completionTokens": completion, **cache}


class SseUsage:
    """Remembers the token counts of a stream without keeping the stream."""

    def __init__(self, kind: str) -> None:
        self.kind = kind
        self.buffer = b""
        self.usage = None
        self.input_tokens = None
        self.output_tokens = None
        # The prompt-cache counts of this stream, from `message_start` or `message_delta`.
        self.cache: dict = {}

    def feed(self, chunk: bytes) -> None:
        self.buffer += chunk
        while b"\n" in self.buffer:
            line, self.buffer = self.buffer.split(b"\n", 1)
            line = line.strip()
            if not line.startswith(b"data:"):
                continue
            payload = line[5:].strip()
            if payload in (b"", b"[DONE]"):
                continue
            try:
                event = json.loads(payload)
            except ValueError:
                continue
            self._event(event)

    def _event(self, event) -> None:
        if not isinstance(event, dict):
            return
        if self.kind == "chat":
            found = usage_of("chat", event)
            if found is not None:
                self.usage = found
        elif self.kind == "messages":
            if event.get("type") == "message_start":
                usage = (event.get("message") or {}).get("usage") or {}
                if isinstance(usage.get("input_tokens"), int):
                    self.input_tokens = usage["input_tokens"]
                # Anthropic reports the cache on the opening event: the reads of the prefix it kept,
                # and the writes it made for the next turn. Read here, beside the input count, because
                # `message_delta` carries only the output tokens.
                self.cache = cache_of(usage)
            elif event.get("type") == "message_delta":
                usage = event.get("usage") or {}
                if isinstance(usage.get("output_tokens"), int):
                    self.output_tokens = usage["output_tokens"]
                # A provider that moves the cache counts to the closing event keeps them here.
                self.cache = {**self.cache, **cache_of(usage)}
            if self.input_tokens is not None and self.output_tokens is not None:
                # Same correction as `usage_of`: Anthropic's `input_tokens` excludes the cache, so
                # the total prompt is the three added together.
                self.usage = {
                    "promptTokens": self.input_tokens
                    + self.cache.get("cacheReadTokens", 0)
                    + self.cache.get("cacheWriteTokens", 0),
                    "completionTokens": self.output_tokens,
                    **self.cache,
                }
        else:
            if event.get("type") == "response.completed":
                self.usage = usage_of("responses", event.get("response"))


def opencode_headers(bot: "str | None") -> dict:
    # OpenCode Go asks for a session that stays the same across a conversation, and an own user agent.
    # Per Bot, not per conversation: the proxy does not see conversations.
    return {"x-opencode-session": f"openbot-{bot or 'shared'}", "User-Agent": "OpenBot-Profile-Proxy/1"}


def upstream_headers(provider: str, kind: str, key: str, upstream_base: str, client, bot, auth_type="api_key") -> dict:
    headers = {key_name: client.headers[key_name] for key_name in PASS_HEADERS if key_name in client.headers}
    # MiniMax's OAuth endpoint speaks the Anthropic Messages shape, so it takes the same headers as
    # Anthropic: the token is an x-api-key and the API version is required. Every other provider on
    # this route is the OpenAI-compatible shape below.
    if provider in ("anthropic", "minimax-oauth") and kind in ("messages", "models"):
        if provider == "anthropic" and auth_type == "oauth":
            from agent.anthropic_adapter import _get_claude_code_version, _OAUTH_ONLY_BETAS

            headers["Authorization"] = f"Bearer {key}"
            betas = set(filter(None, headers.get("anthropic-beta", "").split(",")))
            headers["anthropic-beta"] = ",".join(sorted(betas.union(_OAUTH_ONLY_BETAS)))
            headers["User-Agent"] = f"claude-code/{_get_claude_code_version()} (external, cli)"
            headers["x-app"] = "cli"
        else:
            headers["x-api-key"] = key
        headers.setdefault("anthropic-version", "2023-06-01")
        if kind == "messages":
            headers["content-type"] = "application/json"
        return headers
    if provider == "openai-codex" and kind in ("responses", "models"):
        from agent.codex_headers import codex_cloudflare_headers

        headers.update(codex_cloudflare_headers(key, base_url=upstream_base))
        headers["Authorization"] = f"Bearer {key}"
        if kind == "responses":
            headers["content-type"] = "application/json"
        return headers
    headers["Authorization"] = f"Bearer {key}"
    headers["content-type"] = "application/json"
    if provider == "opencode-go":
        headers.update(opencode_headers(bot))
    if provider == "commandcode":
        # CommandCode refuses the default Python/aiohttp User-Agent from datacenter addresses: the
        # same key answered 200 from the Mac and 403 from the CAX11, and the account went
        # "exhausted" (#230, 17/11). The usage reader already sends this one (#256).
        headers["User-Agent"] = COMMANDCODE_USER_AGENT
    return headers


def model_scoped_403(provider: str, status: int, body: bytes) -> bool:
    """Whether a 403 names the requested model rather than the account's credential.

    THE BODY DECIDES, NOT THE PROVIDER NAME (#381 R03). This used to answer False for every
    provider but CommandCode, so a plan refusal from anywhere else rotated the pool and reached the
    screen as "no account available" — the 503 the person saw instead of the plan. A 403 that names
    a model and says it is not available to this account is model-scoped wherever it comes from;
    a generic 403, or one that does not mention a model, is still an account failure.
    """
    if status != 403 or not body:
        return False
    text = body.decode("utf-8", "replace").lower()
    if "model" not in text:
        return False
    return any(pattern in text for pattern in MODEL_403_PATTERNS)


def model_cooldown_active(pool, account: str, model) -> bool:
    """Whether the named account is benched FOR THIS MODEL, rather than for everything.

    The distinction is what a client needs to say "this model is not in your plan" instead of
    "the account is unavailable" (#381 R03). A model that no entry was selected for is nobody's
    cooldown, so the answer is False and the caller keeps its ordinary answer.
    """
    if not model:
        return False
    from agent.credential_pool import model_cooldown_until

    entry = next((item for item in pool.entries() if item.id == account), None)
    return entry is not None and model_cooldown_until(entry, model) is not None


def select_named_credential(pool, account: str, model):
    """Select exactly one available account and refresh its own OAuth grant if necessary."""
    from agent.credential_pool import STATUS_DEAD, STATUS_EXHAUSTED, _exhausted_until, model_cooldown_until

    entries = pool.entries()
    entry = next((item for item in entries if item.id == account), None)
    if entry is None:
        return None
    if entry.last_status == STATUS_DEAD or model_cooldown_until(entry, model) is not None:
        return None
    if entry.last_status == STATUS_EXHAUSTED:
        until = _exhausted_until(entry, sole_credential=len(entries) == 1)
        if until is None or until > time.time():
            return None
    if pool._entry_needs_refresh(entry):
        try:
            entry = pool._refresh_entry(entry, force=False)
        except Exception:
            return None
    if entry is None or entry.id != account or not entry.runtime_api_key:
        return None
    return entry


def anthropic_oauth_request(payload: dict) -> tuple[bytes, dict]:
    """Use the same OAuth message and tool adaptation as the installed Hermes runtime."""
    from agent.anthropic_adapter import _apply_claude_code_identity, _oauth_wire_namer

    if not isinstance(payload, dict):
        raise ValueError("invalid OAuth message")
    tools = payload.get("tools") or []
    messages = payload.get("messages") or []
    if not isinstance(tools, list) or not isinstance(messages, list):
        raise ValueError("invalid OAuth message")
    names = [tool["name"] for tool in tools if isinstance(tool, dict) and isinstance(tool.get("name"), str)]
    to_wire = _oauth_wire_namer(tools)
    reverse = {to_wire(name): name for name in names}
    payload["system"] = _apply_claude_code_identity(payload.get("system"), tools, messages, to_wire)
    return json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode(), reverse


def anthropic_oauth_response(data: bytes, reverse: dict) -> bytes:
    """Restore tool names in a JSON response or an individual SSE event."""
    try:
        event = json.loads(data)
    except (ValueError, UnicodeDecodeError):
        return data
    if not isinstance(event, dict):
        return data
    blocks = event.get("content")
    if not isinstance(blocks, list):
        blocks = [event.get("content_block")]
    for block in blocks:
        if isinstance(block, dict) and block.get("type") == "tool_use":
            name = block.get("name")
            if isinstance(name, str) and name in reverse:
                block["name"] = reverse[name]
    return json.dumps(event, separators=(",", ":"), ensure_ascii=False).encode()


def anthropic_oauth_sse_frame(frame: bytes, reverse: dict) -> bytes:
    lines = frame.split(b"\n")
    for i, line in enumerate(lines):
        if line.startswith(b"data: "):
            lines[i] = b"data: " + anthropic_oauth_response(line[6:], reverse)
    return b"\n".join(lines)


def compress_for(provider: str, body: bytes) -> "tuple[bytes, dict]":
    """The Codex backend takes zstd bodies from Hermes' own client; send the same way."""
    if provider != "openai-codex":
        return body, {}
    try:
        from compression import zstd
    except ImportError:
        return body, {}
    return zstd.compress(body), {"Content-Encoding": "zstd"}


def make_app(*, token: str, upstreams: dict, ledger: Path, pool_for, touch, session_factory):
    from aiohttp import web

    def ledger_line(entry: dict) -> None:
        record = {"ts": datetime.now(timezone.utc).isoformat(), **entry}
        fd = os.open(ledger, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
        with os.fdopen(fd, "a", encoding="utf-8") as handle:
            handle.write(json.dumps(record, separators=(",", ":")) + "\n")

    def authorised(request) -> bool:
        bearer = request.headers.get("Authorization", "")
        supplied = [bearer.removeprefix("Bearer ").encode(), request.headers.get("x-api-key", "").encode()]
        return any(hmac.compare_digest(value, token.encode()) for value in supplied if value)

    async def health(_request):
        touch()
        return web.json_response({"status": "ok"})

    def relay_for(kind: str):
        async def relay(request):
            touch()
            provider = request.match_info["provider"]
            if provider not in upstreams or kind not in PROTOCOLS_OF.get(provider, ()):
                return web.json_response(
                    {"error": {"type": "provider_not_served", "message": "Provedor sem rota neste perfil."}},
                    status=404,
                )
            # Which Bot made the call, from the route. Hermes cannot send a per-run header, so this is the
            # only attribution there is; a route without a Bot records null.
            bot = request.match_info.get("bot")
            if bot is not None and not BOT_ID.fullmatch(bot):
                return web.json_response(
                    {"error": {"type": "invalid_bot", "message": "Identificador de bot inválido."}}, status=400
                )
            if not authorised(request):
                return web.json_response(
                    {"error": {"type": "proxy_auth_failed", "message": "Token do perfil inválido."}}, status=401
                )
            body = b""
            payload = {}
            if kind != "models":
                body = await request.read()
                if len(body) > MAX_BODY_BYTES:
                    return web.json_response(
                        {"error": {"type": "body_too_large", "message": "Requisição grande demais."}}, status=413
                    )
                try:
                    payload = json.loads(body or b"{}")
                except ValueError:
                    return web.json_response(
                        {"error": {"type": "invalid_json", "message": "Corpo não é JSON."}}, status=400
                    )
            account = request.match_info.get("account")
            if account is None and kind == "models":
                account = request.query.get("account")
            if account is not None and not ACCOUNT_ID.fullmatch(account):
                return web.json_response(
                    {"error": {"type": "invalid_account", "message": "Identificador de conta inválido."}},
                    status=400,
                )
            model = payload.get("model") if isinstance(payload, dict) else None
            # Embeddings and model listings are never streamed: the shape has no stream field, so a
            # client that sends one still gets a single JSON answer and the ledger says stream:false.
            streaming = bool(isinstance(payload, dict) and payload.get("stream")) and kind not in ("embeddings", "models")
            upstream_base = upstreams[provider]
            url = f"{upstream_base}{SUFFIX_OF[kind]}"
            if kind == "models":
                # A provider's listing is asked with its own query: the Codex backend of a ChatGPT
                # plan refuses `/models` without `client_version` (404), and it gates models on the
                # version the client claims. Everything except our own `account` selector is the
                # client's, and is passed on as it came.
                forwarded = [(name, value) for name, value in request.query.items() if name != "account"]
                if provider == "openai-codex" and not any(name == "client_version" for name, _ in forwarded):
                    forwarded.append(("client_version", CODEX_CLIENT_VERSION))
                if forwarded:
                    url = f"{url}?{urlencode(forwarded)}"
            pool = pool_for(provider)
            pinned = None
            if account is not None:
                if not any(item.id == account for item in pool.entries()):
                    return web.json_response(
                        {"error": {"type": "account_not_found", "message": "Conta não encontrada neste perfil."}},
                        status=404,
                    )
                pinned = await asyncio.to_thread(select_named_credential, pool, account, model)
                if pinned is None:
                    # A COOLDOWN ON THIS MODEL IS NOT AN ACCOUNT OUTAGE (#381 R03). The entry that
                    # was refused for this model is still listed and healthy for every other; saying
                    # "a conta não está disponível" gave the screen "provider unavailable, try again"
                    # about a model the plan will never serve. Saying which it is lets the client
                    # translate it as the plan refusal.
                    if model_cooldown_active(pool, account, model):
                        return web.json_response(
                            {
                                "error": {
                                    "type": "model_not_in_plan",
                                    "message": f"MODEL_NOT_IN_PLAN: {model} is not available on this account.",
                                }
                            },
                            status=403,
                        )
                    return web.json_response(
                        {"error": {"type": "account_unavailable", "message": "A conta não está disponível agora."}},
                        status=503,
                    )
            session = session_factory()
            attempts = 0
            try:
                for _ in range(1 if pinned is not None else max(1, len(pool.entries()))):
                    # The model is part of selection: a cooldown on one model must not hide the
                    # same credential from its siblings (#290).
                    entry = pinned if pinned is not None else await asyncio.to_thread(pool.select, model=model)
                    if entry is None:
                        break
                    attempts += 1
                    is_anthropic_oauth = provider == "anthropic" and entry.auth_type == "oauth"
                    reverse = {}
                    if is_anthropic_oauth and kind == "messages":
                        try:
                            sent, reverse = anthropic_oauth_request(json.loads(body))
                        except (ValueError, TypeError, KeyError):
                            return web.json_response({"error": {"type": "invalid_request", "message": "Requisição inválida."}}, status=400)
                        extra = {}
                    else:
                        sent, extra = (body, {}) if kind in ("embeddings", "models") else compress_for(provider, body)
                    headers = upstream_headers(provider, kind, entry.runtime_api_key, upstream_base, request, bot, entry.auth_type)
                    headers.update(extra)
                    if kind == "models":
                        upstream = await session.get(url, headers=headers, allow_redirects=False)
                    else:
                        upstream = await session.post(url, data=sent, headers=headers, allow_redirects=False)
                    if upstream.status in ROTATE_STATUSES:
                        # Read the refusal before releasing it. Hermes can only tell a model
                        # entitlement from an account failure if it is given the reason; the body
                        # never reaches the ledger, the response or a log.
                        error_body = b""
                        if upstream.status == 403:
                            error_body = await upstream.content.read(MAX_ERROR_BODY_BYTES)
                        await upstream.release()
                        model_scoped = model_scoped_403(provider, upstream.status, error_body)
                        if pinned is None:
                            await asyncio.to_thread(
                                pool.mark_exhausted_and_rotate,
                                status_code=upstream.status,
                                credential_id=entry.id,
                                model=model,
                                **({"failure_reason": "model_entitlement"} if model_scoped else {}),
                            )
                        ledger_line({
                            "kind": kind, "botId": bot, "provider": provider, "accountId": entry.id,
                            "accountLabel": entry.label, "model": model, "status": upstream.status,
                            "stream": streaming, "answered": False,
                        })
                        if pinned is not None:
                            if model_scoped:
                                return web.json_response(
                                    {
                                        "error": {
                                            "type": "model_not_in_plan",
                                            "message": error_body.decode("utf-8", "replace")[:MAX_ERROR_BODY_BYTES],
                                        }
                                    },
                                    status=upstream.status,
                                )
                            return web.json_response(
                                {"error": {"type": "account_unavailable", "message": "A conta não respondeu."}},
                                status=upstream.status,
                            )
                        # A PLAN REFUSAL NAMES THE MODEL, SO THE MODEL'S OWN 403 IS THE ANSWER
                        # (#381 R03). Rotating to another credential answered 503 "no account" after
                        # the one 403, and that 503 is what reached the screen — "try again" about a
                        # refusal that is about the plan. Returned here, before the rotation, so the
                        # client is told the plan and no other account is spent on the same model.
                        if model_scoped:
                            return web.json_response(
                                {
                                    "error": {
                                        "type": "model_not_in_plan",
                                        "message": error_body.decode("utf-8", "replace")[:MAX_ERROR_BODY_BYTES],
                                    }
                                },
                                status=upstream.status,
                            )
                        continue
                    reply = {
                        "X-OpenBot-Account-Id": entry.id,
                        "X-OpenBot-Account-Label": quote(entry.label, safe=" "),
                        "X-OpenBot-Attempts": str(attempts),
                    }
                    content_type = upstream.headers.get("Content-Type", "application/json")
                    if streaming and upstream.status == 200:
                        response = web.StreamResponse(status=200, headers={**reply, "Content-Type": content_type})
                        await response.prepare(request)
                        sse = SseUsage(kind)
                        ledger_written = False
                        try:
                            pending = b""
                            async for chunk in upstream.content.iter_any():
                                sse.feed(chunk)
                                # The platform reads the ledger when the run finishes, which is
                                # when the client receives the final event. Write the line BEFORE
                                # forwarding that chunk, or the read races this process and loses
                                # the call (#195).
                                if sse.usage is not None and not ledger_written:
                                    ledger_line({
                                        "kind": kind, "botId": bot, "provider": provider, "accountId": entry.id,
                                        "accountLabel": entry.label, "model": model, "status": 200, "stream": True,
                                        "answered": True, **(sse.usage or {}),
                                    })
                                    ledger_written = True
                                if not reverse:
                                    await response.write(chunk)
                                    continue
                                pending = (pending + chunk).replace(b"\r\n", b"\n")
                                if len(pending) > MAX_BODY_BYTES:
                                    raise ValueError("oversized upstream event")
                                while b"\n\n" in pending:
                                    frame, pending = pending.split(b"\n\n", 1)
                                    await response.write(anthropic_oauth_sse_frame(frame, reverse) + b"\n\n")
                            if pending:
                                await response.write(anthropic_oauth_sse_frame(pending, reverse))
                        finally:
                            await upstream.release()
                        if not ledger_written:
                            ledger_line({
                                "kind": kind, "botId": bot, "provider": provider, "accountId": entry.id,
                                "accountLabel": entry.label, "model": model, "status": 200, "stream": True,
                                "answered": True, **(sse.usage or {}),
                            })
                        await response.write_eof()
                        return response
                    data = await upstream.read()
                    await upstream.release()
                    if reverse and upstream.status == 200:
                        data = anthropic_oauth_response(data, reverse)
                    counted = None
                    if upstream.status == 200:
                        try:
                            counted = usage_of(kind, json.loads(data))
                        except ValueError:
                            counted = None
                    ledger_line({
                        "kind": kind, "botId": bot, "provider": provider, "accountId": entry.id,
                        "accountLabel": entry.label, "model": model, "status": upstream.status,
                        "stream": streaming, "answered": True, **(counted or {}),
                    })
                    if counted is not None:
                        reply["X-OpenBot-Usage"] = json.dumps(counted, separators=(",", ":"))
                    return web.Response(body=data, status=upstream.status,
                                        headers={**reply, "Content-Type": content_type})
            finally:
                await session.close()
            ledger_line({
                "kind": kind, "botId": bot, "provider": provider, "accountId": None, "accountLabel": None,
                "model": model, "status": 503, "stream": streaming, "answered": False,
            })
            return web.json_response(
                {"error": {"type": "no_available_account",
                           "message": "Nenhuma conta disponível para este provedor agora."}},
                status=503,
            )

        return relay

    app = web.Application(client_max_size=MAX_BODY_BYTES)
    app.router.add_get("/health", health)
    for kind, route in ROUTE_OF.items():
        add = app.router.add_get if kind == "models" else app.router.add_post
        add(f"/p/{{provider}}/v1/{route}", relay_for(kind))
        add(f"/p/{{provider}}/b/{{bot}}/v1/{route}", relay_for(kind))
        add(f"/p/{{provider}}/a/{{account}}/b/{{bot}}/v1/{route}", relay_for(kind))
    return app


async def serve(app, port: int, idle_seconds: float, touched: list) -> None:
    from aiohttp import web

    runner = web.AppRunner(app, access_log=None)
    await runner.setup()
    site = web.TCPSite(runner, host="127.0.0.1", port=port)
    await site.start()
    bound = runner.addresses[0][1]
    emit({"event": "ready", "port": bound})
    try:
        while time.monotonic() - touched[0] <= idle_seconds:
            await asyncio.sleep(0.2)
    finally:
        await runner.cleanup()


def main() -> int:
    source = os.environ.get("OPENBOT_PROXY_SOURCE", "")
    home = os.environ.get("HERMES_HOME", "")
    if not source or not Path(source).is_dir():
        fail("invalid_source")
    if not home or not Path(home).is_absolute():
        fail("invalid_home")
    token = load_token(os.environ.get("OPENBOT_PROXY_TOKEN_FILE", ""))
    upstreams = load_upstreams(os.environ.get("OPENBOT_PROXY_UPSTREAMS", ""))
    port = int(os.environ.get("OPENBOT_PROXY_PORT", "0") or "0")
    idle = float(os.environ.get("OPENBOT_PROXY_IDLE_SECONDS", "600") or "600")
    os.environ["HERMES_DISABLE_LAZY_INSTALLS"] = "1"
    sys.path.insert(0, source)
    with redirect_stdout(sys.stderr):
        import aiohttp
        import hermes_bootstrap  # noqa: F401
        from agent.credential_pool import load_pool
        from hermes_cli.config import load_config
        from hermes_constants import get_default_hermes_root, get_hermes_home

        if get_default_hermes_root().resolve() != get_hermes_home().resolve():
            fail("shared_root_forbidden")
        config = load_config()
        if not isinstance(config.get("auth"), dict) or config["auth"].get("adopt_external_logins") is not False:
            fail("external_login_adoption_forbidden")

    ledger = Path(home) / "openbot-proxy-usage.jsonl"
    touched = [time.monotonic()]

    def touch() -> None:
        touched[0] = time.monotonic()

    def session_factory():
        return aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=None, sock_connect=15, sock_read=300))

    app = make_app(
        token=token,
        upstreams=upstreams,
        ledger=ledger,
        pool_for=load_pool,
        touch=touch,
        session_factory=session_factory,
    )
    asyncio.run(serve(app, port, idle, touched))
    return 0


if __name__ == "__main__":
    sys.exit(main())
