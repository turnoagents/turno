"""Loopback-only proof of the pinned Hermes route patch; no real provider credentials.

Run with the runtime's own interpreter, so `openai` and the pinned source resolve:

    HERMES_TEST_SOURCE=<runtime>/src \
      <runtime>/hermes/installs/.../environments/.../venv/bin/python3 -I \
      server/tests/hermes-fallback-reasoning.test.py

The patch is applied by server/scripts/hermes-runtime-install.sh; this test drives the patched
`agent.route_binding` through a fake OpenAI-compatible provider and checks the effort each route
puts on the wire.
"""
import json
import os
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest.mock import patch

source = os.environ["HERMES_TEST_SOURCE"]
sys.path.insert(0, source)
requests = []

class FakeProvider(BaseHTTPRequestHandler):
    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["content-length"])))
        if not self.path.endswith("/chat/completions"):
            self.send_response(404)
            self.end_headers()
            return
        requests.append((self.path, body))
        payload = json.dumps({"id": "fake", "object": "chat.completion", "created": 1,
            "model": body["model"], "choices": [{"index": 0, "finish_reason": "stop",
            "message": {"role": "assistant", "content": "ok"}}]}).encode()
        self.send_response(200)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)
    def log_message(self, *_args):
        pass

server = ThreadingHTTPServer(("127.0.0.1", 0), FakeProvider)
threading.Thread(target=server.serve_forever, daemon=True).start()
root = f"http://127.0.0.1:{server.server_port}"
route = lambda entry: f"{root}/a/{entry}/v1"
config = {"agent": {"reasoning_effort": "xhigh", "openbot_fallback_reasoning": {
    route("one"): {"gpt-5": "low"},
    route("two"): {"gpt-5": "high"},
    route("three"): {"gpt-5": "medium"},
    route("four"): {"gpt-5": None},
}}}
try:
    from openai import OpenAI
    from run_agent import AIAgent
    from agent.error_classifier import FailoverReason
    def client_for(_provider, **kwargs):
        return OpenAI(base_url=kwargs["explicit_base_url"], api_key="fake-key", max_retries=0), None
    entries = [{"provider": "custom", "model": "gpt-5", "base_url": route(i), "api_key": "fake-key"} for i in ("one", "two", "three", "four")]
    with patch("model_tools.get_tool_definitions", return_value=[]), \
         patch("model_tools.check_toolset_requirements", return_value={}), \
         patch("agent.context_compressor.get_model_context_length", return_value=128000), \
         patch("hermes_cli.config.load_config", return_value=config), \
         patch("agent.auxiliary_client.resolve_provider_client", side_effect=client_for):
        agent = AIAgent(base_url=route("primary"), api_key="fake-key", provider="custom", model="gpt-5",
            reasoning_config={"enabled": True, "effort": "minimal"}, fallback_model=entries,
            quiet_mode=True, skip_context_files=True, skip_memory=True, enabled_toolsets=[])
        for index in range(5):
            if index:
                assert agent._try_activate_fallback(reason=FailoverReason.auth), f"could not activate {index}"
            kwargs = agent._build_api_kwargs([{"role": "user", "content": "test"}])
            agent.client.chat.completions.create(**kwargs)
    # "four" names no effort: it goes out at the model profile's default (medium), never the
    # global xhigh, which would be the value a fallback inherited before this patch.
    expected = [("primary", "minimal"), ("one", "low"), ("two", "high"), ("three", "medium"), ("four", "medium")]
    for (path, body), (entry, effort) in zip(requests, expected, strict=True):
        assert f"/a/{entry}/v1/" in path, (path, entry)
        assert body.get("reasoning_effort") == effort, (entry, body)
    print("PASS: primary and four routes send their own effort; the unset one uses the model default, not the global")
finally:
    server.shutdown()
    server.server_close()
