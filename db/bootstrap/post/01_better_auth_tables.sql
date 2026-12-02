-- POST-restore 1/6: Better Auth tables (mirrors lib/db/schema.ts). uuid ids;
-- imported users keep their Supabase ids. Only app_service (Better Auth's
-- adapter, lib/db/service.ts) and app_migrator touch these tables.
create table if not exists public."user" (
  id uuid primary key,
  name text not null,
  email text not null unique,
  email_verified boolean not null default false,
  image text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  last_sign_in_at timestamptz
);

create table if not exists public.session (
  id uuid primary key,
  expires_at timestamptz not null,
  token text not null unique,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  ip_address text,
  user_agent text,
  user_id uuid not null references public."user"(id) on delete cascade,
  auth_method text
);
create index if not exists session_user_id_idx on public.session (user_id);

create table if not exists public.account (
  id uuid primary key,
  account_id text not null,
  provider_id text not null,
  user_id uuid not null references public."user"(id) on delete cascade,
  access_token text,
  refresh_token text,
  id_token text,
  access_token_expires_at timestamptz,
  refresh_token_expires_at timestamptz,
  scope text,
  password text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists account_user_id_idx on public.account (user_id);
create unique index if not exists account_provider_account_uidx on public.account (provider_id, account_id);

create table if not exists public.verification (
  id uuid primary key,
  identifier text not null,
  value text not null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists verification_identifier_idx on public.verification (identifier);

-- Defence in depth: RLS on with no policies, so even a mistaken grant to a
-- member role reads nothing. app_service bypasses RLS; app_migrator owns them.
alter table public."user" enable row level security;
alter table public.session enable row level security;
alter table public.account enable row level security;
alter table public.verification enable row level security;
revoke all on public."user", public.session, public.account, public.verification from public, authenticated, anon;
grant select, insert, update, delete on public."user", public.session, public.account, public.verification to service_role;
