-- Table privileges for the creative-boards tables (Row Level Security decides which rows).
grant select, insert, update, delete on
  public.board_folders, public.board_favourites, public.board_comments, public.board_votes, public.board_dismissals
  to authenticated;
grant all on
  public.board_folders, public.board_favourites, public.board_comments, public.board_votes, public.board_dismissals
  to service_role;
