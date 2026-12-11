-- Taste harness v2: the brand's visual grammar as Claude synthesised it from the images
-- themselves (essence, signature moves, motifs, materials, never-list, gaps, confidence).
-- Null for profiles built by the local heuristics. Covered by the table's existing RLS.
alter table public.taste_profiles add column if not exists grammar jsonb;
