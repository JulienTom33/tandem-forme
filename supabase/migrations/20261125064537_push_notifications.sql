create extension if not exists pg_cron;
create extension if not exists pg_net;

create table if not exists private.app_secrets (key text primary key, value text not null, created_at timestamptz default now());
insert into private.app_secrets(key, value) values ('cron', encode(extensions.gen_random_bytes(32), 'hex')) on conflict do nothing;

create or replace function public.app_secret_get(k text) returns text language sql security definer set search_path = '' as $$ select value from private.app_secrets where key = k $$;
create or replace function public.app_secret_init(k text, v text) returns text language plpgsql security definer set search_path = '' as $$
begin insert into private.app_secrets(key, value) values (k, v) on conflict do nothing; return (select value from private.app_secrets where key = k); end $$;
revoke all on function public.app_secret_get(text) from public, anon, authenticated;
revoke all on function public.app_secret_init(text, text) from public, anon, authenticated;
grant execute on function public.app_secret_get(text) to service_role;
grant execute on function public.app_secret_init(text, text) to service_role;

alter table public.members add column if not exists notif jsonb not null default '{"seance":true,"seance_hour":18,"repas":true,"partenaire":true,"duo":true,"pesee":true,"bilan":true}'::jsonb;

create table if not exists public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  member_id uuid not null references public.members(id) on delete cascade,
  tandem_id uuid not null references public.tandems(id) on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  ua text,
  created_at timestamptz not null default now(),
  last_ok_at timestamptz
);
alter table public.push_subscriptions enable row level security;
create policy push_sel on public.push_subscriptions for select to authenticated using (member_id = private.my_member_id());
create policy push_ins on public.push_subscriptions for insert to authenticated with check (member_id = private.my_member_id() and tandem_id = private.my_tandem_id());
create policy push_upd on public.push_subscriptions for update to authenticated using (member_id = private.my_member_id()) with check (member_id = private.my_member_id());
create policy push_del on public.push_subscriptions for delete to authenticated using (member_id = private.my_member_id());

create table if not exists public.notif_log (
  member_id uuid not null references public.members(id) on delete cascade,
  kind text not null,
  ref text not null,
  sent_at timestamptz not null default now(),
  primary key (member_id, kind, ref)
);
alter table public.notif_log enable row level security;

create or replace function private.call_push(body jsonb) returns void language plpgsql security definer set search_path = '' as $$
begin
  perform net.http_post(
    url := 'https://ktrsvnminsogkbxlxjpb.supabase.co/functions/v1/push',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron', (select value from private.app_secrets where key = 'cron')),
    body := body);
end $$;

create or replace function private.on_check_done() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.session_key <> 'respiration' then
    perform private.call_push(jsonb_build_object('action', 'done', 'member_id', new.member_id, 'day', new.day, 'session_key', new.session_key));
  end if;
  return new;
end $$;
drop trigger if exists checks_push on public.checks;
create trigger checks_push after insert on public.checks for each row execute function private.on_check_done();

select cron.schedule('tandem-push-tick', '0 * * * *', $$ select private.call_push('{"action":"tick"}'::jsonb) $$);
