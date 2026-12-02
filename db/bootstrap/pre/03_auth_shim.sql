-- PRE-restore 3/3: a minimal `auth` schema so the restored RLS policies,
-- column defaults and SQL functions work unchanged.
--
-- auth.uid()  -> the member the request runs for. lib/db/client.ts and
--               lib/db/service.ts set request.user_id transaction-locally
--               (set_config(..., true)), so it never leaks across pooled
--               connections. Empty or unset means no user (null).
-- auth.role() -> Supabase semantics: the role of the *caller*, unchanged inside
--               SECURITY DEFINER functions. Derived from session_user (the
--               login role), which neither SET ROLE nor definer functions change.
--
-- auth.users here is a STUB holding only ids, so the dumped foreign keys
-- restore. post/03 repoints those keys to public."user" and drops the stub.
create schema if not exists auth;
revoke all on schema auth from public;
grant usage on schema auth to authenticated, anon, service_role, app_migrator, app_backup;

create or replace function auth.uid() returns uuid
  language sql stable
  set search_path = ''
as $$
  select nullif(current_setting('request.user_id', true), '')::uuid
$$;

create or replace function auth.role() returns text
  language sql stable
  set search_path = ''
as $$
  select case session_user
    when 'app_service' then 'service_role'
    when 'app_login' then
      case when nullif(current_setting('request.user_id', true), '') is null then 'anon' else 'authenticated' end
    else null
  end
$$;

revoke all on function auth.uid() from public;
revoke all on function auth.role() from public;
grant execute on function auth.uid() to authenticated, anon, service_role, app_migrator, app_backup;
grant execute on function auth.role() to authenticated, anon, service_role, app_migrator, app_backup;

create table if not exists auth.users (id uuid primary key);
revoke all on auth.users from public;
