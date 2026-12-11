
create table public.tandems (
  id uuid primary key default gen_random_uuid(),
  name text,
  captain_member_id uuid,
  settings jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create table public.members (
  id uuid primary key default gen_random_uuid(),
  tandem_id uuid not null references public.tandems(id) on delete cascade,
  user_id uuid unique references auth.users(id) on delete set null,
  email text not null,
  first_name text not null,
  last_name text,
  color text,
  birth_date date,
  sex text check (sex in ('homme','femme','autre')),
  height_cm numeric(5,1),
  start_weight numeric(5,1),
  goal_weight numeric(5,1),
  health jsonb not null default '{}'::jsonb,
  nutrition jsonb not null default '{}'::jsonb,
  journal_shared boolean not null default true,
  onboarded_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index members_email_uq on public.members (lower(email));
create index members_tandem_idx on public.members (tandem_id);
alter table public.tandems add constraint tandems_captain_fk foreign key (captain_member_id) references public.members(id) on delete set null;

create table public.invitations (
  code text primary key, note text,
  used_by_tandem uuid references public.tandems(id) on delete set null,
  used_at timestamptz, expires_at timestamptz,
  created_at timestamptz not null default now()
);
create table public.admins (user_id uuid primary key references auth.users(id) on delete cascade);

create table public.plans (
  id uuid primary key default gen_random_uuid(),
  tandem_id uuid not null references public.tandems(id) on delete cascade,
  start_date date not null,
  weeks int not null check (weeks between 2 and 12),
  data jsonb not null,
  active boolean not null default true,
  created_at timestamptz not null default now()
);
create index plans_tandem_idx on public.plans (tandem_id) where active;

create table public.checks (
  member_id uuid not null references public.members(id) on delete cascade,
  tandem_id uuid not null references public.tandems(id) on delete cascade,
  day date not null, session_key text not null,
  source text not null default 'manuel',
  done_at timestamptz not null default now(),
  primary key (member_id, day, session_key)
);
create index checks_tandem_day_idx on public.checks (tandem_id, day);

create table public.ingredients (
  id text primary key, name text not null,
  allergens text[] not null default '{}',
  diets_excluded text[] not null default '{}',
  ciqual_code text
);
create table public.recipes (
  id text primary key, name text not null, minutes int,
  servings int not null default 4, protein text, dish_type text,
  season text[] not null default '{toutes}', tags text[] not null default '{}',
  is_treat boolean not null default false, lunchbox boolean not null default false,
  steps text[] not null default '{}', kcal_portion int
);
create table public.recipe_ingredients (
  recipe_id text not null references public.recipes(id) on delete cascade,
  position int not null,
  ingredient_id text references public.ingredients(id),
  extra_ingredient_ids text[] not null default '{}',
  label text not null, qty numeric, unit text,
  primary key (recipe_id, position)
);
create view public.recipe_allergens with (security_invoker = true) as
  select r.id as recipe_id,
         coalesce(array_agg(distinct a) filter (where a is not null), '{}') as allergens,
         coalesce(array_agg(distinct d) filter (where d is not null), '{}') as diets_excluded
  from public.recipes r
  left join public.recipe_ingredients ri on ri.recipe_id = r.id
  left join public.ingredients i on i.id = ri.ingredient_id or i.id = any(ri.extra_ingredient_ids)
  left join lateral unnest(i.allergens) a on true
  left join lateral unnest(i.diets_excluded) d on true
  group by r.id;

create table public.meals (
  id uuid primary key default gen_random_uuid(),
  tandem_id uuid not null references public.tandems(id) on delete cascade,
  member_id uuid references public.members(id) on delete cascade,
  day date not null,
  slot text not null check (slot in ('midi','soir','extra')),
  recipe_id text references public.recipes(id),
  status text not null check (status in ('choisi','fait','remplace','saute')),
  eaten_text text, kind text,
  cheat boolean not null default false,
  updated_by uuid references public.members(id) on delete set null,
  updated_at timestamptz not null default now(),
  check (status <> 'remplace' or length(trim(coalesce(eaten_text,''))) > 0)
);
create unique index meals_uq on public.meals (tandem_id, day, slot, coalesce(member_id, '00000000-0000-0000-0000-000000000000'::uuid)) where slot <> 'extra';
create index meals_tandem_day_idx on public.meals (tandem_id, day);

create table public.journal (
  member_id uuid not null references public.members(id) on delete cascade,
  tandem_id uuid not null references public.tandems(id) on delete cascade,
  day date not null,
  drinks int not null default 0 check (drinks between 0 and 30),
  drink_kind text, water int check (water between 0 and 20),
  extras text[] not null default '{}', note text,
  primary key (member_id, day)
);
create table public.weights (
  member_id uuid not null references public.members(id) on delete cascade,
  tandem_id uuid not null references public.tandems(id) on delete cascade,
  day date not null, kg numeric(5,1), waist_cm numeric(5,1),
  primary key (member_id, day)
);
create table public.daily_metrics (
  member_id uuid not null references public.members(id) on delete cascade,
  tandem_id uuid not null references public.tandems(id) on delete cascade,
  day date not null, source text not null,
  steps int, floors int, rhr int, hr_avg int, hr_max int,
  stress int, body_battery int, hrv int,
  sleep_min int, sleep_deep_min int, sleep_rem_min int, sleep_score int, active_min int,
  updated_at timestamptz not null default now(),
  primary key (member_id, day, source)
);
create table public.activities (
  id uuid primary key default gen_random_uuid(),
  member_id uuid not null references public.members(id) on delete cascade,
  tandem_id uuid not null references public.tandems(id) on delete cascade,
  source text not null, external_id text,
  start_at timestamptz not null, type text not null,
  duration_min int, distance_km numeric(7,2), kcal int,
  hr_avg int, hr_max int, feeling int check (feeling between 1 and 5), note text,
  created_at timestamptz not null default now()
);
create unique index activities_ext_uq on public.activities (member_id, source, external_id) where external_id is not null;
create index activities_tandem_idx on public.activities (tandem_id, start_at desc);
create table public.connections (
  member_id uuid not null references public.members(id) on delete cascade,
  provider text not null check (provider in ('apple','garmin','strava')),
  status text not null default 'connecte', last_sync timestamptz,
  primary key (member_id, provider)
);
create table public.connection_secrets (
  member_id uuid not null references public.members(id) on delete cascade,
  provider text not null, secret text not null,
  created_at timestamptz not null default now(),
  primary key (member_id, provider)
);
create table public.suggestions (
  id uuid primary key default gen_random_uuid(),
  tandem_id uuid not null references public.tandems(id) on delete cascade,
  from_member uuid not null references public.members(id) on delete cascade,
  text text not null, done boolean not null default false,
  created_at timestamptz not null default now()
);
