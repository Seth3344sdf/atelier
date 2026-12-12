-- Creative boards (T5): private boards, folders, favourites, archive and bin, saved view, revisions for
-- conflict detection, AI documents (description source, brief, identity), comments, votes, dismissed
-- recommendations, perceptual hashes, and motion / audio assets (poster image + media file).

-- ---------------------------------------------------------------------------
-- Folders (nested by parent_id)
-- ---------------------------------------------------------------------------
create table public.board_folders (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  parent_id uuid references public.board_folders(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index board_folders_ws on public.board_folders (workspace_id, parent_id);
alter table public.board_folders enable row level security;
create policy board_folders_select on public.board_folders for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy board_folders_write on public.board_folders for all to authenticated
  using (public.can_edit_workspace(workspace_id)) with check (public.can_edit_workspace(workspace_id));

-- ---------------------------------------------------------------------------
-- Boards: new columns
-- ---------------------------------------------------------------------------
alter table public.boards
  add column visibility text not null default 'workspace' check (visibility in ('workspace', 'private')),
  add column view_mode text not null default 'canvas' check (view_mode in ('canvas', 'grid')),
  add column folder_id uuid references public.board_folders(id) on delete set null,
  add column archived_at timestamptz,
  add column deleted_at timestamptz,
  -- Bumped on every canvas save; a save that names an older revision is refused (409) instead of overwriting.
  add column revision int not null default 0,
  add column revision_by uuid references auth.users(id) on delete set null,
  add column description_source text check (description_source in ('claude', 'local', 'manual')),
  add column brief jsonb,
  add column identity jsonb;
create index boards_ws_state on public.boards (workspace_id, deleted_at, archived_at);

-- A private board is visible to, and editable by, its creator only. board_items policies read
-- boards through these policies, so items of a private board are hidden with it.
drop policy boards_select on public.boards;
create policy boards_select on public.boards for select to authenticated using (
  (public.is_workspace_member(workspace_id) and (visibility = 'workspace' or created_by = auth.uid()))
  or (is_template and visibility = 'workspace' and deleted_at is null and public.is_showcase_workspace(workspace_id))
);
drop policy boards_write on public.boards;
create policy boards_write on public.boards for all to authenticated
  using (public.can_edit_workspace(workspace_id) and (visibility = 'workspace' or created_by = auth.uid()))
  with check (public.can_edit_workspace(workspace_id) and (visibility = 'workspace' or created_by = auth.uid()));

-- ---------------------------------------------------------------------------
-- Favourites (per user)
-- ---------------------------------------------------------------------------
create table public.board_favourites (
  board_id uuid not null references public.boards(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (board_id, user_id)
);
alter table public.board_favourites enable row level security;
create policy board_favourites_own on public.board_favourites for all to authenticated
  using (user_id = auth.uid() and exists (select 1 from public.boards b where b.id = board_id))
  with check (user_id = auth.uid() and exists (select 1 from public.boards b where b.id = board_id));

-- ---------------------------------------------------------------------------
-- Comments (on the board, or on one image of it) and up-votes per image
-- ---------------------------------------------------------------------------
create table public.board_comments (
  id uuid primary key default gen_random_uuid(),
  board_id uuid not null references public.boards(id) on delete cascade,
  asset_id uuid references public.assets(id) on delete cascade,
  parent_id uuid references public.board_comments(id) on delete cascade,
  author_id uuid not null references auth.users(id) on delete cascade,
  body text not null check (char_length(body) between 1 and 2000),
  mentions uuid[] not null default '{}',
  resolved_at timestamptz,
  resolved_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index board_comments_board on public.board_comments (board_id, created_at);
alter table public.board_comments enable row level security;
-- Every member who can see the board may read and write comments (viewers included: commenting is not editing).
create policy board_comments_select on public.board_comments for select to authenticated
  using (exists (select 1 from public.boards b where b.id = board_id and public.is_workspace_member(b.workspace_id)));
create policy board_comments_insert on public.board_comments for insert to authenticated
  with check (author_id = auth.uid() and exists (select 1 from public.boards b where b.id = board_id and public.is_workspace_member(b.workspace_id)));
create policy board_comments_update on public.board_comments for update to authenticated
  using (exists (select 1 from public.boards b where b.id = board_id and (author_id = auth.uid() or public.can_edit_workspace(b.workspace_id))))
  with check (exists (select 1 from public.boards b where b.id = board_id and (author_id = auth.uid() or public.can_edit_workspace(b.workspace_id))));
create policy board_comments_delete on public.board_comments for delete to authenticated
  using (exists (select 1 from public.boards b where b.id = board_id and (author_id = auth.uid() or public.can_edit_workspace(b.workspace_id))));

create table public.board_votes (
  board_id uuid not null references public.boards(id) on delete cascade,
  asset_id uuid not null references public.assets(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (board_id, asset_id, user_id)
);
alter table public.board_votes enable row level security;
create policy board_votes_select on public.board_votes for select to authenticated
  using (exists (select 1 from public.boards b where b.id = board_id and public.is_workspace_member(b.workspace_id)));
create policy board_votes_insert on public.board_votes for insert to authenticated
  with check (user_id = auth.uid() and exists (select 1 from public.boards b where b.id = board_id and public.is_workspace_member(b.workspace_id)));
create policy board_votes_delete on public.board_votes for delete to authenticated
  using (user_id = auth.uid());

-- ---------------------------------------------------------------------------
-- "For this board": suggestions a member dismissed (library asset, or an external stock result by key)
-- ---------------------------------------------------------------------------
create table public.board_dismissals (
  id uuid primary key default gen_random_uuid(),
  board_id uuid not null references public.boards(id) on delete cascade,
  asset_id uuid references public.assets(id) on delete cascade,
  external_key text check (external_key is null or char_length(external_key) <= 200),
  user_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  check (asset_id is not null or external_key is not null)
);
create unique index board_dismissals_asset on public.board_dismissals (board_id, asset_id) where asset_id is not null;
create unique index board_dismissals_external on public.board_dismissals (board_id, external_key) where external_key is not null;
alter table public.board_dismissals enable row level security;
create policy board_dismissals_select on public.board_dismissals for select to authenticated
  using (exists (select 1 from public.boards b where b.id = board_id and public.is_workspace_member(b.workspace_id)));
create policy board_dismissals_write on public.board_dismissals for all to authenticated
  using (exists (select 1 from public.boards b where b.id = board_id and public.can_edit_workspace(b.workspace_id)))
  with check (user_id = auth.uid() and exists (select 1 from public.boards b where b.id = board_id and public.can_edit_workspace(b.workspace_id)));

-- ---------------------------------------------------------------------------
-- Assets: perceptual hash (near-duplicate detection) and motion / audio
-- ---------------------------------------------------------------------------
-- A video, GIF or sound keeps its poster frame (or waveform) as the asset's image, so every image
-- surface keeps working; the playable file sits beside it in media_path.
alter table public.assets
  add column phash text,
  add column media_kind text not null default 'image' check (media_kind in ('image', 'video', 'audio')),
  add column media_path text,
  add column media_mime text,
  add column duration_ms int check (duration_ms is null or duration_ms >= 0);
