#!/bin/sh
# The image's `gh`: use the person's TurnoGit token, never a session copied into the image.
#
# The deployment sets TURNO_GH_TOKEN_URL (a per-run endpoint) or TURNO_GH_TOKEN_FILE (a 0600 file).
# The endpoint's only credential is the signed run token in TURNO_RUN_TOKEN_FILE; the command never
# receives COMPUTER_TOKEN, which is the computer's master key. The token is put in GH_TOKEN for this
# gh process only and is never echoed. TURNO_GH_REAL is a test seam; production uses /usr/bin/gh.
set -eu

if [ -z "${GH_TOKEN:-}" ] && [ -z "${GITHUB_TOKEN:-}" ]; then
  # The command calls gh/git but also runs another network program (#570). The token was withheld
  # on purpose; the sentence asks the person to run the GitHub command on its own.
  if [ -n "${TURNO_GH_SEPARATE_MESSAGE:-}" ]; then
    printf '%s\n' "$TURNO_GH_SEPARATE_MESSAGE" >&2
    exit 4
  fi
  # The person has no GitHub link (#570). A folder command on their Mac gets this sentence in
  # their language instead of "gh auth login", which names a step this sandbox cannot take.
  if [ -n "${TURNO_GH_NOT_CONNECTED_MESSAGE:-}" ]; then
    printf '%s\n' "$TURNO_GH_NOT_CONNECTED_MESSAGE" >&2
    exit 4
  fi
  if [ -n "${TURNO_GH_TOKEN_URL:-}" ]; then
    if [ -z "${TURNO_RUN_TOKEN_FILE:-}" ] || [ ! -r "$TURNO_RUN_TOKEN_FILE" ]; then
      printf '%s\n' "The run token is missing." >&2
      exit 1
    fi
    run_token=$(cat "$TURNO_RUN_TOKEN_FILE") || exit 1
    response=$(mktemp) || exit 1
    code=$(curl -sS --request POST -o "$response" -w '%{http_code}' \
      -H "X-Turno-Run-Token: $run_token" \
      "$TURNO_GH_TOKEN_URL") || { rm -f "$response"; exit 1; }
    if [ "$code" != "200" ]; then
      cat "$response" >&2
      rm -f "$response"
      exit 1
    fi
    GH_TOKEN=$(cat "$response")
    rm -f "$response"
    [ -n "$GH_TOKEN" ] || exit 1
    export GH_TOKEN
  elif [ -n "${TURNO_GH_TOKEN_FILE:-}" ] && [ -r "$TURNO_GH_TOKEN_FILE" ]; then
    GH_TOKEN=$(cat "$TURNO_GH_TOKEN_FILE") || exit 1
    export GH_TOKEN
  fi
fi

exec "${TURNO_GH_REAL:-/usr/bin/gh}" "$@"
