-- Taste core (T1): taste tracks, the signal ledger, prediction accuracy, board exclusion.
--
--   taste_tracks        a "taste profile" a workspace keeps: brand | personal | professional | client.
--                       Exactly one default brand track per workspace. Personal tracks belong to one
--                       member and only that member can see them (and their versions and signals).
--   taste_profiles      unchanged in meaning: each row is one VERSION of a track (track_id).
--                       `track_active` marks the current version of its track. The older `is_active`
--                       column keeps its old meaning for existing readers: the current version of the
--                       workspace's DEFAULT track. A trigger keeps the two in step.
--   taste_signals       one ledger for everything Atelier learns from (ratings, saves, exports,
--                       regions of an image, quiz and duel picks). Weights live in code, not here.
--   taste_predictions   what the app predicted someone would pick and what they picked.
--   boards.exclude_from_taste

-- ---------------------------------------------------------------------------
-- Tracks
-- ---------------------------------------------------------------------------
create table public.taste_tracks (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  kind text not null default 'brand' check (kind in ('brand','personal','professional','client')),
  name text not null check (char_length(name) between 1 and 60),
  owner_user_id uuid references auth.users(id) on delete cascade,
  is_default boolean not null default false,
  -- { "dimensions": ["lighting"], "rules": [{ "dimension": "color", "text": "…" }], "colors": ["#aabbcc"] }
  locks jsonb not null default '{}'::jsonb,
  learning_paused boolean not null default false,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint taste_tracks_personal_owner check ((kind = 'personal') = (owner_user_id is not null)),
  constraint taste_tracks_default_is_brand check (not is_default or kind = 'brand')
);
create unique index taste_tracks_one_default on public.taste_tracks (workspace_id) where is_default;
create index taste_tracks_workspace on public.taste_tracks (workspace_id, created_at);
create trigger taste_tracks_touch before update on public.taste_tracks
  for each row execute function public.touch_updated_at();

