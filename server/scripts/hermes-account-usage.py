"""Read one account's plan usage by account id, from inside its own Hermes profile. One JSON line.

The platform never reads the credential: this process runs with the person's profile home, and
Hermes resolves the credential of the account NAMED IN ARGV, from that profile's own pool. Only the
windows come back: the plan, the source, when it was read, and each window's percent and reset time.

WHY BY ACCOUNT AND NOT BY PROVIDER. A person may keep two accounts with the same provider, and the
provider-wide fetch (`fetch_account_usage(provider)`) answers for whichever credential the pool
happens to select — the active login. Both rings then showed the same percentage, and one account's
quota was being drawn twice, once for each row. The account id is the pool's own entry id
(`model_accounts.pool_entry_id`), and with it the read is the one account's, never the selected one.

A missing entry is an answer, not an error: the account was removed from the pool while the screen
still had its row, and `account_not_found` is what the screen shows until it reloads.

Supported providers are a fixed list, and Claude is not one of them: Claude's plan is signed in with
the official Claude Code CLI and read by `hermes-claude-code-usage.py` inside the account's own
CLAUDE_CONFIG_DIR. This helper reads the model-account pool; the plan quota routes refuse Claude.

argv: <hermes source> <provider> <account id>
environment: HERMES_HOME (absolute, the profile home); HOME is set the same by the platform.
stdout: exactly one line, {"ok": true, ...} or {"ok": false, "unavailableReason": "..."}.
        Exit 0 for every answer; exit 1 only when the profile itself is not safe to read.
"""

import contextlib
import json
import math
import os
import sys
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace
from urllib.parse import urlsplit
from urllib.request import Request, urlopen

# provider -> read-only fetch (openai-codex), the provider's own usage hook (opencode-go), or the
# CLI's alpha billing endpoints (commandcode). CommandCode's two key provider names are the same
# service; both read the account's own key.
#
# ANTHROPIC IS NOT HERE ON PURPOSE, and adding it back needs a caller. Claude's plan is signed in
# through the official Claude Code CLI and read by `hermes-claude-code-usage.py`, inside the account's
# own CLAUDE_CONFIG_DIR; this helper reads the model-account pool, whose Claude rows the plan quota
# routes refuse (`supportsPlanQuota` in quota.ts). Entries for it here were dead code and left this
# file's own test red.
SUPPORTED = frozenset(
    {"openai-codex", "opencode-go", "commandcode", "commandcode-anthropic"}
)
COMMANDCODE_PROVIDERS = frozenset({"commandcode", "commandcode-anthropic"})
COMMANDCODE_ROOT = "https://api.commandcode.ai"
COMMANDCODE_TIMEOUT_SECONDS = 10
# CommandCode's edge refuses the default `Python-urllib/3.x` with 403 on every alpha endpoint,
# even with a valid key; `turno/1.0` is accepted. This is the one header the service uses to tell
# a client from a script, so it is explicit on all three requests, not a side effect of urllib.
COMMANDCODE_USER_AGENT = "turno/1.0"
# Hermes labels, lowest-specificity word last: OpenCode's "Rolling window" is the 5-hour session.
WINDOW_KEYS = {
    "session": "session",
    "rolling": "session",
    "weekly": "week",
    "week": "week",
    "monthly": "month",
    "month": "month",
}
# The pool entry's own id, as Hermes generates it: hex, short, no separators (`uuid4().hex[:6]`).
ACCOUNT_ID = r"[A-Za-z0-9_-]{1,100}"
OUT = sys.stdout


def emit(answer: dict) -> None:
    OUT.write(json.dumps(answer, separators=(",", ":")) + "\n")
    OUT.flush()


def window_key(label: str, scope: str) -> str:
    if scope == "model":
        return "week_model"
    lowered = (label or "").strip().lower()
    for word, key in WINDOW_KEYS.items():
        if word in lowered:
            return key
    return "other"


def entry_for(provider: str, account_id: str):
    """That one account's pool entry, or None when the pool no longer holds it.

    Exact id only: Hermes' own resolver also accepts labels and positions, and either would answer
    for an account the caller did not name. Nothing here mutates, refreshes or benches an entry: a
    reading of one account must not change the pool another account runs on.
    """
    from agent.credential_pool import load_pool

    return next(
        (
            entry
            for entry in load_pool(provider).entries()
            if entry.id == account_id
        ),
        None,
    )


def _number(value) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    if not math.isfinite(value) or value < 0:
        return None
    return float(value)


