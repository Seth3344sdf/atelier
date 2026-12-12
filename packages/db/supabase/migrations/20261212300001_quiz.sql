-- Quiz and Taste DNA (T3).
--
--   quiz_sessions        one run of the taste quiz. Starts anonymous: reachable by an unguessable
--                        share token (the public page) and owned by whoever holds the browser's
--                        owner secret (stored only as a hash). Signing in claims it: user_id,
--                        workspace_id and the personal taste track it seeded.
--   quiz_answers         each comparison shown: the pair, the model's guess made BEFORE the answer,
--                        whether the pair was held out for evaluation, and what the person chose.
--   quiz_guess_rounds    "guess my picks": a friend's guesses at someone's answers, with the score.
--   taste_codes          a revocable code that lets someone copy a taste profile's derived rules
--                        (text and numbers only, never images) into their own workspace.
--   taste_code_redemptions
--
-- Anonymous and link-based access never goes through Row Level Security: the server checks the
-- token and reads with the service role, returning only what that page may show. The policies
-- below let a signed-in person read their own claimed sessions and nothing else.

create table public.quiz_sessions (
  id uuid primary key default gen_random_uuid(),
  token text not null unique check (char_length(token) >= 22),
  owner_hash text not null,
  user_id uuid references auth.users(id) on delete cascade,
  workspace_id uuid references public.workspaces(id) on delete set null,
  track_id uuid references public.taste_tracks(id) on delete set null,
  seed integer not null,
  status text not null default 'active' check (status in ('active','complete')),
  -- link: anyone with the link. private: the owner only. off: nobody sees the page or the cards.
  visibility text not null default 'link' check (visibility in ('link','private','off')),
  -- Compare with a friend: the session this one was taken against, and the unguessable id of the comparison page.
  vs_session_id uuid references public.quiz_sessions(id) on delete set null,
  compare_token text unique,
  -- Guess my picks: set when the owner creates a challenge link; clearing it switches the challenge off.
  challenge_token text unique,
  result jsonb,
  result_source text check (result_source in ('claude','local')),
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  claimed_at timestamptz
);
create index quiz_sessions_owner on public.quiz_sessions (owner_hash, created_at desc);
create index quiz_sessions_user on public.quiz_sessions (user_id, created_at desc) where user_id is not null;
create index quiz_sessions_vs on public.quiz_sessions (vs_session_id) where vs_session_id is not null;

create table public.quiz_answers (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.quiz_sessions(id) on delete cascade,
  idx integer not null check (idx >= 0),
  left_id text not null,
  right_id text not null,
  strategy text not null check (strategy in ('contrast','isolate','explore','confirm','holdout')),
  holdout boolean not null default false,
  predicted text not null check (predicted in ('left','right')),
  confidence real not null default 0,
  choice text check (choice in ('left','right','skip','neither')),
  ms integer,
  created_at timestamptz not null default now(),
  answered_at timestamptz,
  unique (session_id, idx)
);

create table public.quiz_guess_rounds (
  id uuid primary key default gen_random_uuid(),
  token text not null unique check (char_length(token) >= 22),
  target_session_id uuid not null references public.quiz_sessions(id) on delete cascade,
  guesser_hash text not null,
  -- [{ "idx": 0, "guess": "left" }, ...]
  guesses jsonb not null default '[]'::jsonb,
  score integer,
  total integer,
  created_at timestamptz not null default now(),
  completed_at timestamptz
);
create index quiz_guess_rounds_target on public.quiz_guess_rounds (target_session_id, created_at desc);

create table public.taste_codes (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  track_id uuid not null references public.taste_tracks(id) on delete cascade,
  created_by uuid references auth.users(id) on delete set null,
  -- Shown to whoever redeems it: "from <label>".
  label text not null check (char_length(label) between 1 and 60),
  code_hash text not null unique,
  -- Last four characters, so the owner can tell their codes apart. The code itself is shown once.
  code_hint text not null,
  expires_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);
create index taste_codes_workspace on public.taste_codes (workspace_id, created_at desc);

create table public.taste_code_redemptions (
  id uuid primary key default gen_random_uuid(),
  code_id uuid not null references public.taste_codes(id) on delete cascade,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id uuid references auth.users(id) on delete set null,
  -- The copy that was made. Removed (with this row kept) when the owner revokes with "remove copies".
  track_id uuid references public.taste_tracks(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (code_id, workspace_id)
);

alter table public.quiz_sessions enable row level security;
alter table public.quiz_answers enable row level security;
alter table public.quiz_guess_rounds enable row level security;
alter table public.taste_codes enable row level security;
alter table public.taste_code_redemptions enable row level security;

-- A signed-in person reads their own claimed sessions. All writes are made by the server.
create policy quiz_sessions_select on public.quiz_sessions for select to authenticated
  using (user_id = auth.uid() or public.is_admin());
create policy quiz_answers_select on public.quiz_answers for select to authenticated
  using (exists (select 1 from public.quiz_sessions s where s.id = session_id and s.user_id = auth.uid()));
create policy quiz_guess_rounds_select on public.quiz_guess_rounds for select to authenticated
  using (exists (select 1 from public.quiz_sessions s where s.id = target_session_id and s.user_id = auth.uid()));

-- Codes are visible to members of the workspace that made them (only for tracks they may see).
-- The hash is useless without the code. Creating, revoking and redeeming go through the server.
create policy taste_codes_select on public.taste_codes for select to authenticated
  using (public.is_workspace_member(workspace_id) and public.can_see_taste_track(track_id));
-- A redemption is visible to the workspace that redeemed it and to the workspace whose code it was.
create policy taste_code_redemptions_select on public.taste_code_redemptions for select to authenticated
  using (
    public.is_workspace_member(workspace_id)
    or exists (select 1 from public.taste_codes c where c.id = code_id and public.is_workspace_member(c.workspace_id) and public.can_see_taste_track(c.track_id))
  );

grant select on public.quiz_sessions, public.quiz_answers, public.quiz_guess_rounds, public.taste_codes, public.taste_code_redemptions to authenticated;
grant all on public.quiz_sessions, public.quiz_answers, public.quiz_guess_rounds, public.taste_codes, public.taste_code_redemptions to service_role;
