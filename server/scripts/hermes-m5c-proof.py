"""Run the M5c plugin client against the fake ACP agent and print the result.

The Bun harness sets HERMES_SOURCE (the Hermes checkout), the environment the plugin's clean-env
allowlist expects, and passes the fake agent script and its log path as arguments.
"""

import importlib.util
import json
import sys
from pathlib import Path

PLUGIN = Path(__file__).resolve().parent / "hermes-claude-code-plugin" / "__init__.py"
FAKE = Path(sys.argv[1]).resolve()
LOG = Path(sys.argv[2]).resolve()


def load_plugin():
    spec = importlib.util.spec_from_file_location(
        "openbot_claude_code_acp",
        PLUGIN,
        submodule_search_locations=[str(PLUGIN.parent)],
    )
    if spec is None or spec.loader is None:
        raise RuntimeError("could not load the plugin")
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


def main():
    module = load_plugin()
    from providers import get_provider_profile

    profile = get_provider_profile("claude-code-acp")
    if profile is None:
        raise RuntimeError("the claude-code-acp provider was not registered")
    client = module.ClaudeCodeACPClient(
        acp_command=sys.executable,
        acp_args=["-I", str(FAKE), str(LOG)],
    )
    try:
        completion = client.chat.completions.create(
            model="claude-opus-5-5",
            messages=[
                {"role": "system", "content": "Be brief."},
                {"role": "user", "content": "hello from the proof"},
            ],
        )
        text = completion.choices[0].message.content
        unknown_error = None
        try:
            client.chat.completions.create(
                model="claude-opus-9-9",
                messages=[{"role": "user", "content": "this must not run"}],
            )
        except Exception as exc:  # the plugin must refuse the unknown id before the prompt
            unknown_error = str(exc)
        print(
            json.dumps(
                {
                    "text": text,
                    "provider": profile.name,
                    "authType": profile.auth_type,
                    "unknownModelError": unknown_error,
                }
            )
        )
    finally:
        client.close()


if __name__ == "__main__":
    main()
