"""Bot-side fixture for the M5b disconnect proof, run with `docker exec` inside the isolated container.

  python3 -I hermes-m5b-bot.py <hermes-source> seed
  python3 -I hermes-m5b-bot.py <hermes-source> run <prompt>

`seed` stores a fake OAuth credential in the installation's Hermes pool, through Hermes's own writer.
`run` is a fresh process that resolves the pool and asks the fake model. It exits 0 when the model
answered with the pool credential, 3 when no credential resolves, and 1 for any other failure. It prints
one JSON line and never prints a token or a traceback, so nothing secret reaches the proof output.
"""
import base64
import json
import os
import sys
from pathlib import Path

source, action = sys.argv[1], sys.argv[2]
sys.path.insert(0, source)
import hermes_bootstrap  # noqa: E402,F401
from hermes_cli.auth import _save_codex_tokens, resolve_codex_runtime_credentials  # noqa: E402


def encode(data: dict) -> str:
    return base64.urlsafe_b64encode(json.dumps(data).encode()).decode().rstrip("=")


if action == "seed":
    fake = f'{encode({"alg": "none"})}.{encode({"exp": 4102444800, "sub": "fake"})}.fake'
    _save_codex_tokens({"access_token": fake, "refresh_token": "fake-refresh"})
    print(json.dumps({"status": "seeded"}))
    sys.exit(0)

if action != "run":
    print(json.dumps({"status": "error", "reason": "unknown action"}))
    sys.exit(1)

prompt = sys.argv[3] if len(sys.argv) > 3 else "Say hello"
try:
    credentials = resolve_codex_runtime_credentials(refresh_if_expiring=False)
except Exception:
    print(json.dumps({"status": "refused", "reason": "no model credential is connected"}))
    sys.exit(3)

from run_agent import AIAgent  # noqa: E402

try:
    agent = AIAgent(
        provider="openai-codex",
        api_mode="codex_responses",
        model="gpt-5.4",
        base_url=os.environ["HERMES_CODEX_BASE_URL"],
        api_key=credentials["api_key"],
        quiet_mode=True,
        max_iterations=1,
        skip_context_files=True,
        skip_memory=True,
        skip_background_review=True,
        enabled_toolsets=[],
    )
    result = agent.run_conversation(prompt)
except Exception as error:  # the type only; the message can echo request details
    print(json.dumps({"status": "error", "reason": type(error).__name__}))
    sys.exit(1)
answered = "Hello from the fake model" in str(result)
print(json.dumps({"status": "answered" if answered else "no-answer"}))
sys.exit(0 if answered else 1)
