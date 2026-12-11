#!/usr/bin/env bash
# Make one encrypted backup of the Progoti database.
#
#   DATABASE_URL=postgresql://...  BACKUP_PASSPHRASE=...  scripts/backup.sh [output-dir]
#
# Writes <output-dir>/progoti-YYYY-MM-DD_HHMM.dump.gpg (default output-dir: ./backups) and prints its path.
# The dump is pg_dump's compressed "custom" format, encrypted with AES-256 using the passphrase.
# Without the passphrase the file cannot be read, so keep the passphrase somewhere safe outside GitHub too.
# Requires pg_dump of the same major version as the server (or newer) and gpg.
set -euo pipefail

: "${DATABASE_URL:?Set DATABASE_URL to the database to back up}"
: "${BACKUP_PASSPHRASE:?Set BACKUP_PASSPHRASE (used to encrypt the backup)}"

out_dir="${1:-backups}"
umask 077
mkdir -p "$out_dir"
stamp="$(TZ=Asia/Dhaka date +%Y-%m-%d_%H%M)"
file="$out_dir/progoti-$stamp.dump.gpg"

# The passphrase goes through a private temp file, never the command line (visible in process lists).
passfile="$(mktemp)"
done_ok=0
cleanup() {
  rm -f "$passfile"
  if [ "$done_ok" != 1 ]; then rm -f "$file"; fi
}
trap cleanup EXIT
printf '%s' "$BACKUP_PASSPHRASE" > "$passfile"

pg_dump --format=custom --compress=9 --no-owner --no-privileges --dbname="$DATABASE_URL" \
  | gpg --batch --yes --quiet --pinentry-mode loopback --passphrase-file "$passfile" \
      --symmetric --cipher-algo AES256 --output "$file"

if [ ! -s "$file" ]; then
  echo "backup failed: $file is empty" >&2
  exit 1
fi
done_ok=1
echo "$file"
