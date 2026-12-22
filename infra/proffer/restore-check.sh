#!/bin/sh
# Restores the newest copy into a temporary database next to the working one and prints only numbers: the applied
# migrations and the row counts of the main tables. The working database is never touched; the temporary one is
# dropped at the end. Run inside the backup service:
#   docker compose exec -T backup sh /proffer/restore-check.sh
set -eu
latest=$(ls -1t /backups/smpl-*.dump 2>/dev/null | head -n1)
[ -n "$latest" ] || { echo 'restore_check_no_backup' >&2; exit 1; }
check=smpl_restore_check
trap 'dropdb --if-exists "$check" >/dev/null 2>&1 || true' EXIT
dropdb --if-exists "$check" >/dev/null 2>&1
createdb "$check"
pg_restore --no-owner --exit-on-error --dbname="$check" "$latest"
psql -X -tA -v ON_ERROR_STOP=1 -d "$check" <<'SQL'
SELECT 'migrations ' || count(*) FROM smpl_schema_migrations;
SELECT 'companies ' || count(*) FROM companies;
SELECT 'purchase_requests ' || count(*) FROM purchase_requests;
SELECT 'offers ' || count(*) FROM offers;
SELECT 'rfq_notifications ' || count(*) FROM rfq_notifications;
SQL
echo "restore_check_ok $(basename "$latest")"
