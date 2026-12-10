-- Atelier initial schema. Every public table has RLS enabled.
create extension if not exists vector;
create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------
create or replace function public.immutable_array_to_string(arr text[])
returns text language sql immutable parallel safe as $$
  select coalesce(array_to_string(arr, ' '), '')
$$;

create or replace function public.touch_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end $$;

-- ---------------------------------------------------------------------------
-- Users / workspaces
-- ---------------------------------------------------------------------------
create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text,
  full_name text,
  avatar_url text,
  is_admin boolean not null default false,
  suspended_at timestamptz,
  created_at timestamptz not null default now()
);

create table public.workspaces (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{1,46}[a-z0-9]$'),
  name text not null,
  owner_id uuid not null references auth.users(id) on delete restrict,
  plan text not null default 'free' check (plan in ('free','creator','pro','team')),
  seats int not null default 1 check (seats >= 1),
  credits_balance int not null default 0 check (credits_balance >= 0),
  stripe_customer_id text unique,
  stripe_subscription_id text,
  plan_renews_at timestamptz,
  founding_member boolean not null default false,
  founding_expires_at timestamptz,
  opt_in_showcase boolean not null default false,
  concierge_consent text,
  concierge_consent_at timestamptz,
  onboarding_step int not null default 1,
  onboarding_completed_at timestamptz,
  created_at timestamptz not null default now()
);

create table public.workspace_members (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null check (role in ('owner','editor','viewer')),
  created_at timestamptz not null default now(),
  primary key (workspace_id, user_id)
);
create index on public.workspace_members (user_id);

create table public.workspace_invites (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  email text not null,
  role text not null default 'editor' check (role in ('owner','editor','viewer')),
  token_hash text not null unique,
  created_by uuid references auth.users(id) on delete set null,
  accepted_at timestamptz,
  expires_at timestamptz not null default now() + interval '14 days',
  created_at timestamptz not null default now()
);

-- Membership helpers. SECURITY DEFINER so policies on workspace_members
-- do not recurse into themselves.
create or replace function public.workspace_role(ws uuid) returns text
language sql stable security definer set search_path = public as $$
  select role from public.workspace_members
  where workspace_id = ws and user_id = auth.uid()
$$;

create or replace function public.is_workspace_member(ws uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.workspace_members
    where workspace_id = ws and user_id = auth.uid()
  )
$$;

create or replace function public.can_edit_workspace(ws uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.workspace_role(ws) in ('owner','editor'), false)
$$;

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select is_admin from public.profiles where id = auth.uid()), false)
$$;

-- ---------------------------------------------------------------------------
-- Brand kit
-- ---------------------------------------------------------------------------
create table public.brand_kits (
  workspace_id uuid primary key references public.workspaces(id) on delete cascade,
  brand_name text,
  website_url text,
  industry text,
  logo_asset_id uuid,
  colors jsonb not null default '[]'::jsonb,
  fonts jsonb not null default '[]'::jsonb,
  voice_notes text,
  do_list text[] not null default '{}',
  dont_list text[] not null default '{}',
  never_example_asset_ids uuid[] not null default '{}',
  updated_at timestamptz not null default now()
);
create trigger brand_kits_touch before update on public.brand_kits
  for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Assets
