#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
umask 077

scratch=$(mktemp -d)
project="smpl-pilot-ci-${GITHUB_RUN_ID:-$$}-${GITHUB_RUN_ATTEMPT:-1}"
compose=(docker compose --project-name "$project")
cleanup() {
  status=$?
  if (( status )); then "${compose[@]}" logs --tail 80 gateway api storefront monitor backup db >&2 || true; fi
  "${compose[@]}" down --volumes --remove-orphans || true
  rm -rf -- "$scratch"
}
trap cleanup EXIT

export PILOT_DB_PASSWORD=$(openssl rand -hex 24)
export PILOT_APP_PASSWORD=$(openssl rand -hex 24)
export PILOT_MODERATOR_MFA_KEY=$(openssl rand -hex 32)
export PILOT_ACCOUNTS_FILE="$scratch/accounts.caddy"
export PILOT_BIND=127.0.0.1 PILOT_HOST=localhost PILOT_PORT=8443
export PILOT_ORIGIN=https://localhost:8443
export PILOT_NODE_ENV=development PILOT_MAIL_DIRECTORY=/var/lib/smpl/mail
export PILOT_SMTP_URL= PILOT_BACKUP_INTERVAL_SECONDS=30
gate_password=$(openssl rand -hex 24)
gate_hash=$(docker run --rm caddy:2.10-alpine caddy hash-password --plaintext "$gate_password")
printf 'demo %s\n' "$gate_hash" > "$PILOT_ACCOUNTS_FILE"

"${compose[@]}" up --build -d gateway backup monitor
for attempt in {1..30}; do
  if "${compose[@]}" cp gateway:/data/caddy/pki/authorities/local/root.crt "$scratch/root.crt" 2>/dev/null; then break; fi
  sleep 2
done
tls=(curl --silent --show-error --max-time 6 --cacert "$scratch/root.crt")
url=https://localhost:8443
for attempt in {1..30}; do
  code=$("${tls[@]}" --output /dev/null --write-out '%{http_code}' "$url/catalog" || true)
  if [[ "$code" == 401 ]]; then break; fi
  sleep 2
done
[[ "$code" == 401 ]]
[[ "$("${tls[@]}" --user demo:wrong --output /dev/null --write-out '%{http_code}' "$url/v1/catalog")" == 401 ]]
authenticated=("${tls[@]}" --user "demo:$gate_password" --fail)
"${authenticated[@]}" "$url/health/ready"

"${compose[@]}" exec -T \
  -e SMPL_TEST_API_URL=http://127.0.0.1:3001 \
  -e SMPL_TEST_ORIGIN="$url" \
  -e "MIGRATION_DATABASE_URL=postgresql://smpl_owner:$PILOT_DB_PASSWORD@db:5432/smpl" \
  api npm run test:smoke
"${authenticated[@]}" "$url/v1/catalog?q=PUBLIC-B" | grep -q '"sku":"PUBLIC-B"'
"${authenticated[@]}" "$url/v1/catalog?q=PUBLIC-A" | grep -q '"items":\[\]'

# The gateway sends /ru, /kk, /_next, /sitemap.xml and /robots.txt to the storefront and the rest to the API.
status() { "${tls[@]}" --user "demo:$gate_password" --output /dev/null --write-out '%{http_code}' "$url$1"; }
[[ "$("${tls[@]}" --output /dev/null --write-out '%{http_code}' "$url/ru")" == 401 ]]
"${authenticated[@]}" --dump-header "$scratch/ru.headers" --output "$scratch/ru.html" "$url/ru"
grep -q '<html lang="ru"' "$scratch/ru.html"
grep -qi "^content-security-policy:.*'nonce-" "$scratch/ru.headers"
asset=$(grep -o '/_next/static/[^"]*\.js' "$scratch/ru.html" | head -n 1)
[[ -n "$asset" && "$(status "$asset")" == 200 ]]
ref=$("${authenticated[@]}" "$url/v1/catalog?q=PUBLIC-B" | grep -o '"ref":"[0-9a-f-]*"' | head -n 1 | cut -d'"' -f4)
[[ -n "$ref" ]]
"${authenticated[@]}" --output "$scratch/kk-catalog.html" "$url/kk/catalog?q=PUBLIC-B"
grep -q "/kk/products/$ref" "$scratch/kk-catalog.html"
"${authenticated[@]}" --output "$scratch/product.html" "$url/ru/products/$ref"
grep -q 'Репутация продавца' "$scratch/product.html"
[[ "$(status /ru/products/00000000-0000-4000-8000-000000000000)" == 404 ]]
"${authenticated[@]}" --output "$scratch/sitemap.xml" "$url/sitemap.xml"
grep -q "$url/ru/products/$ref" "$scratch/sitemap.xml"
"${authenticated[@]}" "$url/robots.txt" | grep -q '^Disallow: /$'
"${authenticated[@]}" --output "$scratch/cabinet.html" "$url/"
grep -q 'Кабинет компании' "$scratch/cabinet.html"
[[ "$(status /catalog)" == 200 && "$(status /de)" == 404 ]]

cutoff=$(date +%s)
for attempt in {1..45}; do
  archive=$("${compose[@]}" exec -T backup sh -c 'ls -1t /backups/smpl-*.dump 2>/dev/null | head -n 1')
  if [[ -n "$archive" ]] && (( $("${compose[@]}" exec -T backup stat -c %Y "$archive") > cutoff )); then break; fi
  archive=''
  sleep 2
done
[[ -n "$archive" ]]
"${compose[@]}" exec -T db createdb -U smpl_owner --template=template0 smpl_pilot_recovery
"${compose[@]}" exec -T backup pg_restore --exit-on-error --single-transaction \
  --dbname=smpl_pilot_recovery "$archive"
for database in smpl smpl_pilot_recovery; do
  "${compose[@]}" exec -T db psql -XAt -v ON_ERROR_STOP=1 -U smpl_owner -d "$database" \
    -c "SELECT count(*), md5(string_agg(to_jsonb(r)::text, ',' ORDER BY order_id)) FROM order_returns r" > "$scratch/$database"
done
grep -Eq '^[1-9][0-9]*\|' "$scratch/smpl"
cmp "$scratch/smpl" "$scratch/smpl_pilot_recovery"

check_monitor() {
  local expected=$1
  for attempt in {1..20}; do
    if "${compose[@]}" exec -T monitor node -e \
      "const s=require('/tmp/smpl-monitor.json'); process.exit(s.api === $expected && s.storefront && s.backup && s.gateway ? 0 : 1)"; then
      return 0
    fi
    sleep 2
  done
  return 1
}
check_monitor true
"${compose[@]}" stop api
check_monitor false
"${compose[@]}" start api
check_monitor true
"${authenticated[@]}" "$url/health/ready"
printf '\nPilot demo passed: TLS trust, access gate, PostgreSQL smoke, storefront routing, scheduled backup, restore and monitor recovery.\n'
