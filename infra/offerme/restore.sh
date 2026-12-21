#!/bin/sh
# Full restore of the working database from one copy, after a lost server or a broken database. Destroys the current
# contents of the database. All or nothing: one transaction, the first error rolls everything back. Prints no data.
# Run from infra/offerme with the API stopped (README, "Полное восстановление"):
#   docker compose stop api backup
#   docker compose run --rm --no-deps -e RESTORE_CONFIRM=smpl -v /srv/offerme-restore:/restore:ro \
#     --entrypoint sh backup /offerme/restore.sh /restore/<file>.dump
#   docker compose start api backup
set -eu
dump=${1:?'usage: restore.sh /restore/<file>.dump'}
[ "${RESTORE_CONFIRM:-}" = "$PGDATABASE" ] || { echo "restore_not_confirmed: set RESTORE_CONFIRM=$PGDATABASE" >&2; exit 2; }
[ -r "$dump" ] || { echo 'restore_no_file' >&2; exit 2; }
pg_restore --list "$dump" >/dev/null || { echo 'restore_bad_copy' >&2; exit 3; }
connected=$(psql -X -tA -v ON_ERROR_STOP=1 -c "SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND usename = 'smpl_app'")
[ "$connected" = 0 ] || { echo 'restore_api_running: docker compose stop api backup' >&2; exit 4; }
pg_restore --clean --if-exists --no-owner --single-transaction --exit-on-error --dbname="$PGDATABASE" "$dump"
psql -X -tA -v ON_ERROR_STOP=1 -c "SELECT 'migrations ' || count(*) FROM smpl_schema_migrations"
echo "restore_ok $(basename "$dump")"
