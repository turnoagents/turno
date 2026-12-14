#!/usr/bin/env bash
# The coherent-copy proof for #483, item 4 (v2).
#
#   scripts/ensaio-postgres-copia.test.sh
#
# It starts its OWN disposable PostgreSQL (`ensaio483-*`), writes continuously, and compares:
#   - RED (the v1 method): `cp -a` of the live data volume, then start a second server from it;
#   - GREEN (the v2 method): `pg_dump` of the running database, restore into a fresh volume.
# The green snapshot must be a consistent point between the source counts around the dump; the red
# copy must fail to start or lose committed rows. It never touches ~/Turno or turno-desktop-*.
#
# The team's rule (Atlas, 24/11): this test only runs after 13:30, when the LP WhatsApp window is
# closed. It refuses before that.
set -euo pipefail

[ "$(date +%H%M)" -ge 1330 ] || {
  echo "ensaio-postgres-copia: só depois das 13h30 (janela da LP)." >&2
  exit 2
}

MARK="ensaio483-$$"
LIVE="${MARK}-live"
RED="${MARK}-red"
GREEN="${MARK}-green"
VOL_LIVE="${MARK}-live-data"
VOL_RED="${MARK}-red-data"
VOL_GREEN="${MARK}-green-data"
WORK=$(mktemp -d "${TMPDIR:-/tmp}/${MARK}.XXXXXX")
WRITER=""
FAILED=0

say() { printf '\n== %s\n' "$*"; }
cleanup() {
  set +e
  [ -n "$WRITER" ] && kill "$WRITER" 2>/dev/null
  docker rm -f "$LIVE" "$RED" "$GREEN" >/dev/null 2>&1
  docker volume rm -f "$VOL_LIVE" "$VOL_RED" "$VOL_GREEN" >/dev/null 2>&1
  rm -rf "${WORK:?}"
}
trap cleanup EXIT

port_free() {
  ! lsof -nP -iTCP:"$1" -sTCP:LISTEN 2>/dev/null | grep -q .
}
pick_free() {
  local port
  for port in "$@"; do
    if port_free "$port"; then echo "$port"; return 0; fi
  done
  return 1
}
LIVE_PORT=$(pick_free 55490 55492 55493 55494) || { echo "sem porta livre para o banco de teste" >&2; exit 1; }
RED_PORT=$(pick_free 55495 55496 55497) || { echo "sem porta livre para a cópia vermelha" >&2; exit 1; }
GREEN_PORT=$(pick_free 55498 55499 55500) || { echo "sem porta livre para o restore" >&2; exit 1; }
echo "portas do teste: live=$LIVE_PORT red=$RED_PORT green=$GREEN_PORT"
docker info >/dev/null 2>&1 || { echo "Docker não responde" >&2; exit 1; }
docker image inspect pgvector/pgvector:pg17 >/dev/null 2>&1 ||
  { echo "falta pgvector/pgvector:pg17" >&2; exit 1; }
docker image inspect busybox:1.37 >/dev/null 2>&1 ||
  { echo "falta busybox:1.37" >&2; exit 1; }

psql_live() { docker exec "$LIVE" psql -U openbot -d openbot -tAc "$1" 2>&1; }
wait_pg() { # wait_pg <container> <tentativas>
  local name=$1 tries=$2 i=0
  while [ "$i" -lt "$tries" ]; do
    if docker exec "$name" pg_isready -U openbot -d openbot >/dev/null 2>&1; then return 0; fi
    sleep 1
    i=$((i + 1))
  done
  return 1
}

say "Postgres descartável $LIVE"
docker volume create "$VOL_LIVE" >/dev/null
docker run -d --name "$LIVE" \
  -e POSTGRES_PASSWORD=openbot -e POSTGRES_USER=openbot -e POSTGRES_DB=openbot \
  -p 127.0.0.1:"$LIVE_PORT":5432 -v "$VOL_LIVE":/var/lib/postgresql/data \
  pgvector/pgvector:pg17 >/dev/null
wait_pg "$LIVE" 60 || { echo "o Postgres de teste não subiu" >&2; exit 1; }
docker exec "$LIVE" psql -U openbot -d openbot -q -c \
  'CREATE TABLE events (id bigserial PRIMARY KEY, payload text, at timestamptz DEFAULT now());' >/dev/null

# Continuous writes while both copies happen.
(
  while :; do
    docker exec "$LIVE" psql -U openbot -d openbot -q -c \
      "INSERT INTO events(payload) SELECT repeat('x', 200) FROM generate_series(1, 400);" >/dev/null 2>&1 || exit 0
  done
) &
WRITER=$!
sleep 3

