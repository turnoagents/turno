"""A ChatGPT plan's prompt cache on the LangGraph engine (#805 / upstream #3262).

Every call in a conversation on a signed-in ChatGPT plan must carry a deterministic `session_id`
and matching `prompt_cache_key` derived from the conversation's `thread_id` (never the raw thread
id), and a different conversation must receive a different session.
"""

import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from src import prompt_cache


def test_prompt_cache_key_is_deterministic_per_thread_and_hides_raw_id():
    thread_a = "thread-secret-alpha-123"
    thread_b = "thread-secret-beta-456"

    key_a1 = prompt_cache.prompt_cache_key(thread_a)
    key_a2 = prompt_cache.prompt_cache_key(thread_a)
    key_b = prompt_cache.prompt_cache_key(thread_b)

    assert key_a1 == key_a2
    assert key_a1 != key_b
    assert key_a1.startswith("openbot-")
    assert thread_a not in key_a1
    assert thread_b not in key_b


@pytest.mark.asyncio
async def test_chatgpt_plan_sends_one_session_id_and_prompt_cache_key_per_conversation(
    monkeypatch, tmp_path
):
    from test_model_choice import (
        CodexBackend,
        PLAN_LISTING,
        TOKEN,
        finished,
        run,
        run_body,
    )
    from test_provider_boundaries import _write_synthetic_chatgpt_store

    auth_file = tmp_path / "chatgpt-auth.json"
    _write_synthetic_chatgpt_store(auth_file)
    monkeypatch.setenv("CHATGPT_AUTH_FILE", str(auth_file))
    monkeypatch.setenv("MANAGED_AGENT_TOKEN", TOKEN)
    backend = CodexBackend(PLAN_LISTING).install(monkeypatch)

    first = run_body(model={"model": "gpt-5.6-sol"}, content="First turn.")
    thread_a = first["threadId"]
    finished(await run(first))

    second = {**first, "runId": "run-2", "messages": [*first["messages"], {"id": "u2", "role": "user", "content": "Second turn."}]}
    finished(await run(second))

    other = run_body(model={"model": "gpt-5.6-sol"}, content="Another conversation.")
    thread_b = other["threadId"]
    finished(await run(other))

    assert len(backend.answers) == 3
    key_a = prompt_cache.prompt_cache_key(thread_a)
    key_b = prompt_cache.prompt_cache_key(thread_b)
    assert key_a != key_b

    for answer in backend.answers[:2]:
        assert answer["headers"].get("session-id") == key_a
        assert answer["body"].get("prompt_cache_key") == key_a
        assert thread_a not in json.dumps(answer)

    assert backend.answers[2]["headers"].get("session-id") == key_b
    assert backend.answers[2]["body"].get("prompt_cache_key") == key_b
