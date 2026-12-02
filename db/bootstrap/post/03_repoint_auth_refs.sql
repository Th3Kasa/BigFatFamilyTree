-- POST-restore 3/6: everything that pointed at Supabase's auth.users now
-- points at Better Auth's public."user". Same ON DELETE behaviour.

-- Foreign keys (live catalog on Supabase, 2026-12-02: exactly these two).
alter table public.profiles drop constraint if exists profiles_id_fkey;
alter table public.profiles
  add constraint profiles_id_fkey foreign key (id) references public."user"(id) on delete cascade;

alter table public.people drop constraint if exists people_created_by_fkey;
alter table public.people
  add constraint people_created_by_fkey foreign key (created_by) references public."user"(id) on delete set null;

-- Admin view of member accounts (was auth.users). Same signature and result.
-- email_confirmed_at: Better Auth keeps a flag, not a time; account creation
-- time stands in. last_sign_in_at: the newer of the imported value and the
-- latest session.
create or replace function public.admin_member_auth_status()
  returns table(id uuid, email text, email_confirmed_at timestamptz, last_sign_in_at timestamptz)
  language sql stable security definer
  set search_path to ''
as $$
  select u.id,
         u.email,
         case when u.email_verified then u.created_at end,
         greatest(u.last_sign_in_at, (select max(s.created_at) from public.session s where s.user_id = u.id))
  from public."user" u
  where public.is_admin();
$$;

-- New-member profile (was the on_auth_user_created trigger reading Supabase's
-- user metadata). Better Auth has no such metadata, so lib/auth calls this
-- once, as app_service, right after it creates a user. Same rules as the old
-- trigger: PIN accounts need a first name and get login_method 'pin'.
create or replace function public.create_member_profile(
  p_id uuid,
  p_email text,
  p_login text,              -- 'pin' or null
  p_first_name text,
  p_last_name text,
  p_full_name text,
  p_display_name text,
  p_date_of_birth text,
  p_name_key text
) returns void
  language plpgsql security definer
  set search_path to 'public'
as $$
declare
  v_pin        boolean := coalesce(p_login, '') = 'pin';
  v_first      text := left(nullif(btrim(p_first_name), ''), 60);
  v_last       text := left(nullif(btrim(p_last_name), ''), 60);
  v_full_name  text := left(nullif(btrim(p_full_name), ''), 120);
  v_dob        date;
begin
  -- auth.role() follows the login role (session_user), so it stays correct
  -- inside this SECURITY DEFINER function; the EXECUTE grant is the main gate.
  if coalesce(auth.role(), '') <> 'service_role' and current_user <> session_user then
    raise exception 'create_member_profile is for the server only' using errcode = '42501';
  end if;
  begin
    v_dob := nullif(btrim(p_date_of_birth), '')::date;
  exception when others then
    v_dob := null;
  end;
  if v_dob is not null and (v_dob > current_date or v_dob < date '1900-01-01') then
    v_dob := null;
  end if;

  if v_pin then
    if v_first is null then
      raise exception 'A PIN account needs a first name' using errcode = '22023';
    end if;
    v_full_name := left(v_first || coalesce(' ' || v_last, ''), 120);
    insert into public.profiles
      (id, display_name, full_name, first_name, last_name, date_of_birth, email, role, login_method, name_key)
    values
      (p_id, v_full_name, v_full_name, v_first, v_last, v_dob, null, 'editor', 'pin',
       coalesce(nullif(btrim(p_name_key), ''), public._claim_norm(v_full_name)))
    on conflict (id) do nothing;
    return;
  end if;

  insert into public.profiles (id, display_name, full_name, date_of_birth, email, role)
  values (
    p_id,
    coalesce(v_full_name, nullif(btrim(p_display_name), ''), split_part(p_email, '@', 1)),
    v_full_name,
    v_dob,
    p_email,
    'editor'
  )
  on conflict (id) do nothing;
end;
$$;
revoke all on function public.create_member_profile(uuid, text, text, text, text, text, text, text, text) from public;
grant execute on function public.create_member_profile(uuid, text, text, text, text, text, text, text, text) to service_role;

-- The old trigger function read auth.users rows; nothing can fire it now.
drop function if exists public.handle_new_user();

-- Staging and stub are no longer needed.
drop table if exists auth.users;
drop schema if exists legacy_auth cascade;
