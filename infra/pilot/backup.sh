#!/bin/sh
set -eu
umask 077
case "$BACKUP_INTERVAL_SECONDS" in ''|*[!0-9]*) exit 2 ;; esac
[ "$BACKUP_INTERVAL_SECONDS" -ge 30 ] && [ "$BACKUP_INTERVAL_SECONDS" -le 43200 ] || exit 2

temporary=''
trap '[ -z "$temporary" ] || rm -f -- "$temporary"' EXIT
trap 'exit 0' TERM INT
while true; do
  stamp=$(date -u +%Y%m%dT%H%M%SZ)
  temporary=$(mktemp /backups/.pending.XXXXXX)
  if timeout 1800 pg_dump --format=custom --file="$temporary" &&
     pg_restore --list "$temporary" >/dev/null &&
     mv -- "$temporary" "/backups/smpl-$stamp.dump"; then
    temporary=''
    date -u +%s > /backups/.last-success.tmp
    chmod 644 /backups/.last-success.tmp
    mv -- /backups/.last-success.tmp /backups/last-success
    find /backups -maxdepth 1 -name 'smpl-*.dump' -type f -mtime +13 -delete
    printf '%s backup_ok\n' "$stamp"
    sleep "$BACKUP_INTERVAL_SECONDS"
  else
    rm -f -- "$temporary"
    temporary=''
    printf '%s backup_failed\n' "$stamp" >&2
    sleep 30
  fi
done
