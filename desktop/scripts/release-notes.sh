#!/usr/bin/env bash
# What's new in a desktop release, for the update card (#363).
#
#   desktop/scripts/release-notes.sh SINCE [MAX] > notes.json
#
# SINCE is the day the previous release went out (YYYY-MM-DD) or a tag from this repository
# (v1.0.3), resolved to the day of that commit. The items are the titles of the issues closed in
# turnoagents/turno since then, newest first, at most MAX (default 5). Nothing is written by hand
# here: an issue title is the item. Titles are Portuguese on this board, so "en" repeats them and
# says so with "needsReview": true; whoever releases translates them, or passes their own file to
# beta-release.sh as NOTES_FILE.
#
# No issue closed since SINCE prints `null`, and the card then shows no list.
#
# Dry run, without asking GitHub: RELEASE_NOTES_FIXTURE=file reads that JSON (the shape
# `gh issue list --json number,title,closedAt` prints) instead of the live list.
set -euo pipefail

usage() {
  echo "usage: release-notes.sh SINCE [MAX]" >&2
  exit 1
}

[ "$#" -ge 1 ] && [ -n "$1" ] || usage

SINCE="$1"
MAX="${2:-5}"
REPO="${RELEASE_NOTES_REPO:-turnoagents/turno}"

# A tag becomes the day of the commit it points at; nobody has to look the date up by hand.
if ! [[ "$SINCE" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]]; then
  if commit="$(git rev-parse --verify --quiet "$SINCE^{commit}" 2>/dev/null)" && [ -n "$commit" ]; then
    SINCE="$(git log -1 --format=%ad --date=short "$commit")"
  else
    echo "SINCE must be YYYY-MM-DD or a tag, got: $SINCE" >&2
    exit 2
  fi
fi

# The shape alone would let 2026-13-01 through and search a day that does not exist, so the day is
# parsed and must come back unchanged.
if parsed="$(date -j -f "%Y-%m-%d" "$SINCE" +%Y-%m-%d 2>/dev/null)"; then
  :
elif parsed="$(date -d "$SINCE" +%Y-%m-%d 2>/dev/null)"; then
  :
else
  parsed=""
fi
if [ "$parsed" != "$SINCE" ]; then
  echo "SINCE must be a real day, got: $SINCE" >&2
  exit 2
fi

if ! [[ "$MAX" =~ ^[1-9][0-9]*$ ]]; then
  echo "MAX must be a positive number, got: $MAX" >&2
  exit 2
fi

if [ -n "${RELEASE_NOTES_FIXTURE:-}" ]; then
  ISSUES="$(cat "$RELEASE_NOTES_FIXTURE")"
else
  # `sort:updated-desc` keeps the 100 newest closed issues rather than the 100 newest opened, which
  # is what matters when a release has more than a hundred issues closed since the last one.
  ISSUES="$(gh issue list -R "$REPO" --state closed \
    --search "closed:>=$SINCE sort:updated-desc" \
    --limit 100 --json number,title,closedAt)"
fi

jq --argjson max "$MAX" '
  [ .[] | select((.title // "") | test("\\S")) ]
  | sort_by(.closedAt) | reverse | .[:$max]
  | if length == 0 then null
    else { pt: map(.title), en: map(.title), needsReview: true } end
' <<<"$ISSUES"
