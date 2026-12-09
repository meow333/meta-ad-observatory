begin;
create table if not exists public.meta_shared_connection (
  id text primary key check (id = 'project'),
  app_id text not null,
  owner_user_id text not null,
  encrypted_token text not null,
  expires_at timestamptz,
  permissions jsonb not null default '[]'::jsonb,
  version text not null,
  updated_at timestamptz not null default now()
);
alter table public.meta_shared_connection enable row level security;
revoke all on public.meta_shared_connection from public, anon, authenticated;
grant select, insert, update, delete on public.meta_shared_connection to service_role;
notify pgrst, 'reload schema';
commit;