-- ---------------------------------------------------------------------------
create table public.assets (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  created_by uuid references auth.users(id) on delete set null,
  origin text not null check (origin in ('extension','upload','zip_import','drive','dropbox','arena',
    'stock_openverse','stock_unsplash','generated','edited')),
  storage_path text,
  thumb_path text,
  hotlink_url text,
  source_url text,
  source_page_url text,
  source_title text,
  width int,
  height int,
  mime text,
  bytes bigint,
  sha256 text,
  license text not null check (license in ('owned','third_party_saved','cc0','cc_by','unsplash','generated')),
  attribution_text text,
  allow_ai_training boolean not null default false,
  is_brand_owned boolean not null default false,
  is_past_work boolean not null default false,
  is_product_photo boolean not null default false,
  is_logo boolean not null default false,
  status text not null default 'active' check (status in ('active','removed')),
  removed_reason text,
  removed_at timestamptz,
  palette jsonb,
  color_families text[] not null default '{}',
  tags text[] not null default '{}',
  caption text,
  analysis jsonb,
  embedding vector(768),
  generation_id uuid,
  brand_match real,
  processing jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  search_tsv tsvector generated always as (
    to_tsvector('english', coalesce(caption, '') || ' ' || public.immutable_array_to_string(tags)
      || ' ' || coalesce(source_title, ''))
  ) stored,
  -- Hotlinked stock has no stored bytes; everything else must be stored.
  constraint assets_location check (storage_path is not null or hotlink_url is not null),
  -- Saved third-party images can never be marked for training.
  constraint assets_training_owned check (
    not allow_ai_training or license in ('owned','generated')
  )
);
create unique index assets_ws_sha_uniq on public.assets (workspace_id, sha256) where sha256 is not null;
create index assets_ws_created on public.assets (workspace_id, created_at desc, id desc);
create index assets_tags_gin on public.assets using gin (tags);
create index assets_colors_gin on public.assets using gin (color_families);
create index assets_tsv_gin on public.assets using gin (search_tsv);
create index assets_embedding_hnsw on public.assets using hnsw (embedding vector_cosine_ops);

alter table public.brand_kits
  add constraint brand_kits_logo_fk foreign key (logo_asset_id) references public.assets(id) on delete set null;

-- Tags (normalised mirror of assets.tags, maintained by trigger)
create table public.tags (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null,
  unique (workspace_id, name)
);
create table public.asset_tags (
  asset_id uuid not null references public.assets(id) on delete cascade,
  tag_id uuid not null references public.tags(id) on delete cascade,
  primary key (asset_id, tag_id)
);
create index on public.asset_tags (tag_id);

create or replace function public.sync_asset_tags() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.tags (workspace_id, name)
    select new.workspace_id, t from unnest(new.tags) as t
    on conflict (workspace_id, name) do nothing;
  delete from public.asset_tags where asset_id = new.id;
  insert into public.asset_tags (asset_id, tag_id)
    select new.id, tg.id from public.tags tg
    where tg.workspace_id = new.workspace_id and tg.name = any(new.tags)
    on conflict do nothing;
  return new;
end $$;
create trigger assets_sync_tags after insert or update of tags on public.assets
  for each row execute function public.sync_asset_tags();

-- ---------------------------------------------------------------------------
-- Boards
-- ---------------------------------------------------------------------------
create table public.boards (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null,
  description text,
  cover_asset_id uuid references public.assets(id) on delete set null,
  tldraw_snapshot jsonb,
  is_moodboard boolean not null default false,
  is_template boolean not null default false,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index on public.boards (workspace_id, updated_at desc);
create trigger boards_touch before update on public.boards
  for each row execute function public.touch_updated_at();

create table public.board_items (
  id uuid primary key default gen_random_uuid(),
  board_id uuid not null references public.boards(id) on delete cascade,
  asset_id uuid references public.assets(id) on delete cascade,
  shape_id text,
  kind text not null default 'image' check (kind in ('image','note','swatch','frame','generation_slot')),
  x double precision not null default 0,
  y double precision not null default 0,
  w double precision not null default 0,
  h double precision not null default 0,
  rotation double precision not null default 0,
  z int not null default 0,
  group_id text,
  note text,
  unique (board_id, shape_id)
);
create index on public.board_items (board_id);
create index on public.board_items (asset_id);

-- ---------------------------------------------------------------------------
-- Taste
-- ---------------------------------------------------------------------------
create table public.taste_profiles (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  version int not null,
  is_active boolean not null default false,
  source text not null default 'auto' check (source in ('auto','edit')),
  palette jsonb not null default '[]'::jsonb,
  composition jsonb not null default '{}'::jsonb,
  typography jsonb not null default '{}'::jsonb,
  mood jsonb not null default '[]'::jsonb,
  subjects jsonb not null default '[]'::jsonb,
  lighting jsonb not null default '{}'::jsonb,
  style_brief text not null default '',
  negative_brief text not null default '',
  centroid_embedding vector(768),
  reference_asset_ids uuid[] not null default '{}',
  source_asset_count int not null default 0,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (workspace_id, version)
);
create unique index taste_one_active on public.taste_profiles (workspace_id) where is_active;

create table public.generations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  board_id uuid references public.boards(id) on delete set null,
  campaign_id uuid,
  user_id uuid references auth.users(id) on delete set null,
  kind text not null check (kind in ('generate','edit','inpaint','expand','remove_bg','upscale','variation')),
  prompt text,
  final_prompt text,
  negative_prompt text,
  model text,
  size_preset text,
  width int,
  height int,
  num_outputs int not null default 1,
  source_asset_id uuid references public.assets(id) on delete set null,
  reference_asset_ids uuid[] not null default '{}',
  taste_profile_id uuid references public.taste_profiles(id) on delete set null,
  status text not null default 'queued' check (status in ('queued','running','done','failed')),
  output_asset_ids uuid[] not null default '{}',
  scores jsonb not null default '[]'::jsonb,
  params jsonb not null default '{}'::jsonb,
  credits_used int not null default 0,
  error text,
  created_at timestamptz not null default now(),
  finished_at timestamptz
);
create index on public.generations (workspace_id, created_at desc);

