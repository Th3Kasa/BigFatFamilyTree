-- POST-restore 5/6: privileges and ownership.
--
-- The dump is restored with --no-privileges, which would leave every function
-- EXECUTE-able by PUBLIC (the Postgres default). So: revoke everything, then
-- replay Supabase's exact ACLs for public, authenticated, anon and
-- service_role, generated from the live catalog of srmmatuyiybtgowwvixd on
-- 2026-12-02 (aclexplode over pg_proc / pg_class in schema public).

-- 1. Ownership: everything the restore created belongs to app_migrator, a
--    plain role (not neon_superuser). Owners bypass RLS (no table uses FORCE),
--    so SECURITY DEFINER functions behave as they did when owned by postgres.
--    Schemas first: a new owner of a table needs CREATE on its schema.
alter schema auth owner to app_migrator;
alter schema backup owner to app_migrator;
do $$
declare r record;
begin
  for r in
    select format('alter table %I.%I owner to app_migrator', n.nspname, c.relname) as stmt
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname in ('public', 'backup', 'auth') and c.relkind in ('r', 'p', 'v', 'm')
    union all
    select format('alter sequence %I.%I owner to app_migrator', n.nspname, c.relname)
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname in ('public', 'backup', 'auth') and c.relkind = 'S'
       and not exists (select 1 from pg_depend d where d.objid = c.oid and d.deptype in ('a', 'i'))
    union all
    select format('alter %s %I.%I(%s) owner to app_migrator',
                  case p.prokind when 'p' then 'procedure' else 'function' end,
                  n.nspname, p.proname, pg_get_function_identity_arguments(p.oid))
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname in ('public', 'auth') and p.prokind in ('f', 'p')
       and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
    union all
    select format('alter type %I.%I owner to app_migrator', n.nspname, t.typname)
      from pg_type t join pg_namespace n on n.oid = t.typnamespace
     where n.nspname = 'public' and t.typtype in ('e', 'd', 'c')
       and not exists (select 1 from pg_class c where c.reltype = t.oid)
  loop
    execute r.stmt;
  end loop;
end $$;

-- 2. Start from nothing. (Also what makes a re-run take back privileges that
--    an older version of this file granted: "all tables" covers views and
--    materialized views too.)
revoke all on all tables in schema public from public, authenticated, anon, service_role;
revoke all on all sequences in schema public from public, authenticated, anon, service_role;
revoke all on all functions in schema public from public, authenticated, anon, service_role;
revoke all on all tables in schema backup from public, authenticated, anon, service_role;
revoke all on schema backup from public, authenticated, anon;

-- 3. Functions: Supabase's EXECUTE grants, verbatim.
grant execute on function public._claim_cards() to service_role;
grant execute on function public._claim_norm(s text) to service_role;
grant execute on function public.admin_member_auth_status() to authenticated, service_role;
grant execute on function public.can_edit_person(p_target uuid) to authenticated, service_role;
grant execute on function public.claimed_person_ids() to authenticated, service_role;
grant execute on function public.delete_comment(p_comment uuid) to authenticated, service_role;
grant execute on function public.delete_person(p_id uuid) to authenticated, service_role;
grant execute on function public.delete_post(p_post uuid) to authenticated, service_role;
grant execute on function public.dismiss_checklist() to authenticated, service_role;
grant execute on function public.family_scope(p_me uuid) to service_role;
grant execute on function public.first_admin_name() to authenticated, service_role;
grant execute on function public.guard_link_request() to service_role;
grant execute on function public.guard_people_scope() to public, anon, authenticated, service_role;
grant execute on function public.guard_post_update() to public, anon, authenticated, service_role;
grant execute on function public.guard_profile_privileged_columns() to service_role;
grant execute on function public.guard_profile_super_editor() to service_role;
grant execute on function public.guard_relative_suggestion() to service_role;
grant execute on function public.is_admin() to authenticated, service_role;
grant execute on function public.is_approved() to authenticated, service_role;
grant execute on function public.is_backend_role() to authenticated, service_role;
grant execute on function public.is_super_admin() to authenticated, service_role;
grant execute on function public.is_super_editor() to authenticated, service_role;
grant execute on function public.log_audit() to service_role;
grant execute on function public.log_audit_profiles() to service_role;
grant execute on function public.mark_onboarded() to authenticated, service_role;
grant execute on function public.member_display_name(p_user uuid) to authenticated, service_role;
grant execute on function public.my_editable_person_ids() to authenticated, service_role;
grant execute on function public.my_pending_claim_person() to authenticated, service_role;
grant execute on function public.owns_person(p_person uuid) to authenticated, service_role;
grant execute on function public.refresh_person_groups() to service_role;
grant execute on function public.rls_auto_enable() to service_role;
grant execute on function public.search_people_for_claim(q text, dob date) to authenticated, service_role;
grant execute on function public.set_children_order(p_parent uuid, p_children uuid[]) to authenticated, service_role;
grant execute on function public.set_updated_at() to public, anon, authenticated, service_role;
grant execute on function public.stamp_author() to public, anon, authenticated, service_role;
-- New in the migration (post/03): server only.
grant execute on function public.create_member_profile(uuid, text, text, text, text, text, text, text, text) to service_role;

