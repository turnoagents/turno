"""One subscription login for one credential pool, relayed to the platform as JSON lines.

The platform runs this once per login a person starts. The Hermes device-code steps run here, inside
that person's own profile (HOME and HERMES_HOME come from the environment), and the finished pool
entry is written by Hermes' own add path into that profile's pool.

What leaves this process on stdout is only: the verification URL, the code the person types, and the
outcome. Device-auth ids, PKCE verifiers, tokens and provider error text never do. Hermes' own prints
go to stderr, which the platform ignores, so they cannot corrupt the protocol.

argv: <hermes source> <provider> <label>
stdout, one JSON object per line:
  {"event":"code","url":"https://...","code":"ABCD-1234","expiresIn":900}
  {"event":"authorize","url":"https://claude.ai/oauth/authorize?..."}
  {"event":"done","createdId":"6f1c2a","label":"ChatGPT"}
  {"event":"failed","error":"device_code_expired"}

A browser flow (Claude) asks for one thing back: the `authorize` event, then ONE line on stdin,
the code the page showed. Every other provider finishes on its own.
"""

import base64
import dataclasses
import hashlib
import hmac
import json
import os
import re
import secrets
import sys
from contextlib import redirect_stdout
from pathlib import Path
from types import SimpleNamespace
from urllib.parse import parse_qs, urlencode

# Supported subscription providers use Hermes credential pools. Claude is not one of them: its
# plan is signed in with the official Claude Code CLI, one named account with its own folders.
SUBSCRIPTION_PROVIDERS = frozenset(
    {"openai-codex", "xai-oauth", "minimax-oauth", "nous", "qwen-oauth"}
)
ERROR_CODE = re.compile(r"[a-z_]{1,60}")
LABEL = re.compile(r"[\w .-]{1,80}")
CODEX_ISSUER = "https://auth.openai.com"
CODEX_AUTHORIZE_URL = "https://auth.openai.com/oauth/authorize"
CODEX_CALLBACK_PORT = 1455
CODEX_CALLBACK_PATH = "/auth/callback"
CODEX_REDIRECT_URI = f"http://localhost:{CODEX_CALLBACK_PORT}{CODEX_CALLBACK_PATH}"
CODEX_CODE_TTL_SECONDS = 900
DEVICE_CODE_TTL_SECONDS = 900

OUT = sys.stdout
# Where a browser flow reads the pasted code from. The platform writes it to this process's stdin;
# the test seam replaces it so the flow can be exercised without one.
INPUT = sys.stdin


class LoginError(Exception):
    """A failure with a fixed, public code. Its message is never printed."""

    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


def emit(event: dict) -> None:
    OUT.write(json.dumps(event, separators=(",", ":")) + "\n")
    OUT.flush()


def fail(code: str) -> None:
    emit({"event": "failed", "error": code})
    raise SystemExit(1)


def codex_flow() -> dict:
    from hermes_cli import auth_codex
    from hermes_cli.auth import _utc_now_z
    from hermes_cli.auth_constants import CODEX_OAUTH_CLIENT_ID

    device = auth_codex._codex_request_device_code(CODEX_ISSUER, CODEX_OAUTH_CLIENT_ID)
    emit({
        "event": "code",
        "url": f"{CODEX_ISSUER}/codex/device",
        "code": str(device["user_code"]),
        "expiresIn": CODEX_CODE_TTL_SECONDS,
    })
    code_response = auth_codex._codex_poll_authorization_code(
        CODEX_ISSUER,
        device_auth_id=str(device["device_auth_id"]),
        user_code=str(device["user_code"]),
        poll_interval=int(device["interval"]),
    )
    tokens = auth_codex._codex_exchange_authorization_code(CODEX_ISSUER, CODEX_OAUTH_CLIENT_ID, code_response)
    return {
        "tokens": {
            "access_token": tokens.get("access_token", ""),
            "refresh_token": tokens.get("refresh_token", ""),
        },
        "base_url": auth_codex._codex_base_url(),
        "last_refresh": _utc_now_z(),
        "auth_mode": "chatgpt",
        "source": "device-code",
    }


def codex_pkce_pair() -> tuple[str, str, str]:
    """Generate RFC 7636 PKCE (S256) verifier, challenge, and random OAuth state."""
    verifier = secrets.token_urlsafe(64)
    digest = hashlib.sha256(verifier.encode("ascii")).digest()
    challenge = base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")
    state = secrets.token_urlsafe(32)
    return verifier, challenge, state