alter table public.assets
  add constraint assets_generation_fk foreign key (generation_id) references public.generations(id) on delete set null;

create table public.taste_feedback (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  generation_id uuid references public.generations(id) on delete cascade,
  asset_id uuid references public.assets(id) on delete cascade,
  user_id uuid references auth.users(id) on delete set null,
  rating text not null check (rating in ('approved','rejected','favorite')),
  reason text,
  created_at timestamptz not null default now()
);
create index on public.taste_feedback (workspace_id, created_at desc);

-- ---------------------------------------------------------------------------
-- Campaigns / exports
-- ---------------------------------------------------------------------------
create table public.campaigns (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null,
  source_board_id uuid references public.boards(id) on delete set null,
  brief text,
  channels text[] not null default '{}',
  status text not null default 'draft' check (status in ('draft','generating','selecting','exporting','done')),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
alter table public.generations
  add constraint generations_campaign_fk foreign key (campaign_id) references public.campaigns(id) on delete set null;

create table public.campaign_items (
  campaign_id uuid not null references public.campaigns(id) on delete cascade,
  asset_id uuid not null references public.assets(id) on delete cascade,
  size_preset text not null default 'source',
  approved boolean not null default false,
  primary key (campaign_id, asset_id, size_preset)
);

create table public.exports (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  campaign_id uuid references public.campaigns(id) on delete set null,
  created_by uuid references auth.users(id) on delete set null,
  asset_ids uuid[] not null,
  presets text[] not null,
  format text not null check (format in ('png','jpg','webp','zip')),
  options jsonb not null default '{}'::jsonb,
  status text not null default 'queued' check (status in ('queued','running','done','failed')),
  storage_path text,
  files jsonb not null default '[]'::jsonb,
  error text,
  created_at timestamptz not null default now()
);
create index on public.exports (workspace_id, created_at desc);

-- ---------------------------------------------------------------------------
-- Billing
-- ---------------------------------------------------------------------------
create table public.credit_ledger (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  delta int not null,
  balance_after int not null,
  reason text not null,
  generation_id uuid references public.generations(id) on delete set null,
  stripe_event_id text,
  created_at timestamptz not null default now()
);
create index on public.credit_ledger (workspace_id, created_at desc);
create unique index credit_ledger_stripe_evt on public.credit_ledger (stripe_event_id) where stripe_event_id is not null;

create table public.stripe_events (
  id text primary key,
  type text not null,
  processed_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Extension tokens
-- ---------------------------------------------------------------------------
create table public.extension_tokens (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  token_hash text not null unique,
  scopes text[] not null default '{save,read}',
  label text,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);
create index on public.extension_tokens (user_id);

-- ---------------------------------------------------------------------------
-- Trust & safety
-- ---------------------------------------------------------------------------
create table public.takedown_notices (
  id uuid primary key default gen_random_uuid(),
  asset_id uuid references public.assets(id) on delete set null,
  workspace_id uuid references public.workspaces(id) on delete set null,
  saver_id uuid references auth.users(id) on delete set null,
  complainant_name text not null,
  complainant_email text not null,
  complainant_address text,
  work_description text not null,
  infringing_url text not null,
  statement_good_faith boolean not null,
  statement_accuracy boolean not null,
  signature text not null,
  status text not null default 'received' check (status in ('received','actioned','rejected')),
  admin_notes text,
  resolved_by uuid references auth.users(id) on delete set null,
  resolved_at timestamptz,
  created_at timestamptz not null default now()
);

create table public.user_strikes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  notice_id uuid not null references public.takedown_notices(id) on delete cascade,
  created_at timestamptz not null default now(),
  unique (user_id, notice_id)
);

create table public.audit_logs (
  id bigserial primary key,
  workspace_id uuid references public.workspaces(id) on delete set null,
  actor_id uuid references auth.users(id) on delete set null,
  action text not null,
  target_type text,
  target_id text,
  meta jsonb not null default '{}'::jsonb,
  ip text,
  created_at timestamptz not null default now()
);
create index on public.audit_logs (workspace_id, created_at desc);

create table public.ai_cost_logs (
  id bigserial primary key,
  workspace_id uuid references public.workspaces(id) on delete set null,
  provider text not null,
  model text not null,
  operation text not null,
  duration_ms int not null,
  cost_usd numeric(10,5) not null default 0,
  success boolean not null,
  error text,
  created_at timestamptz not null default now()
);
create index on public.ai_cost_logs (created_at desc);

create table public.rate_limits (
  key text primary key,
  window_start timestamptz not null,
  count int not null
);

create table public.email_outbox (
  id uuid primary key default gen_random_uuid(),
  to_email text not null,
  subject text not null,
  html text not null,
  kind text not null,
  status text not null default 'queued' check (status in ('queued','sent','logged','failed')),
  provider_id text,
  error text,
  created_at timestamptz not null default now()
);

create table public.jobs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid references public.workspaces(id) on delete cascade,
  type text not null,
  payload jsonb not null default '{}'::jsonb,
  status text not null default 'queued' check (status in ('queued','running','done','failed')),
  attempts int not null default 0,
  error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index on public.jobs (workspace_id, created_at desc);
create index jobs_queued on public.jobs (status, created_at) where status in ('queued','running');
create trigger jobs_touch before update on public.jobs
  for each row execute function public.touch_updated_at();

create table public.feedback_responses (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id uuid references auth.users(id) on delete set null,
  week_start date not null,
  score int check (score between 1 and 10),
  message text,
  created_at timestamptz not null default now(),
  unique (workspace_id, user_id, week_start)
);

-- ---------------------------------------------------------------------------
-- Vector search
-- ---------------------------------------------------------------------------
create or replace function public.match_assets(
  p_workspace_id uuid,
  query_embedding vector(768),
  k int default 24
) returns table (id uuid, similarity real)
language sql stable security invoker set search_path = public as $$
  select a.id, (1 - (a.embedding <=> query_embedding))::real as similarity
  from public.assets a
  where a.workspace_id = p_workspace_id
    and a.status = 'active'
    and a.embedding is not null
  order by a.embedding <=> query_embedding
  limit greatest(1, least(k, 200))
$$;

-- ---------------------------------------------------------------------------
-- Credits (server-only; executed with the service role)
-- ---------------------------------------------------------------------------
create or replace function public.adjust_credits(
  p_workspace_id uuid, p_delta int, p_reason text,
  p_generation_id uuid default null, p_stripe_event_id text default null
) returns int
language plpgsql security definer set search_path = public as $$
declare
  new_balance int;
begin
  if p_stripe_event_id is not null and exists (
    select 1 from public.credit_ledger where stripe_event_id = p_stripe_event_id
  ) then
    select credits_balance into new_balance from public.workspaces where id = p_workspace_id;
    return new_balance;
  end if;

  update public.workspaces
     set credits_balance = credits_balance + p_delta
   where id = p_workspace_id and credits_balance + p_delta >= 0
  returning credits_balance into new_balance;

  if new_balance is null then
    raise exception 'insufficient_credits' using errcode = 'P0001';
  end if;

  insert into public.credit_ledger (workspace_id, delta, balance_after, reason, generation_id, stripe_event_id)
  values (p_workspace_id, p_delta, new_balance, p_reason, p_generation_id, p_stripe_event_id);
  return new_balance;
end $$;
revoke all on function public.adjust_credits(uuid,int,text,uuid,text) from public;

-- ---------------------------------------------------------------------------
-- Rate limiting (fixed window, shared across serverless instances)
-- ---------------------------------------------------------------------------
create or replace function public.hit_rate_limit(p_key text, p_limit int, p_window_seconds int)
returns boolean
language plpgsql security definer set search_path = public as $$
declare
  c int;
begin
  insert into public.rate_limits as r (key, window_start, count)
  values (p_key, now(), 1)
  on conflict (key) do update set
    count = case when r.window_start < now() - make_interval(secs => p_window_seconds) then 1 else r.count + 1 end,
    window_start = case when r.window_start < now() - make_interval(secs => p_window_seconds) then now() else r.window_start end
  returning count into c;
  return c <= p_limit;
end $$;
revoke all on function public.hit_rate_limit(text,int,int) from public;

-- ---------------------------------------------------------------------------
-- New user bootstrap: profile + personal workspace + free credits
-- ---------------------------------------------------------------------------
create or replace function public.slugify(input text) returns text
language sql immutable as $$
  select trim(both '-' from regexp_replace(lower(coalesce(input, '')), '[^a-z0-9]+', '-', 'g'))
$$;

create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  base text;
  ws_slug text;
  ws_id uuid;
  display_name text;
begin
  display_name := coalesce(new.raw_user_meta_data ->> 'full_name', split_part(coalesce(new.email, 'studio'), '@', 1));
  insert into public.profiles (id, email, full_name, avatar_url)
  values (new.id, new.email, display_name, new.raw_user_meta_data ->> 'avatar_url')
  on conflict (id) do nothing;

  if coalesce((new.raw_user_meta_data ->> 'skip_workspace')::boolean, false) then
    return new;
  end if;

  base := left(public.slugify(split_part(coalesce(new.email, 'studio'), '@', 1)), 36);
  if length(base) < 3 then base := 'studio'; end if;
  ws_slug := base || '-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 6);

  insert into public.workspaces (slug, name, owner_id, credits_balance)
  values (ws_slug, initcap(replace(base, '-', ' ')) || ' Studio', new.id, 0)
  returning id into ws_id;

  insert into public.workspace_members (workspace_id, user_id, role) values (ws_id, new.id, 'owner');
  insert into public.brand_kits (workspace_id) values (ws_id);
  perform public.adjust_credits(ws_id, 10, 'signup_free_credits');
  return new;
end $$;

create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------------------------------------------------------------------------
-- Row Level Security
-- ---------------------------------------------------------------------------
alter table public.profiles enable row level security;
alter table public.workspaces enable row level security;
alter table public.workspace_members enable row level security;
alter table public.workspace_invites enable row level security;
alter table public.brand_kits enable row level security;
alter table public.assets enable row level security;
alter table public.tags enable row level security;
alter table public.asset_tags enable row level security;
alter table public.boards enable row level security;
alter table public.board_items enable row level security;
alter table public.taste_profiles enable row level security;
alter table public.taste_feedback enable row level security;
alter table public.generations enable row level security;
alter table public.campaigns enable row level security;
alter table public.campaign_items enable row level security;
alter table public.exports enable row level security;
alter table public.credit_ledger enable row level security;
alter table public.stripe_events enable row level security;
alter table public.extension_tokens enable row level security;
alter table public.takedown_notices enable row level security;
alter table public.user_strikes enable row level security;
alter table public.audit_logs enable row level security;
alter table public.ai_cost_logs enable row level security;
alter table public.rate_limits enable row level security;
alter table public.email_outbox enable row level security;
alter table public.jobs enable row level security;
alter table public.feedback_responses enable row level security;

-- Template gallery helpers (SECURITY DEFINER: non-members cannot see the workspace rows).
create or replace function public.is_showcase_workspace(ws uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select opt_in_showcase from public.workspaces where id = ws), false)
$$;

