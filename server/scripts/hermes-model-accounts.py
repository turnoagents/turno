"""Private, secret-free JSON interface to a single isolated Hermes credential pool.

The caller supplies the Hermes source as argv[1], a provider and operation as argv[2:4],
and an optional JSON request on stdin. API keys must be transmitted only through stdin.
This helper is executed in a separate process with a minimal environment and isolated home.
"""
import contextlib
import io
import json
import os
import re
import sys
from pathlib import Path
from types import SimpleNamespace


def fail(code):
    print(json.dumps({"error": code}))
    raise SystemExit(1)


if len(sys.argv) != 4:
    fail("invalid_request")
source, provider, operation = sys.argv[1:]
if not re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,63}", provider):
    fail("invalid_provider")
if operation not in {"list", "list-all", "add", "remove", "move", "strategy", "providers"}:
    fail("invalid_operation")
home = os.environ.get("HERMES_HOME", "")
if not home or not Path(home).is_absolute() or not Path(source).is_dir():
    fail("invalid_home")

try:
    body = json.load(sys.stdin)
    if not isinstance(body, dict):
        fail("invalid_request")
except (ValueError, EOFError):
    fail("invalid_request")

sys.path.insert(0, source)
# The profile has no dependency generation of its own; never let a request trigger an install.
os.environ["HERMES_DISABLE_LAZY_INSTALLS"] = "1"
try:
    import hermes_bootstrap  # noqa: F401
    from hermes_constants import get_default_hermes_root, get_hermes_home
    import agent.credential_pool as credential_pool
    from agent.credential_pool import _exhausted_until, get_pool_strategy, load_pool
    from hermes_cli import auth_commands
    from hermes_cli.config import load_config, save_config

    # Profiles can inherit the root store; a person's root must be its own root.
    if get_default_hermes_root().resolve() != get_hermes_home().resolve():
        fail("shared_root_forbidden")
    config = load_config()
    if not isinstance(config.get("auth"), dict) or config["auth"].get("adopt_external_logins") is not False:
        fail("external_login_adoption_forbidden")
    if provider == "anthropic":
        # Hermes normally probes a Hermes-managed Anthropic OAuth file even when external login
        # adoption is off. This process supports API keys only; do not inspect either OAuth store.
        credential_pool._seed_anthropic_singletons = lambda seed: None

    if operation == "providers":
        from hermes_cli.auth_plugin_providers import canonical_registry_rows
        from hermes_cli.config_defaults import OPTIONAL_ENV_VARS
        providers = []
        for pid, entry in canonical_registry_rows():
            if entry.auth_type != "api_key" or not entry.api_key_env_vars:
                continue
            urls = [OPTIONAL_ENV_VARS.get(env, {}).get("url") for env in entry.api_key_env_vars]
            fallback_urls = {"openai-api": "https://platform.openai.com/api-keys",
                             "anthropic": "https://console.anthropic.com/settings/keys",
                             "ai-gateway": "https://vercel.com/docs/ai-gateway/authentication-and-byok/authentication",
                             "kilocode": "https://app.kilo.ai/"}
            providers.append({"id": pid, "label": entry.name,
                              "keyUrl": next((url for url in urls if isinstance(url, str) and url.startswith("https://")), fallback_urls.get(pid))})
        # Hermes intentionally resolves OpenRouter outside the registry.
        if not any(item["id"] == "openrouter" for item in providers):
            providers.append({"id": "openrouter", "label": "OpenRouter", "keyUrl": "https://openrouter.ai/keys"})
        print(json.dumps({"providers": providers}))
        raise SystemExit(0)

    created_id = None
    if operation == "add":
        secret = body.get("apiKey")
        label = body.get("label")
        if not isinstance(secret, str) or not secret.strip() or len(secret) > 8192:
            fail("invalid_key")
        if not isinstance(label, str) or not re.fullmatch(r"[\w .-]{1,80}", label):
            fail("invalid_label")
        # Reuse Hermes' auth add implementation; do not put the secret in argv or output.
        auth_commands.masked_secret_prompt = lambda _: secret
        original_add = auth_commands._add_api_key_credential
        def capture_added(*args):
            global created_id
            result = original_add(*args)
            created_id = result.id
            return result
        auth_commands._add_api_key_credential = capture_added
        args = SimpleNamespace(provider=provider, auth_type="api-key", label=label,
                               api_key=None, priority=None)
        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            auth_commands.auth_add_command(args)
        secret = None

    elif operation in {"remove", "move"}:
        entry_id = body.get("accountId")
        if not isinstance(entry_id, str) or not re.fullmatch(r"[a-zA-Z0-9_-]{1,100}", entry_id):
            fail("invalid_account")
        pool = load_pool(provider)
        # Exact id only: Hermes resolve_target also accepts labels and indexes.
        target = next((entry for entry in pool.entries() if entry.id == entry_id), None)
        if target is None:
            fail("not_found")
        if operation == "remove":
            with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
                auth_commands.auth_remove_command(SimpleNamespace(provider=provider, target=entry_id))
        else:
            priority = body.get("priority")
            if not isinstance(priority, int) or isinstance(priority, bool) or priority < 0:
                fail("invalid_priority")
            pool.move_entry(entry_id, priority)

    elif operation == "strategy":
        strategy = body.get("strategy")
        if strategy not in {"fill_first", "round_robin", "least_used"}:
            fail("invalid_strategy")
        config.setdefault("credential_pool_strategies", {})[provider] = strategy
        save_config(config)

    def pool_payload(name):
        pool = load_pool(name)
        entries = pool.entries()
        accounts = []
        for entry in entries:
            until = _exhausted_until(entry, sole_credential=len(entries) == 1)
            # Which models this credential was refused for, and until when (epoch seconds). A plan or
            # entitlement refusal benches ONLY the model (#371 R01, #379 R04), so the picker can mark it
            # rather than offer a model this account can never run. Secret-free: ids and times only.
            cooldowns = getattr(entry, "model_cooldowns", None) or {}
            models = {
                str(model): float(until)
                for model, until in cooldowns.items()
                if isinstance(model, str) and isinstance(until, (int, float))
            } if isinstance(cooldowns, dict) else {}
            raw_kind = getattr(entry, "cooldown_kind", None)
            pause_reason = raw_kind if raw_kind in {"transient", "window", "quota"} else None
            if pause_reason is None and entry.last_status == "exhausted":
                if getattr(entry, "last_error_reset_at", None) is not None:
                    pause_reason = "window"
                elif entry.last_error_code == 402:
                    pause_reason = "quota"
                elif entry.last_error_code == 429:
                    pause_reason = "transient"
            accounts.append({"id": entry.id, "provider": name, "label": entry.label,
                             "type": entry.auth_type, "priority": entry.priority,
                             "status": entry.last_status or "ok", "pausedUntil": until,
                             "pauseReason": pause_reason,
                             "lastErrorCode": entry.last_error_code,
                             "modelCooldowns": models})
        return {"accounts": accounts, "strategy": get_pool_strategy(name), "createdId": created_id}

    if operation == "list-all":
        """
        EVERY POOL IN ONE PROCESS (#415, round 2).

        `list` costs one interpreter start plus the Hermes import, and the screen needs one answer
        per provider with an account. Three providers meant three of those imports. This reads them
        all after a single import, so the cost stops growing with the number of providers.

        The provider argument is a label here — the real list is in the body — because the command
        line still carries the shape every other operation uses.
        """
        names = body.get("providers")
        if not isinstance(names, list) or not names:
            fail("invalid_request")
        requested = []
        for name in names:
            if not isinstance(name, str) or not re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,63}", name):
                fail("invalid_provider")
            requested.append(name)
        print(json.dumps({"pools": {name: pool_payload(name) for name in requested}}))
        raise SystemExit(0)

    print(json.dumps(pool_payload(provider)))
except SystemExit as exc:
    if exc.code == 0:
        raise
    if exc.code == 1:
        raise
    fail("hermes_error")
except Exception:
    # Exception text may contain keys, tokens, or provider responses.
    fail("hermes_error")
