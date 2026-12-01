#!/usr/bin/env bash
# Daily Postgres backup for the production stack (docs/DEPLOY.md, "Backups").
#
#   ./scripts/backup-db.sh            run from the repo folder on the server
#
# Writes backups/pingboard-YYYY-MM-DD.dump (pg_dump custom format: compressed, and
# pg_restore can restore all or part of it) and keeps the newest KEEP files (default 7).
# A dump is written to a temporary name first, so a failed run never replaces a good file.
#
# The dump contains webhook URLs and secrets only in encrypted form: restoring it is
# useless without the same ALERT_SECRET_KEY. Keep that key somewhere else (password manager).
set -euo pipefail
cd "$(dirname "$0")/.."

KEEP=${KEEP:-7}
DIR=${BACKUP_DIR:-backups}
COMPOSE=(docker compose -f docker-compose.prod.yml --env-file "${ENV_FILE:-.env.production}")

mkdir -p "$DIR"
chmod 700 "$DIR"
file="$DIR/pingboard-$(date -u +%F).dump"

# -T: no terminal, so the binary dump isn't mangled. Runs inside the postgres container,
# so no password and no published port are needed.
"${COMPOSE[@]}" exec -T postgres pg_dump -U pingboard -d pingboard --format=custom >"$file.partial"
mv "$file.partial" "$file"
echo "$(date -u +%FT%TZ) backup written: $file ($(du -h "$file" | cut -f1))"

# Keep the newest $KEEP dumps; names sort by date.
ls -1 "$DIR"/pingboard-*.dump | sort | head -n -"$KEEP" | while read -r old; do
  rm -f "$old"
  echo "$(date -u +%FT%TZ) removed old backup: $old"
done
