#!/usr/bin/env bash
# Restore an encrypted Progoti backup into an EMPTY database, then check it.
#
#   RESTORE_DATABASE_URL=postgresql://...  BACKUP_PASSPHRASE=...  scripts/restore.sh progoti-....dump.gpg
#
# The target must be a new, empty database: the script refuses to touch one that already has tables,
# so it can never overwrite live data. After restoring it runs scripts/verify-backup.sql, which fails
# if the books don't balance or key tables are missing.
# Requires pg_restore and psql of the same major version as the backup (or newer) and gpg.
set -euo pipefail

backup="${1:?Usage: scripts/restore.sh <backup-file.dump.gpg>}"
: "${RESTORE_DATABASE_URL:?Set RESTORE_DATABASE_URL to an EMPTY database to restore into}"
: "${BACKUP_PASSPHRASE:?Set BACKUP_PASSPHRASE (the one used when the backup was made)}"
[ -s "$backup" ] || { echo "restore failed: $backup not found or empty" >&2; exit 1; }

here="$(cd "$(dirname "$0")" && pwd)"
umask 077
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
printf '%s' "$BACKUP_PASSPHRASE" > "$work/pass"

existing="$(psql "$RESTORE_DATABASE_URL" -XtAq -v ON_ERROR_STOP=1 -c \
  "select count(*) from information_schema.tables where table_schema not in ('pg_catalog','information_schema')")"
if [ "$existing" != 0 ]; then
  echo "restore refused: the target database already has $existing tables. Use a new, empty database." >&2
  exit 1
fi

gpg --batch --yes --quiet --pinentry-mode loopback --passphrase-file "$work/pass" \
  --decrypt --output "$work/progoti.dump" "$backup"

# One transaction: either everything is restored or nothing is.
pg_restore --no-owner --no-privileges --exit-on-error --single-transaction \
  --dbname="$RESTORE_DATABASE_URL" "$work/progoti.dump"

psql "$RESTORE_DATABASE_URL" -X -q -v ON_ERROR_STOP=1 -f "$here/verify-backup.sql"
echo "restore ok: $backup"