create or replace function public.is_template_asset(p_asset_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.board_items bi
    join public.boards b on b.id = bi.board_id
    join public.workspaces w on w.id = b.workspace_id
    join public.assets a on a.id = bi.asset_id
    where bi.asset_id = p_asset_id and b.is_template and w.opt_in_showcase
      and a.status = 'active' and a.license in ('cc0','owned','generated')
  )
$$;

-- profiles: self + co-members can read; self can update non-privileged columns
create policy profiles_select on public.profiles for select to authenticated using (
  id = auth.uid() or exists (
    select 1 from public.workspace_members m1
    join public.workspace_members m2 on m1.workspace_id = m2.workspace_id
    where m1.user_id = auth.uid() and m2.user_id = profiles.id
  )
);
create policy profiles_update on public.profiles for update to authenticated
  using (id = auth.uid()) with check (id = auth.uid());

-- workspaces
create policy workspaces_select on public.workspaces for select to authenticated
  using (public.is_workspace_member(id));
create policy workspaces_update on public.workspaces for update to authenticated
  using (public.workspace_role(id) = 'owner') with check (public.workspace_role(id) = 'owner');

-- workspace_members
create policy members_select on public.workspace_members for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy members_write on public.workspace_members for all to authenticated
  using (public.workspace_role(workspace_id) = 'owner')
  with check (public.workspace_role(workspace_id) = 'owner');

