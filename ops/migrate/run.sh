#!/usr/bin/env bash
# Supabase -> Neon migration. Run only by .github/workflows/db-migrate.yml.
# Never echoes connection strings or keys (GitHub also masks secrets).
set -euo pipefail
MODE="${1:?mode: rehearsal|final}"
case "$MODE" in
  rehearsal) TARGET="${NEON_REHEARSAL_URL:?NEON_REHEARSAL_URL not set}" ;;
  final) TARGET="${NEON_PROD_URL:?NEON_PROD_URL not set}" ;;
  *) echo "unknown mode: $MODE" >&2; exit 2 ;;
esac
export MIGRATE_TARGET_URL="$TARGET"
SRC="${SUPABASE_DB_URL:?SUPABASE_DB_URL not set}"
# Never hand a malformed URI to pg tools: their errors echo parts of it.
node ops/migrate/check-urls.mjs SUPABASE_DB_URL MIGRATE_TARGET_URL
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
PSQL=(psql -X -q -v ON_ERROR_STOP=1)

group() { echo "::group::$*"; }
endgroup() { echo "::endgroup::"; }

group "Target must be empty"
existing=$("${PSQL[@]}" "$TARGET" -tAc "select count(*) from pg_tables where schemaname in ('public','backup','legacy_auth')")
if [ "$existing" != "0" ]; then
  if [ "$MODE" = "rehearsal" ]; then
    echo "rehearsal target has $existing tables: resetting it"
    "${PSQL[@]}" "$TARGET" -1 -f ops/migrate/reset-rehearsal.sql
  else
    echo "::error::final target is not empty ($existing tables); refusing"
    exit 1
  fi
fi
endgroup

group "Dump Supabase (public + backup schemas, auth users as CSV)"
pg_dump "$SRC" --schema=public --schema=backup --no-owner --no-privileges \
  --no-publications --no-subscriptions -Fc -f "$WORK/app.dump"
"${PSQL[@]}" "$SRC" -c "\copy (select id, email, encrypted_password, email_confirmed_at, created_at, updated_at, raw_user_meta_data, last_sign_in_at from auth.users) to '$WORK/users.csv' csv header"
"${PSQL[@]}" "$SRC" -c "\copy (select id, user_id, provider, provider_id, identity_data, created_at from auth.identities) to '$WORK/identities.csv' csv header"
endgroup

group "PRE bootstrap"
for f in db/bootstrap/pre/*.sql; do
  echo "$f"
  "${PSQL[@]}" "$TARGET" -1 -f "$f"
done
"${PSQL[@]}" "$TARGET" -1 -f ops/migrate/legacy-auth-tables.sql
"${PSQL[@]}" "$TARGET" -c "\copy legacy_auth.users from '$WORK/users.csv' csv header"
"${PSQL[@]}" "$TARGET" -c "\copy legacy_auth.identities from '$WORK/identities.csv' csv header"
"${PSQL[@]}" "$TARGET" -c "insert into auth.users (id) select id from legacy_auth.users on conflict do nothing"
endgroup

group "Restore"
# Neon already has schema public (pre/ scripts rely on it), so skip the dump's
# CREATE SCHEMA public and its comment; everything else restores as dumped.
pg_restore -l "$WORK/app.dump" > "$WORK/full.list"
grep -vE '^[0-9]+; [0-9]+ [0-9]+ (SCHEMA - public|COMMENT - SCHEMA public) ' "$WORK/full.list" > "$WORK/restore.list" || true
removed=$(( $(wc -l < "$WORK/full.list") - $(wc -l < "$WORK/restore.list") ))
if [ "$removed" -lt 1 ] || [ "$removed" -gt 2 ]; then
  echo "::error::expected to skip 1-2 public-schema entries, skipped $removed"; exit 1
fi
pg_restore --no-owner --no-privileges --exit-on-error --single-transaction \
  -L "$WORK/restore.list" -d "$TARGET" "$WORK/app.dump"
endgroup

group "POST bootstrap"
for f in db/bootstrap/post/*.sql; do
  echo "$f"
  "${PSQL[@]}" "$TARGET" -1 -f "$f"
done
endgroup

group "Compare row counts"
node ops/migrate/compare-counts.mjs
endgroup

group "Copy Storage to R2"
node scripts/migrate/copy-storage-to-r2.mjs
endgroup

echo "Migration ($MODE) finished."