def build_codex_authorize_url(client_id: str, code_challenge: str, state: str) -> str:
    params = {
        "response_type": "code",
        "client_id": client_id,
        "redirect_uri": CODEX_REDIRECT_URI,
        "scope": "openid profile email offline_access",
        "code_challenge": code_challenge,
        "code_challenge_method": "S256",
        "state": state,
        "id_token_add_organizations": "true",
        "codex_cli_simplified_flow": "true",
        "originator": "codex_cli_rs",
    }
    return f"{CODEX_AUTHORIZE_URL}?{urlencode(params)}"


def parse_codex_callback_line(raw_line: str, expected_state: str) -> str:
    """Parse and validate the single JSON callback line received on stdin."""
    line = raw_line.strip()
    if not line or len(line) > 16384:
        raise LoginError("invalid_callback")
    try:
        payload = json.loads(line)
    except (ValueError, TypeError):
        raise LoginError("invalid_callback") from None
    if not isinstance(payload, dict):
        raise LoginError("invalid_callback")
    path = payload.get("path")
    if path is not None and path != "" and path != CODEX_CALLBACK_PATH:
        raise LoginError("invalid_callback_path")
    query = payload.get("query")
    if not isinstance(query, str) or not query or len(query) > 8192:
        raise LoginError("invalid_callback")
    params = parse_qs(query.lstrip("?"), keep_blank_values=False, strict_parsing=False)
    if "error" in params:
        raise LoginError("oauth_denied")
    states = params.get("state") or []
    codes = params.get("code") or []
    received_state = states[0] if len(states) == 1 else ""
    if not received_state or not hmac.compare_digest(received_state, expected_state):
        raise LoginError("state_mismatch")
    code = codes[0] if len(codes) == 1 else ""
    if not code or len(code) > 4096:
        raise LoginError("missing_code")
    return code


def exchange_codex_callback_code(
    token_url: str,
    client_id: str,
    code: str,
    code_verifier: str,
    redirect_uri: str = CODEX_REDIRECT_URI,
    request_fn=None,
) -> dict:
    """Exchange the authorization code for tokens using the private PKCE verifier."""
    data = {
        "grant_type": "authorization_code",
        "code": code,
        "redirect_uri": redirect_uri,
        "client_id": client_id,
        "code_verifier": code_verifier,
    }
    if request_fn is None:
        import httpx

        def _default_post(url: str, form: dict):
            return httpx.post(
                url,
                data=form,
                headers={"Content-Type": "application/x-www-form-urlencoded"},
                timeout=30.0,
            )

        request_fn = _default_post

    response = request_fn(token_url, data)
    status_code = getattr(response, "status_code", 0)
    if status_code == 429:
        raise LoginError("token_exchange_rate_limited")
    if status_code != 200:
        raise LoginError("token_exchange_error")
    try:
        tokens = response.json()
    except Exception:
        raise LoginError("token_exchange_no_access_token") from None
    if not isinstance(tokens, dict) or not tokens.get("access_token"):
        raise LoginError("token_exchange_no_access_token")
    return tokens


def codex_callback_flow() -> dict:
    """Browser-callback PKCE flow for ChatGPT / OpenAI Codex on Mac Desktop (#809).

    Does NOT bind a port. Emits the authorize URL + callbackPort 1455 on stdout (without the PKCE
    verifier), reads the relayed callback from stdin, validates `state`, and exchanges the code.
    """
    from hermes_cli import auth_codex
    from hermes_cli.auth import _utc_now_z
    from hermes_cli.auth_constants import CODEX_OAUTH_CLIENT_ID, CODEX_OAUTH_TOKEN_URL

    verifier, challenge, state = codex_pkce_pair()
    url = build_codex_authorize_url(CODEX_OAUTH_CLIENT_ID, challenge, state)
    emit({
        "event": "authorize",
        "url": url,
        "callbackPort": CODEX_CALLBACK_PORT,
    })
    raw_line = INPUT.readline()
    if not raw_line:
        raise LoginError("callback_cancelled")
    code = parse_codex_callback_line(raw_line, state)
    tokens = exchange_codex_callback_code(
        CODEX_OAUTH_TOKEN_URL,
        CODEX_OAUTH_CLIENT_ID,
        code,
        verifier,
    )
    return {
        "tokens": {
            "access_token": tokens.get("access_token", ""),
            "refresh_token": tokens.get("refresh_token", ""),
        },
        "base_url": auth_codex._codex_base_url(),
        "last_refresh": _utc_now_z(),
        "auth_mode": "chatgpt",
        "source": "oauth-callback",
    }


