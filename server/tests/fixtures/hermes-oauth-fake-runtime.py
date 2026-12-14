"""Hermes test entrypoint; refuses all outbound network except IPv4 loopback."""
import base64
import json
import os
import socket
import sys

source, action = sys.argv[1:3]
sys.path.insert(0, source)
os.environ["HERMES_HOME"] = os.environ["TEST_HERMES_HOME"]
os.environ["HOME"] = os.environ["TEST_HERMES_HOME"]

original_getaddrinfo = socket.getaddrinfo


def local_dns(host, *args, **kwargs):
    if host not in ("127.0.0.1", "localhost", None):
        raise OSError("test denies non-loopback DNS")
    return original_getaddrinfo(host, *args, **kwargs)


original_connect = socket.socket.connect
original_connect_ex = socket.socket.connect_ex


def local_connect(self, address):
    if self.family in (socket.AF_INET, socket.AF_INET6) and address[0] not in ("127.0.0.1", "::1"):
        raise OSError("test denies non-loopback connection")
    return original_connect(self, address)


socket.getaddrinfo = local_dns
socket.socket.connect = local_connect


def local_connect_ex(self, address):
    if self.family in (socket.AF_INET, socket.AF_INET6) and address[0] not in ("127.0.0.1", "::1"):
        raise OSError("test denies non-loopback connection")
    return original_connect_ex(self, address)


socket.socket.connect_ex = local_connect_ex
if not os.environ.get("HERMES_TEST_SKIP_BOOTSTRAP"):
    import hermes_bootstrap  # noqa: E402,F401

if action == "seed":
    from hermes_cli.auth import _save_codex_tokens

    def enc(data):
        return base64.urlsafe_b64encode(json.dumps(data).encode()).decode().rstrip("=")

    fake = f'{enc({"alg": "none"})}.{enc({"exp": 4102444800, "sub": "fake"})}.fake'
    _save_codex_tokens({"access_token": fake, "refresh_token": "fake-refresh"})
elif action == "chat":
    sys.argv = ["hermes", "--profile", "bot-test", "chat", "-q", "Say hello", "-Q", "--max-turns", "1", "--run-budget", "30", "--ignore-rules"]
    from hermes_cli.main import main
    raise SystemExit(main())
