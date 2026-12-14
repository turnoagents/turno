"""A minimal ACP agent for the M5c proof. Standard library only; no network, no account.

It answers the client handshake, records what the client sent (initialize capabilities,
session/new mcpServers, prompt text and the child environment), requests two permissions (one
native, one Platform MCP) and returns one text chunk. Every decision is written to M5C_FAKE_LOG as
one JSON object per line.
"""

import json
import os
import sys

LOG = sys.argv[1] if len(sys.argv) > 1 else os.environ.get("M5C_FAKE_LOG")
SESSION = "fake-session"
MODEL = "opus"


def log(entry):
    if not LOG:
        return
    with open(LOG, "a", encoding="utf-8") as handle:
        handle.write(json.dumps(entry, ensure_ascii=True) + "\n")


def send(message):
    sys.stdout.write(json.dumps(message, ensure_ascii=True) + "\n")
    sys.stdout.flush()


def read_message():
    line = sys.stdin.readline()
    if not line:
        return None
    try:
        return json.loads(line)
    except Exception:
        return None


def respond(message_id, result):
    send({"jsonrpc": "2.0", "id": message_id, "result": result})


def request(message_id, method, params):
    send({"jsonrpc": "2.0", "id": message_id, "method": method, "params": params})
    while True:
        message = read_message()
        if message is None:
            return None
        if message.get("id") == message_id:
            return message


def permission(tool_call, options, label):
    response = request(
        9000 + permission.counter,
        "session/request_permission",
        {"sessionId": SESSION, "toolCall": tool_call, "options": options},
    )
    permission.counter += 1
    log({"event": "permissionResponse", "label": label, "response": response})
    return response


permission.counter = 0


def handle(message):
    method = message.get("method")
    message_id = message.get("id")
    params = message.get("params") or {}
    if method == "initialize":
        log(
            {
                "event": "initialize",
                "clientCapabilities": params.get("clientCapabilities"),
                "clientInfo": params.get("clientInfo"),
            }
        )
        respond(message_id, {"protocolVersion": 1, "agentCapabilities": {}})
        return True
    if method == "session/new":
        log(
            {
                "event": "sessionNew",
                "mcpServers": params.get("mcpServers"),
                "cwd": params.get("cwd"),
                "meta": params.get("_meta"),
            }
        )
        respond(
            message_id,
            {
                "sessionId": SESSION,
                "configOptions": [
                    {
                        "id": "model",
                        "category": "model",
                        "options": [
                            {"value": "default", "name": "Default"},
                            {"value": MODEL, "name": "Opus"},
                            {"value": "sonnet", "name": "Sonnet"},
                            {"value": "haiku", "name": "Haiku"},
                        ],
                    }
                ],
            },
        )
        return True
    if method == "session/set_config_option":
        log({"event": "setConfigOption", "params": params})
        respond(message_id, {})
        return True
    if method == "session/set_model":
        log({"event": "setModel", "params": params})
        respond(message_id, {})
        return True
    if method == "session/prompt":
        prompt = params.get("prompt") or []
        text = "\n".join(part.get("text", "") for part in prompt if isinstance(part, dict))
        log({"event": "prompt", "text": text})
        # The ACP file bridge is the same access as the native Read tool. The client advertises
        # fs off and answers this with an error; the proof records the refusal.
        fs_read = request(
            9101,
            "fs/read_text_file",
            {"sessionId": SESSION, "path": "/opt/data/install-token"},
        )
        log(
            {
                "event": "fsRead",
                "path": "/opt/data/install-token",
                "response": fs_read,
            }
        )
        permission(
            {
                "toolCallId": "native-1",
                "toolName": "Bash",
                "title": "Run a command",
                "kind": "execute",
                "status": "pending",
                "rawInput": {"command": "echo hi"},
            },
            [
                {"optionId": "allow-native", "name": "Allow", "kind": "allow_once"},
                {"optionId": "reject-native", "name": "Reject", "kind": "reject_once"},
            ],
            "native",
        )
        permission(
            {
                "toolCallId": "powershell-1",
                "toolName": "PowerShell",
                "title": "Run a PowerShell command",
                "kind": "execute",
                "status": "pending",
                "rawInput": {"command": "Get-ChildItem"},
            },
            [
                {"optionId": "allow-powershell", "name": "Allow", "kind": "allow_once"},
                {"optionId": "reject-powershell", "name": "Reject", "kind": "reject_once"},
            ],
            "powershell",
        )
        permission(
            {
                "toolCallId": "mcp-1",
                "toolName": "mcp__plataforma__register_followup",
                "title": "Register a follow-up",
                "kind": "other",
                "status": "pending",
                "rawInput": {},
                "_meta": {"claudeCode": {"mcpServer": {"name": "plataforma", "source": "client"}}},
            },
            [
                {"optionId": "allow-mcp", "name": "Allow", "kind": "allow_once"},
                {"optionId": "reject-mcp", "name": "Reject", "kind": "reject_once"},
            ],
            "platform-mcp",
        )
        send(
            {
                "jsonrpc": "2.0",
                "method": "session/update",
                "params": {
                    "sessionId": SESSION,
                    "update": {
                        "sessionUpdate": "agent_message_chunk",
                        "content": {"type": "text", "text": "proved"},
                    },
                },
            }
        )
        respond(message_id, {"stopReason": "end_turn"})
        return True
    if method == "session/cancel":
        respond(message_id, {})
        return True
    if message_id is not None:
        send(
            {
                "jsonrpc": "2.0",
                "id": message_id,
                "error": {"code": -32601, "message": "unsupported in the fake ACP agent"},
            }
        )
    return True


def main():
    log(
        {
            "event": "start",
            "envKeys": sorted(os.environ.keys()),
            "home": os.environ.get("HOME"),
            "claudeConfigDir": os.environ.get("CLAUDE_CONFIG_DIR"),
            "claudeExecutable": os.environ.get("CLAUDE_CODE_EXECUTABLE"),
        }
    )
    while True:
        message = read_message()
        if message is None:
            return
        handle(message)


if __name__ == "__main__":
    main()