def xai_flow() -> dict:
    import httpx

    from hermes_cli import auth_xai
    from hermes_cli.auth import _utc_now_z

    discovery = auth_xai._xai_oauth_discovery(20.0)
    with httpx.Client(timeout=httpx.Timeout(20.0), headers={"Accept": "application/json"}) as client:
        device = auth_xai._xai_oauth_request_device_code(client)
        emit({
            "event": "code",
            "url": str(device.get("verification_uri_complete") or device["verification_uri"]),
            "code": str(device["user_code"]),
            "expiresIn": int(device["expires_in"]),
        })
        payload = auth_xai._xai_oauth_poll_device_token(
            client,
            token_endpoint=str(discovery["token_endpoint"]),
            device_code=str(device["device_code"]),
            expires_in=int(device["expires_in"]),
            poll_interval=max(1, int(device["interval"])),
        )
    access_token, refresh_token = auth_xai._token_pair(payload)
    if not access_token or not refresh_token:
        raise LoginError("xai_device_token_invalid")
    return {
        "tokens": auth_xai._xai_tokens_from_payload(payload, access_token, refresh_token),
        "discovery": discovery,
        "redirect_uri": "",
        "base_url": auth_xai._xai_oauth_inference_base_url(),
        "last_refresh": _utc_now_z(),
        "source": "oauth-device-code",
    }


def minimax_flow() -> dict:
    import httpx

    from hermes_cli import auth_minimax
    from hermes_cli.auth import PROVIDER_REGISTRY

    pconfig = PROVIDER_REGISTRY["minimax-oauth"]
    portal_base_url = pconfig.portal_base_url
    verifier, challenge, state = auth_minimax._minimax_pkce_pair()
    with httpx.Client(
        timeout=httpx.Timeout(15.0), headers={"Accept": "application/json"}, follow_redirects=True
    ) as client:
        code_data = auth_minimax._minimax_request_user_code(
            client,
            portal_base_url=portal_base_url,
            client_id=pconfig.client_id,
            code_challenge=challenge,
            state=state,
        )
        emit({
            "event": "code",
            "url": str(code_data["verification_uri"]),
            "code": str(code_data["user_code"]),
            "expiresIn": int(code_data["expired_in"]),
        })
        interval_raw = code_data.get("interval")
        token_data = auth_minimax._minimax_poll_token(
            client,
            portal_base_url=portal_base_url,
            client_id=pconfig.client_id,
            user_code=str(code_data["user_code"]),
            code_verifier=verifier,
            expired_in=int(code_data["expired_in"]),
            interval_ms=int(interval_raw) if interval_raw is not None else None,
        )
    # Same shape Hermes' own login returns, minus its singleton save: the pool entry is the only copy.
    return {
        "provider": "minimax-oauth",
        "portal_base_url": portal_base_url,
        "inference_base_url": pconfig.inference_base_url,
        "client_id": pconfig.client_id,
        "token_type": token_data.get("token_type", "Bearer"),
        "access_token": token_data["access_token"],
        "refresh_token": token_data["refresh_token"],
        "resource_url": token_data.get("resource_url"),
        **auth_minimax._minimax_expiry_fields(token_data["expired_in"]),
    }


def nous_flow() -> dict:
    """Nous Portal's device-code flow, without its model picker or config changes."""
    from hermes_cli import auth_nous

    def show(url: str, code: str) -> None:
        emit({
            "event": "code",
            "url": url,
            "code": code,
            "expiresIn": DEVICE_CODE_TTL_SECONDS,
        })

    return auth_nous._nous_device_code_login(
        open_browser=False,
        on_verification=show,
    )


def qwen_flow() -> dict:
    """The Qwen CLI's own login, which Hermes reads from the profile's ~/.qwen file.

    There is no device flow in Hermes for Qwen: the person signs in with the Qwen CLI in the same
    HOME first. The helper then imports that credential into the profile's pool, like Hermes' own
    ``hermes auth add qwen-oauth --type oauth`` does.
    """
    from hermes_cli import auth_qwen

    creds = auth_qwen.resolve_qwen_runtime_credentials(refresh_if_expiring=False)
    return {
        "api_key": creds["api_key"],
        "base_url": creds["base_url"],
    }



FLOWS = {
    "openai-codex": codex_flow,
    "xai-oauth": xai_flow,
    "minimax-oauth": minimax_flow,
    "nous": nous_flow,
    "qwen-oauth": qwen_flow,
}


