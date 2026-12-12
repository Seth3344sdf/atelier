-- Taste advanced (T8): lineage and evaluation of versions, excluded interactions, new passive
-- signal kinds, richer prediction records, the pairwise preference model, image attributes with
-- confidence and corrections, per-track settings, translations and blend provenance.
--
--   taste_profiles.parent_id / change_reason / evaluation
--   taste_signals.excluded (+ kinds dislike, engage, view, skip)
--   taste_predictions.model_version / profile_id / profile_version / confidence / holdout / baseline_*
--   taste_tracks.settings / translations / blend
--   taste_models        one fitted preference model per (track, person or everyone), versioned
--   taste_attributes    what Atelier reads in an image, with confidence, model version and corrections

-- ---------------------------------------------------------------------------
-- Versions: parent, reason, evaluation
-- ---------------------------------------------------------------------------
alter table public.taste_profiles add column parent_id uuid references public.taste_profiles(id) on delete set null;
alter table public.taste_profiles add column change_reason text
  check (change_reason in ('rebuild','edit','restore','seed','blend','drift_update','conflict_resolution','translation'));
-- { "pairs": 12, "correct": 9, "baseline_correct": 6, "evaluated_at": "…" }: how this version ranks held-out picks.
alter table public.taste_profiles add column evaluation jsonb;

update public.taste_profiles p set
  parent_id = (select q.id from public.taste_profiles q where q.track_id = p.track_id and q.version < p.version order by q.version desc limit 1),
  change_reason = case
    when p.source = 'auto' then 'rebuild'
    when p.source = 'seed' then 'seed'
    when p.source = 'blend' then 'blend'
    when p.change_note like 'Restored%' then 'restore'
    else 'edit' end;

/** Fills parent and reason for every writer, old or new. Runs after taste_profiles_track_sync (name order). */
create or replace function public.taste_profiles_lineage() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.parent_id is null then
    select id into new.parent_id from public.taste_profiles
     where track_id = new.track_id and version < new.version order by version desc limit 1;
  end if;
  if new.change_reason is null then
    new.change_reason := case
      when new.source = 'auto' then 'rebuild'
      when new.source = 'seed' then 'seed'
      when new.source = 'blend' then 'blend'
      when new.change_note like 'Restored%' then 'restore'
      else 'edit' end;
  end if;
  return new;
end $$;
create trigger taste_profiles_z_lineage before insert on public.taste_profiles
  for each row execute function public.taste_profiles_lineage();

-- ---------------------------------------------------------------------------
-- Signals: four more kinds, and any single interaction can be kept out of learning
-- ---------------------------------------------------------------------------
alter table public.taste_signals drop constraint taste_signals_kind_check;
alter table public.taste_signals add constraint taste_signals_kind_check check (kind in (
  'save','upload','approve','reject','favourite','edit_accept','export',
  'quiz_pick','quiz_reject','duel_win','duel_loss','region_like','region_dislike',
  'dislike','engage','view','skip'));
alter table public.taste_signals add column excluded boolean not null default false;
alter table public.taste_signals add column excluded_by uuid references auth.users(id) on delete set null;
alter table public.taste_signals add column excluded_at timestamptz;
create index taste_signals_track_live on public.taste_signals (track_id, created_at desc) where not excluded;

create policy taste_signals_update on public.taste_signals for update to authenticated
  using (public.can_edit_workspace(workspace_id) and public.can_see_taste_track(track_id))
  with check (public.can_edit_workspace(workspace_id) and public.can_see_taste_track(track_id));
grant update (excluded, excluded_by, excluded_at) on public.taste_signals to authenticated;

-- ---------------------------------------------------------------------------
-- Predictions: what made the guess, how sure it was, and whether the answer was held out
-- ---------------------------------------------------------------------------
alter table public.taste_predictions add column model_version text;
alter table public.taste_predictions add column profile_id uuid references public.taste_profiles(id) on delete set null;
alter table public.taste_predictions add column profile_version integer;
alter table public.taste_predictions add column confidence real check (confidence is null or (confidence >= 0 and confidence <= 1));
-- True when the answer was never used to fit whatever made the prediction. Only these count for accuracy.
alter table public.taste_predictions add column holdout boolean not null default false;
-- What the simple baseline (highest brand match, or the first option) would have guessed.
alter table public.taste_predictions add column baseline_id text;
alter table public.taste_predictions add column baseline_correct boolean;

