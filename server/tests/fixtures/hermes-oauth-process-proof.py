"""Strategy proof only. Run exclusively inside a container started with --network none."""
import json
import os
import signal
import subprocess
import sys
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from hermes_constants import set_hermes_home_override
from hermes_cli.auth import clear_provider_auth, resolve_codex_runtime_credentials


if len(sys.argv) > 1 and sys.argv[1] == "worker":
    # A process holding the credential stands in for the Hermes gateway cache. Do not print it.
    profile = Path(os.environ["TEST_HERMES_HOME"]) / "profiles" / "bot-test"
    set_hermes_home_override(profile)
    try:
        credential = resolve_codex_runtime_credentials(refresh_if_expiring=False)
    except Exception:
        print("NO_CREDENTIAL", flush=True)
        sys.exit(2)
    if not credential.get("api_key"):
        raise RuntimeError("No fake credential loaded")
    from run_agent import AIAgent
    agent = AIAgent(provider="openai-codex", api_mode="codex_responses", model="gpt-5.4", base_url=os.environ["FAKE_MODEL_URL"], api_key=credential["api_key"], quiet_mode=True, max_iterations=1, skip_context_files=True, skip_memory=True, skip_background_review=True, enabled_toolsets=[])
    print("READY", flush=True)
    for line in sys.stdin:
        if line.strip() == "run":
            agent.run_conversation("Say hello")
        elif line.strip() == "inspect":
            print("CACHED" if agent is not None else "MISSING", flush=True)
    sys.exit(0)

class SlowModel(BaseHTTPRequestHandler):
    calls = 0
    started = threading.Event()
    release = threading.Event()

    def log_message(self, *args):
        pass

    def do_POST(self):
        self.rfile.read(int(self.headers.get("content-length", "0")))
        type(self).calls += 1
        type(self).started.set()
        type(self).release.wait(10)
        try:
            self.send_response(503)
            self.end_headers()
        except BrokenPipeError:
            pass

fake_model = ThreadingHTTPServer(("127.0.0.1", 0), SlowModel)
threading.Thread(target=fake_model.serve_forever, daemon=True).start()

with tempfile.TemporaryDirectory(prefix="m5b-process-") as root:
    home = Path(root)
    profile = home / "profiles" / "bot-test"
    profile.mkdir(parents=True)
    (profile / "config.yaml").write_text(json.dumps({"model": {"provider": "openai-codex", "default": "gpt-5.4"}, "auth": {"adopt_external_logins": False}}))
    env = {**os.environ, "TEST_HERMES_HOME": root, "HOME": root, "HERMES_HOME": root, "HERMES_TEST_SKIP_BOOTSTRAP": "1", "PYTHONDONTWRITEBYTECODE": "1", "FAKE_MODEL_URL": f"http://127.0.0.1:{fake_model.server_port}"}
    seed = subprocess.run([sys.executable, "/fixture/hermes-oauth-fake-runtime.py", "/opt/hermes", "seed"], env=env, capture_output=True, timeout=60)
    if seed.returncode:
        raise RuntimeError("Seeding the fake credential failed")
    old = subprocess.Popen([sys.executable, __file__, "worker"], env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    try:
        if old.stdout.readline().strip() != "READY":
            raise RuntimeError("Worker could not load the fake account")
        old.stdin.write("run\n")
        old.stdin.flush()
        if not SlowModel.started.wait(15):
            raise RuntimeError("Fake model did not receive the agent's request")
        os.kill(old.pid, signal.SIGTERM)
        old.wait(timeout=5)
        if old.poll() is None:
            raise RuntimeError("Old process still running")
        SlowModel.release.set()
        os.environ["HERMES_HOME"] = root
        set_hermes_home_override(home)
        if not clear_provider_auth("openai-codex"):
            raise RuntimeError("Fake account was not removed")
        new = subprocess.Popen([sys.executable, __file__, "worker"], env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        try:
            first = new.stdout.readline().strip()
            new.wait(timeout=20)
            if first != "NO_CREDENTIAL" or new.returncode != 2 or new.pid == old.pid:
                raise RuntimeError("New process did not refuse the missing fake account")
            if SlowModel.calls != 1:
                raise RuntimeError("Unexpected fake model calls after process termination")
        finally:
            if new.poll() is None:
                new.kill()
                new.wait()
    finally:
        if old.poll() is None:
            old.kill()
            old.wait()
fake_model.shutdown()
print("process strategy: AIAgent stopped during fake model call; restarted worker refused missing fake account")