def access_token_of(provider: str, creds: dict) -> str:
    if provider == "minimax-oauth":
        return str(creds.get("access_token", ""))
    if provider == "nous":
        return str(creds.get("access_token", ""))
    if provider == "qwen-oauth":
        return str(creds.get("api_key", ""))
    return str(creds.get("tokens", {}).get("access_token", ""))


def account_identifier(access_token: str) -> "str | None":
    """The sign-in e-mail from the token's own claims, so the person can tell accounts apart.

    Read without verifying the signature, only to show it back to the same person. Never the token.
    """
    parts = access_token.split(".")
    if len(parts) != 3:
        return None
    try:
        claims = json.loads(base64.urlsafe_b64decode(parts[1] + "=" * (-len(parts[1]) % 4)))
    except (ValueError, TypeError):
        return None
    if not isinstance(claims, dict):
        return None
    profile = claims.get("https://api.openai.com/profile")
    candidates = [claims.get("email"), profile.get("email") if isinstance(profile, dict) else None]
    for value in candidates:
        if isinstance(value, str) and "@" in value and 0 < len(value) <= 320:
            return value
    return None


def add_to_pool(auth_commands, provider: str, label: str, creds: dict):
    """Write the entry through Hermes' own OAuth add path, with the login already done."""
    from agent.credential_pool import load_pool

    if provider == "nous":
        # Nous keeps its singleton state AND reseeds the pool; `persist_nous_credentials` is the
        # supported seam that does both, and returns the device-code pool entry.
        from hermes_cli import auth_nous

        entry = auth_nous.persist_nous_credentials(creds, label=label)
        if entry is None:
            raise LoginError("login_failed")
        return entry
    original = auth_commands._OAUTH_ADD_SPECS[provider]
    auth_commands._OAUTH_ADD_SPECS[provider] = dataclasses.replace(original, login=lambda _args: creds)
    try:
        auth_commands._unsuppress_provider_sources(provider)
        pool = load_pool(provider)
        args = SimpleNamespace(label=label, priority=None, provider=provider, auth_type="oauth")
        with redirect_stdout(sys.stderr):
            return auth_commands._add_credential(args, provider, pool, "oauth")
    finally:
        auth_commands._OAUTH_ADD_SPECS[provider] = original


def main(argv: list) -> int:
    if len(argv) not in (4, 5):
        fail("invalid_request")
    source, provider, label = argv[1], argv[2], argv[3]
    mode = argv[4] if len(argv) == 5 else "default"
    if mode not in ("default", "callback"):
        fail("invalid_request")
    if mode == "callback" and provider != "openai-codex":
        fail("invalid_request")
    home = os.environ.get("HERMES_HOME", "")
    if not home or not Path(home).is_absolute() or not Path(source).is_dir():
        fail("invalid_home")
    if provider not in SUBSCRIPTION_PROVIDERS:
        fail("subscription_not_allowed")
    if not LABEL.fullmatch(label):
        fail("invalid_label")

    os.environ["HERMES_DISABLE_LAZY_INSTALLS"] = "1"
    sys.path.insert(0, source)
    try:
        import hermes_bootstrap  # noqa: F401
        from hermes_cli import auth_commands
        from hermes_cli.config import load_config
        from hermes_constants import get_default_hermes_root, get_hermes_home

        # A person's profile must own its pool; a root shared with another profile is refused.
        if get_default_hermes_root().resolve() != get_hermes_home().resolve():
            fail("shared_root_forbidden")
        config = load_config()
        if not isinstance(config.get("auth"), dict) or config["auth"].get("adopt_external_logins") is not False:
            fail("external_login_adoption_forbidden")

        flow_fn = codex_callback_flow if (provider == "openai-codex" and mode == "callback") else FLOWS[provider]
        with redirect_stdout(sys.stderr):
            creds = flow_fn()
        entry = add_to_pool(auth_commands, provider, label, creds)
        identifier = account_identifier(access_token_of(provider, creds))
        emit({
            "event": "done",
            "createdId": str(entry.id),
            "label": str(entry.label),
            "identifier": identifier,
        })
        return 0
    except SystemExit:
        raise
    except LoginError as error:
        fail(error.code)
    except Exception as error:  # noqa: BLE001 - Hermes messages can carry provider text; never print them.
        code = getattr(error, "code", None)
        fail(code if isinstance(code, str) and ERROR_CODE.fullmatch(code) else "login_failed")
    return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv))
