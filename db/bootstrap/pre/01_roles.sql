-- PRE-restore 1/3: roles. Idempotent. No passwords here: login passwords are
-- set separately (ops/migrate/set-role-passwords.mjs) and never committed.
--
-- NOLOGIN roles keep Supabase's names so the restored grants, policies and
-- SQL functions apply unchanged:
--   authenticated  a signed-in member (RLS applies)
--   anon           no signed-in user (RLS applies; sees no family data)
--   service_role   privileged server work (grants only; BYPASSRLS is a role
--                  attribute and is not inherited, so app_service carries it)
-- LOGIN roles (created by SQL, NOT the Neon console, so none of them is in
-- neon_superuser):
--   app_login      the app. NOINHERIT: alone it can do nothing; every query
--                  must SET ROLE authenticated/anon inside a transaction
--                  (lib/db/client.ts). A query outside the wrapper fails.
--   app_service    privileged server code (lib/db/service.ts). BYPASSRLS.
--   app_migrator   owns every object; drizzle-kit migrations and ops only.
--   app_backup     read-only (BYPASSRLS so pg_dump sees every row), for the nightly pg_dump.
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    create role service_role nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'app_login') then
    create role app_login login noinherit nobypassrls nocreatedb nocreaterole connection limit 60;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'app_service') then
    create role app_service login inherit bypassrls nocreatedb nocreaterole connection limit 20;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'app_migrator') then
    create role app_migrator login inherit nobypassrls nocreatedb nocreaterole connection limit 5;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'app_backup') then
    create role app_backup login inherit bypassrls nocreatedb nocreaterole connection limit 2;
  end if;
end $$;

-- Re-assert attributes in case a role pre-existed with different ones.
alter role authenticated nologin nobypassrls;
alter role anon nologin nobypassrls;
alter role service_role nologin nobypassrls;
alter role app_login noinherit nobypassrls;
alter role app_service bypassrls;
alter role app_migrator nobypassrls;
-- pg_dump must read every row: pg_read_all_data does not skip row-level security,
-- so the backup role needs BYPASSRLS. It is still read-only (no write privilege
-- anywhere) and its credential lives only in the db-backup environment.
alter role app_backup bypassrls;

grant authenticated, anon to app_login;
grant service_role to app_service;
-- The restore runs as neondb_owner; post/05 hands every object to app_migrator.
grant app_migrator to current_user;

-- app_backup reads everything (pg_dump) and writes nothing.
grant pg_read_all_data to app_backup;

-- Neither app role may create objects anywhere.
revoke create on schema public from public;
-- Nor temporary tables: PUBLIC has TEMPORARY on every database by default, and
-- pg_temp is searched before the pinned search_path for table names, so a temp
-- table could shadow one used unqualified inside a SECURITY DEFINER function.
-- No app code or migration creates temporary tables. The one exception is
-- internal: the people_refresh_groups trigger runs REFRESH MATERIALIZED VIEW
-- CONCURRENTLY, which builds a temp table as the view's owner, so app_migrator
-- (which no member or server role can become) keeps TEMPORARY; without it every
-- insert/update/delete on people fails. The database owner (who runs this
-- bootstrap and pg_restore) and Neon's neon_superuser keep their own grants.
-- post/06 checks both sides.
do $$
begin
  execute format('revoke temporary on database %I from public', current_database());
  execute format('grant temporary on database %I to app_migrator', current_database());
end $$;
grant usage on schema public to authenticated, anon, service_role, app_migrator, app_backup;
grant create on schema public to app_migrator;
