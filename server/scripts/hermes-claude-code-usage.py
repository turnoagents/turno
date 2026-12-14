"""Read one Claude Code account's plan usage, from inside that account's own folders. One JSON line.

The platform never reads the credential. This process runs with the account's CLAUDE_CONFIG_DIR and
HOME, so Hermes' own resolver finds the OAuth token the official CLI stored there, asks Anthropic's
usage endpoint, and prints only the windows. Nothing that could be a token is written anywhere.

argv: <hermes source>
environment: HOME and CLAUDE_CONFIG_DIR (the account's own, absolute).
stdout: exactly one line, {"ok": true, ...} or {"ok": false, "unavailableReason": "..."}.
        A renewal the provider refuses for good (`invalid_grant`) is `login_expired`, its own
        code; every other failure is a failed read. The refusal is read three ways, because
        Hermes reports it three ways: as an exception, as `unavailable_reason`, and — in the
        real runtime — as nothing at all but a warning and a None return, with the fingerprint
        left in `agent.anthropic_credentials._DEAD_REFRESH_TOKEN_FINGERPRINTS`. Exit 0 for
        every answer; exit 1 only when the folders are not safe to read.
"""

import contextlib
import json
import os
import sys
from pathlib import Path

OUT = sys.stdout


def emit(answer: dict) -> None:
    OUT.write(json.dumps(answer, separators=(",", ":")) + "\n")
    OUT.flush()


def login_expired(message: str) -> bool:
    """Whether a failure says the LOGIN is gone, not that a reading failed.

    The provider answers a refresh token it will never accept again with HTTP 400 `invalid_grant`,
    and Hermes raises it as "OAuth refresh token is terminally invalid". That is the one failure a
    new sign-in fixes, so it gets its own code and the screen offers Reconnect (#669). Everything
    else stays a failed read: a minute without network must not send a person with a good login to
    replace it.
    """
    text = (message or "").lower()
    return "invalid_grant" in text or "terminally invalid" in text


def login_refused() -> bool:
    """Whether THIS read found the provider refusing the login's refresh token.

    In the real Hermes, `fetch_account_usage` swallows every exception and the credentials
    module does not raise for a dead renewal: it logs a warning and returns None
    (`agent/anthropic_credentials.py`, around the `terminally invalid` line), leaving the
    fingerprint in `_DEAD_REFRESH_TOKEN_FINGERPRINTS` (#669). This helper is a fresh process
    per call, so a non-empty set can only have been filled by this read. A module we cannot
    import, or without that set, is not evidence of a refusal — the read stays failed.
    """
    try:
        from agent import anthropic_credentials

        dead = getattr(
            anthropic_credentials, "_DEAD_REFRESH_TOKEN_FINGERPRINTS", None
        )
        return bool(dead)
    except Exception:  # noqa: BLE001 - no module is not a refusal
        return False


def main(argv: list) -> int:
    if len(argv) != 2:
        emit({"ok": False, "unavailableReason": "invalid_request"})
        return 0
    source = argv[1]
    home = os.environ.get("CLAUDE_CONFIG_DIR", "")
    if not home or not Path(home).is_absolute() or not Path(source).is_dir():
        sys.stderr.write("hermes-claude-code-usage: invalid_home\n")
        return 1
    os.environ["HERMES_DISABLE_LAZY_INSTALLS"] = "1"
    sys.path.insert(0, source)
    failure = ""
    refused_login = False
    with contextlib.redirect_stdout(sys.stderr):
        import hermes_bootstrap  # noqa: F401
        from agent import account_usage

        try:
            snapshot = account_usage.fetch_account_usage("anthropic")
        except Exception as error:  # noqa: BLE001 - the message is the answer, not the class
            snapshot = None
            failure = str(error)
        # The real refusal arrives here as None with the fingerprint left behind (#669).
        if snapshot is None or (
            str(getattr(snapshot, "unavailable_reason", "") or "")
            == "no_credentials_or_fetch_failed"
        ):
            refused_login = login_refused()

    if snapshot is None:
        emit(
            {
                "ok": False,
                "unavailableReason": "login_expired"
                if login_expired(failure) or refused_login
                else "no_credentials_or_fetch_failed",
            }
        )
        return 0
    if snapshot.unavailable_reason:
        reason = str(snapshot.unavailable_reason)
        emit(
            {
                "ok": False,
                "unavailableReason": "login_expired"
                if login_expired(reason) or refused_login
                else reason[:60],
            }
        )
        return 0
    keys = {
        "session": "session",
        "current session": "session",
        "week": "week",
        "current week": "week",
        "opus week": "week_model",
        "sonnet week": "week_model",
        "month": "month",
    }
    windows = []
    for window in snapshot.windows:
        label = (window.label or "").strip().lower()
        windows.append(
            {
                "key": keys.get(label, "other"),
                "usedPercent": None
                if window.used_percent is None
                else float(window.used_percent),
                "resetAt": window.reset_at.isoformat() if window.reset_at else None,
                "scope": "model" if window.scope == "model" else "account",
            }
        )
    emit(
        {
            "ok": True,
            "provider": "anthropic",
            "plan": getattr(snapshot, "plan", None),
            "source": getattr(snapshot, "source", "oauth_usage_api"),
            "windows": windows,
            "details": list(getattr(snapshot, "details", []) or [])[:6],
        }
    )
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
