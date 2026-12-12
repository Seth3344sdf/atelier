-- AI image editor (T6): versions of an image, the edit thread kept with it, protected layers,
-- saved treatments, and idempotent generation jobs.

-- One row per version of an image. The original gets a row too (parent null, op.type = 'original').
-- A version never replaces another: an edit adds a row whose parent is the version it started from.
create table public.image_versions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  root_asset_id uuid not null references public.assets(id) on delete cascade,
  asset_id uuid not null references public.assets(id) on delete cascade,
  parent_id uuid references public.image_versions(id) on delete set null,
  generation_id uuid references public.generations(id) on delete set null,
  -- The structured operations that made this version from its parent.
  ops jsonb not null default '[]'::jsonb,
  label text not null default 'Edit',
  -- Result of re-applying the protected layers: { layers, verified, pixels } or null.
  protection jsonb,
  score real,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  accepted_at timestamptz,
  discarded_at timestamptz,
  unique (workspace_id, asset_id)
);
create index on public.image_versions (root_asset_id, created_at);

-- The conversation kept with an image: what was asked, and what Atelier did.
create table public.edit_messages (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  root_asset_id uuid not null references public.assets(id) on delete cascade,
  version_id uuid references public.image_versions(id) on delete set null,
  generation_id uuid references public.generations(id) on delete set null,
  role text not null check (role in ('user','assistant')),
  body text not null,
  ops jsonb not null default '[]'::jsonb,
  -- Who interpreted the instruction: 'claude', 'local' (basic rules) or 'tool' (a direct tool, nothing to interpret).
  source text check (source in ('claude','local','tool')),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index on public.edit_messages (root_asset_id, created_at);

-- A product cut-out or the logo file, rendered once at the image's pixel size and composited back
-- over every edit of that image so those pixels never change.
create table public.protected_layers (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  root_asset_id uuid not null references public.assets(id) on delete cascade,
  kind text not null check (kind in ('product','logo')),
  source_asset_id uuid references public.assets(id) on delete set null,
  -- Where it sits, as fractions of the image: { x, y, w, h }.
  box jsonb not null,
  layer_path text not null,
  width int not null,
  height int not null,
  opaque_pixels int not null default 0,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (root_asset_id, kind)
);

-- A saved visual treatment: the chain of operations to repeat on other images.
create table public.edit_treatments (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  ops jsonb not null,
  taste_track_id uuid,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index on public.edit_treatments (workspace_id, created_at desc);

alter table public.image_versions enable row level security;
alter table public.edit_messages enable row level security;
alter table public.protected_layers enable row level security;
alter table public.edit_treatments enable row level security;

create policy image_versions_select on public.image_versions for select using (public.is_workspace_member(workspace_id));
create policy image_versions_write on public.image_versions for all
  using (public.can_edit_workspace(workspace_id)) with check (public.can_edit_workspace(workspace_id));
create policy edit_messages_select on public.edit_messages for select using (public.is_workspace_member(workspace_id));
create policy edit_messages_write on public.edit_messages for all
  using (public.can_edit_workspace(workspace_id)) with check (public.can_edit_workspace(workspace_id));
create policy protected_layers_select on public.protected_layers for select using (public.is_workspace_member(workspace_id));
create policy protected_layers_write on public.protected_layers for all
  using (public.can_edit_workspace(workspace_id)) with check (public.can_edit_workspace(workspace_id));
create policy edit_treatments_select on public.edit_treatments for select using (public.is_workspace_member(workspace_id));
create policy edit_treatments_write on public.edit_treatments for all
  using (public.can_edit_workspace(workspace_id)) with check (public.can_edit_workspace(workspace_id));

grant select, insert, update, delete on
  public.image_versions, public.edit_messages, public.protected_layers, public.edit_treatments to authenticated;
grant all on
  public.image_versions, public.edit_messages, public.protected_layers, public.edit_treatments to service_role;

-- Idempotent jobs: the same key from the same workspace returns the first generation instead of charging again.
alter table public.generations add column if not exists idempotency_key text;
create unique index if not exists generations_idempotency_uniq
  on public.generations (workspace_id, idempotency_key) where idempotency_key is not null;
