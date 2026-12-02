-- PRE-restore 2/3: extensions in schema `extensions`, as on Supabase.
-- The app's functions and defaults use gen_random_uuid() (core since PG13);
-- pgcrypto and uuid-ossp are kept for any function that calls them.
create schema if not exists extensions;
revoke all on schema extensions from public;
grant usage on schema extensions to authenticated, anon, service_role, app_migrator, app_backup;
create extension if not exists pgcrypto with schema extensions;
create extension if not exists "uuid-ossp" with schema extensions;
