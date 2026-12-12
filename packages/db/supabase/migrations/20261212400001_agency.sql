-- Brand and agency workspace (T4): client workspaces, member titles, review links, comments,
-- decisions, approval workflow, brand rules, brand kit files, past campaigns, consistency checks,
-- product shoots, notifications and private-model requests.
--
--   workspaces.agency_workspace_id   marks a workspace as a client of an agency workspace. It groups
--                                    workspaces in the switcher and nothing else: it grants no access.
--                                    Not writable by the authenticated role (column grants in init).
--   workspace_members.title          the person's job role. `role` stays the permission level
--                                    (owner | editor | viewer); a trigger keeps the two consistent.
--   review_links                     a share link (review | brief | presentation). Only the token's
--                                    hash is used for lookup. Public access never goes through RLS:
--                                    the server validates the token and reads with the service role.
--   review_comments                  threads on an image, from the team or from a link reviewer.
--   creative_decisions               append-only history of approvals and change requests.

-- ---------------------------------------------------------------------------
-- Workspaces: client of an agency, white-label accent, policies
-- ---------------------------------------------------------------------------
alter table public.workspaces
  add column agency_workspace_id uuid references public.workspaces(id) on delete set null,
  add column client_name text check (client_name is null or char_length(client_name) between 1 and 80),
  add column client_logo_asset_id uuid references public.assets(id) on delete set null,
  add column brand_accent text check (brand_accent is null or brand_accent ~ '^#[0-9a-fA-F]{6}$'),
  add column policies jsonb not null default '{}'::jsonb,
  add constraint workspaces_not_own_agency check (agency_workspace_id is null or agency_workspace_id <> id);
create index workspaces_agency on public.workspaces (agency_workspace_id) where agency_workspace_id is not null;

-- ---------------------------------------------------------------------------
-- Member titles (job roles) on top of the three permission levels
-- ---------------------------------------------------------------------------
alter table public.workspace_members
  add column title text check (title is null or title in
    ('administrator','creative_director','designer','editor','reviewer','client','viewer'));
alter table public.workspace_invites
  add column title text check (title is null or title in
    ('administrator','creative_director','designer','editor','reviewer','client','viewer'));

/** The permission level a title needs. */
create or replace function public.title_level(t text) returns text
language sql immutable as $$
  select case
    when t in ('administrator','creative_director','designer','editor') then 'editor'
    when t in ('reviewer','client','viewer') then 'viewer'
    else null end
$$;

/**
 * Keeps title and permission level consistent. A new member takes the title of the invite they
 * accepted; a title that no longer fits the permission level is dropped rather than left to grant
 * more than the level allows.
 */
create or replace function public.sync_member_title() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' and new.title is null and new.role <> 'owner' then
    select i.title into new.title
    from public.workspace_invites i
    join public.profiles p on lower(p.email) = lower(i.email)
    where i.workspace_id = new.workspace_id and p.id = new.user_id and i.title is not null
    order by i.created_at desc limit 1;
  end if;
  if new.title is not null and (new.role = 'owner' or public.title_level(new.title) is distinct from new.role) then
    new.title := null;
  end if;
  return new;
end $$;
create trigger workspace_members_title before insert or update on public.workspace_members
  for each row execute function public.sync_member_title();

/** Owner or administrator: may manage people and policies. */
create or replace function public.is_workspace_admin(ws uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.workspace_members
    where workspace_id = ws and user_id = auth.uid() and (role = 'owner' or title = 'administrator')
  )
$$;

-- Administrators manage members and invites, never the owner's row and never an owner-level invite.
create policy members_admin_write on public.workspace_members for all to authenticated
  using (public.is_workspace_admin(workspace_id) and role <> 'owner')
  with check (public.is_workspace_admin(workspace_id) and role <> 'owner');
create policy invites_admin on public.workspace_invites for all to authenticated
  using (public.is_workspace_admin(workspace_id) and role <> 'owner')
  with check (public.is_workspace_admin(workspace_id) and role <> 'owner');
create policy audit_admin_select on public.audit_logs for select to authenticated
  using (workspace_id is not null and public.is_workspace_admin(workspace_id));

-- ---------------------------------------------------------------------------
-- Campaigns: approval state, kind, lineage
-- ---------------------------------------------------------------------------
alter table public.campaigns
  add column approval_state text not null default 'draft'
    check (approval_state in ('draft','internal_review','client_review','approved','changes_requested')),
  add column kind text not null default 'standard' check (kind in ('standard','social_set','seasonal')),
  add column parent_campaign_id uuid references public.campaigns(id) on delete set null,
  add column meta jsonb not null default '{}'::jsonb;

