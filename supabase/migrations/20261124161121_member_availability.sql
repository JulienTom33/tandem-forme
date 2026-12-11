alter table public.members add column if not exists availability jsonb not null default '{}'::jsonb;
