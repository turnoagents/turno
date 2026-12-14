"""Anthropic's prompt cache marks, as Claude receives them (prompt_cache.py).

Ported from CopilotKit/OpenBot #2661 (commit 2f2a028a, MIT), extended to prove that OpenAI,
Gemini (google_genai) and OpenAI-compatible/xAI providers receive no `cache_control` field.

Every Claude request carries three marks: the last tool, the system prompt and the request's own
top-level mark for the conversation. No other provider is sent one, and a proxy that refuses the
field is asked again without it, for good. Read where it matters: the body that reached the
provider at its HTTP boundary, through the production AG-UI endpoint.
"""

from contextlib import contextmanager
import json
import os
import sys
from pathlib import Path
from uuid import uuid4

import httpx
import httpx2
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from langchain_core.messages import HumanMessage, SystemMessage
from src import prompt_cache
from test_model_choice import environment, run, run_body  # noqa: F401
from test_provider_boundaries import compatible_endpoint, google_genai_endpoint  # noqa: F401

EPHEMERAL = {"type": "ephemeral"}
TOOL_URL = "http://openbot.test/api/tools/run"
LIVE_KEY = (os.environ.get("OPENBOT_LIVE_ANTHROPIC_KEY") or "").strip()

FIRST_STEP = [
    {
        "type": "tool_use",
        "id": "toolu_weigh_1",
        "name": "weigh",
        "input": {"crates": [1, 2, 3]},
    }
]
ANSWER_STEP = [{"type": "text", "text": "The total weight is 42 kg."}]


@pytest.fixture(autouse=True)
def fresh_refusals():
    prompt_cache._refused.clear()
    yield
    prompt_cache._refused.clear()


def sse(model: str, blocks: list[dict], stop_reason: str, usage: dict | None = None) -> bytes:
    """Minimal Anthropic Messages SSE stream for one step."""
    step_usage = usage or {"input_tokens": 1200, "output_tokens": 20}
    lines = []

    def emit(event_name: str, payload: dict):
        lines.append(f"event: {event_name}\ndata: {json.dumps(payload)}\n\n")

    emit(
        "message_start",
        {
            "type": "message_start",
            "message": {
                "id": f"msg_{uuid4().hex[:8]}",
                "type": "message",
                "role": "assistant",
                "model": model,
                "content": [],
                "stop_reason": None,
                "stop_sequence": None,
                "usage": step_usage,
            },
        },
    )
    for index, block in enumerate(blocks):
        if block["type"] == "tool_use":
            emit(
                "content_block_start",
                {
                    "type": "content_block_start",
                    "index": index,
                    "content_block": {
                        "type": "tool_use",
                        "id": block["id"],
                        "name": block["name"],
                        "input": {},
                    },
                },
            )
            emit(
                "content_block_delta",
                {
                    "type": "content_block_delta",
                    "index": index,
                    "delta": {
                        "type": "input_json_delta",
                        "partial_json": json.dumps(block["input"]),
                    },
                },
            )
            emit("content_block_stop", {"type": "content_block_stop", "index": index})
        else:
            emit(
                "content_block_start",
                {
                    "type": "content_block_start",
                    "index": index,
                    "content_block": {"type": "text", "text": ""},
                },
            )
            emit(
                "content_block_delta",
                {
                    "type": "content_block_delta",
                    "index": index,
                    "delta": {"type": "text_delta", "text": block["text"]},
                },
            )
            emit("content_block_stop", {"type": "content_block_stop", "index": index})
    emit(
        "message_delta",
        {
            "type": "message_delta",
            "delta": {"stop_reason": stop_reason, "stop_sequence": None},
            "usage": {"output_tokens": step_usage.get("output_tokens", 20)},
        },
    )
    emit("message_stop", {"type": "message_stop"})
    return "".join(lines).encode()