/** The workspace's default brand track; created on first use. Server and triggers only. */
create or replace function public.default_taste_track(ws uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  t uuid;
begin
  select id into t from public.taste_tracks where workspace_id = ws and is_default;
  if t is null then
    insert into public.taste_tracks (workspace_id, kind, name, is_default)
    values (ws, 'brand', 'Brand', true)
    on conflict do nothing
    returning id into t;
    if t is null then
      select id into t from public.taste_tracks where workspace_id = ws and is_default;
    end if;
  end if;
  return t;
end $$;
revoke all on function public.default_taste_track(uuid) from public;
grant execute on function public.default_taste_track(uuid) to service_role;

/** Can the current user see this track? Members see shared tracks; a personal track only its owner. */
create or replace function public.can_see_taste_track(t uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.taste_tracks k
    where k.id = t and public.is_workspace_member(k.workspace_id)
      and (k.kind <> 'personal' or k.owner_user_id = auth.uid())
  )
$$;

insert into public.taste_tracks (workspace_id, kind, name, is_default)
select w.id, 'brand', 'Brand', true from public.workspaces w
on conflict do nothing;

-- ---------------------------------------------------------------------------
-- Versions belong to a track
-- ---------------------------------------------------------------------------
alter table public.taste_profiles add column track_id uuid references public.taste_tracks(id) on delete cascade;
alter table public.taste_profiles add column track_active boolean;
-- The six dimensions (colour, lighting, composition, typography, texture, emotion) with their rules.
alter table public.taste_profiles add column dimensions jsonb;
-- One line on what made this version ("Edited a lighting rule", "Restored version 3").
alter table public.taste_profiles add column change_note text;

update public.taste_profiles p
   set track_id = (select t.id from public.taste_tracks t where t.workspace_id = p.workspace_id and t.is_default),
       track_active = p.is_active;

alter table public.taste_profiles drop constraint taste_profiles_workspace_id_version_key;
alter table public.taste_profiles add constraint taste_profiles_track_version_key unique (track_id, version);
alter table public.taste_profiles drop constraint taste_profiles_source_check;
alter table public.taste_profiles add constraint taste_profiles_source_check check (source in ('auto','edit','seed','blend'));
create unique index taste_one_active_per_track on public.taste_profiles (track_id) where track_active;
create index taste_profiles_track on public.taste_profiles (track_id, version desc);

/**
 * Keeps old and new writers compatible:
 *  - a row inserted without a track goes to the workspace's default track;
 *  - `is_active` always equals "current version of the default track";
 *  - old code that only flips `is_active` still moves `track_active`.
 */
create or replace function public.taste_profiles_track_sync() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  d boolean;
  ws uuid;
begin
  if tg_op = 'INSERT' then
    if new.track_id is null then
      new.track_id := public.default_taste_track(new.workspace_id);
    end if;
    select is_default, workspace_id into d, ws from public.taste_tracks where id = new.track_id;
    if ws is distinct from new.workspace_id then
      raise exception 'taste track belongs to another workspace';
    end if;
    if new.track_active is null then
      new.track_active := new.is_active;
    end if;
    new.is_active := new.track_active and coalesce(d, false);
    return new;
  end if;
  select is_default into d from public.taste_tracks where id = new.track_id;
  if new.track_active is distinct from old.track_active then
    new.is_active := new.track_active and coalesce(d, false);
  elsif new.is_active is distinct from old.is_active then
    if coalesce(d, false) then
      new.track_active := new.is_active;
    else
      new.is_active := false;
    end if;
  end if;
  return new;
end $$;
create trigger taste_profiles_track_sync before insert or update on public.taste_profiles
  for each row execute function public.taste_profiles_track_sync();

alter table public.taste_profiles alter column track_id set not null;
alter table public.taste_profiles alter column track_active set not null;

drop policy taste_select on public.taste_profiles;
create policy taste_select on public.taste_profiles for select to authenticated
  using (public.can_see_taste_track(track_id));
drop policy taste_insert on public.taste_profiles;
create policy taste_insert on public.taste_profiles for insert to authenticated
  with check (public.can_edit_workspace(workspace_id) and public.can_see_taste_track(track_id));

-- ---------------------------------------------------------------------------
-- Signals: the one ledger
-- ---------------------------------------------------------------------------
create table public.taste_signals (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  track_id uuid not null references public.taste_tracks(id) on delete cascade,
  user_id uuid references auth.users(id) on delete set null,
  asset_id uuid references public.assets(id) on delete cascade,
  generation_id uuid references public.generations(id) on delete set null,
  feedback_id uuid references public.taste_feedback(id) on delete cascade,
  kind text not null check (kind in ('save','upload','approve','reject','favourite','edit_accept','export',
    'quiz_pick','quiz_reject','duel_win','duel_loss','region_like','region_dislike')),
  -- Region signals: the box as fractions of the image, { "x": 0.1, "y": 0.2, "w": 0.3, "h": 0.4 }.
  region jsonb,
  aspects text[] not null default '{}',
  note text,
  source text not null default 'app',
  meta jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  constraint taste_signals_region check ((kind in ('region_like','region_dislike')) = (region is not null))
);
create index taste_signals_track on public.taste_signals (track_id, created_at desc);
create index taste_signals_asset on public.taste_signals (asset_id);
create index taste_signals_workspace on public.taste_signals (workspace_id, created_at desc);

create or replace function public.taste_signals_default_track() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.track_id is null then
    new.track_id := public.default_taste_track(new.workspace_id);
  end if;
  return new;
end $$;
create trigger taste_signals_default_track before insert on public.taste_signals
  for each row execute function public.taste_signals_default_track();

/**
 * Append one signal. Used by the triggers below, so every writer of taste_feedback and assets
 * lands in the ledger whatever code path it came through. Skips tracks whose learning is paused.
 */
create or replace function public.record_taste_signal(
  p_workspace uuid, p_track uuid, p_asset uuid, p_user uuid, p_kind text, p_source text,
  p_feedback uuid default null, p_generation uuid default null, p_note text default null
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  t uuid := coalesce(p_track, public.default_taste_track(p_workspace));
  paused boolean;
  sid uuid;
begin
  select learning_paused into paused from public.taste_tracks where id = t;
  if coalesce(paused, false) then
    return null;
  end if;
  insert into public.taste_signals (workspace_id, track_id, asset_id, user_id, kind, source, feedback_id, generation_id, note)
  values (p_workspace, t, p_asset, p_user, p_kind, p_source, p_feedback, p_generation, p_note)
  returning id into sid;
  return sid;
end $$;
revoke all on function public.record_taste_signal(uuid, uuid, uuid, uuid, text, text, uuid, uuid, text) from public;
grant execute on function public.record_taste_signal(uuid, uuid, uuid, uuid, text, text, uuid, uuid, text) to service_role;

/** The track a rating belongs to: the one the image was generated with, unless that is someone else's personal track. */
create or replace function public.taste_track_for_feedback(p_workspace uuid, p_generation uuid, p_asset uuid, p_user uuid) returns uuid
language sql stable security definer set search_path = public as $$
  select coalesce(
    (select k.id
       from public.generations g
       join public.taste_profiles p on p.id = g.taste_profile_id
       join public.taste_tracks k on k.id = p.track_id
      where g.id = coalesce(p_generation, (select a.generation_id from public.assets a where a.id = p_asset))
        and k.workspace_id = p_workspace
        and (k.kind <> 'personal' or k.owner_user_id = p_user)),
    public.default_taste_track(p_workspace))
$$;
revoke all on function public.taste_track_for_feedback(uuid, uuid, uuid, uuid) from public;
grant execute on function public.taste_track_for_feedback(uuid, uuid, uuid, uuid) to service_role;

create or replace function public.taste_feedback_to_signal() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform public.record_taste_signal(
    new.workspace_id,
    public.taste_track_for_feedback(new.workspace_id, new.generation_id, new.asset_id, new.user_id),
    new.asset_id, new.user_id,
    case new.rating when 'approved' then 'approve' when 'rejected' then 'reject' else 'favourite' end,
    'feedback', new.id, new.generation_id, new.reason);
  return new;
end $$;
create trigger taste_feedback_to_signal after insert on public.taste_feedback
  for each row execute function public.taste_feedback_to_signal();

/** A new library image is a passive signal: `upload` for own files, `save` for everything else. Never blocks the insert. */
create or replace function public.asset_to_taste_signal() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.origin in ('generated','edited') or new.is_logo then
    return new;
  end if;
  begin
    perform public.record_taste_signal(
      new.workspace_id, null, new.id, new.created_by,
      case when new.origin = 'upload' then 'upload' else 'save' end,
      'library');
  exception when others then
    raise warning 'taste signal for asset % skipped: %', new.id, sqlerrm;
  end;
  return new;
end $$;
create trigger asset_to_taste_signal after insert on public.assets
  for each row execute function public.asset_to_taste_signal();

-- Ratings that already exist join the ledger.
insert into public.taste_signals (workspace_id, track_id, asset_id, user_id, kind, source, feedback_id, generation_id, note, created_at)
select f.workspace_id, public.default_taste_track(f.workspace_id), f.asset_id, f.user_id,
  case f.rating when 'approved' then 'approve' when 'rejected' then 'reject' else 'favourite' end,
  'feedback', f.id, f.generation_id, f.reason, f.created_at
from public.taste_feedback f;

-- ---------------------------------------------------------------------------
-- Predictions: what the app expected someone to pick, and what they picked
-- ---------------------------------------------------------------------------
create table public.taste_predictions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  track_id uuid not null references public.taste_tracks(id) on delete cascade,
  user_id uuid references auth.users(id) on delete set null,
  context text not null check (context ~ '^[a-z_]{2,40}$'),
  subject_id text not null,
  candidates jsonb not null default '[]'::jsonb,
  predicted_id text not null,
  chosen_id text,
  correct boolean,
  meta jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  unique (workspace_id, context, subject_id)
);
create index taste_predictions_track on public.taste_predictions (track_id, resolved_at desc);

-- ---------------------------------------------------------------------------
-- Boards can be kept out of taste learning
-- ---------------------------------------------------------------------------
alter table public.boards add column exclude_from_taste boolean not null default false;

-- ---------------------------------------------------------------------------
-- Row Level Security
-- ---------------------------------------------------------------------------
alter table public.taste_tracks enable row level security;
alter table public.taste_signals enable row level security;
alter table public.taste_predictions enable row level security;

create policy taste_tracks_select on public.taste_tracks for select to authenticated
  using (public.is_workspace_member(workspace_id) and (kind <> 'personal' or owner_user_id = auth.uid()));
create policy taste_tracks_insert on public.taste_tracks for insert to authenticated
  with check (public.can_edit_workspace(workspace_id) and not is_default
    and (kind <> 'personal' or owner_user_id = auth.uid()));
create policy taste_tracks_update on public.taste_tracks for update to authenticated
  using (public.can_edit_workspace(workspace_id) and (kind <> 'personal' or owner_user_id = auth.uid()))
  with check (public.can_edit_workspace(workspace_id) and (kind <> 'personal' or owner_user_id = auth.uid()));
create policy taste_tracks_delete on public.taste_tracks for delete to authenticated
  using (public.can_edit_workspace(workspace_id) and not is_default
    and (kind <> 'personal' or owner_user_id = auth.uid()));

create policy taste_signals_select on public.taste_signals for select to authenticated
  using (public.can_see_taste_track(track_id));
create policy taste_signals_insert on public.taste_signals for insert to authenticated
  with check (public.can_edit_workspace(workspace_id) and user_id = auth.uid() and public.can_see_taste_track(track_id));
create policy taste_signals_delete on public.taste_signals for delete to authenticated
  using (public.can_edit_workspace(workspace_id) and public.can_see_taste_track(track_id));

-- Predictions are written by the server only, so nobody can invent an accuracy figure.
create policy taste_predictions_select on public.taste_predictions for select to authenticated
  using (public.can_see_taste_track(track_id));

-- Grants (RLS is the gate). New tables are not covered by the grants in the init migration.
grant select, insert, update, delete on public.taste_tracks to authenticated;
revoke update on public.taste_tracks from authenticated;
grant update (name, locks, learning_paused) on public.taste_tracks to authenticated;
grant select, insert, delete on public.taste_signals to authenticated;
grant select on public.taste_predictions to authenticated;
grant all on public.taste_tracks, public.taste_signals, public.taste_predictions to service_role;
grant update (exclude_from_taste) on public.boards to authenticated;
