#!/usr/bin/env bash
set -euo pipefail
umask 077

: "${POSTGRES_CONTAINER:?Set POSTGRES_CONTAINER to the isolated Smpl CI service}"
: "${DATABASE_URL:?Set DATABASE_URL to the isolated recovery database}"
: "${APP_ORIGIN:?Set APP_ORIGIN to the recovery API address}"
[[ "$DATABASE_URL" == postgresql://smpl_app:*@127.0.0.1:5432/smpl_recovery ]]
[[ "$APP_ORIGIN" == http://127.0.0.1:3002 && "${PORT:-}" == 3002 ]]

backup=$(mktemp)
api_pid=''
cleanup() {
  if [[ -n "$api_pid" ]]; then kill "$api_pid" 2>/dev/null || true; fi
  rm -f -- "$backup"
}
trap cleanup EXIT

docker exec "$POSTGRES_CONTAINER" pg_dump -U smpl --format=custom --dbname=smpl > "$backup"
snapshot_time=$(date +%s)
docker exec "$POSTGRES_CONTAINER" createdb -U smpl --template=template0 smpl_recovery
docker exec -i "$POSTGRES_CONTAINER" pg_restore -U smpl --exit-on-error --single-transaction \
  --dbname=smpl_recovery < "$backup"

snapshot() {
  docker exec -i "$POSTGRES_CONTAINER" psql -XAt -v ON_ERROR_STOP=1 -U smpl -d "$1" <<'SQL'
SELECT 'migrations', count(*), md5(string_agg(to_jsonb(t)::text, ',' ORDER BY t.version)) FROM smpl_schema_migrations t
UNION ALL SELECT 'companies', count(*), md5(string_agg(to_jsonb(t)::text, ',' ORDER BY t.id)) FROM companies t
UNION ALL SELECT 'products', count(*), md5(string_agg(to_jsonb(t)::text, ',' ORDER BY t.id)) FROM products t
UNION ALL SELECT 'orders', count(*), md5(string_agg(to_jsonb(t)::text, ',' ORDER BY t.id)) FROM buyer_orders t
UNION ALL SELECT 'payments', count(*), md5(string_agg(to_jsonb(t)::text, ',' ORDER BY t.order_id)) FROM verified_order_payments t
UNION ALL SELECT 'returns', count(*), md5(string_agg(to_jsonb(t)::text, ',' ORDER BY t.order_id)) FROM order_returns t
UNION ALL SELECT 'notifications', count(*), md5(string_agg(to_jsonb(t)::text, ',' ORDER BY t.id)) FROM order_notifications t
UNION ALL SELECT 'moderator_audit', count(*), md5(string_agg(to_jsonb(t)::text, ',' ORDER BY t.id)) FROM moderator_audit t
ORDER BY 1;
SQL
}
source_snapshot=$(snapshot smpl)
[[ "$source_snapshot" == "$(snapshot smpl_recovery)" ]]
[[ "$source_snapshot" =~ returns\|[1-9] ]]
[[ "$source_snapshot" =~ moderator_audit\|[1-9] ]]

env -u MIGRATION_DATABASE_URL node dist/main.js &
api_pid=$!
curl --fail --show-error --retry 10 --retry-connrefused --retry-delay 1 "$APP_ORIGIN/health/ready"
curl --fail --silent --show-error "$APP_ORIGIN/v1/catalog" >/dev/null
printf '\nValidated restore and API readiness in %s seconds after backup.\n' "$(( $(date +%s) - snapshot_time ))"
