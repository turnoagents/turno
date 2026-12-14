"""Hermes model-provider plugin for Google Antigravity over ACP.

The official Antigravity CLI (`antigravity acp`) is the agent. Each Bot runs one named account's
login, in that account's own `HOME`, `--app-data-dir` and `--gemini-dir`; this plugin never reads
the token and never falls back to the operator's Keychain. The only tool the agent may use is the
Bot's Platform MCP server; a native Antigravity tool is denied and logged.

Nothing in Hermes core is patched: the class is a subclass of the public
`agent.acp_client.ACPClient`, and the safety rules are the pure functions in `policy.py`.
"""

from __future__ import annotations

import contextlib
import errno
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
    _jsonrpc_result,
    _model_selection_request,
    _session_model_ids,
)
from providers import register_provider
from providers.base import ProviderProfile

from .policy import (
    PLATFORM_MCP_NAME,
    acp_args,
    clean_env,
    permission_decision,
)

logger = logging.getLogger(__name__)


def _log(entry: dict[str, Any]) -> None:
    print(json.dumps({"type": "hermes-antigravity", **entry}, ensure_ascii=True), file=sys.stderr, flush=True)


class AntigravityACPClient(ACPClient):
    """ACP client with one Platform MCP server and no ambient Google credential."""

    default_command = "antigravity"
    default_args: tuple[str, ...] = ("acp",)
    command_env_vars = ("HERMES_ANTIGRAVITY_COMMAND",)
    args_env_var = "HERMES_ANTIGRAVITY_ARGS"
    marker_base_url = "acp://antigravity"
    placeholder_model = "antigravity-plan"
    label = "Antigravity ACP"
    auth_required_hint = "A conta do Antigravity não está conectada; conecte-a em Contas de IA."

    def _resolve_args(self) -> list[str]:
        base = super()._resolve_args()
        gemini = (os.environ.get("HERMES_ANTIGRAVITY_GEMINI_DIR") or "").strip()
        if gemini:
            # The CLI's language server refuses an absolute app dir; the flag is relative to
            # `--gemini-dir`. The account layout is always `<base>/app` next to `<base>/gemini`.
            return acp_args(base, "../app", gemini)
        return base

    def _account_dir(self, name: str) -> Path:
        value = (os.environ.get(name) or "").strip()
        if not value or not Path(value).is_absolute():
            raise RuntimeError(f"{name} must be an absolute directory.")
        path = Path(value)
        if not path.is_dir():
            raise RuntimeError(f"{name} is missing; the account's folders were not provisioned.")
        if path.stat().st_mode & 0o077:
            raise RuntimeError(f"{name} must be private (0700).")
        return path

    def _home(self) -> str:
        return str(self._account_dir("HERMES_ANTIGRAVITY_HOME"))

    def _clean_env(self) -> dict[str, str]:
        home = self._account_dir("HERMES_ANTIGRAVITY_HOME")
        app = self._account_dir("HERMES_ANTIGRAVITY_APP_DATA_DIR")
        gemini = self._account_dir("HERMES_ANTIGRAVITY_GEMINI_DIR")
        return clean_env(
            os.environ,
            home=str(home),
            app_data_dir=str(app),
            gemini_dir=str(gemini),
        )

    def _mcp_servers(self) -> list[dict[str, Any]]:
        url = (os.environ.get("OPENBOT_MCP_URL") or "").strip()
        token = (os.environ.get("OPENBOT_MCP_TOKEN") or "").strip()
        if not url or not token:
            raise RuntimeError("OPENBOT_MCP_URL and OPENBOT_MCP_TOKEN are required for Antigravity.")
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
                cwd=self._home(),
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
        """The public ACP loop, with our Platform MCP in `session/new`."""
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

        def _request(
            method: str,
            params: dict[str, Any],
            *,
            text_parts: list[str] | None = None,
            reasoning_parts: list[str] | None = None,
            timeout: float | None = None,
        ) -> Any:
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
            session = _request("session/new", {"cwd": self._acp_cwd, "mcpServers": self._mcp_servers()}) or {}
            if not str(session.get("sessionId") or "").strip():
                raise RuntimeError(f"{self.label} did not return a sessionId.")
            yield session, _request
        finally:
            self._release_process(proc)

    def _handle_server_message(self, msg, *, process, cwd, text_parts, reasoning_parts, allow_file_requests=True) -> bool:
        if msg.get("method") == "session/request_permission":
            allow, option = permission_decision(msg.get("params") or {})
            if allow and option:
                outcome = {"outcome": "selected", "optionId": option}
            else:
                outcome = {"outcome": "cancelled"}
                if not allow:
                    _log({"type": "native-tool-denied", "tool": (msg.get("params") or {}).get("toolCall", {}).get("toolName")})
            if process.stdin is not None:
                process.stdin.write(json.dumps(_jsonrpc_result(msg.get("id"), {"outcome": outcome})) + "\n")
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


class AntigravityProfile(ProviderProfile):
    """The provider row: external process, own login, no Hermes credential borrowing."""

    def create_client(self, **client_kwargs: Any) -> AntigravityACPClient:
        return AntigravityACPClient(**client_kwargs)

    def fetch_models(self, *, api_key: str | None = None, base_url: str | None = None, timeout: float = 8.0) -> list[str] | None:
        client = AntigravityACPClient(api_key=None, base_url=self.base_url)
        try:
            return client.list_models(timeout_seconds=timeout)
        except Exception as exc:
            logger.debug("fetch_models(antigravity-acp): %s", exc)
            return None
        finally:
            client.close()


antigravity_acp = AntigravityProfile(
    name="antigravity-acp",
    aliases=("antigravity-plan",),
    api_mode="chat_completions",
    display_name="Google Antigravity (plan)",
    description="The official Antigravity CLI over ACP, signed in with a Google AI plan.",
    signup_url="https://antigravity.google",
    env_vars=(
        "HERMES_ANTIGRAVITY_COMMAND",
        "HERMES_ANTIGRAVITY_ARGS",
        "HERMES_ANTIGRAVITY_HOME",
        "HERMES_ANTIGRAVITY_APP_DATA_DIR",
        "HERMES_ANTIGRAVITY_GEMINI_DIR",
        "OPENBOT_MCP_URL",
        "OPENBOT_MCP_TOKEN",
    ),
    auth_type="external_process",
    process_command="antigravity",
    process_args=("acp",),
    process_command_env_vars=("HERMES_ANTIGRAVITY_COMMAND",),
    process_args_env_var="HERMES_ANTIGRAVITY_ARGS",
    fallback_models=(
        "gemini-4-neon-high",
        "gemini-4-neon-medium",
        "gemini-4-carbon-high",
        "gemini-4-carbon-medium",
        "gemini-4-hydrogen-high",
        "gemini-4-hydrogen-medium",
        "gemini-3.8-flash-high",
        "gemini-3.8-flash-medium",
    ),
    base_url="acp://antigravity",
    supports_model_listing=True,
)

register_provider(antigravity_acp)