-- 4. Tables: which role may touch which table is Supabase's, verbatim (RLS is
--    what limits rows, exactly as before). The privileges are only the four
--    row operations. Supabase also granted TRUNCATE, TRIGGER, REFERENCES and
--    MAINTAIN, which PostgREST could never send; here the app sends SQL
--    directly as these roles, so they are left out:
--      TRUNCATE    ignores RLS: one injected statement could empty a table.
--      TRIGGER     lets a role attach triggers to tables it does not own.
--      REFERENCES  lets a role point foreign keys at them.
--      MAINTAIN    VACUUM/ANALYZE/REINDEX/CLUSTER/REFRESH (PG 17).
--    Nothing needs them: triggers fire and foreign keys are checked without
--    them, refresh_person_groups() refreshes person_groups as its owner
--    (SECURITY DEFINER), and app_migrator owns every table, so migrations and
--    ops keep all owner rights. post/06 fails if any of the four comes back.
do $$
declare
  t text;
  row_privs constant text := 'select, insert, update, delete';
begin
  -- authenticated + anon + service_role
  foreach t in array array['audit_log','drive_connection','events','extraction_proposals','link_requests',
                           'media_uploads','people','post_comments','post_hearts','post_media','post_tags',
                           'posts','profiles','relationships','relative_suggestions','settings','transcripts'] loop
    execute format('grant %s on table public.%I to authenticated, anon, service_role', row_privs, t);
  end loop;
  -- authenticated + service_role
  execute format('grant %s on table public.family_settings to authenticated, service_role', row_privs);
  -- service_role only
  foreach t in array array['claim_search_log','person_groups','pin_devices'] loop
    execute format('grant %s on table public.%I to service_role', row_privs, t);
  end loop;
end $$;
grant usage, select on all sequences in schema public to authenticated, service_role;

-- 5. Better Auth tables (post/01): service_role only.
revoke all on public."user", public.session, public.account, public.verification from public, authenticated, anon;
grant select, insert, update, delete on public."user", public.session, public.account, public.verification to service_role;

-- 6. backup.* snapshots (2026-10-27): service and backup only.
grant usage on schema backup to service_role, app_backup;
grant select on all tables in schema backup to service_role;

-- 7. Future objects created by app_migrator (drizzle-kit migrations): no
--    automatic grants to members, and no PUBLIC execute on new functions.
--    Each migration grants exactly what it needs, as the Supabase migrations did.
alter default privileges for role app_migrator in schema public revoke execute on functions from public;
alter default privileges for role app_migrator in schema public grant select, insert, update, delete on tables to service_role;
alter default privileges for role app_migrator in schema public grant execute on functions to service_role;
alter default privileges for role app_migrator in schema public grant usage, select on sequences to service_role;