create table public.campaign_approvals (
  campaign_id uuid not null references public.campaigns(id) on delete cascade,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  decision text not null check (decision in ('approved','changes_requested')),
  note text check (note is null or char_length(note) <= 1000),
  created_at timestamptz not null default now(),
  primary key (campaign_id, user_id)
);

-- ---------------------------------------------------------------------------
-- Review links, comments, decisions
-- ---------------------------------------------------------------------------
create table public.review_links (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  campaign_id uuid references public.campaigns(id) on delete set null,
  kind text not null default 'review' check (kind in ('review','brief','presentation')),
  title text not null check (char_length(title) between 1 and 120),
  message text check (message is null or char_length(message) <= 1000),
  token_hash text not null unique,
  -- The token sealed with the server key, so an editor can copy the link again. Useless without the key.
  token_sealed text not null,
  passcode_hash text,
  -- The only library images this link may ever show. Checked for eligibility when the link is made
  -- and again each time an image is served.
  asset_ids uuid[] not null default '{}',
  -- Images of the previous round (for side-by-side comparison) and the agency logo.
  extra_asset_ids uuid[] not null default '{}',
  -- { "<asset id>": "<asset id in the previous round>" }
  replaces jsonb not null default '{}'::jsonb,
  -- A frozen document for briefs and presentations: derived text and numbers only.
  payload jsonb not null default '{}'::jsonb,
  allow_comments boolean not null default true,
  allow_decisions boolean not null default true,
  allow_download boolean not null default false,
  round int not null default 1,
  parent_link_id uuid references public.review_links(id) on delete set null,
  expires_at timestamptz not null default now() + interval '14 days',
  revoked_at timestamptz,
  view_count int not null default 0,
  last_viewed_at timestamptz,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index review_links_ws on public.review_links (workspace_id, created_at desc);

create table public.review_comments (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  link_id uuid references public.review_links(id) on delete cascade,
  asset_id uuid not null references public.assets(id) on delete cascade,
  parent_id uuid references public.review_comments(id) on delete cascade,
  author_kind text not null check (author_kind in ('team','client')),
  author_user_id uuid references auth.users(id) on delete set null,
  author_name text not null check (char_length(author_name) between 1 and 80),
  body text not null check (char_length(body) between 1 and 2000),
  -- { "x": 0..1, "y": 0..1 } as fractions of the image
  pin jsonb,
  resolved_at timestamptz,
  resolved_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  constraint review_comments_team_author check (author_kind = 'client' or author_user_id is not null),
  constraint review_comments_client_link check (author_kind = 'team' or link_id is not null)
);
create index review_comments_asset on public.review_comments (workspace_id, asset_id, created_at);
create index review_comments_link on public.review_comments (link_id, created_at);

create table public.creative_decisions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  asset_id uuid not null references public.assets(id) on delete cascade,
  campaign_id uuid references public.campaigns(id) on delete set null,
  link_id uuid references public.review_links(id) on delete set null,
  decision text not null check (decision in ('approved','changes_requested','rejected')),
  reason text check (reason is null or char_length(reason) <= 2000),
  actor_kind text not null check (actor_kind in ('team','client')),
  actor_user_id uuid references auth.users(id) on delete set null,
  actor_name text not null check (char_length(actor_name) between 1 and 80),
  created_at timestamptz not null default now(),
  constraint creative_decisions_team_actor check (actor_kind = 'client' or actor_user_id is not null),
  constraint creative_decisions_client_link check (actor_kind = 'team' or link_id is not null)
);
create index creative_decisions_ws on public.creative_decisions (workspace_id, created_at desc);
create index creative_decisions_asset on public.creative_decisions (asset_id, created_at desc);

create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  kind text not null,
  title text not null,
  body text,
  href text,
  read_by uuid[] not null default '{}',
  created_at timestamptz not null default now()
);
create index notifications_ws on public.notifications (workspace_id, created_at desc);

