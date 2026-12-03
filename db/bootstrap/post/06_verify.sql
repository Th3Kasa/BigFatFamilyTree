-- POST-restore 6/6: refuse to finish unless the security model is intact.
-- Every check raises; a clean run prints nothing. Row counts are compared
-- separately against Supabase (ops/migrate/compare-counts.mjs).
do $$
declare
  n int;
  names text;
begin
  -- RLS policies: 41 on Supabase (public schema), all restored.
  select count(*) into n from pg_policies where schemaname = 'public';
  if n <> 41 then raise exception 'verify: expected 41 RLS policies in public, found %', n; end if;

  -- RLS enabled on every table in public.
  select string_agg(relname, ', ') into names from pg_class
   where relnamespace = 'public'::regnamespace and relkind = 'r' and not relrowsecurity;
  if names is not null then raise exception 'verify: RLS is off on %', names; end if;

  -- Every SECURITY DEFINER function pins search_path.
  select string_agg(proname, ', ') into names from pg_proc
   where pronamespace in ('public'::regnamespace, 'auth'::regnamespace) and prosecdef
     and not exists (select 1 from unnest(coalesce(proconfig, '{}')) c where c like 'search_path=%');
  if names is not null then raise exception 'verify: SECURITY DEFINER without search_path: %', names; end if;

  -- Only the four trigger helpers are executable by PUBLIC (as on Supabase).
  select string_agg(p.proname, ', ') into names
    from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f'::"char", p.proowner))) a
   where p.pronamespace = 'public'::regnamespace and a.grantee = 0 and a.privilege_type = 'EXECUTE'
     and p.proname not in ('guard_people_scope', 'guard_post_update', 'set_updated_at', 'stamp_author');
  if names is not null then raise exception 'verify: executable by PUBLIC: %', names; end if;

  -- Nothing left pointing at Supabase's auth tables.
  if to_regclass('auth.users') is not null then raise exception 'verify: auth.users stub still exists'; end if;
  if exists (select 1 from pg_namespace where nspname = 'legacy_auth') then raise exception 'verify: legacy_auth still exists'; end if;
  select string_agg(proname, ', ') into names from pg_proc
   where pronamespace = 'public'::regnamespace and pg_get_functiondef(oid) ~ 'auth\.(users|identities|sessions|jwt)';
  if names is not null then raise exception 'verify: functions still reference Supabase auth: %', names; end if;

  -- Login roles: app_login can do nothing on its own; nobody unexpected bypasses RLS.
  if (select rolinherit or rolbypassrls from pg_roles where rolname = 'app_login') then
    raise exception 'verify: app_login must be NOINHERIT and NOBYPASSRLS';
  end if;
  if has_table_privilege('app_login', 'public.people', 'select') then
    raise exception 'verify: app_login can read people without SET ROLE';
  end if;
  select string_agg(rolname, ', ') into names from pg_roles
   where rolbypassrls and rolname in ('authenticated', 'anon', 'service_role', 'app_login', 'app_migrator');
  if names is not null then raise exception 'verify: unexpected BYPASSRLS on %', names; end if;
  -- The backup role bypasses RLS by necessity, so it must be strictly read-only.
  if not (select rolbypassrls from pg_roles where rolname = 'app_backup') then
    raise exception 'verify: app_backup needs BYPASSRLS for pg_dump';
  end if;
  select string_agg(c.relname, ', ') into names
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname in ('public', 'backup') and c.relkind in ('r', 'p')
     and (has_table_privilege('app_backup', c.oid, 'insert') or has_table_privilege('app_backup', c.oid, 'update')
          or has_table_privilege('app_backup', c.oid, 'delete') or has_table_privilege('app_backup', c.oid, 'truncate'));
  if names is not null then raise exception 'verify: app_backup can write to %', names; end if;
  if exists (select 1 from pg_auth_members m join pg_roles r on r.oid = m.roleid join pg_roles u on u.oid = m.member
              where u.rolname in ('app_login', 'app_service', 'app_migrator', 'app_backup') and r.rolname = 'neon_superuser') then
    raise exception 'verify: an app role is in neon_superuser';
  end if;

  -- Only the owner (app_migrator) holds TRUNCATE (ignores RLS), TRIGGER,
  -- REFERENCES or MAINTAIN on any table: no runtime or backup role does,
  -- directly, through a group role or through pg_maintain.
  select string_agg(format('%s %s on %s table(s)', x.rolname, x.priv, x.tables), '; ') into names
    from (select r.rolname, p.priv, count(*) tables
            from pg_class c join pg_namespace s on s.oid = c.relnamespace
           cross join (values ('authenticated'), ('anon'), ('service_role'), ('app_login'), ('app_service'), ('app_backup')) r(rolname)
           cross join (values ('truncate'), ('trigger'), ('references'), ('maintain')) p(priv)
           where s.nspname in ('public', 'backup') and c.relkind in ('r', 'p', 'v', 'm', 'f')
             and has_table_privilege(r.rolname, c.oid, p.priv)
           group by 1, 2) x;
  if names is not null then raise exception 'verify: owner-only table privileges granted: %', names; end if;

  -- No member, server or backup role can create temporary tables (pre/01
  -- revokes TEMPORARY from PUBLIC): a temp table would shadow an unqualified
  -- table name inside a SECURITY DEFINER function, since pg_temp is searched
  -- first. app_migrator must keep it: REFRESH MATERIALIZED VIEW CONCURRENTLY
  -- (people_refresh_groups, on every people write) builds a temp table as the
  -- view's owner.
  select string_agg(rolname, ', ') into names
    from unnest(array['authenticated', 'anon', 'service_role', 'app_login', 'app_service', 'app_backup']) rolname
   where has_database_privilege(rolname, current_database(), 'temporary');
  if names is not null then raise exception 'verify: can create temporary tables: %', names; end if;
  if not has_database_privilege('app_migrator', current_database(), 'temporary') then
    raise exception 'verify: app_migrator needs TEMPORARY (person_groups is refreshed concurrently on every people write)';
  end if;

  -- Member roles cannot touch Better Auth tables.
  if has_table_privilege('authenticated', 'public.account', 'select')
     or has_table_privilege('anon', 'public.account', 'select')
     or has_table_privilege('authenticated', 'public.session', 'select') then
    raise exception 'verify: member roles can read Better Auth tables';
  end if;

  -- Every profile belongs to a Better Auth user; every user has a bcrypt or
  -- scrypt credential.
  select count(*) into n from public.profiles p where not exists (select 1 from public."user" u where u.id = p.id);
  if n > 0 then raise exception 'verify: % profile(s) without a user', n; end if;
  select count(*) into n from public."user" u
   where not exists (select 1 from public.account a where a.user_id = u.id and a.provider_id = 'credential' and a.password is not null);
  if n > 0 then raise exception 'verify: % user(s) without a password credential', n; end if;

  -- Ownership: nothing in public/backup/auth is owned by the console admin.
  select string_agg(c.relname, ', ') into names from pg_class c
   where c.relnamespace in ('public'::regnamespace, 'backup'::regnamespace, 'auth'::regnamespace)
     and c.relkind in ('r', 'v', 'm', 'S') and pg_get_userbyid(c.relowner) <> 'app_migrator';
  if names is not null then raise exception 'verify: not owned by app_migrator: %', names; end if;
end $$;
