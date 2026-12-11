create table if not exists public.feedback (
  id uuid primary key default gen_random_uuid(),
  member_id uuid references public.members(id) on delete set null,
  screen text,
  kind text check (kind in ('bug','idee','autre')),
  text text not null check (length(trim(text)) between 1 and 2000),
  created_at timestamptz not null default now()
);
alter table public.feedback enable row level security;
create policy feedback_insert on public.feedback for insert to authenticated
  with check (member_id = (select private.my_member_id()));
create policy feedback_select_own on public.feedback for select to authenticated
  using (member_id = (select private.my_member_id()));

alter table public.recipes
  add column if not exists prep_min integer,
  add column if not exists cook_min integer,
  add column if not exists tip text,
  add column if not exists variant text,
  add column if not exists storage text,
  add column if not exists nutrition jsonb;
