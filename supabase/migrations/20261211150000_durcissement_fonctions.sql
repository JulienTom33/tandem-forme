-- Durcissement des fonctions appelables par les utilisateurs connectés (audit du 2026-12-11).
-- NON APPLIQUÉE en production : à relire, puis à appliquer volontairement.
--
-- Constat : les 8 fonctions signalées par l'outil d'alerte Supabase (SECURITY DEFINER exécutables
-- par « authenticated ») sont voulues : l'appli les appelle en RPC. Toutes ont search_path = '' et
-- se limitent au membre ou au tandem de l'appelant via auth.uid() (private.my_member_id /
-- private.my_tandem_id / private.is_captain). Aucune n'est exécutable par « anon ».
-- Cette migration n'ajoute que des protections supplémentaires, sans changer le comportement normal.

-- 1. claim_member : ne rattacher un profil qu'à un compte dont l'adresse e-mail est confirmée.
--    (Défense en profondeur : aujourd'hui tous les comptes sont créés confirmés par la fonction register
--    et la connexion se fait par code e-mail, mais une inscription publique mal réglée côté Auth
--    pourrait sinon permettre de réclamer le profil d'une autre adresse.)
create or replace function public.claim_member() returns uuid
language plpgsql security definer set search_path = '' as $$
declare mid uuid;
begin
  if not exists (select 1 from auth.users u where u.id = (select auth.uid()) and u.email_confirmed_at is not null) then
    select id into mid from public.members where user_id = (select auth.uid());
    return mid;
  end if;
  update public.members set user_id = (select auth.uid())
   where user_id is null and lower(email) = lower((select auth.jwt() ->> 'email'))
   returning id into mid;
  if mid is null then
    select id into mid from public.members where user_id = (select auth.uid());
  end if;
  return mid;
end $$;

-- 2. plan_update_data : « jsonb_typeof(null) <> 'object' » vaut NULL et laissait passer un programme
--    sans « days ». On refuse désormais tout programme mal formé.
create or replace function public.plan_update_data(p_data jsonb) returns void language plpgsql security definer set search_path = '' as $$
declare t uuid := private.my_tandem_id();
begin
  if t is null then raise exception 'non autorisé'; end if;
  if jsonb_typeof(p_data->'days') is distinct from 'object' then raise exception 'programme invalide'; end if;
  update public.plans set data = p_data, weeks = coalesce((p_data->>'weeks')::int, weeks) where tandem_id = t and active;
  if not found then raise exception 'aucun programme actif'; end if;
end $$;

-- 3. plan_create : même contrôle de forme, et message clair si la date ou la durée manquent.
create or replace function public.plan_create(p_data jsonb) returns uuid language plpgsql security definer set search_path = '' as $$
declare t uuid := private.my_tandem_id(); nid uuid;
begin
  if t is null then raise exception 'non autorisé'; end if;
  if jsonb_typeof(p_data->'days') is distinct from 'object'
     or p_data->>'start_date' is null or p_data->>'weeks' is null then raise exception 'programme invalide'; end if;
  if exists (select 1 from public.plans where tandem_id = t and active) then raise exception 'un programme est déjà en cours'; end if;
  insert into public.plans(tandem_id, start_date, weeks, data, active) values (t, (p_data->>'start_date')::date, (p_data->>'weeks')::int, p_data, true) returning id into nid;
  update public.plan_requests set status = 'cancelled', decided_at = now() where tandem_id = t and status = 'pending';
  return nid;
end $$;

-- 4. Fonctions internes des notifications : exécutables par PUBLIC par défaut (droits jamais retirés).
--    Seuls le déclencheur et la tâche planifiée (propriétaire postgres) les utilisent ;
--    PostgreSQL ne vérifie pas le droit EXECUTE quand un déclencheur se lance.
revoke all on function private.call_push(jsonb) from public, anon, authenticated;
revoke all on function private.on_check_done() from public, anon, authenticated;

-- 5. Droits explicites (inchangés) des 8 fonctions RPC, pour que la base reste lisible.
revoke all on function public.claim_member(), public.transfer_captain(uuid),
  public.create_ingest_token(text), public.revoke_ingest_token(text),
  public.plan_update_data(jsonb), public.plan_create(jsonb),
  public.plan_request_delete(text), public.plan_decide(uuid, boolean) from public, anon;
grant execute on function public.claim_member(), public.transfer_captain(uuid),
  public.create_ingest_token(text), public.revoke_ingest_token(text),
  public.plan_update_data(jsonb), public.plan_create(jsonb),
  public.plan_request_delete(text), public.plan_decide(uuid, boolean) to authenticated;

comment on function public.claim_member() is 'RPC appli : rattache le compte connecté à son profil (e-mail confirmé requis).';
comment on function public.transfer_captain(uuid) is 'RPC appli : le capitaine passe la main à un membre de son tandem.';
comment on function public.create_ingest_token(text) is 'RPC appli : jeton personnel Apple Santé du membre connecté.';
comment on function public.revoke_ingest_token(text) is 'RPC appli : supprime le jeton du membre connecté.';
comment on function public.plan_update_data(jsonb) is 'RPC appli : met à jour le programme actif du tandem de l''appelant.';
comment on function public.plan_create(jsonb) is 'RPC appli : crée le programme du tandem de l''appelant s''il n''y en a pas.';
comment on function public.plan_request_delete(text) is 'RPC appli : demande de suppression du programme (accord du binôme).';
comment on function public.plan_decide(uuid, boolean) is 'RPC appli : le binôme accepte ou refuse la suppression.';
