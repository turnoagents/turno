"""A long thread keeps the plan the Bot wrote early, condensed into the replay.

The replay is one prompt under REPLAY_BUDGET_TOKENS. Past it, the oldest messages used to be left
out whole — the Bot's own words with them, including a plan written in its first turn and a
decision from an earlier turn. The replay now condenses what it leaves out: every message the
person and the Bot wrote, in order, cut to its start, with the tools called between them named and
counted, and their results left out.
"""

import json
import sys
from pathlib import Path

from ag_ui.core import RunAgentInput

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from src.replay import (
    REPLAY_BUDGET_TOKENS,
    clear_trigger_for,
    conversation_content,
    estimated_tokens,
    replay_budget,
)

STEPS = 100
BATCH = 3
FIRST_REQUEST = "FIRST_REQUEST: go through every open ticket and file a summary for each."
LATEST_REQUEST = "LATEST_REQUEST: carry on, and do the billing ones too."
PLAN = (
    "PLAN_MARKER: I'll read every open ticket in batches of three, group them by product, and "
    "file one summary per product, the billing ones last."
)
EARLIER_DECISION = "EARLIER_DECISION_MARKER: the person said to leave the archived tickets alone."


def result(number, size):
    """One read's result: a page of records, marked at both ends so a cut shows."""
    rows = [
        {"id": f"ticket-{number}-{row}", "subject": f"Ticket {row}", "body": "x" * 300}
        for row in range(size // 360)
    ]
    return f"RESULT_{number:03d}_HEAD " + json.dumps(rows) + f" RESULT_{number:03d}_TAIL"


def long_thread(result_size):
    messages = [
        {"id": "first", "role": "user", "content": FIRST_REQUEST},
        {"id": "first-answer", "role": "assistant", "content": f"Started on the tickets. {EARLIER_DECISION}"},
        {"id": "plan", "role": "assistant", "content": PLAN},
    ]
    number = 0
    for step in range(STEPS):
        calls = []
        for _ in range(BATCH):
            calls.append(
                {
                    "id": f"call-{number:03d}",
                    "type": "function",
                    "function": {"name": "tickets_read", "arguments": json.dumps({"n": number})},
                }
            )
            number += 1
        messages.append({"id": f"step-{step}", "role": "assistant", "content": "", "toolCalls": calls})
        for call in calls:
            messages.append(
                {
                    "id": f"tool-{call['id']}",
                    "role": "tool",
                    "toolCallId": call["id"],
                    "content": result(int(call["id"][5:]), result_size),
                }
            )
    messages.append({"id": "latest", "role": "user", "content": LATEST_REQUEST})
    messages.append({"id": "latest-answer", "role": "assistant", "content": "On it."})
    return RunAgentInput.model_validate(
        {
            "threadId": "thread-long",
            "runId": "run-long",
            "state": {},
            "messages": messages,
            "tools": [],
            "context": [],
            "forwardedProps": {},
        }
    ).messages


def test_a_model_with_a_1m_window_replays_no_more_than_a_200k_one():
    """A 1M window does not make every step of a long run send more.

    FOUND ON OPENBOT CLOUD: the budget followed the window up to Claude Code's 400K `auto` window, so
    a long run on a 1M model sent about 240,000 tokens and more on every step. Every engine now makes
    room at 150,000 input tokens, Anthropic's default compaction trigger, whatever the window
    (shared/context-window.ts), so a thread of about 180,000 tokens as the replay estimates it is cut
    on a 1M window just as on an unknown one: the oldest results go first.
    """
    assert clear_trigger_for(1_000_000) == 150_000
    assert clear_trigger_for(200_000) == 150_000
    assert (
        replay_budget(None)
        == replay_budget(200_000)
        == replay_budget(1_000_000)
        == REPLAY_BUDGET_TOKENS
    )

    messages = long_thread(6_000)
    cut = next(index for index, message in enumerate(messages) if message.id == "step-18")
    # A replay always ends with the turn being answered: that is what is kept whatever it costs.
    thread = messages[:cut] + messages[-2:]
    assert sum(len(message.content or "") for message in thread) / 1.5 > 150_000

    def text_of(content):
        return "\n".join(block["text"] for block in content if block["type"] == "text")

    unknown = text_of(conversation_content(thread))
    large = text_of(conversation_content(thread, budget=replay_budget(1_000_000)))

    assert "RESULT_000_HEAD" not in unknown, "on an unknown window the oldest results are cleared"
    assert "RESULT_000_HEAD" not in large, "on a 1M window the oldest results are cut too"
    # The newest results are still there, and the replay is bounded by the same budget.
    assert "RESULT_053_HEAD" in large
    assert estimated_tokens(conversation_content(thread, budget=replay_budget(1_000_000))) <= (
        replay_budget(1_000_000)
    )


def test_a_plan_written_early_in_a_long_turn_survives_a_replay_past_the_budget():
    messages = long_thread(6_000)
    total = STEPS * BATCH
    # Over the budget many times, or the test would prove nothing.
    assert sum(len(message.content or "") for message in messages) > 10 * REPLAY_BUDGET_TOKENS

    content = conversation_content(messages)
    text = "\n".join(block["text"] for block in content if block["type"] == "text")

    assert PLAN in text, "the plan written in the first turn is still there"
    assert EARLIER_DECISION in text, "and what an earlier turn settled"
    assert estimated_tokens(content) <= REPLAY_BUDGET_TOKENS
    assert FIRST_REQUEST in text and LATEST_REQUEST in text
    # The steps left out are said to be done, and named, so none is done again.
    assert "tickets_read" in text
    assert "Those steps were already taken: do not take them again." in text
    assert "never repeat a step that sent, wrote or changed something" in text
    # A left-out step's result is not shown; the newest steps, after the replay start, are.
    assert "RESULT_000_HEAD" not in text
    assert f"RESULT_{total - 1:03d}_HEAD" in text
