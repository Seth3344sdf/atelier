-- Private storage buckets (Supabase only; skipped on plain Postgres where the
-- local filesystem storage driver is used instead).
do $$
begin
  if exists (select 1 from information_schema.tables where table_schema = 'storage' and table_name = 'buckets') then
    insert into storage.buckets (id, name, public, file_size_limit)
    values ('assets', 'assets', false, 20971520), ('exports', 'exports', false, 524288000)
    on conflict (id) do nothing;
  end if;
end $$;
