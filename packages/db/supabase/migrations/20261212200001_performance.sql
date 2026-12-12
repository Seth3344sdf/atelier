-- Advertising and performance intelligence.
-- Imported ad results (CSV or a connected platform), linked to library assets, plus the objects
-- built on top of them: audiences, A/B test sets, test plans with spending caps, cached narratives
-- and the opt-in for aggregated industry benchmarks. Everything is private to the workspace (RLS).

-- One row per ad account or shop the results came from.
create table public.ad_accounts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  platform text not null check (platform in ('meta','tiktok','google','shopify','generic')),
  external_id text not null default 'csv',
  name text not null,
  source text not null default 'csv' check (source in ('csv','api')),
  currency text,
  created_at timestamptz not null default now(),
  unique (workspace_id, platform, external_id)
);
create index ad_accounts_ws on public.ad_accounts (workspace_id);

-- An OAuth connection to a platform. Tokens are AES-256-GCM sealed by the server (lib/crypto.ts)
-- and are not readable by the authenticated role at all (column grants below).
create table public.ad_connections (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  platform text not null check (platform in ('meta','tiktok','google','shopify')),
  status text not null default 'connected' check (status in ('connected','error','revoked')),
  access_token_sealed text,
  refresh_token_sealed text,
  token_expires_at timestamptz,
  scopes text[] not null default '{}',
  external_accounts jsonb not null default '[]'::jsonb,
  shop_domain text,
  connected_by uuid references auth.users(id) on delete set null,
  last_synced_at timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  unique (workspace_id, platform)
);

-- Named audience segments (from an import column or typed by hand). Notes feed generation.
create table public.ad_audiences (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 120),
  notes text not null default '',
  source text not null default 'manual' check (source in ('import','manual')),
  created_at timestamptz not null default now(),
  unique (workspace_id, name)
);

-- One advertisement (the creative as the platform reports it), optionally linked to a library asset.
create table public.ad_creatives (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  account_id uuid not null references public.ad_accounts(id) on delete cascade,
  platform text not null,
  external_id text not null,
  name text not null,
  campaign_name text,
  adset_name text,
  file_name text,
  asset_id uuid references public.assets(id) on delete set null,
  link_source text check (link_source in ('auto_id','auto_file','auto_name','manual')),
  -- true once someone unlinked by hand: automatic matching leaves the row alone afterwards
  link_locked boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (account_id, external_id)
);
create index ad_creatives_ws on public.ad_creatives (workspace_id);
create index ad_creatives_asset on public.ad_creatives (asset_id) where asset_id is not null;

-- Daily results. `audience` is '' when the source has no audience breakdown, so a re-import of
-- the same file overwrites the same rows (idempotent).
create table public.ad_metrics_daily (
  creative_id uuid not null references public.ad_creatives(id) on delete cascade,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  day date not null,
  audience text not null default '',
  spend numeric(14,4) not null default 0 check (spend >= 0),
  impressions bigint not null default 0 check (impressions >= 0),
  clicks bigint not null default 0 check (clicks >= 0),
  conversions numeric(14,4) not null default 0 check (conversions >= 0),
  revenue numeric(14,4),
  new_customers numeric(14,4),
  frequency numeric(8,4),
  primary key (creative_id, day, audience)
);
create index ad_metrics_ws_day on public.ad_metrics_daily (workspace_id, day);