create policy invites_owner on public.workspace_invites for all to authenticated
  using (public.workspace_role(workspace_id) = 'owner')
  with check (public.workspace_role(workspace_id) = 'owner');

-- Generic "members read, editors write" tables
create policy brand_kits_select on public.brand_kits for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy brand_kits_write on public.brand_kits for all to authenticated
  using (public.can_edit_workspace(workspace_id)) with check (public.can_edit_workspace(workspace_id));

create policy boards_select on public.boards for select to authenticated using (
  public.is_workspace_member(workspace_id)
  or (is_template and public.is_showcase_workspace(workspace_id))
);
create policy boards_write on public.boards for all to authenticated
  using (public.can_edit_workspace(workspace_id)) with check (public.can_edit_workspace(workspace_id));

create policy assets_select on public.assets for select to authenticated using (
  public.is_workspace_member(workspace_id)
  -- Template gallery: only CC0 / brand-owned / generated assets from opted-in showcase workspaces.
  or (license in ('cc0','owned','generated') and public.is_template_asset(id))
);
create policy assets_insert on public.assets for insert to authenticated
  with check (public.can_edit_workspace(workspace_id));
create policy assets_update on public.assets for update to authenticated
  using (public.can_edit_workspace(workspace_id)) with check (public.can_edit_workspace(workspace_id));
