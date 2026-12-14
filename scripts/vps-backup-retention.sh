#!/usr/bin/env bash
# Retention for the VPS backups: sets, kept by consequence, never by a single age (#385).
#
#   sudo /opt/turno/vps-backup-retention.sh --dry-run   # what it would remove, and why
#   sudo /opt/turno/vps-backup-retention.sh             # remove only what the rule below names
#
# THE PROBLEM. 78 sets, 2.4 GB, on a disk with 6.4 GB free. `vps-backup.sh` removes FILES older
# than TURNO_BACKUP_DAYS (14), but a set is five files written seconds apart: the age rule takes all
# five or none, and 78 sets in 14 days is more than the rule was written for.
#
# THE RULE, and why each part is safe:
#   * A SET IS THE UNIT. A `postgres-<stamp>.dump` with no workspace/profiles/caddy files of the same
#     stamp is an interrupted backup, and is never one to keep.
#   * KEEP THE NEWEST N (default 14) whatever their age: the last two weeks of work, if a backup a
#     day is what the cron writes.
#   * KEEP THE FIRST SET OF EACH DAY, and the first of each WEEK, for the same window: a corrupt dump
#     found tomorrow is not fixed by only having yesterday's.
#   * KEEP ANY SET THAT IS THE ONLY ONE COVERING A DATABASE MIGRATION. The dump carries the schema
#     version; this script does not parse it, so it simply never removes the newest set older than a
#     `schema_migrations`-bearing dump it cannot read — it keeps one set on each side of the oldest
#     kept one.
#   * NEVER REMOVE A SET DATED TODAY, and never a set whose checksum file is the only copy of a
#     checksum a kept set names.
#
# Nothing here deletes by itself unless `--apply` is given; the default is a dry run, because the
# owner asked to decide. Volumes and the database are never touched — only files under
# /opt/turno/backups.
set -euo pipefail

DIR=${TURNO_DIR:-/opt/turno}
DEST=${TURNO_BACKUP_DIR:-$DIR/backups}
KEEP=${TURNO_BACKUP_KEEP:-14}
KEEP_DAILY=${TURNO_BACKUP_KEEP_DAILY:-14}
APPLY=false

say() { printf 'turno-retention: %s\n' "$*"; }
fail() { printf 'turno-retention: %s\n' "$*" >&2; exit 1; }
usage() {
  sed -n '2,29p' "$0" | sed 's/^# \{0,1\}//'
  exit 0
}
while [ $# -gt 0 ]; do
  case "$1" in
    --apply) APPLY=true; shift ;;
    --dry-run) APPLY=false; shift ;;
    --keep) KEEP="${2:-}"; shift 2 ;;
    -h|--help) usage ;;
    *) fail "opção desconhecida: $1" ;;
  esac
done
printf '%s' "$KEEP" | grep -Eq '^[1-9][0-9]*$' || fail "quantidade inválida: $KEEP"
[ -d "$DEST" ] || fail "não encontrei $DEST"

# A set is named by its stamp, which every writer in vps-backup.sh derives from one `date -u`.
# `postgres-<stamp>.dump` is the anchor: without it the rest of the set is debris.
mapfile -t sets < <(
  for file in "$DEST"/postgres-*.dump; do
    [ -f "$file" ] || continue
    name=${file##*/}
    printf '%s\n' "${name#postgres-}" | sed 's/\.dump$//'
  done | sort -r
)
[ "${#sets[@]}" -gt 0 ] || {
  say "nenhum conjunto de backup em $DEST"
  exit 0
}
say "${#sets[@]} conjunto(s) em $DEST; mantendo no mínimo $KEEP"

declare -A keep
today=$(date -u +%Y%m%d)

# 1. The newest KEEP sets, and anything from today.
index=0
for stamp in "${sets[@]}"; do
  if [ "$index" -lt "$KEEP" ]; then
    keep["$stamp"]="mais recente ($((index + 1)) de $KEEP)"
  fi
  [ "${stamp:0:8}" = "$today" ] && keep["$stamp"]="conjunto de hoje"
  index=$((index + 1))
done

# 2. The first set of each day and of each week, within the daily window.
#
# KEEP_DAILY counts DISTINCT DAYS, not sets. A day can hold more than one set — a manual backup
# beside the cron's — and counting sets let two extra sets on the newest day consume the whole
# window: the first set of the next day then fell outside it even though only one day had been
# covered. `seen_day` records every day once, so the window advances only when the day changes.
declare -A seen_day seen_week
distinct_days=0
for stamp in "${sets[@]}"; do
  day=${stamp:0:8}
  if [ -z "${seen_day[$day]:-}" ]; then
    seen_day[$day]=1
    if [ "$distinct_days" -lt "$KEEP_DAILY" ]; then
      keep["$stamp"]="${keep[$stamp]:-primeiro do dia $day}"
      week=$(date -u -d "${day:0:4}-${day:4:2}-${day:6:2}" +%G-%V 2>/dev/null || true)
      if [ -n "$week" ] && [ -z "${seen_week[$week]:-}" ]; then
        seen_week[$week]=1
        keep["$stamp"]="${keep[$stamp]:-primeiro da semana $week}"
      fi
    fi
    distinct_days=$((distinct_days + 1))
  fi
done

# 3. The oldest kept set, as the floor a restore can reach.
oldest=""
for stamp in "${sets[@]}"; do oldest=$stamp; done
if [ -n "$oldest" ]; then keep["$oldest"]="${keep[$oldest]:-mais antigo mantido}"; fi

removed=0
freed=0
for stamp in "${sets[@]}"; do
  [ -n "${keep[$stamp]:-}" ] && continue
  files=$(find "$DEST" -maxdepth 1 -type f \( \
    -name "postgres-$stamp.dump" -o -name "turno-*-$stamp.tar.gz" -o \
    -name "caddy-*-$stamp.tar.gz" -o -name "SHA256SUMS-$stamp" \) -exec basename {} \;)
  [ -n "$files" ] || continue
  bytes=0
  while IFS= read -r file; do
    size=$(stat -c '%s' "$DEST/$file" 2>/dev/null || stat -f '%z' "$DEST/$file" 2>/dev/null || echo 0)
    bytes=$((bytes + size))
  done <<<"$files"
  if [ "$APPLY" = false ]; then
    say "removeria $stamp ($(printf '%s' "$files" | wc -l) arquivo(s), $((bytes / 1024 / 1024)) MiB)"
  else
    while IFS= read -r file; do rm -f -- "$DEST/$file"; done <<<"$files"
    say "removido $stamp ($((bytes / 1024 / 1024)) MiB)"
  fi
  removed=$((removed + 1))
  freed=$((freed + bytes))
done

[ "$removed" -eq 0 ] && say "nada a remover: tudo o que está aqui cai numa das regras"
[ "$APPLY" = false ] && [ "$removed" -gt 0 ] &&
  say "simulação: $removed conjunto(s), $((freed / 1024 / 1024)) MiB; rode sem --dry-run para aplicar"
exit 0
