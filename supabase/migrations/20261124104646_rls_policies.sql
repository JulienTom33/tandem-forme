
create schema if not exists private;
revoke all on schema private from public, anon;
grant usage on schema private to authenticated;

create or replace function private.my_member_id() returns uuid
language sql stable security definer set search_path = '' as $$
  select id from public.members where user_id = (select auth.uid()) limit 1
$$;
create or replace function private.my_tandem_id() returns uuid
language sql stable security definer set search_path = '' as $$
  select tandem_id from public.members where user_id = (select auth.uid()) limit 1
$$;
create or replace function private.is_captain() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.tandems t join public.members m on m.id = t.captain_member_id
                 where m.user_id = (select auth.uid()))
$$;
create or replace function private.journal_visible(owner uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.members m where m.id = owner
                 and (m.user_id = (select auth.uid())
                      or (m.journal_shared and m.tandem_id = (select tandem_id from public.members where user_id = (select auth.uid()) limit 1))))
$$;
revoke all on all functions in schema private from public, anon;
grant execute on all functions in schema private to authenticated;

alter table public.tandems enable row level security;
alter table public.members enable row level security;
alter table public.invitations enable row level security;
alter table public.admins enable row level security;
alter table public.plans enable row level security;
alter table public.checks enable row level security;
alter table public.ingredients enable row level security;
alter table public.recipes enable row level security;
alter table public.recipe_ingredients enable row level security;
alter table public.meals enable row level security;
alter table public.journal enable row level security;
alter table public.weights enable row level security;
alter table public.daily_metrics enable row level security;
alter table public.activities enable row level security;
alter table public.connections enable row level security;
alter table public.connection_secrets enable row level security;
alter table public.suggestions enable row level security;

create policy tandem_select on public.tandems for select to authenticated using (id = (select private.my_tandem_id()));
create policy tandem_update on public.tandems for update to authenticated
  using (id = (select private.my_tandem_id()) and (select private.is_captain()))
  with check (id = (select private.my_tandem_id()));

create policy members_select on public.members for select to authenticated using (tandem_id = (select private.my_tandem_id()));
create policy members_update on public.members for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()) and tandem_id = (select private.my_tandem_id()));

create policy plans_select on public.plans for select to authenticated using (tandem_id = (select private.my_tandem_id()));
create policy plans_write on public.plans for all to authenticated
  using (tandem_id = (select private.my_tandem_id()) and (select private.is_captain()))
  with check (tandem_id = (select private.my_tandem_id()) and (select private.is_captain()));

create policy ingredients_read on public.ingredients for select to authenticated using (true);
create policy recipes_read on public.recipes for select to authenticated using (true);
create policy recipe_ing_read on public.recipe_ingredients for select to authenticated using (true);

create policy checks_select on public.checks for select to authenticated using (tandem_id = (select private.my_tandem_id()));
create policy checks_write on public.checks for all to authenticated
  using (member_id = (select private.my_member_id()))
  with check (member_id = (select private.my_member_id()) and tandem_id = (select private.my_tandem_id()));

create policy weights_select on public.weights for select to authenticated using (tandem_id = (select private.my_tandem_id()));
create policy weights_write on public.weights for all to authenticated
  using (member_id = (select private.my_member_id()))
  with check (member_id = (select private.my_member_id()) and tandem_id = (select private.my_tandem_id()));

create policy metrics_select on public.daily_metrics for select to authenticated using (tandem_id = (select private.my_tandem_id()));
create policy metrics_write on public.daily_metrics for all to authenticated
  using (member_id = (select private.my_member_id()))
  with check (member_id = (select private.my_member_id()) and tandem_id = (select private.my_tandem_id()));

create policy activities_select on public.activities for select to authenticated using (tandem_id = (select private.my_tandem_id()));
create policy activities_write on public.activities for all to authenticated
  using (member_id = (select private.my_member_id()))
  with check (member_id = (select private.my_member_id()) and tandem_id = (select private.my_tandem_id()));

create policy connections_select on public.connections for select to authenticated using (member_id = (select private.my_member_id()));

create policy journal_select on public.journal for select to authenticated using ((select private.journal_visible(member_id)));
create policy journal_write on public.journal for all to authenticated
  using (member_id = (select private.my_member_id()))
  with check (member_id = (select private.my_member_id()) and tandem_id = (select private.my_tandem_id()));

create policy meals_select on public.meals for select to authenticated using (tandem_id = (select private.my_tandem_id()));
create policy meals_write on public.meals for all to authenticated
  using (tandem_id = (select private.my_tandem_id()) and (member_id is null or member_id = (select private.my_member_id())))
  with check (tandem_id = (select private.my_tandem_id()) and (member_id is null or member_id = (select private.my_member_id())));

create policy suggestions_select on public.suggestions for select to authenticated using (tandem_id = (select private.my_tandem_id()));
create policy suggestions_insert on public.suggestions for insert to authenticated
  with check (tandem_id = (select private.my_tandem_id()) and from_member = (select private.my_member_id()));
create policy suggestions_update on public.suggestions for update to authenticated
  using (tandem_id = (select private.my_tandem_id()) and (select private.is_captain()));

create or replace function public.claim_member() returns uuid
language plpgsql security definer set search_path = '' as $$
declare mid uuid;
begin
  update public.members set user_id = (select auth.uid())
   where user_id is null and lower(email) = lower((select auth.jwt() ->> 'email'))
   returning id into mid;
  if mid is null then
    select id into mid from public.members where user_id = (select auth.uid());
  end if;
  return mid;
end $$;
revoke all on function public.claim_member() from public, anon;
grant execute on function public.claim_member() to authenticated;

create or replace function public.transfer_captain(new_captain uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not (select private.is_captain()) then raise exception 'Réservé au capitaine'; end if;
  if not exists (select 1 from public.members where id = new_captain and tandem_id = (select private.my_tandem_id())) then
    raise exception 'Membre inconnu'; end if;
  update public.tandems set captain_member_id = new_captain where id = (select private.my_tandem_id());
end $$;
revoke all on function public.transfer_captain(uuid) from public, anon;
grant execute on function public.transfer_captain(uuid) to authenticated;
