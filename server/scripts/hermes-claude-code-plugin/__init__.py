"""Hermes model-provider plugin for Claude Code over ACP.

This is the internal-instance engine: the official Claude Code CLI runs as an ACP agent behind
`@agentclientprotocol/claude-agent-acp`. The account's login lives in `CLAUDE_CONFIG_DIR` and is
made by its owner with `claude auth login`; this plugin never reads it, copies it or puts it in an
environment variable.

The Claude Code native tools are deliberately unavailable. The only tools the agent may use are the
Bot's Platform MCP server, whose calls are already approved by the server (M3). A permission request
for anything else is denied and logged. File access through ACP is disabled for the same reason.

Everything here is a subclass of the public `agent.acp_client.ACPClient`; no Hermes core file is
patched.
"""

from __future__ import annotations

import contextlib
import errno
import getpass
import json
import logging
import os
import queue
import subprocess
import sys
import threading
import time
from collections import deque
from pathlib import Path
from types import SimpleNamespace
from typing import Any

from agent.acp_client import (
    ACPClient,
    _acp_supported,
    _completion_to_stream_chunks,
    _effective_timeout,
    _jsonrpc_error,
    _jsonrpc_result,
    _model_selection_request,
    _session_model_ids,
)
from providers import register_provider
from providers.base import ProviderProfile

from .policy import (
    CLEAN_ENV_KEYS,
    NATIVE_TOOL_DENIED,
    NATIVE_TOOL_NAMES,
    PLATFORM_MCP_NAME,
    format_prompt,
    permission_decision,
)

logger = logging.getLogger(__name__)

#: Our model names and the aliases claude-agent-acp 0.106.0 advertises from `session/new`.
#: Claude Code resolves `opus`/`sonnet`/`haiku` to the newest model of each family for the account;
#: the concrete `claude-*-5-5` id is not in its `availableModels`, so sending it made the adapter
#: silently use the session default. Keep this table small and explicit: an unknown id must fail
#: visibly rather than be guessed.
MODEL_ALIASES = {
    "claude-opus-5-5": "opus",
    "claude-sonnet-5-5": "sonnet",
    "claude-haiku-5-5": "haiku",
    "claude-opus-5": "opus",
    "claude-sonnet-5": "sonnet",
    "claude-haiku-5": "haiku",
    "claude-opus-5-5[1m]": "opus[1m]",
    "claude-sonnet-5-5[1m]": "sonnet[1m]",
}

#: The name this client gives every session, so the adapter asks the model for none (#479).
SESSION_TITLE = "Turno"
#: How long the naming may hold a turn. The adapter answers it locally, with no model call.
SET_TITLE_TIMEOUT_SECONDS = 2.0


def _log(entry: dict[str, Any]) -> None:
    print(json.dumps({"type": "hermes-claude-code", **entry}, ensure_ascii=True), file=sys.stderr, flush=True)


