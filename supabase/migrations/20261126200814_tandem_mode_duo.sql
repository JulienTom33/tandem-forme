alter table public.tandems add column if not exists mode text not null default 'couple' check (mode in ('couple','duo'));
alter table public.members add column if not exists equipment jsonb;
