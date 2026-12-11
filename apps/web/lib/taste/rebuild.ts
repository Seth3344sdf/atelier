import "server-only";
import { serviceDb, parseVector, toVector } from "../db";
import { llmProvider } from "../providers/llm";
import { aggregateTaste, shouldRebuild, type BrandKitInput, type TasteSourceAsset, type WeightClass } from "./aggregate";
import { synthesizeGrammar } from "./harness";

interface SourceRow {
  id: string;
  origin: string;
  is_brand_owned: boolean;
  is_past_work: boolean;
  is_product_photo: boolean;
  palette: { hex: string; proportion: number }[] | null;
  embedding: string | null;
  analysis: TasteSourceAsset["analysis"];
  rating: "approved" | "rejected" | "favorite" | null;
}

export async function loadTasteSources(workspaceId: string): Promise<{ assets: TasteSourceAsset[]; kit: BrandKitInput }> {
  const sql = serviceDb();
  const [kitRow] = await sql<(BrandKitInput & { never_example_asset_ids: string[] })[]>`
    select brand_name, industry, colors, fonts, do_list, dont_list, never_example_asset_ids from brand_kits where workspace_id = ${workspaceId}`;
  const kit: BrandKitInput = kitRow ?? { brand_name: null, industry: null, colors: [], fonts: [], do_list: [], dont_list: [] };
  const never = new Set(kitRow?.never_example_asset_ids ?? []);
  const rows = await sql<SourceRow[]>`
    select a.id, a.origin, a.is_brand_owned, a.is_past_work, a.is_product_photo, a.palette, a.embedding::text as embedding, a.analysis,
      (select f.rating from taste_feedback f where f.asset_id = a.id order by f.created_at desc limit 1) as rating
    from assets a
    where a.workspace_id = ${workspaceId} and a.status = 'active' and not a.is_logo and a.analysis is not null`;
  const assets: TasteSourceAsset[] = [];
  for (const r of rows) {
    let wc: WeightClass | null;
    const generated = r.origin === "generated" || r.origin === "edited";
    if (never.has(r.id)) wc = "rejected";
    else if (generated) wc = r.rating === "rejected" ? "rejected" : r.rating ? "approved" : null;
    else if (r.rating === "rejected") wc = "rejected";
    else if (r.is_brand_owned || r.is_past_work || r.is_product_photo) wc = "brand";
    else wc = "inspiration";
    if (!wc) continue;
    assets.push({ id: r.id, weightClass: wc, palette: r.palette, embedding: parseVector(r.embedding), analysis: r.analysis });
  }
  return { assets, kit };
}

/**
 * rebuildTaste: aggregate → LLM style brief → new active version.
 * Returns the new profile id, or null when the thresholds say "not yet".
 */