def _time(value) -> datetime | None:
    """The alpha API answers epoch milliseconds in the windows and an ISO string in the period."""
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        if not math.isfinite(value) or value <= 0:
            return None
        try:
            return datetime.fromtimestamp(value / 1000, timezone.utc)
        except (OverflowError, OSError, ValueError):
            return None
    if isinstance(value, str):
        text = value.strip()
        if not text:
            return None
        if text.endswith("Z"):
            text = text[:-1] + "+00:00"
        try:
            parsed = datetime.fromisoformat(text)
        except ValueError:
            return None
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=timezone.utc)
        return parsed.astimezone(timezone.utc)
    return None


def _percent(used, cap) -> float | None:
    used_number = _number(used)
    cap_number = _number(cap)
    if used_number is None or cap_number is None or cap_number <= 0:
        return None
    return round(min(max(used_number / cap_number * 100, 0), 1000), 2)


def _text(value, limit: int = 80) -> str | None:
    if not isinstance(value, str):
        return None
    text = value.strip()
    if not text or len(text) > limit:
        return None
    if not all(character.isalnum() or character in "_.:+- " for character in text):
        return None
    return text


def _commandcode_unavailable(provider: str, reason: str):
    return SimpleNamespace(
        provider=provider,
        source="commandcode_alpha",
        fetched_at=datetime.now(timezone.utc),
        plan=None,
        windows=(),
        unavailable_reason=reason,
    )


def commandcode_from_payloads(
    provider: str,
    credits: dict,
    summary: dict,
    subscription: dict,
    now: datetime | None = None,
):
    """Map the three alpha answers onto the windows the screen already reads.

    The shape is the CLI's, not a documented contract: anything missing or of the wrong type means
    no snapshot, never a zero. The caller logs a short reason and the screen draws no ring.
    """
    if not isinstance(credits, dict) or not isinstance(summary, dict):
        return _commandcode_unavailable(provider, "commandcode_invalid_response")
    if not isinstance(subscription, dict):
        return _commandcode_unavailable(provider, "commandcode_invalid_response")
    credit = credits.get("credits")
    limits = credits.get("windowLimits")
    data = subscription.get("data")
    if not isinstance(credit, dict) or not isinstance(limits, dict):
        return _commandcode_unavailable(provider, "commandcode_invalid_response")
    if not isinstance(data, dict):
        return _commandcode_unavailable(provider, "commandcode_invalid_response")

    five_hour = limits.get("fiveHour")
    weekly = limits.get("weekly")
    if not isinstance(five_hour, dict) or not isinstance(weekly, dict):
        return _commandcode_unavailable(provider, "commandcode_invalid_response")

    session_used = _number(five_hour.get("used"))
    session_cap = _number(five_hour.get("cap"))
    week_used = _number(weekly.get("used"))
    week_cap = _number(weekly.get("cap"))
    month_used = _number(summary.get("totalMonthlyCredits"))
    month_remaining = _number(credit.get("monthlyCredits"))
    if None in (
        session_used,
        session_cap,
        week_used,
        week_cap,
        month_used,
        month_remaining,
    ):
        return _commandcode_unavailable(provider, "commandcode_invalid_response")
    if session_cap <= 0 or week_cap <= 0 or month_used + month_remaining <= 0:
        return _commandcode_unavailable(provider, "commandcode_invalid_response")

    # A reset the service did not send or that is not a date is not a missing window: the usage
    # numbers and caps are still true. Keep the window and leave its reset null, instead of
    # throwing away all three windows because one timestamp is unreadable (#323).
    session_reset = _time(five_hour.get("resetAt"))
    week_reset = _time(weekly.get("resetAt"))
    period_end = _time(data.get("currentPeriodEnd"))

    session_percent = _percent(session_used, session_cap)
    week_percent = _percent(week_used, week_cap)
    month_percent = _percent(
        month_used,
        month_used + month_remaining,
    )
    if session_percent is None or week_percent is None or month_percent is None:
        return _commandcode_unavailable(provider, "commandcode_invalid_response")

    return SimpleNamespace(
        provider=provider,
        source="commandcode_alpha",
        fetched_at=now or datetime.now(timezone.utc),
        plan=_text(data.get("planId")),
        windows=(
            SimpleNamespace(
                label="Session",
                scope="account",
                used_percent=session_percent,
                reset_at=session_reset,
            ),
            SimpleNamespace(
                label="Weekly",
                scope="account",
                used_percent=week_percent,
                reset_at=week_reset,
            ),
            SimpleNamespace(
                label="Monthly",
                scope="account",
                used_percent=month_percent,
                reset_at=period_end,
            ),
        ),
        unavailable_reason=None,
    )


