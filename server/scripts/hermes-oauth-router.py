"""Private OAuth-only Hermes router. No dashboard or other Hermes routes are mounted."""
import hmac
import os
import re
import socket
import threading
import time

import hermes_bootstrap  # noqa: F401 - activates the Hermes installation's dependency environment
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
import uvicorn

from hermes_cli import web_server
from hermes_cli.web_routers.oauth import router

token = os.environ.pop("OPENBOT_HERMES_OAUTH_TOKEN")
web_server._SESSION_TOKEN = token
app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)


@app.middleware("http")
async def authenticate(request: Request, call_next):
    expected = f"Bearer {token}"
    if not hmac.compare_digest(request.headers.get("authorization", ""), expected):
        return JSONResponse({"error": "unauthorized"}, status_code=401)
    path = request.url.path
    allowed = (
        (request.method == "GET" and path in ("/openbot/ready", "/openbot/pool/openai-codex"))
        or (request.method == "POST" and path == "/api/providers/oauth/openai-codex/start")
        or (request.method == "GET" and re.fullmatch(r"/api/providers/oauth/openai-codex/poll/[A-Za-z0-9_-]{1,128}", path))
        or (request.method == "DELETE" and path == "/api/providers/oauth/openai-codex")
        or (request.method == "DELETE" and re.fullmatch(r"/api/providers/oauth/sessions/[A-Za-z0-9_-]{1,128}", path))
    )
    if not allowed:
        return JSONResponse({"error": "not found"}, status_code=404)
    return await call_next(request)


@app.get("/openbot/pool/{provider}")
async def pool_status(provider: str):
    if provider != "openai-codex":
        return JSONResponse({"error": "unsupported"}, status_code=400)
    from hermes_cli.auth import get_provider_auth_state, read_credential_pool
    entries = read_credential_pool(provider)
    pooled = any(isinstance(row, dict) and row.get("auth_type") == "oauth" and bool(row.get("access_token")) for row in entries)
    state = get_provider_auth_state(provider) or {}
    tokens = state.get("tokens") or {}
    codex_singleton = provider == "openai-codex" and state.get("auth_mode") == "chatgpt" and bool(tokens.get("access_token")) and bool(tokens.get("refresh_token"))
    return {"connected": pooled or codex_singleton}


@app.get("/openbot/ready")
async def ready():
    return {"ok": True}


app.include_router(router)
parent = os.getppid()


def stop_orphan():
    deadline = time.monotonic() + 16 * 60
    while time.monotonic() < deadline and os.getppid() == parent:
        time.sleep(1)
    os._exit(0)


threading.Thread(target=stop_orphan, daemon=True).start()
sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
sock.bind(("127.0.0.1", 0))
sock.listen(128)
print(sock.getsockname()[1], flush=True)
server = uvicorn.Server(uvicorn.Config(app, log_level="critical", access_log=False))
server.run(sockets=[sock])