export async function rebuildTaste(workspaceId: string, opts: { force?: boolean; reason?: string } = {}): Promise<string | null> {
  const sql = serviceDb();
  const { assets, kit } = await loadTasteSources(workspaceId);
  const [last] = await sql<{ source_asset_count: number; created_at: Date }[]>`
    select source_asset_count, created_at from taste_profiles where workspace_id = ${workspaceId} and source = 'auto' order by version desc limit 1`;
  const [fb] = await sql<{ n: number }[]>`
    select count(*)::int as n from taste_feedback where workspace_id = ${workspaceId} and created_at > ${last?.created_at ?? new Date(0)}`;
  const positiveCount = assets.filter((a) => a.weightClass !== "rejected").length;
  if (!shouldRebuild({ assetCount: positiveCount, lastSourceCount: last?.source_asset_count ?? null, newFeedbackSinceLast: fb?.n ?? 0, force: opts.force })) {
    return null;
  }
  const agg = aggregateTaste(assets, kit);
  // Taste harness v2: Claude reads the images themselves. Without it, the brief is written from the aggregates.
  const grammar = await synthesizeGrammar(workspaceId, kit, agg);
  const brief = grammar
    ? { style_brief: grammar.style_brief, negative_brief: grammar.negative_brief, composition_rules: grammar.composition_rules, lighting_rules: grammar.lighting_rules }
    : await llmProvider().writeTasteBrief(
    {
      brandName: kit.brand_name ?? "",
      industry: kit.industry ?? "",
      palette: agg.palette,
      mood: agg.mood.map((m) => m.term),
      subjects: agg.subjects.map((m) => m.term),
      styleKeywords: agg.styleKeywords.map((m) => m.term),
      lighting: agg.lighting.map((m) => m.term),
      composition: agg.composition.map((m) => m.term),
      doList: kit.do_list,
      dontList: kit.dont_list,
      rejectedPatterns: agg.rejectedPatterns,
      fonts: kit.fonts.map((f) => f.family),
    },
    workspaceId,
  );
  const mood = grammar ? grammar.mood.map((term, i, all) => ({ term, weight: (all.length - i) / all.length })) : agg.mood;
  return sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtext(${`taste:${workspaceId}`}))`;
    const [v] = await tx<{ next: number }[]>`select coalesce(max(version), 0) + 1 as next from taste_profiles where workspace_id = ${workspaceId}`;
    await tx`update taste_profiles set is_active = false where workspace_id = ${workspaceId} and is_active`;
    const [row] = await tx<{ id: string }[]>`
      insert into taste_profiles (workspace_id, version, is_active, source, palette, composition, typography, mood, subjects,
        lighting, style_brief, negative_brief, centroid_embedding, reference_asset_ids, source_asset_count, grammar)
      values (${workspaceId}, ${v!.next}, true, 'auto', ${tx.json(agg.palette as never)},
        ${tx.json({ rules: brief.composition_rules, observed: agg.composition } as never)},
        ${tx.json(agg.typography as never)}, ${tx.json(mood as never)}, ${tx.json(agg.subjects as never)},
        ${tx.json({ rules: brief.lighting_rules, observed: agg.lighting } as never)},
        ${brief.style_brief}, ${brief.negative_brief}, ${agg.centroid ? toVector(agg.centroid) : null}::vector,
        ${agg.referenceIds}, ${agg.sourceCount}, ${grammar ? tx.json(grammar as never) : null})
      returning id`;
    return row!.id;
  });
}

/** Manual edit on the Taste page: copies the active version with edited fields as a new version. */
export async function editTaste(workspaceId: string, userId: string, edit: { style_brief: string; negative_brief: string; palette?: unknown; mood?: string[] }): Promise<string> {
  const sql = serviceDb();
  return sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtext(${`taste:${workspaceId}`}))`;
    const [cur] = await tx<{ id: string }[]>`select id from taste_profiles where workspace_id = ${workspaceId} and is_active`;
    if (!cur) throw new Error("no active taste profile to edit");
    const [v] = await tx<{ next: number }[]>`select coalesce(max(version), 0) + 1 as next from taste_profiles where workspace_id = ${workspaceId}`;
    await tx`update taste_profiles set is_active = false where id = ${cur.id}`;
    const mood = edit.mood ? tx.json(edit.mood.map((term) => ({ term, weight: 1 / edit.mood!.length })) as never) : null;
    const [row] = await tx<{ id: string }[]>`
      insert into taste_profiles (workspace_id, version, is_active, source, palette, composition, typography, mood, subjects, lighting,
        style_brief, negative_brief, centroid_embedding, reference_asset_ids, source_asset_count, created_by, grammar)
      select workspace_id, ${v!.next}, true, 'edit', coalesce(${edit.palette ? tx.json(edit.palette as never) : null}::jsonb, palette),
        composition, typography, coalesce(${mood}::jsonb, mood), subjects, lighting, ${edit.style_brief}, ${edit.negative_brief},
        centroid_embedding, reference_asset_ids, source_asset_count, ${userId}, grammar
      from taste_profiles where id = ${cur.id}
      returning id`;
    return row!.id;
  });
}

/** Restore an older version as the active one (creates a new version copy). */
export async function restoreTaste(workspaceId: string, userId: string, profileId: string): Promise<string> {
  const sql = serviceDb();
  return sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtext(${`taste:${workspaceId}`}))`;
    const [v] = await tx<{ next: number }[]>`select coalesce(max(version), 0) + 1 as next from taste_profiles where workspace_id = ${workspaceId}`;
    await tx`update taste_profiles set is_active = false where workspace_id = ${workspaceId} and is_active`;
    const [row] = await tx<{ id: string }[]>`
      insert into taste_profiles (workspace_id, version, is_active, source, palette, composition, typography, mood, subjects, lighting,
        style_brief, negative_brief, centroid_embedding, reference_asset_ids, source_asset_count, created_by, grammar)
      select workspace_id, ${v!.next}, true, 'edit', palette, composition, typography, mood, subjects, lighting,
        style_brief, negative_brief, centroid_embedding, reference_asset_ids, source_asset_count, ${userId}, grammar
      from taste_profiles where id = ${profileId} and workspace_id = ${workspaceId}
      returning id`;
    if (!row) throw new Error("version not found");
    return row.id;
  });
}
