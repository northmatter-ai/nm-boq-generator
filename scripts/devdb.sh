#!/usr/bin/env bash
# Local development PostgreSQL for the BOQ Generator (no credentials needed).
# Listens on 127.0.0.1:55460 only, with trust auth, user `boq`.
# Uses local PostgreSQL server binaries when found (data in .devdb); otherwise
# (e.g. macOS without Postgres) runs a Docker container (data in a Docker volume).
# Usage: scripts/devdb.sh start | stop | status
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DIR="$ROOT/.devdb"
PORT="${DEVDB_PORT:-55460}"
DBS="boq boq_test"
CONTAINER="${DEVDB_CONTAINER:-boq-devdb}"
IMAGE="${DEVDB_IMAGE:-postgres:16}"

BIN=""
for cand in $(ls -d /usr/lib/postgresql/*/bin /opt/homebrew/opt/postgresql@*/bin /usr/local/opt/postgresql@*/bin \
    /Applications/Postgres.app/Contents/Versions/latest/bin 2>/dev/null | sort -V); do
  [ -x "$cand/pg_ctl" ] && BIN="$cand"
done

if [ -n "$BIN" ] && [ -z "${DEVDB_DOCKER:-}" ]; then
  case "${1:-start}" in
    start)
      if [ ! -f "$DIR/data/PG_VERSION" ]; then
        mkdir -p "$DIR"
        "$BIN/initdb" -D "$DIR/data" -U boq --auth=trust -E UTF8 >/dev/null
      fi
      if "$BIN/pg_ctl" -D "$DIR/data" status >/dev/null 2>&1; then
        echo "devdb already running on 127.0.0.1:$PORT"
      else
        "$BIN/pg_ctl" -D "$DIR/data" -o "-p $PORT -k $DIR -c listen_addresses=127.0.0.1" -l "$DIR/postgres.log" -w start >/dev/null
        echo "devdb started on 127.0.0.1:$PORT"
      fi
      for db in $DBS; do
        "$BIN/psql" -h 127.0.0.1 -p "$PORT" -U boq postgres -tAc "SELECT 1 FROM pg_database WHERE datname='$db'" | grep -q 1 \
          || "$BIN/psql" -h 127.0.0.1 -p "$PORT" -U boq postgres -qc "CREATE DATABASE $db"
      done
      ;;
    stop) "$BIN/pg_ctl" -D "$DIR/data" stop -m fast ;;
    status) "$BIN/pg_ctl" -D "$DIR/data" status ;;
    *) echo "usage: $0 start|stop|status" >&2; exit 1 ;;
  esac
  exit 0
fi

command -v docker >/dev/null || { echo "No PostgreSQL server binaries and no Docker found" >&2; exit 1; }
docker info >/dev/null 2>&1 || { echo "Docker is not running (start Docker Desktop: open -a Docker)" >&2; exit 1; }

case "${1:-start}" in
  start)
    if [ -n "$(docker ps -q -f name="^${CONTAINER}$")" ]; then
      echo "devdb already running on 127.0.0.1:$PORT (docker: $CONTAINER)"
    elif [ -n "$(docker ps -aq -f name="^${CONTAINER}$")" ]; then
      docker start "$CONTAINER" >/dev/null
      echo "devdb started on 127.0.0.1:$PORT (docker: $CONTAINER)"
    else
      docker run -d --name "$CONTAINER" --restart unless-stopped \
        -e POSTGRES_USER=boq -e POSTGRES_DB=boq -e POSTGRES_HOST_AUTH_METHOD=trust \
        -p "127.0.0.1:$PORT:5432" -v "$CONTAINER-data:/var/lib/postgresql/data" "$IMAGE" >/dev/null
      echo "devdb created on 127.0.0.1:$PORT (docker: $CONTAINER)"
    fi
    for i in $(seq 1 30); do
      docker exec "$CONTAINER" pg_isready -h 127.0.0.1 -U boq -d postgres >/dev/null 2>&1 && break
      sleep 1
    done
    for db in $DBS; do
      docker exec "$CONTAINER" psql -h 127.0.0.1 -U boq postgres -tAc "SELECT 1 FROM pg_database WHERE datname='$db'" | grep -q 1 \
        || docker exec "$CONTAINER" psql -h 127.0.0.1 -U boq postgres -qc "CREATE DATABASE $db"
    done
    ;;
  stop) docker stop "$CONTAINER" >/dev/null && echo "devdb stopped" ;;
  status) docker ps -a -f name="^${CONTAINER}$" --format '{{.Names}}: {{.Status}}' ;;
  *) echo "usage: $0 start|stop|status" >&2; exit 1 ;;
esac