update public.taste_predictions set
  holdout = (context = 'draft_rank' or meta->>'holdout' = 'true'),
  model_version = case when context = 'draft_rank' then 'brand-match-0' else 'quiz-axes-1' end,
  confidence = case when (meta->>'confidence') ~ '^[0-9.]+$' then least(1, greatest(0, (meta->>'confidence')::real)) end;
create index taste_predictions_holdout on public.taste_predictions (track_id, resolved_at) where holdout;

-- ---------------------------------------------------------------------------
-- Tracks: settings (signal weights, experimentation, drift and conflict decisions),
-- translations into four fields, and where a blend came from. Written by the server only.
-- ---------------------------------------------------------------------------
alter table public.taste_tracks add column settings jsonb not null default '{}'::jsonb;
alter table public.taste_tracks add column translations jsonb not null default '{}'::jsonb;
alter table public.taste_tracks add column blend jsonb;

-- ---------------------------------------------------------------------------
-- The pairwise preference model
-- ---------------------------------------------------------------------------
create table public.taste_models (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  track_id uuid not null references public.taste_tracks(id) on delete cascade,
  -- null: fitted on everyone's choices for this track; otherwise on one person's.
  user_id uuid references auth.users(id) on delete cascade,
  version integer not null,
  model_version text not null,
  -- { "weights": { "<feature>": number }, "vocabulary": [...], "liked": [...], "disliked": [...] }
  params jsonb not null,
  -- A fingerprint of the evidence it was fitted on, so it is refitted only when that changes.
  evidence_key text not null,
  train_pairs integer not null default 0,
  holdout_pairs integer not null default 0,
  holdout_correct integer not null default 0,
  baseline_correct integer not null default 0,
  created_at timestamptz not null default now()
);
create unique index taste_models_version on public.taste_models (track_id, coalesce(user_id, '00000000-0000-0000-0000-000000000000'::uuid), version);
create index taste_models_latest on public.taste_models (track_id, user_id, version desc);

-- ---------------------------------------------------------------------------
-- Image attributes: what Atelier reads in an image, how sure it is, and people's corrections
-- ---------------------------------------------------------------------------
create table public.taste_attributes (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  asset_id uuid not null references public.assets(id) on delete cascade,
  key text not null check (key in ('lighting','composition','mood','texture','subject','typography','warmth','brightness','saturation','contrast')),
  value text not null check (char_length(value) between 1 and 240),
  confidence real not null check (confidence >= 0 and confidence <= 1),
  model_version text not null,
  source text not null default 'model' check (source in ('model','correction')),
  -- What the model said before someone corrected it.
  original_value text,
  corrected_by uuid references auth.users(id) on delete set null,
  corrected_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (asset_id, key)
);
create index taste_attributes_workspace on public.taste_attributes (workspace_id, asset_id);
create trigger taste_attributes_touch before update on public.taste_attributes
  for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Row Level Security
-- ---------------------------------------------------------------------------
alter table public.taste_models enable row level security;
alter table public.taste_attributes enable row level security;

-- Models are written by the server only. A model fitted on one person's choices is theirs alone.
create policy taste_models_select on public.taste_models for select to authenticated
  using (public.can_see_taste_track(track_id) and (user_id is null or user_id = auth.uid()));

create policy taste_attributes_select on public.taste_attributes for select to authenticated
  using (public.is_workspace_member(workspace_id));
-- Model rows are written by the server; people may only write corrections, under their own name.
create policy taste_attributes_insert on public.taste_attributes for insert to authenticated
  with check (public.can_edit_workspace(workspace_id) and source = 'correction' and corrected_by = auth.uid());
create policy taste_attributes_update on public.taste_attributes for update to authenticated
  using (public.can_edit_workspace(workspace_id))
  with check (public.can_edit_workspace(workspace_id) and source = 'correction' and corrected_by = auth.uid());

grant select on public.taste_models to authenticated;
grant select, insert on public.taste_attributes to authenticated;
grant update (value, confidence, source, original_value, corrected_by, corrected_at) on public.taste_attributes to authenticated;
grant all on public.taste_models, public.taste_attributes to service_role;
