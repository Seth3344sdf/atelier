-- Minimal SQL seed. Image-bearing demo data (CC0 Openverse workspace + template
-- gallery) is created by `pnpm db:seed` (apps/web/scripts/seed.ts), because it
-- needs to download, hash, thumbnail and embed real images.
insert into public.stripe_events (id, type) values ('seed_marker', 'seed') on conflict do nothing;
