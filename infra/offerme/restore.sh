#!/bin/sh
# Full restore of the working database from one copy, after a lost server or a broken database. Destroys the current
# contents of the database. All or nothing: one transaction, the first error rolls everything back. Prints no data.
# Run from infra/offerme with the API stopped (README, "Полное восстановление"):
#   docker compose stop api backup deletions
#   docker compose run --rm --no-deps -e RESTORE_CONFIRM=smpl -v /srv/offerme-restore:/restore:ro \
#     --entrypoint sh backup /offerme/restore.sh /restore/<file>.dump
#   docker compose run --rm migrate
#   docker compose run --rm --entrypoint node -v /srv/offerme-restore:/restore:ro migrate \
#     dist/legal/privacy-cli.js tombstones replay /restore/deletions.json
#   docker compose start api backup deletions
# Until the replay the application cannot connect: people deleted since the copy must not come back.
set -eu
dump=${1:?'usage: restore.sh /restore/<file>.dump'}
[ "${RESTORE_CONFIRM:-}" = "$PGDATABASE" ] || { echo "restore_not_confirmed: set RESTORE_CONFIRM=$PGDATABASE" >&2; exit 2; }
[ -r "$dump" ] || { echo 'restore_no_file' >&2; exit 2; }
pg_restore --list "$dump" >/dev/null || { echo 'restore_bad_copy' >&2; exit 3; }
connected=$(psql -X -tA -v ON_ERROR_STOP=1 -c "SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND usename = 'smpl_app'")
[ "$connected" = 0 ] || { echo 'restore_api_running: docker compose stop api backup' >&2; exit 4; }
pg_restore --clean --if-exists --no-owner --single-transaction --exit-on-error --dbname="$PGDATABASE" "$dump"
psql -X -q -v ON_ERROR_STOP=1 --single-transaction <<'SQL'
-- Shut the application out until "tombstones replay" lets it in again.
SELECT format('REVOKE CONNECT ON DATABASE %I FROM PUBLIC, smpl_app', current_database()) \gexec
-- The copy has old sessions, reset links and invitations, some of them ended since: everyone signs in again.
SET LOCAL smpl.company_roles = 'on';
DELETE FROM sessions;
DELETE FROM password_resets;
UPDATE company_invitations SET revoked_at = now() WHERE accepted_at IS NULL AND revoked_at IS NULL;
SQL
psql -X -tA -v ON_ERROR_STOP=1 -c "SELECT 'migrations ' || count(*) FROM smpl_schema_migrations"
echo "restore_ok $(basename "$dump")"
echo 'next: migrate, then tombstones replay; the application is shut out until then'
