-- POST-restore 4/6: is_backend_role() named Supabase's roles
-- (supabase/migrations/20260521000018_member_hardening.sql:26-27). On Neon the
-- backend is app_service (auth.role() = 'service_role'), and object owner
-- app_migrator, which is current_user inside SECURITY DEFINER functions just
-- as `postgres` was on Supabase. neondb_owner is the console/migration admin.
create or replace function public.is_backend_role()
  returns boolean
  language sql stable
  set search_path to 'public'
as $$
  select coalesce(auth.role() = 'service_role', false)
      or current_user in ('service_role', 'app_service', 'app_migrator', 'neondb_owner');
$$;
