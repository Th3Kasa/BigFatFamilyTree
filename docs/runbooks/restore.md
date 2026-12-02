# Restore runbook: Big Fat Family Tree database

Use this when the production Neon database is lost, corrupted, or wrongly changed.
Read the whole page first. Nothing here needs the old Supabase project.

## What exists (3-2-1-1-0)

| Copy | Where | Keeps | Notes |
|---|---|---|---|
| 1. Live database | Neon project `big-fat-family-tree`, branch `main` | now | Sydney (aws-ap-southeast-2) |
| 2. Neon point-in-time history | same project | the plan's restore window | fastest fix for "I just broke something" (see Option A) |
| 3. Nightly dump | Cloudflare R2 bucket `bfft-backups`, key `nightly/YYYY/MM/bfft-<UTC stamp>.dump` | 90 days | different provider and account area from Neon; **object-locked 30 days** (cannot be deleted or overwritten, even by us) |
| 0 errors | `db-restore-test` workflow | monthly | downloads the newest dump, restores it into a throwaway Neon branch and runs the full verification; a red run means the backups cannot be trusted |

Files (photos, audio) are in R2 bucket `bfft-media` and are **not** in the dump. They are only ever added or replaced by the app, and Cloudflare keeps them; the database holds their names.

## Pick the smallest fix

**Option A: roll back a recent mistake (minutes).** In the Neon console, project `big-fat-family-tree` > Branches > `main` > Restore, choose a time just before the mistake. Neon keeps the pre-restore state as a backup branch. Then run the checks in "After any restore".

**Option B: restore from the nightly dump (lost database, or older than Neon's history).** Steps below. The dump is at most about 24 hours old, so tell the family that edits since the last 03:17 Sydney backup are lost.

## Option B step by step

You need: this repository, GitHub access, and the Neon console. Never paste connection strings into chat, issues or logs.

1. **Make a new, empty Neon branch** for the restored data: Neon console > Branches > New branch from `main` (or from an empty point), name it `restore-YYYYMMDD`. Copy its **owner** connection string (direct host, not `-pooler`).
2. **Get the dump.** Either use the GitHub Action (recommended) or do it by hand:
   - Action: set the secret `NEON_RESTORE_URL` (environment `db-backup`) to the new branch's owner URL, then run workflow **DB restore test (R2 -> Neon branch)**. It restores the newest dump into that branch (it wipes the branch first, so never point it at a branch holding data you want).
   - By hand: `node ops/backup/download-latest.mjs ./latest.dump` (needs `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BACKUP_BUCKET=bfft-backups`; pass a key as the 2nd argument to pick an older dump), then `RESTORE_TARGET_URL=<owner url> bash ops/backup/restore.sh ./latest.dump` with PostgreSQL 17 client tools installed. It refuses a non-empty branch unless you add `--reset`.
3. **Read the end of the log.** Success ends with `Restore finished and verified.` after the row counts. Verification fails the run if policies, grants, roles, users or credentials are wrong.
4. **Set the role passwords** on the new branch: `node --env-file=.env.migration.local ops/migrate/set-role-passwords.mjs prod` after pointing `NEON_PROD_URL` at the restored branch. This writes `.env.neon.prod.local` (git-ignored) with fresh connection strings.
5. **Run the live privilege check:** `node --env-file=.env.neon.prod.local ops/migrate/verify-rls.mjs` must print `All RLS checks passed.`
6. **Cut over:** in Vercel, replace `DATABASE_URL` and `DATABASE_URL_SERVICE` with the new strings, redeploy, and smoke test (sign in, open the tree, upload a photo, open /admin). In Neon, make the restored branch the default branch if you want it to take the `main` role.
7. **Repoint the nightly backup** at the new branch: `powershell -ExecutionPolicy Bypass -File ops/backup/push-secrets.ps1 -Target prod`.
8. Everyone is signed out only if sessions were lost; passwords and PINs are inside the dump and keep working.

## After any restore

- `node ops/migrate/verify-rls.mjs` passes (needs the app strings in the environment).
- Log in as yourself, open the tree, check a recent photo loads.
- Run **DB backup** once by hand and confirm a new object appears in `bfft-backups`.
- Write down what failed and what was lost.

## What a restore does not bring back

- Roles and their passwords: recreated by `db/bootstrap/pre/01_roles.sql` (the restore script does this) with new random passwords from step 4.
- Edits made after the dump was taken.
- Files uploaded after the last time `bfft-media` was written (it is separate and unaffected by a database restore).

## Keys and where they live (names only)

GitHub environment `db-backup`: `NEON_BACKUP_URL` (read-only `app_backup` role, direct URL), `NEON_RESTORE_URL` (throwaway branch), `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BACKUP_BUCKET`. Rotate them by re-running `ops/backup/push-secrets.ps1`.

## Practice log

| Date | Dump used | Target | Result |
|---|---|---|---|
| (fill in after each restore test) | | | |
