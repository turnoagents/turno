#!/bin/sh
# Three slices of the server suite. The default and integration commands provision a disposable
# PostgreSQL when TEST_DATABASE_URL is absent, so a clean checkout needs no setup.
#
#   bun run test:server            # non-integration, non-external
#   bun run test:server:integration# *.integration.test.ts, except external
#   bun run test:server:external   # server/tests/external-suite.txt
#
# If TEST_DATABASE_URL is set, it is used as-is (and migrated before the run); no container is
# started. The filters are file lists, not Bun flags, so they work in every Bun version.
set -eu
cd "$(dirname "$0")/../.."

mode=${1:-default}
container=""
database_url=${TEST_DATABASE_URL:-}

cleanup() {
  [ -n "$container" ] && docker rm -f "$container" >/dev/null 2>&1 || true
}
trap cleanup EXIT INT TERM

say() { printf '%s\n' "$*" >&2; }

if [ -z "$database_url" ]; then
  command -v docker >/dev/null 2>&1 || {
    say "test-server: no TEST_DATABASE_URL and no Docker. Start a disposable PostgreSQL, export TEST_DATABASE_URL, or install Docker."
    exit 1
  }
  docker image inspect pgvector/pgvector:pg17 >/dev/null 2>&1 || {
    say "test-server: the image pgvector/pgvector:pg17 is missing. Run: docker pull pgvector/pgvector:pg17"
    exit 1
  }
  container="nexus-test-server-$$"
  docker run -d --name "$container" \
    -e POSTGRES_USER=openbot -e POSTGRES_PASSWORD=openbot -e POSTGRES_DB=openbot_test \
    -p 127.0.0.1::5432 pgvector/pgvector:pg17 >/dev/null
  for i in $(seq 1 60); do
    docker exec "$container" pg_isready -U openbot -d openbot_test >/dev/null 2>&1 && break
    sleep 1
  done
  docker exec "$container" pg_isready -U openbot -d openbot_test >/dev/null 2>&1 || {
    say "test-server: the disposable PostgreSQL did not become ready."
    exit 1
  }
  port=$(docker port "$container" 5432/tcp | sed -n 's/.*://p' | head -1)
  database_url="postgres://openbot:openbot@127.0.0.1:${port}/openbot_test"
  say "test-server: using disposable PostgreSQL ${container} (${database_url%%/openbot_test})"
else
  say "test-server: using TEST_DATABASE_URL as given"
fi
export TEST_DATABASE_URL="$database_url"
export DATABASE_URL="$database_url"

# The app config is generated (and gitignored); a clean worktree does not have it.
bun run generate:app-config >/dev/null

# The database must have the journal before any test opens it. On a supplied database this is
# idempotent; on a database with a newer journal, migrate.ts refuses with its own message.
bun server/scripts/migrate.ts

files=$(mktemp)
external=$(mktemp)
chosen=$(mktemp)
trap 'rm -f "$files" "$external" "$chosen"; cleanup' EXIT INT TERM
find server/tests -type f \( -name '*.test.ts' -o -name '*.test.tsx' \) | sort > "$files"
awk -F'|' 'NF {print $1}' server/tests/external-suite.txt | sort > "$external"

if [ "$mode" = "--external" ]; then
  cp "$external" "$chosen"
elif [ "$mode" = "--integration" ]; then
  while IFS= read -r f; do
    case "$f" in *.integration.test.ts) ;; *) continue ;; esac
    grep -qxF "$f" "$external" || printf '%s\n' "$f"
  done < "$files" > "$chosen"
elif [ "$mode" = "default" ]; then
  while IFS= read -r f; do
    case "$f" in *.integration.test.ts) continue ;; esac
    grep -qxF "$f" "$external" && continue
    printf '%s\n' "$f"
  done < "$files" > "$chosen"
else
  say "test-server: unknown mode '$mode' (use default, --integration or --external)."
  exit 2
fi

count=$(wc -l < "$chosen" | tr -d ' ')
[ "$count" -gt 0 ] || { say "test-server: no files selected for $mode."; exit 1; }
say "test-server: $mode, $count files"
set --
while IFS= read -r f; do set -- "$@" "$f"; done < "$chosen"
bun test "$@"
