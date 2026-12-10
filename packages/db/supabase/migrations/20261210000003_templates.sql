-- Template gallery (M11): images copied from a template keep their licence
-- and attribution and are marked with origin 'template'.
alter table public.assets drop constraint if exists assets_origin_check;
alter table public.assets add constraint assets_origin_check check (origin in (
  'extension','upload','zip_import','drive','dropbox','arena',
  'stock_openverse','stock_unsplash','generated','edited','template'));

alter table public.boards add column if not exists template_category text
  check (template_category is null or length(template_category) <= 40);
alter table public.boards add column if not exists template_uses int not null default 0;
create index if not exists boards_templates_idx on public.boards (updated_at desc) where is_template;

-- Owners decide which boards are templates (still only public when the
-- workspace has opted in to the showcase).
grant update (template_category) on public.boards to authenticated;
