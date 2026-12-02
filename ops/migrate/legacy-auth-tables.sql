-- Staging copy of Supabase auth.users / auth.identities, loaded from CSV by
-- ops/migrate/run.sh. db/bootstrap/post imports it into Better Auth tables and
-- then drops this schema.
create schema if not exists legacy_auth;
revoke all on schema legacy_auth from public;

create table if not exists legacy_auth.users (
  id uuid primary key,
  email text,
  encrypted_password text,
  email_confirmed_at timestamptz,
  created_at timestamptz,
  updated_at timestamptz,
  raw_user_meta_data jsonb,
  last_sign_in_at timestamptz
);

create table if not exists legacy_auth.identities (
  id uuid primary key,
  user_id uuid not null,
  provider text not null,
  provider_id text,
  identity_data jsonb,
  created_at timestamptz
);
