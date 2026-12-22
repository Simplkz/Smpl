#!/bin/sh
# Every few minutes writes the list of deletions and withdrawals (kinds and record numbers, no names or contacts) next to
# the copies. After a restore the list is replayed, so people deleted since the copy do not come back (README).
set -eu
umask 022
case "$DELETIONS_INTERVAL_SECONDS" in ''|*[!0-9]*) exit 2 ;; esac
[ "$DELETIONS_INTERVAL_SECONDS" -ge 5 ] && [ "$DELETIONS_INTERVAL_SECONDS" -le 3600 ] || exit 2
trap 'exit 0' TERM INT
failed=0
while true; do
  if psql -X -tA -v ON_ERROR_STOP=1 -o /backups/.deletions.tmp -c "SELECT coalesce(json_agg(json_build_object('kind', subject_kind, 'id', subject_id)
       ORDER BY deleted_at, subject_kind, subject_id), '[]') FROM deletion_tombstones" && [ -s /backups/.deletions.tmp ]; then
    mv -- /backups/.deletions.tmp /backups/deletions.json
    date -u +%s > /backups/.deletions-last-success.tmp
    mv -- /backups/.deletions-last-success.tmp /backups/deletions-last-success
    [ "$failed" -eq 0 ] || echo 'deletions_ok_again'
    failed=0
  else
    [ "$failed" -eq 1 ] || echo 'deletions_failed' >&2
    failed=1
  fi
  sleep "$DELETIONS_INTERVAL_SECONDS" &
  wait $!
done
