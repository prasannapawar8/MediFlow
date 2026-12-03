#!/usr/bin/env sh
# MediFlow database backup — consistent snapshot via the SQLite online-backup API, taken inside the
# running container (safe while staff are working), integrity-checked, gzipped, last N kept.
#
#   ./deploy/backup.sh                      # -> ./backups/mediflow-YYYYMMDD-HHMMSS.db.gz
#   BACKUP_DIR=/srv/backups KEEP=30 ./deploy/backup.sh
#
# Cron (daily 23:30 and 13:30, adjust paths):
#   30 13,23 * * *  cd /opt/mediflow && ./deploy/backup.sh >> backups/backup.log 2>&1
#
# Restore: see docs/DEPLOYMENT.md -> "Backups & restore".
set -eu

CONTAINER="${CONTAINER:-mediflow}"          # container_name in docker-compose.yml
BACKUP_DIR="${BACKUP_DIR:-./backups}"
KEEP="${KEEP:-14}"                          # number of backups to keep

mkdir -p "$BACKUP_DIR"
STAMP="$(date +%Y%m%d-%H%M%S)"
OUT="$BACKUP_DIR/mediflow-$STAMP.db"

if ! docker inspect -f '{{.State.Running}}' "$CONTAINER" 2>/dev/null | grep -q true; then
  echo "backup: container '$CONTAINER' is not running" >&2
  exit 1
fi

# The snapshot is written to a temp file in the container, checked, then streamed to stdout.
docker exec -i "$CONTAINER" python - > "$OUT" <<'PY'
import os, sqlite3, sys, tempfile

src_path = os.environ.get("MEDIFLOW_DB_PATH", "/data/hospital.db")
fd, tmp = tempfile.mkstemp(suffix=".db")
os.close(fd)
try:
    src = sqlite3.connect(f"file:{src_path}?mode=ro", uri=True)
    dst = sqlite3.connect(tmp)
    with dst:
        src.backup(dst)
    ok = dst.execute("PRAGMA integrity_check").fetchone()[0]
    dst.close()
    src.close()
    if ok != "ok":
        sys.exit(f"integrity_check failed: {ok}")
    with open(tmp, "rb") as fh:
        sys.stdout.buffer.write(fh.read())
finally:
    os.remove(tmp)
PY

if [ ! -s "$OUT" ]; then
  echo "backup: empty output, removing $OUT" >&2
  rm -f "$OUT"
  exit 1
fi

gzip -f "$OUT"
echo "backup: wrote $OUT.gz ($(du -h "$OUT.gz" | cut -f1))"

# Keep only the newest $KEEP backups.
# shellcheck disable=SC2012
ls -1t "$BACKUP_DIR"/mediflow-*.db.gz 2>/dev/null | tail -n +"$((KEEP + 1))" | while read -r old; do
  rm -f -- "$old"
  echo "backup: pruned $old"
done
