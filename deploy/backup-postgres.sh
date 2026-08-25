#!/bin/sh
set -eu

: "${DATABASE_ADMIN_URL:?DATABASE_ADMIN_URL is required}"
: "${BACKUP_DIRECTORY:?BACKUP_DIRECTORY is required}"

umask 077
mkdir -p "$BACKUP_DIRECTORY"
timestamp="$(date -u +%Y%m%dT%H%M%SZ)"
target="$BACKUP_DIRECTORY/madar-$timestamp.dump"

pg_dump --format=custom --no-owner --no-privileges --file="$target" "$DATABASE_ADMIN_URL"
sha256sum "$target" > "$target.sha256"
find "$BACKUP_DIRECTORY" -type f -name 'madar-*.dump*' -mtime +"${BACKUP_RETENTION_DAYS:-30}" -delete
printf 'Backup written to %s\n' "$target"