def _commandcode_get(root: str, path: str, key: str):
    request = Request(
        f"{root}{path}",
        headers={
            "Authorization": f"Bearer {key}",
            "Accept": "application/json",
            "User-Agent": COMMANDCODE_USER_AGENT,
        },
        method="GET",
    )
    with urlopen(request, timeout=COMMANDCODE_TIMEOUT_SECONDS) as response:
        if response.status != 200:
            raise ValueError("commandcode_status")
        return json.loads(response.read().decode("utf-8"))


def commandcode_snapshot(provider: str, entry):
    key = getattr(entry, "runtime_api_key", "") or ""
    if not key.strip():
        return _commandcode_unavailable(provider, "no_credentials_or_fetch_failed")
    base_url = getattr(entry, "runtime_base_url", "") or COMMANDCODE_ROOT
    parsed = urlsplit(base_url)
    root = (
        f"{parsed.scheme}://{parsed.netloc}"
        if parsed.scheme in {"http", "https"} and parsed.netloc
        else COMMANDCODE_ROOT
    )
    try:
        credits = _commandcode_get(root, "/alpha/billing/credits", key)
        summary = _commandcode_get(root, "/alpha/usage/summary", key)
        subscription = _commandcode_get(root, "/alpha/billing/subscriptions", key)
    except Exception:
        # The status, the body and the key never reach the platform or a log.
        return _commandcode_unavailable(provider, "commandcode_fetch_failed")
    return commandcode_from_payloads(provider, credits, summary, subscription)


def main(argv: list) -> int:
    if len(argv) != 4:
        emit({"ok": False, "unavailableReason": "invalid_request"})
        return 0
    source, provider, account_id = argv[1], argv[2], argv[3]
    home = os.environ.get("HERMES_HOME", "")
    if not home or not Path(home).is_absolute() or not Path(source).is_dir():
        sys.stderr.write("hermes-account-usage: invalid_home\n")
        return 1
    if provider not in SUPPORTED:
        emit({"ok": False, "unavailableReason": "unsupported_provider"})
        return 0
    if not account_id or len(account_id) > 100:
        emit({"ok": False, "unavailableReason": "invalid_account"})
        return 0

    os.environ["HERMES_DISABLE_LAZY_INSTALLS"] = "1"
    sys.path.insert(0, source)
    with contextlib.redirect_stdout(sys.stderr):
        import hermes_bootstrap  # noqa: F401
        from agent import account_usage
        from hermes_cli.config import load_config
        from hermes_constants import get_default_hermes_root, get_hermes_home

        if get_default_hermes_root().resolve() != get_hermes_home().resolve():
            sys.stderr.write("hermes-account-usage: shared_root_forbidden\n")
            return 1
        config = load_config()
        if not isinstance(config.get("auth"), dict) or config["auth"].get("adopt_external_logins") is not False:
            sys.stderr.write("hermes-account-usage: external_login_adoption_forbidden\n")
            return 1
        try:
            entry = entry_for(provider, account_id)
            if entry is None:
                snapshot = False
            elif provider in COMMANDCODE_PROVIDERS:
                # The CLI's own alpha billing endpoints, with this entry's key. The key never
                # leaves this process; the three calls and the mapping are in the helpers above.
                snapshot = commandcode_snapshot(provider, entry)
            else:
                # The entry's own credential, named explicitly, so the fetch cannot fall through to
                # the selected login. Codex reads without repairing or rotating a pool entry;
                # OpenCode Go uses its own hook.
                snapshot = account_usage.fetch_account_usage(
                    provider,
                    base_url=entry.runtime_base_url,
                    api_key=entry.runtime_api_key,
                    read_only=provider == "openai-codex",
                )
        except Exception:
            snapshot = None

    if snapshot is False:
        emit({"ok": False, "unavailableReason": "account_not_found"})
        return 0
    if snapshot is None:
        emit({"ok": False, "unavailableReason": "no_credentials_or_fetch_failed"})
        return 0
    if snapshot.unavailable_reason:
        emit({"ok": False, "unavailableReason": str(snapshot.unavailable_reason)[:60]})
        return 0
    windows = []
    for window in snapshot.windows:
        windows.append({
            "key": window_key(window.label, window.scope),
            "usedPercent": None if window.used_percent is None else float(window.used_percent),
            "resetAt": window.reset_at.isoformat() if window.reset_at else None,
            "scope": "model" if window.scope == "model" else "account",
        })
    emit({
        "ok": True,
        "provider": provider,
        "accountId": account_id,
        "plan": snapshot.plan,
        "source": snapshot.source,
        "fetchedAt": snapshot.fetched_at.isoformat(),
        "windows": windows,
    })
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
