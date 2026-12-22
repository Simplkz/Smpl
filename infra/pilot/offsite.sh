#!/bin/sh
# Encrypts each verified local dump for an age public key and copies it off the host with rclone.
# The host never holds the decryption key. Retention belongs to the storage (lifecycle or object lock).
set -eu
umask 077
: "${OFFSITE_RECIPIENT:?Set the age public key}"
: "${OFFSITE_TARGET:?Set the rclone destination, for example offsite:bucket/smpl-pilot}"
case "$OFFSITE_INTERVAL_SECONDS" in ''|*[!0-9]*) exit 2 ;; esac
[ "$OFFSITE_INTERVAL_SECONDS" -ge 30 ] && [ "$OFFSITE_INTERVAL_SECONDS" -le 43200 ] || exit 2

uploaded=/backups/.offsite-uploaded
touch "$uploaded"
temporary=''
trap '[ -z "$temporary" ] || rm -f -- "$temporary"' EXIT
trap 'exit 0' TERM INT
while true; do
  failed=0
  for dump in $(ls -1tr /backups/smpl-*.dump 2>/dev/null || true); do
    name=${dump##*/}
    if grep -qxF "$name" "$uploaded"; then continue; fi
    temporary=$(mktemp /tmp/offsite.XXXXXX)
    if age --encrypt --recipient "$OFFSITE_RECIPIENT" --output "$temporary" "$dump" &&
       timeout 1800 rclone copyto --retries 3 "$temporary" "$OFFSITE_TARGET/$name.age"; then
      printf '%s\n' "$name" >> "$uploaded"
      date -u +%s > /backups/.offsite-last-success.tmp
      chmod 644 /backups/.offsite-last-success.tmp
      mv -- /backups/.offsite-last-success.tmp /backups/offsite-last-success
      printf '%s offsite_ok\n' "$name"
    else
      failed=1
      printf '%s offsite_failed\n' "$name" >&2
    fi
    rm -f -- "$temporary"
    temporary=''
    [ "$failed" -eq 0 ] || break
  done
  # The list of deletions (infra/proffer/deletions.sh), whenever it changes, under a new name each time. An empty list
  # is not sent: it is what a new, not yet restored server has.
  if [ "$failed" -eq 0 ] && [ -s /backups/deletions.json ] && [ "$(tr -d '[:space:]' < /backups/deletions.json)" != '[]' ]; then
    temporary=$(mktemp /tmp/offsite.XXXXXX)
    cp /backups/deletions.json "$temporary.json"
    sum=$(sha256sum < "$temporary.json")
    if [ "$sum" != "$(cat /backups/.offsite-deletions 2>/dev/null || true)" ]; then
      name="deletions-$(date -u +%Y%m%dT%H%M%SZ).json"
      if age --encrypt --recipient "$OFFSITE_RECIPIENT" --output "$temporary" "$temporary.json" &&
         timeout 600 rclone copyto --retries 3 "$temporary" "$OFFSITE_TARGET/$name.age"; then
        printf '%s\n' "$sum" > /backups/.offsite-deletions
        printf '%s offsite_ok\n' "$name"
      else
        failed=1
        printf '%s offsite_failed\n' "$name" >&2
      fi
    fi
    rm -f -- "$temporary" "$temporary.json"
    temporary=''
  fi
  # Forget dumps that local retention already removed.
  for name in $(cat "$uploaded"); do
    [ -e "/backups/$name" ] || sed -i "/^$name\$/d" "$uploaded"
  done
  if [ "$failed" -eq 0 ]; then sleep "$OFFSITE_INTERVAL_SECONDS"; else sleep 60; fi
done