create policy assets_delete on public.assets for delete to authenticated
  using (public.can_edit_workspace(workspace_id));

create policy tags_select on public.tags for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy tags_write on public.tags for all to authenticated
  using (public.can_edit_workspace(workspace_id)) with check (public.can_edit_workspace(workspace_id));

create policy asset_tags_select on public.asset_tags for select to authenticated using (
  exists (select 1 from public.assets a where a.id = asset_id and public.is_workspace_member(a.workspace_id))
);
create policy asset_tags_write on public.asset_tags for all to authenticated
  using (exists (select 1 from public.assets a where a.id = asset_id and public.can_edit_workspace(a.workspace_id)))
  with check (exists (select 1 from public.assets a where a.id = asset_id and public.can_edit_workspace(a.workspace_id)));

create policy board_items_select on public.board_items for select to authenticated using (
  exists (select 1 from public.boards b where b.id = board_id and (
    public.is_workspace_member(b.workspace_id)
    or (b.is_template and public.is_showcase_workspace(b.workspace_id))
  ))
);
create policy board_items_write on public.board_items for all to authenticated
  using (exists (select 1 from public.boards b where b.id = board_id and public.can_edit_workspace(b.workspace_id)))
  with check (exists (select 1 from public.boards b where b.id = board_id and public.can_edit_workspace(b.workspace_id)));