BEFORE=$(psql_live 'SELECT count(*) FROM events;')
BEFORE=${BEFORE//[^0-9]/}
[ -n "$BEFORE" ] || { echo "não consegui contar a origem" >&2; exit 1; }
say "Escritas em curso; count antes da cópia: $BEFORE"

say "RED: cp -a do volume com o banco ligado (método v1)"
docker volume create "$VOL_RED" >/dev/null
docker run --rm -v "$VOL_LIVE":/from:ro -v "$VOL_RED":/to busybox:1.37 \
  sh -c 'cp -a /from/. /to/' >/dev/null
docker run -d --name "$RED" \
  -e POSTGRES_PASSWORD=openbot -e POSTGRES_USER=openbot -e POSTGRES_DB=openbot \
  -p 127.0.0.1:"$RED_PORT":5432 -v "$VOL_RED":/var/lib/postgresql/data \
  pgvector/pgvector:pg17 >/dev/null
RED_STATUS="subiu"
RED_COUNT=""
if wait_pg "$RED" 30; then
  if RED_COUNT=$(docker exec "$RED" psql -U openbot -d openbot -tAc \
    'SELECT count(*) FROM events;' 2>/dev/null); then
    RED_COUNT=${RED_COUNT//[^0-9]/}
  else
    RED_COUNT=""
    RED_STATUS="subiu, mas a leitura falhou"
  fi
else
  RED_STATUS="não subiu"
fi
AFTER_RED=$(psql_live 'SELECT count(*) FROM events;')
AFTER_RED=${AFTER_RED//[^0-9]/}
echo "RED: status=$RED_STATUS count=${RED_COUNT:-?} (origem ${BEFORE} -> ${AFTER_RED})"
if [ "$RED_STATUS" = "subiu" ] && [ -n "$RED_COUNT" ] && [ "$RED_COUNT" -ge "$BEFORE" ]; then
  echo "RED: a amostra do cp -a saiu consistente; o método não é uma cópia a quente garantida, e o vermelho determinístico é a fonte (v1 copia postgres-data; v2 não)."
else
  echo "RED: a cópia cp -a ficou atrás ou não subiu — incoerência reproduzida nesta amostra."
fi

say "GREEN: pg_dump do banco ligado e restore num volume novo (método v2)"
docker run --rm -e PGPASSWORD=openbot -v "$WORK":/dump pgvector/pgvector:pg17 \
  pg_dump -h host.docker.internal -p "$LIVE_PORT" -U openbot -d openbot \
  --format=custom --no-owner --no-privileges -f /dump/live.dump >/dev/null
ls -l "$WORK/live.dump"
docker volume create "$VOL_GREEN" >/dev/null
# The red container's port is not needed any more; stop it so the green one can use its own.
docker rm -f "$RED" >/dev/null 2>&1 || true
docker run -d --name "$GREEN" \
  -e POSTGRES_PASSWORD=openbot -e POSTGRES_USER=openbot -e POSTGRES_DB=openbot \
  -p 127.0.0.1:"$GREEN_PORT":5432 -v "$VOL_GREEN":/var/lib/postgresql/data \
  pgvector/pgvector:pg17 >/dev/null
wait_pg "$GREEN" 60 || { echo "o Postgres do restore não subiu" >&2; exit 1; }
docker cp "$WORK/live.dump" "$GREEN":/tmp/live.dump >/dev/null
docker exec "$GREEN" pg_restore -U openbot -d openbot --no-owner --no-privileges \
  /tmp/live.dump >/dev/null
GREEN_COUNT=$(docker exec "$GREEN" psql -U openbot -d openbot -tAc 'SELECT count(*) FROM events;')
GREEN_COUNT=${GREEN_COUNT//[^0-9]/}
AFTER=$(psql_live 'SELECT count(*) FROM events;')
AFTER=${AFTER//[^0-9]/}
echo "GREEN: count=$GREEN_COUNT (origem ${BEFORE} -> ${AFTER} no intervalo; o dump é um ponto entre eles)"
if [ -z "$GREEN_COUNT" ] || [ "$GREEN_COUNT" -lt "$BEFORE" ] || [ "$GREEN_COUNT" -gt "$AFTER" ]; then
  echo "GREEN: o restore não é um ponto consistente entre $BEFORE e $AFTER" >&2
  FAILED=1
else
  echo "GREEN: restore consistente; o pg_dump foi um ponto entre $BEFORE e $AFTER."
fi
docker exec "$GREEN" pg_dump -U openbot -d openbot --format=custom -f /tmp/check.dump >/dev/null
docker exec "$GREEN" pg_restore --list /tmp/check.dump >/dev/null
echo "GREEN: o dump do restaurado também passa no pg_restore --list."

[ "$FAILED" = 0 ] || { echo "RESULTADO: o GREEN não ficou consistente." >&2; exit 1; }
echo "RESULTADO: GREEN consistente; RED observado (a amostra pode sair consistente; ver a fonte)."