class ClaudeCodeACPClient(ACPClient):
    """ACP client with no native tools, one Platform MCP server and a clean child environment."""

    default_command = "claude-agent-acp"
    default_args: tuple[str, ...] = ()
    command_env_vars = ("HERMES_CLAUDE_CODE_ACP_COMMAND",)
    args_env_var = "HERMES_CLAUDE_CODE_ACP_ARGS"
    marker_base_url = "acp://claude-code"
    placeholder_model = "claude-code-acp"
    label = "Claude Code ACP"
    auth_required_hint = "Run `claude auth login` in the configured CLAUDE_CONFIG_DIR, then retry."

    def _clean_env(self) -> dict[str, str]:
        config_dir = (os.environ.get("CLAUDE_CONFIG_DIR") or "").strip()
        if not config_dir or not Path(config_dir).is_absolute():
            raise RuntimeError("CLAUDE_CONFIG_DIR must be an absolute directory.")
        config_path = Path(config_dir)
        if not config_path.is_dir():
            raise RuntimeError("CLAUDE_CONFIG_DIR is missing; the owner must sign in first.")
        if config_path.stat().st_mode & 0o077:
            raise RuntimeError("CLAUDE_CONFIG_DIR must be private (0700).")
        clean_home = (os.environ.get("HERMES_CLAUDE_CODE_HOME") or "").strip()
        if not clean_home:
            raise RuntimeError("HERMES_CLAUDE_CODE_HOME is required for the Claude Code child.")
        home_path = Path(clean_home)
        home_path.mkdir(parents=True, exist_ok=True, mode=0o700)
        with contextlib.suppress(OSError):
            home_path.chmod(0o700)
        executable = (os.environ.get("CLAUDE_CODE_EXECUTABLE") or "").strip()
        if not executable or not Path(executable).is_absolute():
            raise RuntimeError("CLAUDE_CODE_EXECUTABLE must be the absolute official Claude Code binary.")
        env = {key: value for key, value in os.environ.items() if key in CLEAN_ENV_KEYS and value}
        env["HOME"] = str(home_path)
        env["CLAUDE_CONFIG_DIR"] = str(config_path)
        env["CLAUDE_CODE_EXECUTABLE"] = executable
        env.setdefault("PATH", os.environ.get("PATH", ""))
        # macOS resolves the login Keychain by the account name. A gateway started without USER
        # (a service manager, a proof harness) would otherwise make the CLI report loggedIn:false.
        with contextlib.suppress(Exception):
            env.setdefault("USER", getpass.getuser())
        return env

    def _mcp_servers(self) -> list[dict[str, Any]]:
        url = (os.environ.get("OPENBOT_MCP_URL") or "").strip()
        token = (os.environ.get("OPENBOT_MCP_TOKEN") or "").strip()
        if not url or not token:
            raise RuntimeError("OPENBOT_MCP_URL and OPENBOT_MCP_TOKEN are required for Claude Code.")
        return [
            {
                "name": PLATFORM_MCP_NAME,
                "type": "http",
                "url": url,
                "headers": [{"name": "Authorization", "value": f"Bearer {token}"}],
            }
        ]

    def _initialize_params(self) -> dict[str, Any]:
        return {
            "protocolVersion": 1,
            # The ACP file bridge is another way to read or write files without a native tool.
            # The Bot's tools are the Platform MCP server, so both are off.
            "clientCapabilities": {"fs": {"readTextFile": False, "writeTextFile": False}},
            "clientInfo": {"name": "openbot-hermes", "title": "OpenBot Hermes", "version": "0.0.0"},
        }

    def _spawn(self) -> subprocess.Popen[str]:
        if _acp_supported(self._acp_command, self._acp_args) is False:
            preview = " ".join(self._acp_args[:3]) if self._acp_args else "(none)"
            raise RuntimeError(
                f"ACP transport not supported by '{self._acp_command}': `{preview}` is rejected. "
                + self.unsupported_transport_hint
            )
        try:
            from hermes_cli._subprocess_compat import windows_hide_flags

            proc = subprocess.Popen(
                [self._acp_command] + self._acp_args,
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                encoding="utf-8",
                errors="replace",
                bufsize=1,
                cwd=self._acp_cwd,
                env=self._clean_env(),
                creationflags=windows_hide_flags(),
            )
        except FileNotFoundError as exc:
            raise RuntimeError(
                f"Could not start {self.label} command '{self._acp_command}'. {self._missing_command_hint()}"
            ) from exc
        if proc.stdin is None or proc.stdout is None:
            proc.kill()
            raise RuntimeError(f"{self.label} process did not expose stdin/stdout pipes.")
        with self._active_process_lock:
            self._active_processes.add(proc)
        self.is_closed = False
        return proc

    @contextlib.contextmanager
    def _session(self, timeout_seconds: float, *, allow_file_requests: bool = True):
        """The public ACP session loop, with our initialize/session-new payloads."""
        proc = self._spawn()
        inbox: queue.Queue[dict[str, Any]] = queue.Queue()
        stderr_tail: deque[str] = deque(maxlen=40)

        def _decode(line: str) -> dict[str, Any]:
            try:
                return json.loads(line)
            except Exception:
                return {"raw": line.rstrip("\n")}

        def _pump(stream, sink) -> None:
            for line in stream or ():
                sink(line)

        threading.Thread(target=_pump, args=(proc.stdout, lambda line: inbox.put(_decode(line))), daemon=True).start()
        stderr_pump = threading.Thread(target=_pump, args=(proc.stderr, lambda line: stderr_tail.append(line.rstrip("\n"))), daemon=True)
        stderr_pump.start()
        request_ids = iter(range(1, 1 << 62))
        session_deadline = time.monotonic() + timeout_seconds

        def _request(method: str, params: dict[str, Any], *, text_parts: list[str] | None = None,
                     reasoning_parts: list[str] | None = None, timeout: float | None = None) -> Any:
            request_id = next(request_ids)
            try:
                proc.stdin.write(json.dumps({"jsonrpc": "2.0", "id": request_id, "method": method, "params": params}) + "\n")
                proc.stdin.flush()
            except OSError as exc:
                if not isinstance(exc, BrokenPipeError) and exc.errno != errno.EINVAL:
                    raise
                with contextlib.suppress(subprocess.TimeoutExpired):
                    proc.wait(timeout=5)
                if proc.poll() is None:
                    raise
            deadline = session_deadline if timeout is None else min(session_deadline, time.monotonic() + timeout)
            while time.monotonic() < deadline and proc.poll() is None:
                try:
                    msg = inbox.get(timeout=0.1)
                except queue.Empty:
                    continue
                if self._handle_server_message(
                    msg,
                    process=proc,
                    cwd=self._acp_cwd,
                    text_parts=text_parts,
                    reasoning_parts=reasoning_parts,
                    allow_file_requests=allow_file_requests,
                ) or msg.get("id") != request_id:
                    continue
                if "error" in msg:
                    raise RuntimeError(self._request_error(method, msg.get("error") or {}))
                return msg.get("result")
            if proc.poll() is not None:
                stderr_pump.join(timeout=1.0)
                stderr_text = "\n".join(stderr_tail).strip()
                if (vendor_error := self.early_exit_error(stderr_text)) is not None:
                    raise RuntimeError(vendor_error)
                raise RuntimeError(f"{self.label} process exited early: {stderr_text or f'exit code {proc.returncode}'}")
            raise TimeoutError(f"Timed out waiting for {self.label} response to {method}.")

        try:
            _request("initialize", self._initialize_params())
            mcp_servers = self._mcp_servers()
            native_tools = list(NATIVE_TOOL_NAMES)
            _log(
                {
                    "event": "session_new",
                    "nativeToolsDisabled": True,
                    "tools": [],
                    "disallowedTools": native_tools,
                    "strictMcpConfig": True,
                    "mcpServers": [server["name"] for server in mcp_servers],
                }
            )
            session = _request(
                "session/new",
                {
                    "cwd": self._acp_cwd,
                    "mcpServers": mcp_servers,
                    "_meta": {
                        "claudeCode": {
                            "options": {
                                # The SDK's built-in tools are the native Claude Code tools. With
                                # none offered, the only tools are the MCP servers above.
                                "tools": [],
                                # Belt and braces for a model or adapter that still asks for one.
                                "disallowedTools": native_tools,
                                # Ignore project/user plugins and MCP configs. The dedicated HOME
                                # otherwise picks up Claude's Desktop Commander MCP, which carries
                                # a shell tool; only the Platform MCP may be mounted.
                                "strictMcpConfig": True,
                                "allowDangerouslySkipPermissions": False,
                            }
                        }
                    },
                },
            ) or {}
            if not str(session.get("sessionId") or "").strip():
                raise RuntimeError(f"{self.label} did not return a sessionId.")
            # A session the client named is one the adapter does not ask the model to name, and it asks
            # once per session: one extra request for every message. Nothing shows this name (#479).
            # An adapter that refuses or does not answer costs the saving and never the turn.
            try:
                _request(
                    "session/set_title",
                    {"sessionId": str(session["sessionId"]), "title": SESSION_TITLE},
                    timeout=SET_TITLE_TIMEOUT_SECONDS,
                )
            except (RuntimeError, TimeoutError) as exc:
                _log({"event": "session_set_title_failed", "error": str(exc)[:200]})
            yield session, _request
        finally:
            self._release_process(proc)

    def _requested_model(self, model: str | None) -> str:
        """Our model id as the alias this adapter actually advertises."""
        value = str(model or "").strip()
        return MODEL_ALIASES.get(value, value)

    def _run_prompt(self, prompt_text: str, *, timeout_seconds: float, model: str | None = None) -> tuple[str, str]:
        """Run one prompt, refusing an unknown model instead of silently using the default.

        The base client logs a warning and continues on the session default. For this provider the
        model is an operator setting: a wrong id would quietly spend the account's quota on a
        different model, so it is a hard error before the prompt is sent.
        """
        requested = self._requested_model(model)
        with self._session(timeout_seconds) as (session, _request):
            session_id = str(session.get("sessionId") or "").strip()
            if requested and requested != self.placeholder_model:
                available = _session_model_ids(session, self.model_entry_disabled)
                if available and requested not in available:
                    raise RuntimeError(
                        f"{self.label} does not offer model {model!r} "
                        f"(mapped to {requested!r}); available: {', '.join(available)}."
                    )
                selection = _model_selection_request(
                    session,
                    requested,
                    placeholder=self.placeholder_model,
                    disabled=self.model_entry_disabled,
                )
                if selection is None:
                    raise RuntimeError(
                        f"{self.label} could not select model {model!r} "
                        f"(mapped to {requested!r}); available: {', '.join(available) or '(none advertised)'}."
                    )
                if not available:
                    logger.warning(
                        "%s advertised no model list; sending %r without verification.",
                        self.label,
                        requested,
                    )
                _request(*selection)
            text_parts: list[str] = []
            reasoning_parts: list[str] = []
            prompt = {"sessionId": session_id, "prompt": [{"type": "text", "text": prompt_text}]}
            _request("session/prompt", prompt, text_parts=text_parts, reasoning_parts=reasoning_parts)
            return "".join(text_parts), "".join(reasoning_parts)

    def _handle_server_message(
        self,
        msg: dict[str, Any],
        *,
        process: subprocess.Popen[str],
        cwd: str,
        text_parts: list[str] | None,
        reasoning_parts: list[str] | None,
        allow_file_requests: bool = True,
    ) -> bool:
        method = msg.get("method")
        if not isinstance(method, str):
            return False
        if method == "session/request_permission":
            self._answer_permission(msg, process)
            return True
        if method in ("fs/read_text_file", "fs/write_text_file"):
            # The native file tools are disabled; the ACP file bridge would be the same access
            # without a tool name, so it is refused rather than silently allowed.
            _log({"event": "file_denied", "method": method})
            if process.stdin is not None:
                process.stdin.write(json.dumps(_jsonrpc_error(msg.get("id"), -32601, NATIVE_TOOL_DENIED)) + "\n")
                process.stdin.flush()
            return True
        return super()._handle_server_message(
            msg,
            process=process,
            cwd=cwd,
            text_parts=text_parts,
            reasoning_parts=reasoning_parts,
            allow_file_requests=allow_file_requests,
        )

    def _answer_permission(self, msg: dict[str, Any], process: subprocess.Popen[str]) -> None:
        params = msg.get("params") if isinstance(msg.get("params"), dict) else {}
        allowed, option_id = permission_decision(params)
        tool_call = params.get("toolCall") if isinstance(params.get("toolCall"), dict) else {}
        tool_name = str(tool_call.get("toolName") or tool_call.get("title") or "").strip()
        meta = tool_call.get("_meta") if isinstance(tool_call.get("_meta"), dict) else {}
        claude = meta.get("claudeCode") if isinstance(meta.get("claudeCode"), dict) else {}
        mcp = claude.get("mcpServer") if isinstance(claude.get("mcpServer"), dict) else {}
        _log(
            {
                "event": "permission",
                "tool": tool_name,
                "mcpServer": str(mcp.get("name") or ""),
                "allowed": allowed,
                "option": option_id,
            }
        )
        if option_id:
            result = {"outcome": {"outcome": "selected", "optionId": option_id}}
        else:
            result = {"outcome": {"outcome": "cancelled"}}
        if process.stdin is not None:
            process.stdin.write(json.dumps(_jsonrpc_result(msg.get("id"), result)) + "\n")
            process.stdin.flush()

    def _create_chat_completion(
        self,
        *,
        model: str | None = None,
        messages: list[dict[str, Any]] | None = None,
        timeout: float | None = None,
        tools: list[dict[str, Any]] | None = None,
        tool_choice: Any = None,
        stream: bool = False,
        **_,
    ) -> Any:
        prompt_text = format_prompt(messages or [])
        response_text, reasoning = self._run_prompt(
            prompt_text,
            timeout_seconds=_effective_timeout(timeout),
            model=model,
        )
        message = SimpleNamespace(
            content=response_text,
            # The agent uses the Platform MCP server directly; there is no OpenAI tool-call frame
            # to hand back to Hermes.
            tool_calls=[],
            reasoning=reasoning or None,
            reasoning_content=reasoning or None,
            reasoning_details=None,
        )
        completion = SimpleNamespace(
            choices=[SimpleNamespace(message=message, finish_reason="stop")],
            usage=SimpleNamespace(
                prompt_tokens=0,
                completion_tokens=0,
                total_tokens=0,
                prompt_tokens_details=SimpleNamespace(cached_tokens=0),
            ),
            model=model or self.placeholder_model,
        )
        return _completion_to_stream_chunks(completion) if stream else completion


