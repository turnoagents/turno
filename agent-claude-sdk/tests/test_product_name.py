"""A Bot in a package that is not called OpenBot does not say OpenBot.

This harness writes a few of its own sentences: the one a person reads when Claude Code never
started, the note that keeps its file-reading tool to its own saved results, and the refusal Claude
Code shows for a tool this deployment did not offer. It builds them in its own process and never
hears the deployment's `product_name` — the server brands what it sends, and cannot reach these — so
each one is worded for the app rather than for the upstream name.

Read here is the text itself: the constants and the hook's own answer, not the source.
"""

import asyncio
import sys
from pathlib import Path

from ag_ui.core import RunAgentInput

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from src.adapter import READ_TOOL_NOTE, START_FAILED, OpenBotClaudeAgentAdapter

# The names a deployment can carry instead. The harness has no way to learn either, so it must say
# neither: an upstream name is wrong for a package that renamed the product, and a package's own
# name would be wrong for the next one.
PRODUCT_NAMES = ("OpenBot", "Turno")


def test_its_own_sentences_name_no_product():
    for sentence in (START_FAILED, READ_TOOL_NOTE):
        for name in PRODUCT_NAMES:
            assert name not in sentence, (name, sentence)


def test_the_refusal_names_no_product():
    adapter = OpenBotClaudeAgentAdapter(name="refusal", model_only=True)
    request = RunAgentInput.model_validate(
        {
            "threadId": "thread",
            "runId": "run",
            "state": {},
            "messages": [{"id": "user", "role": "user", "content": "Read the policy"}],
            "tools": [
                {
                    "name": "knowledge_search",
                    "description": "Search granted sources",
                    "parameters": {"type": "object", "properties": {}},
                }
            ],
        }
    )

    async def scenario():
        options = adapter.build_options(request, request.thread_id)
        check = options.hooks["PreToolUse"][0].hooks[0]
        refusal = await check({"tool_name": "Bash"}, "blocked", {})
        assert refusal["hookSpecificOutput"]["permissionDecision"] == "deny"
        reason = refusal["hookSpecificOutput"]["permissionDecisionReason"]
        for name in PRODUCT_NAMES:
            assert name not in reason, (name, reason)
        await adapter.shutdown()

    asyncio.run(scenario())
