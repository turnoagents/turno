"""Remove one provider's credentials from every Hermes home of an installation, with its gateway stopped.

Run as `python -I hermes-pool-clear.py <hermes-source> <provider>` with HERMES_HOME set to the
installation's home. It calls Hermes's own `clear_provider_auth`, which holds Hermes's auth-store lock
and writes the file atomically, for the root home and for every profile home. Then it reads the
effective pool back, the same way a new run would, including the global-root fallback.

It prints one JSON line with the homes it changed and the number of entries still resolvable. It never
prints a credential, and it never prints a path, so a failure cannot leak a token into the log.
"""
import json
import os
import re
import sys
from pathlib import Path

PROVIDER = re.compile(r"[a-z0-9-]{1,64}")


def refuse(reason: str) -> None:
    print(json.dumps({"status": "refused", "reason": reason}))
    sys.exit(2)


if len(sys.argv) != 3:
    refuse("expected the Hermes source and one provider")
source, provider = sys.argv[1], sys.argv[2]
if not PROVIDER.fullmatch(provider):
    refuse("provider id is not allowed")
if not Path(source).is_dir():
    refuse("Hermes source is missing")
if not os.environ.get("HERMES_HOME"):
    refuse("HERMES_HOME is required")

sys.path.insert(0, source)
# Activates the Hermes installation's dependency environment, as the private router does.
import hermes_bootstrap  # noqa: E402,F401
from hermes_constants import reset_hermes_home_override, set_hermes_home_override  # noqa: E402
from hermes_cli.auth import clear_provider_auth, read_credential_pool  # noqa: E402

home = Path(os.environ["HERMES_HOME"])
profiles = sorted(path for path in (home / "profiles").glob("*") if path.is_dir())
cleared = []
remaining = 0
for target in [home, *profiles]:
    scope = set_hermes_home_override(target)
    try:
        if clear_provider_auth(provider):
            cleared.append("." if target == home else target.name)
        remaining += len(read_credential_pool(provider))
    finally:
        reset_hermes_home_override(scope)

print(json.dumps({"status": "ok", "cleared": cleared, "remaining": remaining}))
