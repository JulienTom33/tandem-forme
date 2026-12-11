create extension if not exists pgcrypto with schema extensions;

alter table public.connections drop constraint if exists connections_provider_check;
alter table public.connections add constraint connections_provider_check check (provider in ('apple','garmin','polar','strava'));

-- Crée (ou remplace) le jeton personnel d'envoi de données pour une source.
-- Le jeton en clair n'est renvoyé qu'une fois ; seule son empreinte SHA-256 est stockée.
create or replace function public.create_ingest_token(p_provider text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_member uuid := private.my_member_id();
  v_token text;
begin
  if v_member is null then raise exception 'non connecté'; end if;
  if p_provider not in ('apple') then raise exception 'source inconnue'; end if;
  v_token := 'tf_' || encode(extensions.gen_random_bytes(24), 'hex');
  insert into public.connection_secrets(member_id, provider, secret)
  values (v_member, p_provider, encode(extensions.digest(v_token, 'sha256'), 'hex'))
  on conflict (member_id, provider) do update set secret = excluded.secret, created_at = now();
  insert into public.connections(member_id, provider, status)
  values (v_member, p_provider, 'en_attente')
  on conflict (member_id, provider) do update set status = 'en_attente';
  return v_token;
end $$;

create or replace function public.revoke_ingest_token(p_provider text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare v_member uuid := private.my_member_id();
begin
  if v_member is null then raise exception 'non connecté'; end if;
  delete from public.connection_secrets where member_id = v_member and provider = p_provider;
  delete from public.connections where member_id = v_member and provider = p_provider;
end $$;

revoke all on function public.create_ingest_token(text) from public, anon;
revoke all on function public.revoke_ingest_token(text) from public, anon;
grant execute on function public.create_ingest_token(text) to authenticated;
grant execute on function public.revoke_ingest_token(text) to authenticated;

create index if not exists connection_secrets_secret_idx on public.connection_secrets(secret);