@contextmanager
def claude(monkeypatch, steps: list[list[dict]]):
    monkeypatch.setenv("BOT_PROVIDER", "anthropic")
    monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-ant-synthetic")
    monkeypatch.setenv("ANTHROPIC_BASE_URL", "http://anthropic.test")
    monkeypatch.setenv("OPENBOT_TOOL_URL", TOOL_URL)
    requests = []
    cached_prefixes: set[str] = set()
    original_httpx2 = httpx2.AsyncClient.send
    original_httpx = httpx.AsyncClient.send

    async def fake_anthropic(client, request, **kwargs):
        if request.url.host != "anthropic.test":
            return await original_httpx2(client, request, **kwargs)
        body = json.loads(request.content)
        step_index = len(requests)
        blocks = steps[step_index] if step_index < len(steps) else ANSWER_STEP
        stop_reason = "tool_use" if any(b["type"] == "tool_use" for b in blocks) else "end_turn"

        # Simulate Anthropic prefix caching when cache_control marks are present.
        prefix_key = json.dumps(
            {"tools": body.get("tools"), "system": body.get("system")},
            sort_keys=True,
        )
        has_marks = bool(marks(body))
        prefix_tokens = max(1, len(prefix_key) // 4)
        if has_marks and prefix_key in cached_prefixes:
            usage = {
                "input_tokens": 120,
                "cache_creation_input_tokens": 0,
                "cache_read_input_tokens": prefix_tokens,
                "output_tokens": 25,
            }
        elif has_marks:
            cached_prefixes.add(prefix_key)
            usage = {
                "input_tokens": 120,
                "cache_creation_input_tokens": prefix_tokens,
                "cache_read_input_tokens": 0,
                "output_tokens": 25,
            }
        else:
            usage = {
                "input_tokens": prefix_tokens + 120,
                "cache_creation_input_tokens": 0,
                "cache_read_input_tokens": 0,
                "output_tokens": 25,
            }

        requests.append({"body": body, "usage": usage})
        return httpx2.Response(
            200,
            content=sse(body["model"], blocks, stop_reason, usage=usage),
            headers={"content-type": "text/event-stream"},
            request=request,
        )

    async def fake_tool(client, request, **kwargs):
        if request.url.host != "openbot.test":
            return await original_httpx(client, request, **kwargs)
        return httpx.Response(200, json={"text": "Crates: 12 kg, 14 kg, 16 kg."}, request=request)

    monkeypatch.setattr(httpx2.AsyncClient, "send", fake_anthropic)
    monkeypatch.setattr(httpx.AsyncClient, "send", fake_tool)
    yield requests


def weighing(model="claude-sonnet-4-5", content="Weigh crates 1 to 3 and tell me the total."):
    body = run_body(model={"model": model}, tools=["weigh"], content=content)
    body["messages"].insert(
        0,
        {
            "id": "standing-role:test-bot",
            "role": "system",
            "content": "You are Test Bot. Weigh what you are asked to, then add it up.",
        },
    )
    body["forwardedProps"]["openbotDeploymentTools"] = ["weigh"]
    return body


def marks(body):
    found = []
    if body.get("cache_control"):
        found.append("top-level")
    for tool in body.get("tools") or []:
        if tool.get("cache_control"):
            found.append(f"tool:{tool['name']}")
    system = body.get("system")
    if isinstance(system, list):
        found += ["system" for block in system if block.get("cache_control")]
    for message in body.get("messages") or []:
        if isinstance(message.get("content"), list):
            found += ["message" for block in message["content"] if block.get("cache_control")]
    return found


@pytest.mark.asyncio
async def test_every_claude_step_marks_tools_instructions_and_conversation_and_reads_cache_on_step_2(
    monkeypatch,
):
    with claude(monkeypatch, [FIRST_STEP, ANSWER_STEP]) as requests:
        events = await run(weighing())

    assert events[-1]["type"] == "RUN_FINISHED", events[-1]
    assert len(requests) == 2, "a tool step and the answer, in one run"
    for request in requests:
        body = request["body"]
        assert marks(body) == ["top-level", "tool:weigh", "system"]
        assert body["cache_control"] == EPHEMERAL
        assert "You are Test Bot." in body["system"][0]["text"]

    # Step 1 writes the prefix to cache; step 2 reads the identical prefix back from cache.
    assert requests[0]["usage"]["cache_creation_input_tokens"] > 0
    assert requests[0]["usage"]["cache_read_input_tokens"] == 0
    assert requests[1]["usage"]["cache_read_input_tokens"] == requests[0]["usage"]["cache_creation_input_tokens"]


@pytest.mark.asyncio
async def test_a_proxy_that_refuses_cache_control_is_asked_again_without_it_and_never_again(
    monkeypatch,
):
    requests = []
    original = httpx2.AsyncClient.send

    async def proxy(client, request, **kwargs):
        if request.url.host != "anthropic.test":
            return await original(client, request, **kwargs)
        body = json.loads(request.content)
        requests.append(body)
        if "cache_control" in json.dumps(body):
            return httpx2.Response(
                400,
                json={
                    "type": "error",
                    "error": {
                        "type": "invalid_request_error",
                        "message": "cache_control: Extra inputs are not permitted",
                    },
                },
                request=request,
            )
        return httpx2.Response(
            200,
            content=sse(body["model"], ANSWER_STEP, "end_turn"),
            headers={"content-type": "text/event-stream"},
            request=request,
        )

    with claude(monkeypatch, []):
        monkeypatch.setattr(httpx2.AsyncClient, "send", proxy)
        first = await run(weighing())
        second = await run(weighing())

    for events in (first, second):
        assert events[-1]["type"] == "RUN_FINISHED", events[-1]
    assert [bool(marks(body)) for body in requests] == [True, False, False]


@pytest.mark.asyncio
async def test_openai_is_sent_no_cache_marks(monkeypatch):
    monkeypatch.setenv("BOT_PROVIDER", "openai")
    monkeypatch.setenv("OPENAI_API_KEY", "sk-synthetic")
    monkeypatch.setenv("OPENAI_BASE_URL", "http://openai.test/v1")
    sent = []
    original = httpx2.AsyncClient.send

    async def openai(client, request, **kwargs):
        if request.url.host != "openai.test":
            return await original(client, request, **kwargs)
        sent.append(request)
        chunk = {
            "id": "c",
            "object": "chat.completion.chunk",
            "created": 0,
            "model": "gpt-5.2",
            "choices": [{"index": 0, "delta": {"role": "assistant", "content": "ok"}, "finish_reason": "stop"}],
        }
        return httpx2.Response(
            200,
            content=f"data: {json.dumps(chunk)}\n\ndata: [DONE]\n\n".encode(),
            headers={"content-type": "text/event-stream"},
            request=request,
        )

    monkeypatch.setattr(httpx2.AsyncClient, "send", openai)
    events = await run(weighing("gpt-5.2"))
    assert events[-1]["type"] == "RUN_FINISHED", events[-1]
    assert sent, "OpenAI was asked"
    assert all(b"cache_control" not in request.content for request in sent)


@pytest.mark.asyncio
async def test_gemini_is_sent_no_cache_marks(monkeypatch, google_genai_endpoint):
    url, captured = google_genai_endpoint
    monkeypatch.setenv("BOT_PROVIDER", "google_genai")
    monkeypatch.setenv("GOOGLE_API_KEY", "AIza-synthetic")
    monkeypatch.setenv("GOOGLE_GENERATIVE_AI_BASE_URL", url)

    events = await run(weighing("gemini-2.5-flash"))
    assert events[-1]["type"] == "RUN_FINISHED", events[-1]
    assert captured, "Gemini was asked"
    assert all("cache_control" not in json.dumps(req["body"]) for req in captured)


@pytest.mark.asyncio
async def test_compatible_and_xai_providers_are_sent_no_cache_marks(monkeypatch):
    monkeypatch.setenv("BOT_PROVIDER", "openai")
    monkeypatch.setenv("OPENAI_API_KEY", "xai-synthetic")
    monkeypatch.setenv("OPENAI_BASE_URL", "http://xai.test/v1")
    sent = []
    original = httpx2.AsyncClient.send

    async def xai(client, request, **kwargs):
        if request.url.host != "xai.test":
            return await original(client, request, **kwargs)
        sent.append(request)
        chunk = {
            "id": "c",
            "object": "chat.completion.chunk",
            "created": 0,
            "model": "grok-4",
            "choices": [{"index": 0, "delta": {"role": "assistant", "content": "ok"}, "finish_reason": "stop"}],
        }
        return httpx2.Response(
            200,
            content=f"data: {json.dumps(chunk)}\n\ndata: [DONE]\n\n".encode(),
            headers={"content-type": "text/event-stream"},
            request=request,
        )

    monkeypatch.setattr(httpx2.AsyncClient, "send", xai)
    events = await run(weighing("grok-4"))
    assert events[-1]["type"] == "RUN_FINISHED", events[-1]
    assert sent, "OpenAI-compatible/xAI endpoint was asked"
    assert all(b"cache_control" not in request.content for request in sent)


def test_with_cached_instructions_skips_empty_system_and_marks_only_last_leading():
    empty = [SystemMessage(content="   "), HumanMessage(content="hi")]
    assert prompt_cache.with_cached_instructions(empty) == empty

    msgs = [
        SystemMessage(content="First instruction"),
        SystemMessage(content="Second instruction"),
        HumanMessage(content="hello"),
        SystemMessage(content="Mid-thread reminder"),
    ]
    out = prompt_cache.with_cached_instructions(msgs)
    assert out[0].content == "First instruction"
    assert out[1].content == [{"type": "text", "text": "Second instruction", "cache_control": EPHEMERAL}]
    assert out[3].content == "Mid-thread reminder"


@pytest.mark.asyncio
@pytest.mark.skipif(not LIVE_KEY, reason="OPENBOT_LIVE_ANTHROPIC_KEY is not set")
async def test_live_the_second_call_of_a_turn_reads_the_prefix_back(monkeypatch):
    monkeypatch.setenv("ANTHROPIC_API_KEY", LIVE_KEY)
    monkeypatch.delenv("ANTHROPIC_BASE_URL", raising=False)
    usage = []
    original = httpx2.AsyncClient.send

    async def recorded(client, request, **kwargs):
        response = await original(client, request, **kwargs)
        if request.url.host != "api.anthropic.com":
            return response
        await response.aread()
        for line in response.text.splitlines():
            if line.startswith("data:"):
                event = json.loads(line[5:])
                if event.get("type") == "message_start":
                    usage.append(event["message"]["usage"])
        return response

    original_httpx = httpx.AsyncClient.send

    async def tool(client, request, **kwargs):
        if request.url.host != "openbot.test":
            return await original_httpx(client, request, **kwargs)
        return httpx.Response(200, json={"text": "Crates: 12 kg, 14 kg, 16 kg."}, request=request)

    monkeypatch.setattr(httpx2.AsyncClient, "send", recorded)
    monkeypatch.setattr(httpx.AsyncClient, "send", tool)
    monkeypatch.setenv("OPENBOT_TOOL_URL", TOOL_URL)
    body = weighing(content="Weigh crates 1 to 3 with the weigh tool, then tell me the total.")
    rules = "\n".join(
        f"Rule {n}: when asked about topic {n}, answer plainly, cite the tool you used, and never "
        "invent a figure the tools did not give you."
        for n in range(1, 301)
    )
    body["messages"][0]["content"] += f"\n{rules}\nRun {uuid4()}."
    events = await run(body)
    assert events[-1]["type"] == "RUN_FINISHED", events[-1]
    assert len(usage) >= 2, usage
    assert usage[0]["cache_creation_input_tokens"] > 5_000, usage
    assert usage[1]["cache_read_input_tokens"] > 5_000, usage