create policy taste_select on public.taste_profiles for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy taste_insert on public.taste_profiles for insert to authenticated
  with check (public.can_edit_workspace(workspace_id));

create policy feedback_select on public.taste_feedback for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy feedback_insert on public.taste_feedback for insert to authenticated
  with check (public.can_edit_workspace(workspace_id) and user_id = auth.uid());

-- generations are created by the server (credits must be reserved atomically)
create policy generations_select on public.generations for select to authenticated
  using (public.is_workspace_member(workspace_id));

create policy campaigns_select on public.campaigns for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy campaigns_write on public.campaigns for all to authenticated
  using (public.can_edit_workspace(workspace_id)) with check (public.can_edit_workspace(workspace_id));

create policy campaign_items_select on public.campaign_items for select to authenticated using (
  exists (select 1 from public.campaigns c where c.id = campaign_id and public.is_workspace_member(c.workspace_id))
);
create policy campaign_items_write on public.campaign_items for all to authenticated
  using (exists (select 1 from public.campaigns c where c.id = campaign_id and public.can_edit_workspace(c.workspace_id)))
  with check (exists (select 1 from public.campaigns c where c.id = campaign_id and public.can_edit_workspace(c.workspace_id)));

create policy exports_select on public.exports for select to authenticated
  using (public.is_workspace_member(workspace_id));

create policy ledger_select on public.credit_ledger for select to authenticated
  using (public.is_workspace_member(workspace_id));

create policy ext_tokens_select on public.extension_tokens for select to authenticated
  using (user_id = auth.uid());
create policy ext_tokens_delete on public.extension_tokens for delete to authenticated
  using (user_id = auth.uid());

create policy strikes_select on public.user_strikes for select to authenticated
  using (user_id = auth.uid());

create policy audit_select on public.audit_logs for select to authenticated
  using (workspace_id is not null and public.workspace_role(workspace_id) = 'owner');

create policy jobs_select on public.jobs for select to authenticated
  using (workspace_id is not null and public.is_workspace_member(workspace_id));

create policy feedback_responses_rw on public.feedback_responses for all to authenticated
  using (public.is_workspace_member(workspace_id))
  with check (public.is_workspace_member(workspace_id) and user_id = auth.uid());

-- takedown_notices, stripe_events, ai_cost_logs, rate_limits, email_outbox:
-- no policies => only the service role (BYPASSRLS) can touch them.

-- ---------------------------------------------------------------------------
-- Grants (Supabase grants table privileges broadly; RLS is the gate).
-- Column-level restriction for privileged workspace columns.
-- ---------------------------------------------------------------------------
grant usage on schema public to anon, authenticated, service_role;
grant select, insert, update, delete on all tables in schema public to authenticated;
grant all on all tables in schema public to service_role;
grant usage, select on all sequences in schema public to authenticated, service_role;
grant execute on function public.match_assets(uuid, vector, int) to authenticated;

revoke update on public.workspaces from authenticated;
grant update (name, slug, opt_in_showcase, onboarding_step, onboarding_completed_at) on public.workspaces to authenticated;
revoke update on public.profiles from authenticated;
grant update (full_name, avatar_url) on public.profiles to authenticated;
revoke insert, update on public.generations from authenticated;
revoke insert, update, delete on public.credit_ledger from authenticated;
revoke insert, update on public.exports from authenticated;
revoke insert, update on public.extension_tokens from authenticated;
revoke all on public.takedown_notices, public.stripe_events, public.ai_cost_logs,
  public.rate_limits, public.email_outbox from authenticated, anon;
revoke insert, update, delete on public.jobs, public.audit_logs, public.user_strikes from authenticated;
