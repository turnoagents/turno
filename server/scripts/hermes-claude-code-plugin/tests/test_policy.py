"""Pure-policy test for the Claude Code ACP plugin. Standard library only."""

import importlib.util
from pathlib import Path

POLICY = Path(__file__).resolve().parents[1] / "policy.py"
spec = importlib.util.spec_from_file_location("openbot_claude_code_policy", POLICY)
if spec is None or spec.loader is None:
    raise SystemExit("could not load policy.py")
policy = importlib.util.module_from_spec(spec)
spec.loader.exec_module(policy)


def options(allow: str, reject: str):
    return [
        {"optionId": allow, "name": "Allow", "kind": "allow_once"},
        {"optionId": reject, "name": "Reject", "kind": "reject_once"},
    ]


native = policy.permission_decision(
    {
        "toolCall": {"toolName": "Bash", "title": "Run a command"},
        "options": options("allow-native", "reject-native"),
    }
)
assert native == (False, "reject-native"), native

mcp_by_tool = policy.permission_decision(
    {
        "toolCall": {"toolName": "mcp__plataforma__register_followup"},
        "options": options("allow-mcp", "reject-mcp"),
    }
)
assert mcp_by_tool == (True, "allow-mcp"), mcp_by_tool

mcp_by_meta = policy.permission_decision(
    {
        "toolCall": {
            "toolName": "some_tool",
            "_meta": {"claudeCode": {"mcpServer": {"name": "plataforma"}}},
        },
        "options": options("allow-meta", "reject-meta"),
    }
)
assert mcp_by_meta == (True, "allow-meta"), mcp_by_meta

unknown = policy.permission_decision(
    {
        "toolCall": {"toolName": "mcp__other__tool"},
        "options": options("allow-other", "reject-other"),
    }
)
assert unknown == (False, "reject-other"), unknown

no_option = policy.permission_decision({"toolCall": {"toolName": "Bash"}, "options": []})
assert no_option == (False, None), no_option

prompt = policy.format_prompt(
    [
        {"role": "system", "content": "Be brief."},
        {"role": "user", "content": "hello"},
        {"role": "tool", "content": "tool output must not leak"},
        {"role": "assistant", "content": [{"type": "text", "text": "I will."}]},
    ]
)
assert "Be brief." in prompt and "hello" in prompt and "I will." in prompt
assert "<tool_call>" not in prompt
assert "tool output must not leak" not in prompt

for forbidden in ("ANTHROPIC_API_KEY", "ANTHROPIC_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_BASE_URL"):
    assert forbidden not in policy.CLEAN_ENV_KEYS, forbidden
for required in ("PATH", "USER", "CLAUDE_CONFIG_DIR", "CLAUDE_CODE_EXECUTABLE"):
    assert required in policy.CLEAN_ENV_KEYS, required
for required in ("Bash", "PowerShell", "Monitor", "Agent", "Skill", "Workflow"):
    assert required in policy.NATIVE_TOOL_NAMES, required

print("ok")
