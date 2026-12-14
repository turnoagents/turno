"""The `/advisor` command, carried by the thread itself.

Each turn is a new Claude Code query built from the whole thread (see `replay.py`), so the command
that enabled the advisor is in the history. The last valid `/advisor <model>` or `/advisor off`
wins; no session is kept alive and no column is written.

Only these exact commands are commands. Any other text that starts with `/` — a skill shortcut such
as `/tide-report` — is the person's message and follows the old path to the model (with
`HISTORY_ENDS` when it is the last block, see `replay._read_as_a_command`).
"""

from __future__ import annotations

import hashlib
import json
import logging
import os
import tempfile
from dataclasses import dataclass
from pathlib import Path

logger = logging.getLogger(__name__)

ADVISOR_MODELS = ("fable", "opus", "sonnet")
_LABELS = {"fable": "Fable", "opus": "Opus", "sonnet": "Sonnet"}


@dataclass(frozen=True)
class AdvisorCommand:
    kind: str  # "set" | "off" | "invalid"
    model: str | None = None


def _text(message) -> str:
    content = getattr(message, "content", "")
    if isinstance(content, str):
        return content
    parts: list[str] = []
    for part in content or []:
        if isinstance(part, dict):
            parts.append(str(part.get("text") or ""))
        else:
            parts.append(str(getattr(part, "text", "") or ""))
    return "".join(parts)


def advisor_command(message) -> AdvisorCommand | None:
    """The command in one user message, or None when it is ordinary text."""
    if getattr(message, "role", None) != "user":
        return None
    text = _text(message).strip()
    if not text.lower().startswith("/advisor"):
        return None
    rest = text[len("/advisor") :]
    # `/advisorbot` is not our command.
    if rest and not rest[0].isspace():
        return None
    value = rest.strip().lower()
    if value in ADVISOR_MODELS:
        return AdvisorCommand("set", value)
    if value == "off":
        return AdvisorCommand("off")
    return AdvisorCommand("invalid")


def is_advisor_message(message) -> bool:
    return advisor_command(message) is not None


def latest_advisor_command(messages) -> AdvisorCommand | None:
    """The command in the newest user message, or None if that message is not one."""
    for message in reversed(list(messages)):
        if getattr(message, "role", None) == "user":
            return advisor_command(message)
    return None


def advisor_from_thread(messages) -> str | None:
    """The advisor the thread asks for: the last valid command wins; invalid ones change nothing."""
    state: str | None = None
    for message in messages:
        command = advisor_command(message)
        if command is None:
            continue
        if command.kind == "set":
            state = command.model
        elif command.kind == "off":
            state = None
    return state


def advisor_reply(command: AdvisorCommand | None) -> str | None:
    """The short answer for a command turn, or None when the turn is not a command."""
    if command is None:
        return None
    if command.kind == "set" and command.model:
        return f"Conselheiro: {_LABELS[command.model]}, a partir daqui."
    if command.kind == "off":
        return "Conselheiro desligado."
    return (
        "Não conheço esse conselheiro. Use /advisor opus, /advisor sonnet, "
        "/advisor fable ou /advisor off."
    )


def advisor_settings_file(thread_id: str, advisor: str, existing: str | None = None) -> str:
    """A per-thread `settings.json` path carrying only the advisor, merged with any existing file."""
    merged: dict = {}
    if existing:
        try:
            parsed = json.loads(Path(existing).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            logger.info("advisor settings left untouched: %s is not readable JSON", existing)
            return existing
        if not isinstance(parsed, dict):
            logger.info("advisor settings left untouched: %s is not a JSON object", existing)
            return existing
        merged = parsed
    merged["advisorModel"] = advisor
    directory = Path(os.environ.get("OPENBOT_ADVISOR_DIR") or tempfile.gettempdir())
    directory.mkdir(parents=True, exist_ok=True)
    digest = hashlib.sha256((thread_id or "").encode("utf-8")).hexdigest()[:24]
    path = directory / f"openbot-advisor-{digest}.json"
    temporary = path.with_name(f".{path.name}.{os.getpid()}.tmp")
    temporary.write_text(json.dumps(merged), encoding="utf-8")
    os.chmod(temporary, 0o600)
    os.replace(temporary, path)
    return str(path)
