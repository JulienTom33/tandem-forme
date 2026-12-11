alter table public.members add column if not exists fitness jsonb not null default '{}'::jsonb;
alter table public.checks add column if not exists feeling smallint check (feeling between 1 and 3);
