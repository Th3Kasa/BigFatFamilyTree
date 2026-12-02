-- POST-restore 2/6: Supabase auth users -> Better Auth, from legacy_auth
-- (loaded from CSV by ops/migrate/run.sh). Ids, emails and bcrypt hashes are
-- kept, so every password and PIN keeps working (lib/auth verifies `$2…`
-- hashes with bcrypt and re-hashes on the next sign-in). Idempotent.
insert into public."user" (id, name, email, email_verified, image, created_at, updated_at, last_sign_in_at)
select
  u.id,
  coalesce(
    nullif(btrim(u.raw_user_meta_data->>'full_name'), ''),
    nullif(btrim(concat_ws(' ', u.raw_user_meta_data->>'first_name', u.raw_user_meta_data->>'last_name')), ''),
    nullif(btrim(u.raw_user_meta_data->>'display_name'), ''),
    split_part(u.email, '@', 1)
  ),
  lower(u.email),
  u.email_confirmed_at is not null,
  null,
  coalesce(u.created_at, now()),
  coalesce(u.updated_at, u.created_at, now()),
  u.last_sign_in_at
from legacy_auth.users u
where u.email is not null
on conflict (id) do nothing;

-- One credential account per user, holding the Supabase bcrypt hash.
-- account.id reuses the user id: deterministic, so a re-run is a no-op.
insert into public.account (id, account_id, provider_id, user_id, password, created_at, updated_at)
select u.id, u.id::text, 'credential', u.id, u.encrypted_password,
       coalesce(u.created_at, now()), coalesce(u.updated_at, u.created_at, now())
from legacy_auth.users u
where u.email is not null and u.encrypted_password is not null and u.encrypted_password <> ''
on conflict (provider_id, account_id) do nothing;

do $$
declare
  missing int;
begin
  select count(*) into missing from legacy_auth.users l where not exists (select 1 from public."user" u where u.id = l.id);
  if missing > 0 then
    raise exception 'import_auth_users: % legacy user(s) were not imported (null email?)', missing;
  end if;
  select count(*) into missing from legacy_auth.users l
   where not exists (select 1 from public.account a where a.user_id = l.id and a.provider_id = 'credential' and a.password like '$2%');
  if missing > 0 then
    raise exception 'import_auth_users: % user(s) have no bcrypt credential', missing;
  end if;
end $$;
