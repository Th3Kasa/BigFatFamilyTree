#!/usr/bin/env bash
# Nightly backup. Run only by .github/workflows/db-backup.yml.
# Never echoes connection strings or keys.
set -euo pipefail
: "${NEON_BACKUP_URL:?NEON_BACKUP_URL not set}"
# Never hand a malformed URI to pg tools: their errors echo parts of it.
node ops/migrate/check-urls.mjs NEON_BACKUP_URL

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
FILE="$WORK/bfft-$STAMP.dump"
KEY="nightly/${STAMP:0:4}/${STAMP:4:2}/bfft-$STAMP.dump"

echo "::group::Dump"
# Everything the app owns: public (incl. Better Auth tables) and backup.
# Roles/passwords are not dumped; bootstrap SQL recreates them (see the runbook).
# Session rows (live login tokens) and verification rows (reset/invite tokens)
# are working state, not data to keep: their contents stay out of the archive.
# The tables themselves are kept so a restore has the full schema.
pg_dump "$NEON_BACKUP_URL" --schema=public --schema=backup --no-owner --no-privileges \
  --no-publications --no-subscriptions \
  --exclude-table-data=public.session --exclude-table-data=public.verification \
  -Fc -f "$FILE"
echo "dump size: $(stat -c %s "$FILE") bytes"
echo "::endgroup::"

echo "::group::Verify the dump is readable and complete"
# pg_restore -l parses the whole archive TOC; a truncated or corrupt file fails.
entries=$(pg_restore -l "$FILE" | grep -c '^[0-9]' || true)
tables=$(pg_restore -l "$FILE" | grep -c ' TABLE DATA ' || true)
echo "archive entries: $entries, table data sections: $tables"
if [ "$tables" -lt 20 ]; then
  echo "::error::dump has only $tables table data sections; refusing to upload"
  exit 1
fi
echo "::endgroup::"

echo "::group::Upload to R2"
node ops/backup/upload.mjs "$FILE" "$KEY"
echo "::endgroup::"
echo "Backup finished."
