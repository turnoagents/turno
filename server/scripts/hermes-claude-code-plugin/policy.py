"""Pure policy for the internal Claude Code ACP provider. Standard library only.

Keeping this out of `__init__.py` lets the policy be tested without importing Hermes, `openai` or
spawning an agent. The hard rule is here: a native Claude Code tool is denied; only the Bot's
Platform MCP server is allowed.
"""

from __future__ import annotations

from typing import Any

PLATFORM_MCP_NAME = "plataforma"
NATIVE_TOOL_DENIED = "Claude Code native tools are disabled for this Bot."
#: Claude Code's native tools. The session starts with `tools: []` and also disallows these names,
#: so a permission request for one is a bug, not the main fence.
NATIVE_TOOL_NAMES = (
    "Bash",
    # Windows native Claude Code exposes PowerShell when Git Bash is absent; Monitor runs a
    # command in the background through the same shell permission. Both must be denied even
    # though `tools: []` already turns the built-in set off.
    "PowerShell",
    "Monitor",
    "Edit",
    "Write",
    "Read",
    "WebFetch",
    "WebSearch",
    "NotebookEdit",
    "Task",
    "Agent",
    "Skill",
    "Workflow",
    "EnterWorktree",
    "ExitWorktree",
    "TodoWrite",
    "Glob",
    "Grep",
    "LS",
    "ExitPlanMode",
)

#: The only environment a Claude Code child may inherit. Credentials are deliberately absent.
CLEAN_ENV_KEYS = frozenset(
    {
        "PATH",
        "LANG",
        "LC_ALL",
        "LC_CTYPE",
        "TMPDIR",
        "TEMP",
        "TMP",
        "TERM",
        # macOS reads the login Keychain by the account name; without it the CLI reports
        # loggedIn:false even though the dedicated HOME's Keychains link is correct.
        "USER",
        "NO_COLOR",
        "CLAUDE_CONFIG_DIR",
        "CLAUDE_CODE_EXECUTABLE",
        "HTTPS_PROXY",
        "HTTP_PROXY",
        "NO_PROXY",
        "SSL_CERT_FILE",
        "SSL_CERT_DIR",
    }
)


def _message_text(content: Any) -> str:
    if content is None:
        return ""
    if isinstance(content, str):
        return content.strip()
    if isinstance(content, dict):
        return str(content.get("text") or content.get("content") or "").strip()
    if isinstance(content, list):
        parts: list[str] = []
        for item in content:
            if isinstance(item, str):
                parts.append(item)
            elif isinstance(item, dict) and isinstance(item.get("text"), str):
                parts.append(item["text"])
        return "\n".join(parts).strip()
    return str(content).strip()


def format_prompt(messages: list[dict[str, Any]]) -> str:
    """A plain transcript for a coding agent. No `<tool_call>` preamble and no OpenAI tool bridge.

    The agent has its own tools and the Platform MCP server; Hermes's tool-call text format is for
    models that do not, and asking Claude Code to emit it would fight the ACP transport.
    """
    roles = {"system": "System", "user": "User", "assistant": "Assistant"}
    sections: list[str] = []
    for message in messages or []:
        if not isinstance(message, dict):
            continue
        role = str(message.get("role") or "").strip().lower()
        if role not in roles:
            # Tool results belong to the Platform's transcript, not to a fresh Claude Code turn.
            continue
        text = _message_text(message.get("content"))
        if text:
            sections.append(f"{roles[role]}:\n{text}")
    sections.append("Continue from the latest user request.")
    return "\n\n".join(sections)


def permission_decision(params: dict[str, Any]) -> tuple[bool, str | None]:
    """Whether a permission request is for the Platform MCP, and the option to select.

    A native tool is always denied. The option id is chosen from the request's own list so the
    adapter receives a selection it offered, rather than an invented one.
    """
    tool_call = params.get("toolCall") if isinstance(params.get("toolCall"), dict) else {}
    tool_name = str(tool_call.get("toolName") or tool_call.get("title") or "").strip()
    meta = tool_call.get("_meta") if isinstance(tool_call.get("_meta"), dict) else {}
    claude = meta.get("claudeCode") if isinstance(meta.get("claudeCode"), dict) else {}
    mcp = claude.get("mcpServer") if isinstance(claude.get("mcpServer"), dict) else {}
    mcp_name = str(mcp.get("name") or "").strip()
    allowed = mcp_name == PLATFORM_MCP_NAME or tool_name.startswith(
        f"mcp__{PLATFORM_MCP_NAME}__"
    )
    wanted = ("allow_once", "allow_always") if allowed else ("reject_once", "reject_always")
    options = params.get("options") if isinstance(params.get("options"), list) else []
    for kind in wanted:
        for option in options:
            if isinstance(option, dict) and str(option.get("kind") or "") == kind:
                option_id = str(option.get("optionId") or "").strip()
                if option_id:
                    return allowed, option_id
    return allowed, None