class ClaudeCodeProfile(ProviderProfile):
    """The provider row: external process, own login, no Hermes credential borrowing."""

    def create_client(self, **client_kwargs: Any) -> ClaudeCodeACPClient:
        return ClaudeCodeACPClient(**client_kwargs)

    def fetch_models(self, *, api_key: str | None = None, base_url: str | None = None, timeout: float = 8.0) -> list[str] | None:
        client = ClaudeCodeACPClient(api_key=None, base_url=self.base_url)
        try:
            return client.list_models(timeout_seconds=timeout)
        except Exception as exc:  # a missing login must not hide the fallback list
            logger.debug("fetch_models(claude-code-acp): %s", exc)
            return None
        finally:
            client.close()


claude_code_acp = ClaudeCodeProfile(
    name="claude-code-acp",
    # `claude-code` is already an alias of the native Anthropic profile; a distinct id keeps the
    # native credential path from being selected by accident.
    aliases=("claude-code-internal",),
    api_mode="chat_completions",
    display_name="Claude Code (internal)",
    description="The official Claude Code CLI over ACP. Internal instances only.",
    signup_url="https://claude.com/claude-code",
    env_vars=(
        "HERMES_CLAUDE_CODE_ACP_COMMAND",
        "HERMES_CLAUDE_CODE_ACP_ARGS",
        "CLAUDE_CONFIG_DIR",
        "CLAUDE_CODE_EXECUTABLE",
        "OPENBOT_MCP_URL",
        "OPENBOT_MCP_TOKEN",
    ),
    auth_type="external_process",
    process_command="claude-agent-acp",
    process_args=(),
    process_command_env_vars=("HERMES_CLAUDE_CODE_ACP_COMMAND",),
    process_args_env_var="HERMES_CLAUDE_CODE_ACP_ARGS",
    # Aliases are what claude-agent-acp advertises; concrete claude-*-5-5 ids made it fall back
    # to the session default with only a warning.
    fallback_models=("opus", "sonnet", "haiku"),
    # The runtime needs a non-empty endpoint to take the explicit external-process path; without
    # it Hermes falls through to the HTTP router and reports "no credentials" for this provider.
    base_url="acp://claude-code",
    supports_model_listing=True,
)

register_provider(claude_code_acp)
