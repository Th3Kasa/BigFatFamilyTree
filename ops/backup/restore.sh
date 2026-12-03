#!/usr/bin/env bash
# Restores a backup made by ops/backup/run.sh into an EMPTY (or resettable) Neon
# branch and proves the result. Used by the restore-test workflow and by hand
# (see docs/runbooks/restore.md).
#
#   RESTORE_TARGET_URL=<owner url of the branch> bash ops/backup/restore.sh <dump-file> [--reset]
#
# --reset wipes the target first (rehearsal/test branches only; refused for
# anything else unless the branch is already empty).
set -euo pipefail
DUMP="${1:?usage: restore.sh <dump-file> [--reset]}"
RESET="${2:-}"
TARGET="${RESTORE_TARGET_URL:?RESTORE_TARGET_URL not set (owner URL of the Neon branch to restore into)}"
export MIGRATE_TARGET_URL="$TARGET"
node ops/migrate/check-urls.mjs MIGRATE_TARGET_URL
# Never restore (or --reset) onto the production endpoint. The endpoint id is
# not a secret; it is the compute that serves the Neon `main` branch.
PROD_ENDPOINT_ID="ep-late-mouse-bky8qgz9"
if [[ "$TARGET" == *"$PROD_ENDPOINT_ID"* ]]; then
  echo "::error::refusing to restore onto the production endpoint. Restore into a separate Neon branch (see docs/runbooks/restore.md)."
  exit 1
fi
PSQL=(psql -X -q -v ON_ERROR_STOP=1)

echo "::group::Target"
existing=$("${PSQL[@]}" "$TARGET" -tAc "select count(*) from pg_tables where schemaname in ('public','backup','legacy_auth')")
if [ "$existing" != "0" ]; then
  if [ "$RESET" = "--reset" ]; then
    echo "target has $existing tables: resetting it"
    "${PSQL[@]}" "$TARGET" -1 -f ops/migrate/reset-rehearsal.sql
  else
    echo "::error::target is not empty ($existing tables). Restore into a fresh Neon branch, or pass --reset on a throwaway one."
    exit 1
  fi
fi
echo "::endgroup::"

echo "::group::Roles, extensions, auth shim"
# The dump has no roles or privileges (--no-owner --no-privileges); the same
# idempotent bootstrap that built production recreates them.
for f in db/bootstrap/pre/*.sql; do
  echo "$f"
  "${PSQL[@]}" "$TARGET" -1 -f "$f"
done
echo "::endgroup::"

echo "::group::Restore"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
pg_restore -l "$DUMP" > "$WORK/full.list"
grep -vE '^[0-9]+; [0-9]+ [0-9]+ (SCHEMA - public|COMMENT - SCHEMA public) ' "$WORK/full.list" > "$WORK/restore.list" || true
pg_restore --no-owner --no-privileges --exit-on-error --single-transaction \
  -L "$WORK/restore.list" -d "$TARGET" "$DUMP"
echo "::endgroup::"

echo "::group::Ownership, grants and verification"
# Only the privilege/ownership half of post/: the Better Auth tables, users and
# credentials are already in the dump, so post/01-04 (which import from the old
# Supabase tables) must NOT run.
# pre/03 made a stub auth.users for the dump's old foreign keys; post/03 drops it
# during a migration, and this path skips post/03, so drop it here.
"${PSQL[@]}" "$TARGET" -c "drop table if exists auth.users"
"${PSQL[@]}" "$TARGET" -1 -f db/bootstrap/post/05_grants_and_ownership.sql
"${PSQL[@]}" "$TARGET" -1 -f db/bootstrap/post/06_verify.sql
echo "::endgroup::"

echo "::group::Row counts in the restored database"
"${PSQL[@]}" "$TARGET" -tA -F ' ' -c "
  select 'people', count(*) from public.people union all
  select 'profiles', count(*) from public.profiles union all
  select 'relationships', count(*) from public.relationships union all
  select 'users', count(*) from public.\"user\" union all
  select 'credentials', count(*) from public.account where provider_id = 'credential'"
people=$("${PSQL[@]}" "$TARGET" -tAc "select count(*) from public.people")
users=$("${PSQL[@]}" "$TARGET" -tAc "select count(*) from public.\"user\"")
if [ "$people" -lt 1 ] || [ "$users" -lt 1 ]; then
  echo "::error::restored database has no people or no users"
  exit 1
fi
echo "::endgroup::"
echo "Restore finished and verified."
