-- Point hebdomadaire de chaque membre
create table if not exists public.weekly_reviews (
  id uuid primary key default gen_random_uuid(),
  member_id uuid not null references public.members(id) on delete cascade,
  tandem_id uuid not null references public.tandems(id) on delete cascade,
  week_start date not null,
  answers jsonb not null default '{}'::jsonb,
  changes jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  unique (member_id, week_start)
);
alter table public.weekly_reviews enable row level security;
create policy wr_select on public.weekly_reviews for select to authenticated using (tandem_id = (select private.my_tandem_id()));
create policy wr_insert on public.weekly_reviews for insert to authenticated with check (member_id = (select private.my_member_id()) and tandem_id = (select private.my_tandem_id()));
create policy wr_update on public.weekly_reviews for update to authenticated using (member_id = (select private.my_member_id())) with check (member_id = (select private.my_member_id()));

-- Demandes de suppression du programme (accord du binôme)
create table if not exists public.plan_requests (
  id uuid primary key default gen_random_uuid(),
  tandem_id uuid not null references public.tandems(id) on delete cascade,
  plan_id uuid references public.plans(id) on delete cascade,
  requested_by uuid not null references public.members(id) on delete cascade,
  reason text,
  status text not null default 'pending' check (status in ('pending','approved','refused','cancelled')),
  decided_by uuid references public.members(id) on delete set null,
  created_at timestamptz not null default now(),
  decided_at timestamptz
);
alter table public.plan_requests enable row level security;
create policy pr_select on public.plan_requests for select to authenticated using (tandem_id = (select private.my_tandem_id()));

-- Mise à jour du programme actif par l'un ou l'autre (adaptation des semaines à venir)
create or replace function public.plan_update_data(p_data jsonb) returns void language plpgsql security definer set search_path = '' as $$
declare t uuid := private.my_tandem_id();
begin
  if t is null then raise exception 'non autorisé'; end if;
  if jsonb_typeof(p_data->'days') <> 'object' then raise exception 'programme invalide'; end if;
  update public.plans set data = p_data, weeks = coalesce((p_data->>'weeks')::int, weeks) where tandem_id = t and active;
  if not found then raise exception 'aucun programme actif'; end if;
end $$;

-- Création d'un programme quand il n'y en a pas (l'un ou l'autre)
create or replace function public.plan_create(p_data jsonb) returns uuid language plpgsql security definer set search_path = '' as $$
declare t uuid := private.my_tandem_id(); nid uuid;
begin
  if t is null then raise exception 'non autorisé'; end if;
  if exists (select 1 from public.plans where tandem_id = t and active) then raise exception 'un programme est déjà en cours'; end if;
  insert into public.plans(tandem_id, start_date, weeks, data, active) values (t, (p_data->>'start_date')::date, (p_data->>'weeks')::int, p_data, true) returning id into nid;
  update public.plan_requests set status = 'cancelled', decided_at = now() where tandem_id = t and status = 'pending';
  return nid;
end $$;

-- Demande de suppression : immédiate si on est seul dans le tandem, sinon en attente de l'autre.
create or replace function public.plan_request_delete(p_reason text default null) returns text language plpgsql security definer set search_path = '' as $$
declare t uuid := private.my_tandem_id(); me uuid := private.my_member_id(); pid uuid; n int;
begin
  if t is null then raise exception 'non autorisé'; end if;
  select id into pid from public.plans where tandem_id = t and active order by created_at desc limit 1;
  if pid is null then raise exception 'aucun programme actif'; end if;
  select count(*) into n from public.members where tandem_id = t and user_id is not null;
  if n <= 1 then
    update public.plans set active = false where id = pid;
    return 'deleted';
  end if;
  if exists (select 1 from public.plan_requests where tandem_id = t and status = 'pending') then return 'pending'; end if;
  insert into public.plan_requests(tandem_id, plan_id, requested_by, reason) values (t, pid, me, left(p_reason, 500));
  return 'requested';
end $$;

create or replace function public.plan_decide(p_id uuid, p_ok boolean) returns text language plpgsql security definer set search_path = '' as $$
declare t uuid := private.my_tandem_id(); me uuid := private.my_member_id(); r public.plan_requests;
begin
  select * into r from public.plan_requests where id = p_id and tandem_id = t and status = 'pending';
  if r.id is null then raise exception 'demande introuvable'; end if;
  if r.requested_by = me then
    if p_ok then raise exception 'c''est à ton binôme de valider'; end if;
    update public.plan_requests set status = 'cancelled', decided_by = me, decided_at = now() where id = p_id;
    return 'cancelled';
  end if;
  update public.plan_requests set status = case when p_ok then 'approved' else 'refused' end, decided_by = me, decided_at = now() where id = p_id;
  if p_ok then update public.plans set active = false where id = r.plan_id; return 'deleted'; end if;
  return 'refused';
end $$;

revoke all on function public.plan_update_data(jsonb), public.plan_create(jsonb), public.plan_request_delete(text), public.plan_decide(uuid, boolean) from public, anon;
grant execute on function public.plan_update_data(jsonb), public.plan_create(jsonb), public.plan_request_delete(text), public.plan_decide(uuid, boolean) to authenticated;