-- Import log (what was read, what was skipped, which mapping was used).
create table public.ad_imports (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id uuid references auth.users(id) on delete set null,
  platform text not null,
  source text not null default 'csv' check (source in ('csv','api')),
  file_name text,
  rows_total int not null default 0,
  rows_imported int not null default 0,
  rows_skipped int not null default 0,
  creatives_touched int not null default 0,
  creatives_linked int not null default 0,
  mapping jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index ad_imports_ws on public.ad_imports (workspace_id, created_at desc);

-- An A/B test set: variants of one creative that differ in exactly one variable.
create table public.ad_test_sets (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  creative_id uuid references public.ad_creatives(id) on delete set null,
  source_asset_id uuid references public.assets(id) on delete set null,
  name text not null,
  variable text not null check (variable in ('background','crop','light','colour','headline_area')),
  hypothesis text not null default '',
  variants jsonb not null default '[]'::jsonb,
  split jsonb not null default '{}'::jsonb,
  stopping_rule text not null default '',
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index ad_test_sets_ws on public.ad_test_sets (workspace_id, created_at desc);

-- A campaign test plan with explicit spending controls. Nothing is launched without caps.
create table public.ad_test_plans (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  test_set_id uuid references public.ad_test_sets(id) on delete set null,
  name text not null,
  platform text not null check (platform in ('meta','tiktok','google')),
  variants jsonb not null default '[]'::jsonb,
  currency text not null default 'USD',
  daily_cap numeric(12,2) not null check (daily_cap > 0),
  total_cap numeric(12,2) not null check (total_cap > 0),
  end_date date not null,
  stop_rules jsonb not null default '{}'::jsonb,
  status text not null default 'draft' check (status in ('draft','exported','launched','stopped','completed')),
  stop_reason text,
  launched_at timestamptz,
  launched_by uuid references auth.users(id) on delete set null,
  confirmed_cap numeric(12,2),
  external_ref jsonb,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  check (total_cap >= daily_cap)
);
create index ad_test_plans_ws on public.ad_test_plans (workspace_id, created_at desc);

-- Cached written output (attribute narrative, variation proposals) with the hash of its inputs,
-- so the page does not call Claude again for the same numbers.
create table public.ad_insights (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  kind text not null check (kind in ('attribute_narrative','variations')),
  ref_id uuid,
  input_hash text not null,
  source text not null check (source in ('claude','local')),
  payload jsonb not null,
  created_at timestamptz not null default now()
);
create index ad_insights_lookup on public.ad_insights (workspace_id, kind, ref_id, created_at desc);

-- Industry benchmarks: explicit opt-in per workspace, off by default (no row), revocable (delete).
-- Aggregates are computed on request from opted-in workspaces only; nothing is copied or stored.
create table public.benchmark_optins (
  workspace_id uuid primary key references public.workspaces(id) on delete cascade,
  industry text not null check (industry in ('fashion','beauty','food_drink','home','health_wellness','electronics','services','other')),
  opted_in_by uuid references auth.users(id) on delete set null,
  opted_in_at timestamptz not null default now()
);

create trigger ad_creatives_touch before update on public.ad_creatives
  for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Row Level Security: members read, editors write; benchmarks opt-in is owner-only.
-- ---------------------------------------------------------------------------
alter table public.ad_accounts enable row level security;
alter table public.ad_connections enable row level security;
alter table public.ad_audiences enable row level security;
alter table public.ad_creatives enable row level security;
alter table public.ad_metrics_daily enable row level security;
alter table public.ad_imports enable row level security;
alter table public.ad_test_sets enable row level security;
alter table public.ad_test_plans enable row level security;
alter table public.ad_insights enable row level security;
alter table public.benchmark_optins enable row level security;

create policy ad_accounts_select on public.ad_accounts for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy ad_accounts_write on public.ad_accounts for all to authenticated
  using (public.can_edit_workspace(workspace_id)) with check (public.can_edit_workspace(workspace_id));

-- Connections are written only by the server (service role) after the OAuth callback.
create policy ad_connections_select on public.ad_connections for select to authenticated
  using (public.is_workspace_member(workspace_id));

create policy ad_audiences_select on public.ad_audiences for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy ad_audiences_write on public.ad_audiences for all to authenticated
  using (public.can_edit_workspace(workspace_id)) with check (public.can_edit_workspace(workspace_id));

create policy ad_creatives_select on public.ad_creatives for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy ad_creatives_write on public.ad_creatives for all to authenticated
  using (public.can_edit_workspace(workspace_id)) with check (public.can_edit_workspace(workspace_id));

create policy ad_metrics_select on public.ad_metrics_daily for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy ad_metrics_write on public.ad_metrics_daily for all to authenticated
  using (public.can_edit_workspace(workspace_id)) with check (public.can_edit_workspace(workspace_id));

create policy ad_imports_select on public.ad_imports for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy ad_imports_insert on public.ad_imports for insert to authenticated
  with check (public.can_edit_workspace(workspace_id));

create policy ad_test_sets_select on public.ad_test_sets for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy ad_test_sets_write on public.ad_test_sets for all to authenticated
  using (public.can_edit_workspace(workspace_id)) with check (public.can_edit_workspace(workspace_id));

create policy ad_test_plans_select on public.ad_test_plans for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy ad_test_plans_write on public.ad_test_plans for all to authenticated
  using (public.can_edit_workspace(workspace_id)) with check (public.can_edit_workspace(workspace_id));

create policy ad_insights_select on public.ad_insights for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy ad_insights_insert on public.ad_insights for insert to authenticated
  with check (public.can_edit_workspace(workspace_id));

create policy benchmark_optins_select on public.benchmark_optins for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy benchmark_optins_write on public.benchmark_optins for all to authenticated
  using (public.workspace_role(workspace_id) = 'owner') with check (public.workspace_role(workspace_id) = 'owner');

-- Grants (RLS is the gate). New tables are not covered by the grants in the init migration.
grant select, insert, update, delete on
  public.ad_accounts, public.ad_audiences, public.ad_creatives, public.ad_metrics_daily, public.ad_imports,
  public.ad_test_sets, public.ad_test_plans, public.ad_insights, public.benchmark_optins
  to authenticated;
-- Never the sealed tokens.
grant select (id, workspace_id, platform, status, token_expires_at, scopes, external_accounts, shop_domain,
  connected_by, last_synced_at, last_error, created_at) on public.ad_connections to authenticated;
grant all on
  public.ad_accounts, public.ad_connections, public.ad_audiences, public.ad_creatives, public.ad_metrics_daily,
  public.ad_imports, public.ad_test_sets, public.ad_test_plans, public.ad_insights, public.benchmark_optins
  to service_role;
