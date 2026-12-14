"""Run only inside a container with --network none; no live provider can be reached."""
import json
import base64
import os
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

home = Path('/tmp/hermes-test')
home.mkdir(exist_ok=True)
profile = home / 'profiles' / 'bot-test'
profile.mkdir(parents=True, exist_ok=True)
text = 'Hello from the fake model'
requests = []


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        size = int(self.headers.get('content-length', '0'))
        self.rfile.read(size)
        if self.path.endswith('/responses'):
            token = self.headers.get('authorization', '').removeprefix('Bearer ')
            try:
                payload = token.split('.')[1]
                requests.append(json.loads(base64.urlsafe_b64decode(payload + '=' * (-len(payload) % 4)))['sub'] == 'fake')
            except Exception:
                requests.append(False)
            item = {'id': 'msg_fake', 'type': 'message', 'status': 'completed', 'role': 'assistant', 'content': [{'type': 'output_text', 'text': text, 'annotations': []}]}
            response = {'id': 'resp_fake', 'object': 'response', 'created_at': int(time.time()), 'model': 'gpt-5.4', 'status': 'completed', 'output': [item], 'tools': [], 'tool_choice': 'auto', 'parallel_tool_calls': True, 'usage': {'input_tokens': 1, 'output_tokens': 1, 'total_tokens': 2, 'input_tokens_details': {'cached_tokens': 0}, 'output_tokens_details': {'reasoning_tokens': 0}}}
            events = [
                {'type': 'response.created', 'sequence_number': 0, 'response': {**response, 'status': 'in_progress', 'output': []}},
                {'type': 'response.output_item.added', 'sequence_number': 1, 'output_index': 0, 'item': {**item, 'status': 'in_progress', 'content': []}},
                {'type': 'response.output_text.delta', 'sequence_number': 2, 'output_index': 0, 'content_index': 0, 'item_id': 'msg_fake', 'delta': text, 'logprobs': []},
                {'type': 'response.output_item.done', 'sequence_number': 3, 'output_index': 0, 'item': item},
                {'type': 'response.completed', 'sequence_number': 4, 'response': response},
            ]
            body = ''.join(f"event: {event['type']}\ndata: {json.dumps(event)}\n\n" for event in events).encode() + b'data: [DONE]\n\n'
            self.send_response(200)
            self.send_header('Content-Type', 'text/event-stream')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        else:
            self.send_error(404)


server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
threading.Thread(target=server.serve_forever, daemon=True).start()
base = f'http://127.0.0.1:{server.server_port}'
(profile / 'config.yaml').write_text(json.dumps({'model': {'provider': 'openai-codex', 'default': 'gpt-5.4'}, 'auth': {'adopt_external_logins': False}, 'agent': {'disabled_toolsets': ['terminal', 'browser', 'computer_use']}}))
(profile / '.env').write_text(f'HERMES_CODEX_BASE_URL={base}\n')
os.chmod(profile / '.env', 0o600)
env = {**os.environ, 'TEST_HERMES_HOME': str(home), 'HOME': str(home), 'HERMES_HOME': str(home), 'HERMES_CODEX_BASE_URL': base, 'HERMES_TEST_SKIP_BOOTSTRAP': '1', 'PYTHONDONTWRITEBYTECODE': '1'}
fixture = '/fixture/hermes-oauth-fake-runtime.py'
source = os.environ.get('HERMES_TEST_SOURCE', '/opt/hermes')


def run(action):
    return subprocess.run([sys.executable, fixture, source, action], env=env, capture_output=True, text=True, timeout=90)


seed = run('seed')
if seed.returncode:
    raise RuntimeError('fake credential seed failed: ' + seed.stderr[-1200:])
sys.path.insert(0, source)
os.environ['HERMES_HOME'] = str(home)
from hermes_constants import set_hermes_home_override, reset_hermes_home_override
from hermes_cli.auth import clear_provider_auth, resolve_codex_runtime_credentials
from run_agent import AIAgent
scope = set_hermes_home_override(profile)
try:
    credentials = resolve_codex_runtime_credentials(refresh_if_expiring=False)
    agent = AIAgent(provider='openai-codex', api_mode='codex_responses', model='gpt-5.4', base_url=base, api_key=credentials['api_key'], quiet_mode=True, max_iterations=1, skip_context_files=True, skip_memory=True, skip_background_review=True, enabled_toolsets=[])
    result = agent.run_conversation('Say hello')
    if text not in str(result) or requests != [True]:
        raise RuntimeError('fake agent did not answer; request_count=' + str(len(requests)))
finally:
    reset_hermes_home_override(scope)
print('agent answered using fake OAuth credential from the profile', flush=True)

if not clear_provider_auth('openai-codex'):
    raise RuntimeError('fake logout did not clear credentials')
agent.run_conversation('Say hello again')
if len(requests) != 1:
    raise RuntimeError('cached agent used the revoked credential after logout')
scope = set_hermes_home_override(profile)
try:
    try:
        resolve_codex_runtime_credentials(refresh_if_expiring=False)
    except Exception:
        pass
    else:
        raise RuntimeError('profile still resolves a credential after logout')
finally:
    reset_hermes_home_override(scope)
if len(requests) != 1:
    raise RuntimeError('unexpected fake model call after logout')
print('logout blocks credential resolution for the profile', flush=True)
server.shutdown()