-- ---------------------------------------------------------------------------
-- Brand rules and brand kit files
-- ---------------------------------------------------------------------------
create table public.brand_rules (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  category text not null check (category in ('color','font','imagery','logo','copy','other')),
  level text not null default 'preferred' check (level in ('mandatory','preferred','experimental','prohibited')),
  text text not null check (char_length(text) between 1 and 300),
  -- color: { "hex": "#aabbcc", "tolerance": 12 }   font: { "family": "Inter", "role": "heading" }
  value jsonb not null default '{}'::jsonb,
  source text not null default 'manual' check (source in ('manual','inferred','document')),
  confirmed_at timestamptz,
  confirmed_by uuid references auth.users(id) on delete set null,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  -- A rule Atelier inferred (from the kit, the taste profile or a document) binds nobody until a person confirms it.
  constraint brand_rules_confirm_before_binding check (
    source = 'manual' or confirmed_at is not null or level = 'experimental'
  )
);
create index brand_rules_ws on public.brand_rules (workspace_id, created_at);

create table public.brand_kit_items (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  kind text not null check (kind in ('alt_logo','transparent_product','packaging','approved_example','rejected_example','guideline')),
  asset_id uuid references public.assets(id) on delete cascade,
  file_name text,
  -- Text taken from a guideline document. Untrusted data: never an instruction to the model or the app.
  extracted_text text,
  note text check (note is null or char_length(note) <= 500),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  constraint brand_kit_items_content check (asset_id is not null or extracted_text is not null)
);
create index brand_kit_items_ws on public.brand_kit_items (workspace_id, kind, created_at);

