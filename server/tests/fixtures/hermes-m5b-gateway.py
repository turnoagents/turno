"""Container entrypoint for the M5b disconnect proof. Run only with --network none.

PID 1 of the isolated gateway container. It serves a fake OpenAI-style Responses endpoint on loopback
and records every request in the installation home, so the host can count model calls across gateway
generations. A prompt containing `slow-run` is held for a long time so a disconnect can land during it.

It is a stand-in for the managed gateway's long-lived process, not the Hermes gateway itself: it makes
no outbound connection, and it accepts only the fake credential the bot fixture seeds.
"""
import base64
import json
import signal
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

LOG = "/opt/data/fake-model.log"
TEXT = "Hello from the fake model"
SLOW_HOLD_SECONDS = 120
_lock = threading.Lock()


def record(entry: dict) -> None:
    with _lock:
        with open(LOG, "a", encoding="utf-8") as handle:
            handle.write(json.dumps({"t": time.time(), **entry}) + "\n")


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        size = int(self.headers.get("content-length", "0"))
        body = self.rfile.read(size).decode("utf-8", "replace")
        token = self.headers.get("authorization", "").removeprefix("Bearer ")
        try:
            payload = token.split(".")[1]
            subject = json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))["sub"]
        except Exception:
            subject = None
        slow = "slow-run" in body
        record({"path": self.path, "fake_credential": subject == "fake", "slow": slow, "phase": "arrived"})
        if not self.path.endswith("/responses"):
            self.send_error(404)
            return
        if slow:
            time.sleep(SLOW_HOLD_SECONDS)
        item = {"id": "msg_fake", "type": "message", "status": "completed", "role": "assistant", "content": [{"type": "output_text", "text": TEXT, "annotations": []}]}
        response = {"id": "resp_fake", "object": "response", "created_at": int(time.time()), "model": "gpt-5.4", "status": "completed", "output": [item], "tools": [], "tool_choice": "auto", "parallel_tool_calls": True, "usage": {"input_tokens": 1, "output_tokens": 1, "total_tokens": 2, "input_tokens_details": {"cached_tokens": 0}, "output_tokens_details": {"reasoning_tokens": 0}}}
        events = [
            {"type": "response.created", "sequence_number": 0, "response": {**response, "status": "in_progress", "output": []}},
            {"type": "response.output_item.added", "sequence_number": 1, "output_index": 0, "item": {**item, "status": "in_progress", "content": []}},
            {"type": "response.output_text.delta", "sequence_number": 2, "output_index": 0, "content_index": 0, "item_id": "msg_fake", "delta": TEXT, "logprobs": []},
            {"type": "response.output_item.done", "sequence_number": 3, "output_index": 0, "item": item},
            {"type": "response.completed", "sequence_number": 4, "response": response},
        ]
        out = "".join(f"event: {event['type']}\ndata: {json.dumps(event)}\n\n" for event in events).encode() + b"data: [DONE]\n\n"
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Content-Length", str(len(out)))
        self.end_headers()
        self.wfile.write(out)
        record({"path": self.path, "fake_credential": subject == "fake", "slow": slow, "phase": "answered"})


# As PID 1 this process gets no default SIGTERM action, so it must ask to exit; otherwise every stop
# would fall through to the SIGKILL path and the graceful signal would never be proven.
signal.signal(signal.SIGTERM, lambda signum, frame: sys.exit(0))

server = ThreadingHTTPServer(("127.0.0.1", 8099), Handler)
threading.Thread(target=server.serve_forever, daemon=True).start()
with open("/opt/data/gateway-ready", "w", encoding="utf-8") as handle:
    handle.write("ready\n")
while True:
    time.sleep(3600)
