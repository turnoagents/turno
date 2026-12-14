#!/usr/bin/env python3
"""Read-only Docker event collection for one explicitly named Compose project.

Run before the measured Start/Quit, stop with Ctrl-C. Output contains only Compose
service, event, time, short container id and non-secret configuration hashes.
No Docker logs, environment variables, inspect JSON or output from the app is saved.
"""
import argparse
import json
import re
import subprocess
import sys

NAME = re.compile(r"^[a-z0-9][a-z0-9_-]{0,62}$")
SERVICES = {"postgres", "migrate", "server", "worker", "hermes", "agent-computer", "supervisor", "spire-init", "spire-server", "spire-agent", "agent-bot", "agent-harness", "agent-langgraph"}
ACTIONS = {"create", "start", "kill", "die", "stop", "destroy", "health_status: healthy", "health_status: unhealthy"}


def safe_event(event):
    attrs = event.get("Actor", {}).get("Attributes", {})
    service = attrs.get("com.docker.compose.service", "")
    action = event.get("Action", "")
    if service not in SERVICES or action not in ACTIONS:
        return None
    identity = event.get("id", "")
    if not re.fullmatch(r"[0-9a-f]{12,64}", identity):
        return None
    ns = event.get("timeNano")
    if not isinstance(ns, int):
        return None
    return {"time_ns": ns, "service": service, "event": action, "container": identity[:12]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--project", required=True, help="exact Compose project to observe")
    args = parser.parse_args()
    if not NAME.fullmatch(args.project):
        parser.error("project must be a Compose project name")
    command = ["docker", "events", "--filter", "type=container", "--filter", f"label=com.docker.compose.project={args.project}", "--format", "{{json .}}"]
    print(json.dumps({"project": args.project, "note": "events observed after this collector started; grace periods need a separate inspect"}), flush=True)
    with subprocess.Popen(command, stdout=subprocess.PIPE, text=True) as proc:
        try:
            for line in proc.stdout:
                try:
                    event = safe_event(json.loads(line))
                except (json.JSONDecodeError, AttributeError, TypeError):
                    continue
                if event:
                    print(json.dumps(event), flush=True)
        except KeyboardInterrupt:
            proc.terminate()
        finally:
            if proc.poll() is None:
                proc.terminate()
            proc.wait()
    return 0 if proc.returncode in (0, -15, 143) else proc.returncode


if __name__ == "__main__":
    sys.exit(main())
