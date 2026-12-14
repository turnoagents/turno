"""Pure policy tests for the Antigravity ACP provider. No Hermes, no Google, no network."""

from __future__ import annotations

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))

from policy import (  # noqa: E402
    acp_args,
    clean_env,
    format_prompt,
    permission_decision,
)


def test_native_tool_is_denied() -> None:
    allowed, option = permission_decision(
        {
            "toolCall": {"toolName": "run_command"},
            "options": [
                {"optionId": "allow_once", "name": "Allow"},
                {"optionId": "reject_once", "name": "Deny"},
            ],
        }
    )
    assert not allowed
    assert option == "reject_once"


def test_platform_mcp_is_allowed_by_server_or_prefix() -> None:
    allowed, option = permission_decision(
        {
            "toolCall": {
                "toolName": "search",
                "_meta": {"mcpServer": {"name": "plataforma"}},
            },
            "options": [{"optionId": "allow_once"}],
        }
    )
    assert allowed
    assert option == "allow_once"
    assert permission_decision(
        {"toolCall": {"toolName": "mcp__plataforma__search"}, "options": [{"optionId": "proceed"}]}
    ) == (True, "proceed")


def test_acp_args_adds_the_account_folders_once() -> None:
    assert acp_args(["acp"], "../app", "/a/gemini") == [
        "acp",
        "--app-data-dir",
        "../app",
        "--gemini-dir",
        "/a/gemini",
    ]
    assert acp_args(
        ["acp", "--app-data-dir", "/x", "--gemini-dir", "/y"], "/a/app", "/a/gemini"
    ) == ["acp", "--app-data-dir", "/x", "--gemini-dir", "/y"]


def test_clean_env_never_carries_a_provider_key_or_the_real_home() -> None:
    env = clean_env(
        {
            "PATH": "/usr/bin",
            "HOME": "/Users/somebody",
            "GEMINI_API_KEY": "secret",
            "GOOGLE_API_KEY": "secret",
            "OPENAI_API_KEY": "secret",
            "LANG": "pt_BR.UTF-8",
        },
        home="/accounts/a/home",
        app_data_dir="/accounts/a/app",
        gemini_dir="/accounts/a/gemini",
    )
    assert env["HOME"] == "/accounts/a/home"
    assert env["GEMINI_HOME"] == "/accounts/a/gemini"
    assert env["ANTIGRAVITY_EXECUTABLE_DATA_DIR"] == "/accounts/a/app"
    assert "GEMINI_API_KEY" not in env
    assert "GOOGLE_API_KEY" not in env
    assert "OPENAI_API_KEY" not in env


def test_prompt_has_the_conversation_and_no_tool_call_protocol() -> None:
    prompt = format_prompt(
        [
            {"role": "system", "content": "Seja breve."},
            {"role": "user", "content": "Oi"},
            {"role": "tool", "content": "ignored"},
        ]
    )
    assert "System:\nSeja breve." in prompt
    assert "User:\nOi" in prompt
    assert "ignored" not in prompt
    assert "<tool_call>" not in prompt


if __name__ == "__main__":
    test_native_tool_is_denied()
    test_platform_mcp_is_allowed_by_server_or_prefix()
    test_acp_args_adds_the_account_folders_once()
    test_clean_env_never_carries_a_provider_key_or_the_real_home()
    test_prompt_has_the_conversation_and_no_tool_call_protocol()
    print("ok")