-- ---------------------------------------------------------------------------
-- Past campaigns (brand past work grouped by campaign)
-- ---------------------------------------------------------------------------
create table public.past_campaigns (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  ran_on date,
  results_note text check (results_note is null or char_length(results_note) <= 1000),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index past_campaigns_ws on public.past_campaigns (workspace_id, created_at desc);
create table public.past_campaign_assets (
  past_campaign_id uuid not null references public.past_campaigns(id) on delete cascade,
  asset_id uuid not null references public.assets(id) on delete cascade,
  primary key (past_campaign_id, asset_id)
);

-- ---------------------------------------------------------------------------
-- Consistency checks, product shoots, private model requests
-- ---------------------------------------------------------------------------
create table public.consistency_checks (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  campaign_id uuid references public.campaigns(id) on delete set null,
  asset_ids uuid[] not null,
  source text not null check (source in ('claude','local')),
  results jsonb not null,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index consistency_checks_ws on public.consistency_checks (workspace_id, created_at desc);

create table public.product_shoots (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  product_asset_id uuid not null references public.assets(id) on delete cascade,
  scenes text[] not null,
  note text,
  generation_ids uuid[] not null default '{}',
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index product_shoots_ws on public.product_shoots (workspace_id, created_at desc);

create table public.private_model_requests (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  note text check (note is null or char_length(note) <= 1000),
  -- How many images were marked owned and allowed for training when the request was made.
  owned_training_assets int not null default 0,
  status text not null default 'requested' check (status in ('requested','contacted','declined')),
  created_at timestamptz not null default now()
);
create index private_model_requests_ws on public.private_model_requests (workspace_id, created_at desc);

-- ---------------------------------------------------------------------------
-- Row Level Security
-- ---------------------------------------------------------------------------
alter table public.campaign_approvals enable row level security;
alter table public.review_links enable row level security;
alter table public.review_comments enable row level security;
alter table public.creative_decisions enable row level security;
alter table public.notifications enable row level security;
alter table public.brand_rules enable row level security;
alter table public.brand_kit_items enable row level security;
alter table public.past_campaigns enable row level security;
alter table public.past_campaign_assets enable row level security;
alter table public.consistency_checks enable row level security;
alter table public.product_shoots enable row level security;
alter table public.private_model_requests enable row level security;

create policy campaign_approvals_select on public.campaign_approvals for select to authenticated
  using (public.is_workspace_member(workspace_id));
-- A person records only their own approval.
create policy campaign_approvals_write on public.campaign_approvals for all to authenticated
  using (public.is_workspace_member(workspace_id) and user_id = auth.uid())
  with check (public.is_workspace_member(workspace_id) and user_id = auth.uid()
    and exists (select 1 from public.campaigns c where c.id = campaign_id and c.workspace_id = campaign_approvals.workspace_id));

create policy review_links_select on public.review_links for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy review_links_write on public.review_links for all to authenticated
  using (public.can_edit_workspace(workspace_id)) with check (public.can_edit_workspace(workspace_id));

create policy review_comments_select on public.review_comments for select to authenticated
  using (public.is_workspace_member(workspace_id));
-- Any member, reviewers and viewers included, may comment as themselves. Client comments are
-- written by the server after it has validated the link token.
create policy review_comments_insert on public.review_comments for insert to authenticated
  with check (public.is_workspace_member(workspace_id) and author_kind = 'team' and author_user_id = auth.uid()
    and exists (select 1 from public.assets a where a.id = asset_id and a.workspace_id = review_comments.workspace_id));
create policy review_comments_update on public.review_comments for update to authenticated
  using (public.can_edit_workspace(workspace_id)) with check (public.can_edit_workspace(workspace_id));
create policy review_comments_delete on public.review_comments for delete to authenticated
  using (public.can_edit_workspace(workspace_id) or author_user_id = auth.uid());

create policy creative_decisions_select on public.creative_decisions for select to authenticated
  using (public.is_workspace_member(workspace_id));
-- Append-only: no update or delete policy. A changed mind is a new row.
create policy creative_decisions_insert on public.creative_decisions for insert to authenticated
  with check (public.is_workspace_member(workspace_id) and actor_kind = 'team' and actor_user_id = auth.uid()
    and exists (select 1 from public.assets a where a.id = asset_id and a.workspace_id = creative_decisions.workspace_id));

create policy notifications_select on public.notifications for select to authenticated
  using (public.is_workspace_member(workspace_id));

create policy brand_rules_select on public.brand_rules for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy brand_rules_write on public.brand_rules for all to authenticated
  using (public.can_edit_workspace(workspace_id)) with check (public.can_edit_workspace(workspace_id));

create policy brand_kit_items_select on public.brand_kit_items for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy brand_kit_items_write on public.brand_kit_items for all to authenticated
  using (public.can_edit_workspace(workspace_id))
  with check (public.can_edit_workspace(workspace_id)
    and (asset_id is null or exists (select 1 from public.assets a where a.id = asset_id and a.workspace_id = brand_kit_items.workspace_id)));

create policy past_campaigns_select on public.past_campaigns for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy past_campaigns_write on public.past_campaigns for all to authenticated
  using (public.can_edit_workspace(workspace_id)) with check (public.can_edit_workspace(workspace_id));
create policy past_campaign_assets_select on public.past_campaign_assets for select to authenticated
  using (exists (select 1 from public.past_campaigns p where p.id = past_campaign_id and public.is_workspace_member(p.workspace_id)));
create policy past_campaign_assets_write on public.past_campaign_assets for all to authenticated
  using (exists (select 1 from public.past_campaigns p where p.id = past_campaign_id and public.can_edit_workspace(p.workspace_id)))
  with check (exists (
    select 1 from public.past_campaigns p join public.assets a on a.workspace_id = p.workspace_id
    where p.id = past_campaign_id and a.id = asset_id and public.can_edit_workspace(p.workspace_id)));

create policy consistency_checks_select on public.consistency_checks for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy consistency_checks_insert on public.consistency_checks for insert to authenticated
  with check (public.can_edit_workspace(workspace_id));

create policy product_shoots_select on public.product_shoots for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy product_shoots_insert on public.product_shoots for insert to authenticated
  with check (public.can_edit_workspace(workspace_id));

create policy private_model_requests_select on public.private_model_requests for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy private_model_requests_insert on public.private_model_requests for insert to authenticated
  with check (public.can_edit_workspace(workspace_id) and user_id = auth.uid());

-- ---------------------------------------------------------------------------
-- Grants (RLS is the gate). New tables are not covered by the grants in the init migration.
-- ---------------------------------------------------------------------------
grant select, insert, update, delete on
  public.campaign_approvals, public.review_links, public.review_comments, public.brand_rules,
  public.brand_kit_items, public.past_campaigns, public.past_campaign_assets
  to authenticated;
grant select, insert on public.creative_decisions, public.consistency_checks, public.product_shoots,
  public.private_model_requests to authenticated;
grant select on public.notifications to authenticated;
-- The sealed token and the passcode hash are for the server only.
revoke select on public.review_links from authenticated;
grant select (id, workspace_id, campaign_id, kind, title, message, asset_ids, extra_asset_ids, replaces, payload,
  allow_comments, allow_decisions, allow_download, round, parent_link_id, expires_at, revoked_at, view_count,
  last_viewed_at, created_by, created_at) on public.review_links to authenticated;
grant all on
  public.campaign_approvals, public.review_links, public.review_comments, public.creative_decisions,
  public.notifications, public.brand_rules, public.brand_kit_items, public.past_campaigns,
  public.past_campaign_assets, public.consistency_checks, public.product_shoots, public.private_model_requests
  to service_role;
