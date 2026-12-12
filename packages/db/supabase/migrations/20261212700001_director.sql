-- AI creative director (T7).
--
--   director_briefs       a short brief someone typed, the taste profile it was judged against and
--                         (optionally) the client profile and the place in the app it was asked from
--   director_directions   the directions written for a brief: three at first (most aligned,
--                         controlled variation, experimental), more on request; each with its fit
--                         score, the reasons and what would change the recommendation
--   director_documents    things the director wrote that people keep: photoshoot briefs, a campaign's
--                         creative strategy, a "review as a set" result
--   director_predictions  "the client may reject this" flags, with the evidence counts they rest on
--                         and, later, what actually happened
--
-- Everything is workspace data: members read, editors write, nobody outside the workspace sees it.

create table public.director_briefs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  track_id uuid references public.taste_tracks(id) on delete set null,
  client_track_id uuid references public.taste_tracks(id) on delete set null,
  brief text not null check (char_length(brief) between 5 and 1000),
  -- { board_id?, campaign_id?, asset_id? }: where it was asked from.
  context jsonb not null default '{}'::jsonb,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index director_briefs_ws_idx on public.director_briefs (workspace_id, created_at desc);

create table public.director_directions (
  id uuid primary key default gen_random_uuid(),
  brief_id uuid not null references public.director_briefs(id) on delete cascade,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  position int not null default 0,
  kind text not null check (kind in ('aligned', 'variation', 'experimental')),
  -- initial: one of the first three; more: "three more, different from these"; push: "push this one further".
  origin text not null default 'initial' check (origin in ('initial', 'more', 'push')),
  parent_direction_id uuid references public.director_directions(id) on delete set null,
  -- Who wrote the words: Claude, or the local templates from the taste rules.
  source text not null check (source in ('claude', 'local')),
  content jsonb not null,
  -- 0 to 100 against the brief's taste profile; null when the profile has no rules to measure against.
  fit_score int check (fit_score between 0 and 100),
  fit jsonb not null default '{}'::jsonb,
  recommended boolean not null default false,
  created_at timestamptz not null default now()
);
create index director_directions_brief_idx on public.director_directions (brief_id, position);

create table public.director_documents (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  kind text not null check (kind in ('shoot_brief', 'strategy', 'set_review')),
  direction_id uuid references public.director_directions(id) on delete set null,
  campaign_id uuid references public.campaigns(id) on delete cascade,
  title text not null check (char_length(title) between 1 and 200),
  source text not null check (source in ('claude', 'local')),
  content jsonb not null,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index director_documents_ws_idx on public.director_documents (workspace_id, kind, created_at desc);
create index director_documents_campaign_idx on public.director_documents (campaign_id, kind, created_at desc) where campaign_id is not null;

create table public.director_predictions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  asset_id uuid not null references public.assets(id) on delete cascade,
  campaign_id uuid references public.campaigns(id) on delete cascade,
  track_id uuid references public.taste_tracks(id) on delete set null,
  -- null = not enough history to say anything.
  risk text check (risk in ('low', 'medium', 'high')),
  reason text not null,
  -- { rejections, approvals, similar_rejected, similar_approved, client_rules, ... }: the counts behind the flag.
  evidence jsonb not null default '{}'::jsonb,
  -- What the client or team decided afterwards; null until a decision exists.
  outcome text check (outcome in ('approved', 'changes_requested', 'rejected')),
  outcome_at timestamptz,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index director_predictions_ws_idx on public.director_predictions (workspace_id, created_at desc);
create index director_predictions_asset_idx on public.director_predictions (asset_id, created_at desc);

alter table public.director_briefs enable row level security;
alter table public.director_directions enable row level security;
alter table public.director_documents enable row level security;
alter table public.director_predictions enable row level security;

create policy director_briefs_select on public.director_briefs for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy director_briefs_write on public.director_briefs for all to authenticated
  using (public.can_edit_workspace(workspace_id)) with check (public.can_edit_workspace(workspace_id));

create policy director_directions_select on public.director_directions for select to authenticated
  using (public.is_workspace_member(workspace_id));
-- A direction always belongs to a brief of the same workspace.
create policy director_directions_write on public.director_directions for all to authenticated
  using (public.can_edit_workspace(workspace_id))
  with check (public.can_edit_workspace(workspace_id)
    and exists (select 1 from public.director_briefs b where b.id = brief_id and b.workspace_id = director_directions.workspace_id));

create policy director_documents_select on public.director_documents for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy director_documents_write on public.director_documents for all to authenticated
  using (public.can_edit_workspace(workspace_id))
  with check (public.can_edit_workspace(workspace_id)
    and (campaign_id is null or exists (select 1 from public.campaigns c where c.id = campaign_id and c.workspace_id = director_documents.workspace_id)));

create policy director_predictions_select on public.director_predictions for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy director_predictions_write on public.director_predictions for all to authenticated
  using (public.can_edit_workspace(workspace_id))
  with check (public.can_edit_workspace(workspace_id)
    and exists (select 1 from public.assets a where a.id = asset_id and a.workspace_id = director_predictions.workspace_id));

grant select, insert, update, delete on
  public.director_briefs, public.director_directions, public.director_documents, public.director_predictions
  to authenticated;
grant all on
  public.director_briefs, public.director_directions, public.director_documents, public.director_predictions
  to service_role;
