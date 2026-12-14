"""Pure policy for the Antigravity ACP provider. Standard library only.

Kept out of ``__init__.py`` so the safety rules and the child environment can be tested without
importing Hermes, ``openai`` or a real Google account.
"""

from __future__ import annotations

import os
from typing import Any

PLATFORM_MCP_NAME = "plataforma"
NATIVE_TOOL_DENIED = "Antigravity native tools are disabled for this Bot."
#: Names an ACP permission request may use for a Platform MCP call.
PLATFORM_TOOL_PREFIXES = ("mcp__plataforma__", "plataforma__", "plataforma/")

#: The only environment a plan child may inherit. No Google, Anthropic or OpenAI credential is
#: forwarded; the account's login lives in its own folders.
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
        "USER",
        "NO_COLOR",
        "SSL_CERT_FILE",
        "SSL_CERT_DIR",
        "HTTPS_PROXY",
        "HTTP_PROXY",
        "NO_PROXY",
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
    """A plain transcript for the coding agent; tool results stay in the Platform's transcript."""
    roles = {"system": "System", "user": "User", "assistant": "Assistant"}
    sections: list[str] = []
    for message in messages or []:
        if not isinstance(message, dict):
            continue
        role = str(message.get("role") or "").strip().lower()
        if role not in roles:
            continue
        text = _message_text(message.get("content"))
        if text:
            sections.append(f"{roles[role]}:\n{text}")
    sections.append("Continue from the latest user request.")
    return "\n\n".join(sections)


def _tool_name(params: dict[str, Any]) -> tuple[str, str]:
    tool_call = params.get("toolCall") if isinstance(params.get("toolCall"), dict) else {}
    name = str(tool_call.get("toolName") or tool_call.get("title") or "").strip()
    meta = tool_call.get("_meta") if isinstance(tool_call.get("_meta"), dict) else {}
    mcp = meta.get("mcpServer") if isinstance(meta.get("mcpServer"), dict) else {}
    server = str(mcp.get("name") or "").strip()
    return name, server


def permission_decision(params: dict[str, Any]) -> tuple[bool, str | None]:
    """Whether a permission request is for the Platform MCP, and the option to select.

    A native tool is always denied. The option id is chosen from the request's own list, so the
    adapter receives a selection it offered instead of an invented one.
    """
    tool_name, server = _tool_name(params)
    allowed = server == PLATFORM_MCP_NAME or any(
        tool_name.startswith(prefix) for prefix in PLATFORM_TOOL_PREFIXES
    )
    options = params.get("options") if isinstance(params.get("options"), list) else []
    ids = [
        str(option.get("optionId") or option.get("id") or "")
        for option in options
        if isinstance(option, dict)
    ]
    if not allowed:
        denied = next((item for item in ids if "reject" in item or "deny" in item), None)
        return False, denied
    allowed_id = next(
        (item for item in ids if "allow" in item or "proceed" in item),
        None,
    )
    return True, allowed_id


def acp_args(
    base: list[str] | tuple[str, ...] | None,
    app_data_dir: str,
    gemini_dir: str,
) -> list[str]:
    """The argv tail for this account, without duplicating flags an operator already passed."""
    args = [str(item) for item in (base or [])]
    if not args:
        args = ["acp"]
    if "--app-data-dir" not in args and "--app_data_dir" not in args:
        args.extend(["--app-data-dir", app_data_dir])
    if "--gemini-dir" not in args and "--gemini_dir" not in args:
        args.extend(["--gemini-dir", gemini_dir])
    return args


def clean_env(
    environ: dict[str, str] | os._Environ[str],
    *,
    home: str,
    app_data_dir: str,
    gemini_dir: str,
) -> dict[str, str]:
    """One account's child environment: no keychain bridge, no provider keys, no operator HOME."""
    env = {
        key: value
        for key, value in environ.items()
        if key in CLEAN_ENV_KEYS and isinstance(value, str) and value
    }
    env["HOME"] = home
    env["GEMINI_HOME"] = gemini_dir
    env["ANTIGRAVITY_EXECUTABLE_DATA_DIR"] = app_data_dir
    env["ANTIGRAVITY_SIDECAR_APP_DATA_DIR"] = app_data_dir
    env.setdefault("PATH", "/usr/bin:/bin:/usr/local/bin")
    return env
