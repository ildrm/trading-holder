#!/bin/sh
set -eu

: "${DATABASE_ADMIN_URL:?DATABASE_ADMIN_URL is required}"
: "${RESTORE_FILE:?RESTORE_FILE is required}"
: "${CONFIRM_RESTORE:?Set CONFIRM_RESTORE=restore-madar to continue}"

if [ "$CONFIRM_RESTORE" != "restore-madar" ]; then
  printf 'Restore confirmation did not match. No changes were made.\n' >&2
  exit 2
fi

sha256sum -c "$RESTORE_FILE.sha256"
pg_restore --clean --if-exists --no-owner --no-privileges --exit-on-error --dbname="$DATABASE_ADMIN_URL" "$RESTORE_FILE"
printf 'Restore completed from %s\n' "$RESTORE_FILE"

