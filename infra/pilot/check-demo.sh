#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
umask 077

scratch=$(mktemp -d)
project="smpl-pilot-ci-${GITHUB_RUN_ID:-$$}-${GITHUB_RUN_ATTEMPT:-1}"
export COMPOSE_PROFILES=offsite
# The smoke suite exercises archived Smpl routes on this disposable database.
cat > "$scratch/legacy-smoke.yaml" <<'YAML'
services:
  api:
    environment:
      SMPL_LEGACY_PAID_ROUTES: "on"
YAML
compose=(docker compose --project-name "$project" -f compose.yaml -f "$scratch/legacy-smoke.yaml")
cleanup() {
  status=$?
  if (( status )); then "${compose[@]}" logs --tail 80 gateway api monitor backup db >&2 || true; fi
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
# The demo receives alerts on a local sink inside the monitor container.
export PILOT_ALERT_WEBHOOK_URL=http://127.0.0.1:9099/alerts
export PILOT_ALERT_TELEGRAM_TOKEN= PILOT_ALERT_TELEGRAM_CHAT_ID=
gate_password=$(openssl rand -hex 24)
gate_hash=$(docker run --rm caddy:2.10-alpine caddy hash-password --plaintext "$gate_password")
printf 'demo %s\n' "$gate_hash" > "$PILOT_ACCOUNTS_FILE"

# Off-host copies go to a local rclone path in the demo; the age private key stays in the scratch directory.
"${compose[@]}" build offsite
docker run --rm smpl-pilot-offsite:local age-keygen > "$scratch/age.key" 2>/dev/null
recipient=$(sed -n 's/^# public key: //p' "$scratch/age.key")
[[ "$recipient" == age1* ]]
export PILOT_OFFSITE_ENV_FILE="$scratch/offsite.env" PILOT_OFFSITE_INTERVAL_SECONDS=30 PILOT_OFFSITE_CHECK=true
printf 'OFFSITE_RECIPIENT=%s\nOFFSITE_TARGET=/backups/offsite-demo\n' "$recipient" > "$PILOT_OFFSITE_ENV_FILE"

"${compose[@]}" up --build -d gateway backup monitor offsite
"${compose[@]}" exec -d -T monitor node -e "
  const { appendFileSync } = require('node:fs');
  require('node:http').createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => body += chunk);
    request.on('end', () => { appendFileSync('/tmp/alerts.jsonl', body + '\n'); response.end('ok'); });
  }).listen(9099, '127.0.0.1');"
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

encrypted="/backups/offsite-demo/${archive##*/}.age"
for attempt in {1..45}; do
  if "${compose[@]}" exec -T offsite test -s "$encrypted"; then break; fi
  sleep 2
done
"${compose[@]}" exec -T offsite sh -c '! grep -q "PGDMP" "$1"' _ "$encrypted"
"${compose[@]}" exec -T backup sha256sum "$archive" | cut -d' ' -f1 > "$scratch/plain.sha"
"${compose[@]}" exec -T offsite sh -c 'cat > /tmp/age.key && age -d -i /tmp/age.key "$1" | sha256sum; rm -f /tmp/age.key' \
  _ "$encrypted" < "$scratch/age.key" | cut -d' ' -f1 > "$scratch/offsite.sha"
cmp "$scratch/plain.sha" "$scratch/offsite.sha"

check_monitor() {
  local expected=$1
  for attempt in {1..20}; do
    if "${compose[@]}" exec -T monitor node -e \
      "const s=require('/tmp/smpl-monitor.json'); process.exit(s.api === $expected && s.backup && s.gateway ? 0 : 1)"; then
      return 0
    fi
    sleep 2
  done
  return 1
}
wait_alert() {
  local status=$1 api=$2
  for attempt in {1..40}; do
    if "${compose[@]}" exec -T monitor node -e "
      const lines = require('node:fs').readFileSync('/tmp/alerts.jsonl', 'utf8').trim().split('\n').map(JSON.parse);
      const last = lines.at(-1);
      process.exit(last && last.status === '$status' && last.checks.api === $api && last.text ? 0 : 1);" 2>/dev/null; then
      return 0
    fi
    sleep 2
  done
  return 1
}
check_monitor true
"${compose[@]}" stop api
check_monitor false
wait_alert firing false
"${compose[@]}" start api
check_monitor true
wait_alert resolved true
"${authenticated[@]}" "$url/health/ready"
printf '\nPilot demo passed: TLS trust, access gate, PostgreSQL smoke, scheduled backup, restore, encrypted off-host copy, monitor recovery and on-call alerts.\n'
