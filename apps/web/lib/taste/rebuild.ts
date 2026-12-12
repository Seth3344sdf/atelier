import "server-only";
/**
 * Building and changing taste profile versions. Every change is a new version of a track; history
 * is append-only.
 *
 *   rebuildTaste(workspaceId, { force?, reason?, trackId?, emphasise? })   learn a new version from the images and
 *        the signal ledger. Returns the new version id, or null when it is not due / paused / empty.
 *        Locked rules, dimensions and colours of the track survive word for word.
 *   editTaste(workspaceId, userId, edit, trackId?)             brief, avoid list, palette, mood
 *   editTasteRule(workspaceId, userId, trackId, ruleEdit)      add / edit / remove one rule of a dimension
 *   restoreTaste(workspaceId, userId, profileId)               copy an older version to the top of its track
 *   loadTasteSources(workspaceId, track)                       which images feed a rebuild, and how heavily
 *   isExcludedByBoards(...)                                    the board-exclusion rule (pure)
 */
import { serviceDb, parseVector, toVector, type TxSql } from "../db";
import { badRequest } from "../http";
import { llmProvider } from "../providers/llm";
import { aggregateTaste, shouldRebuild, type BrandKitInput, type TasteSourceAsset, type WeightClass } from "./aggregate";
import { grammarText, synthesizeGrammar } from "./harness";
import { deriveDimensions, dimensionsOf, editRule, RuleEditError, type RuleEdit } from "./dimensions";
import { learnDimensions, loadRegionsForTrack } from "./learn-dimensions";
import { applyLocks, isRuleLocked, lockedRuleTexts, pruneLocks } from "./locks";
import type { TasteDimensions, TasteTrack } from "./model";
import { activeTaste, tasteById } from "./repo";
import { signalScores } from "./signals";
import { defaultTrack, getTrack, resolveTrack } from "./tracks";
import { signalBoost } from "./weights";

interface SourceRow {
  id: string;
  origin: string;
  is_brand_owned: boolean;
  is_past_work: boolean;
  is_product_photo: boolean;
  palette: { hex: string; proportion: number }[] | null;
  embedding: string | null;
  analysis: TasteSourceAsset["analysis"];
  on_board: boolean;
  on_included_board: boolean;
}

const EMPTY_KIT: BrandKitInput = { brand_name: null, industry: null, colors: [], fonts: [], do_list: [], dont_list: [] };

/**
 * An image is left out of taste learning when every board it sits on is excluded, unless it is
 * the brand's own work (owned, past work or product photo), which always counts.
 */
export function isExcludedByBoards(a: { onBoard: boolean; onIncludedBoard: boolean; brandWork: boolean }): boolean {
  return a.onBoard && !a.onIncludedBoard && !a.brandWork;
}

/**
 * The images that feed a rebuild of `track`, each with a weight class and a boost from its signals.
 *  - The default brand track learns from the whole library (as it always did).
 *  - Any other track learns only from images that have signals recorded against it.
 */
export async function loadTasteSources(workspaceId: string, track?: TasteTrack): Promise<{ assets: TasteSourceAsset[]; kit: BrandKitInput; excluded: number }> {
  const sql = serviceDb();
  const t = track ?? (await defaultTrack(workspaceId));
  const useKit = t.kind === "brand";
  const [kitRow] = useKit
    ? await sql<(BrandKitInput & { never_example_asset_ids: string[] })[]>`
        select brand_name, industry, colors, fonts, do_list, dont_list, never_example_asset_ids from brand_kits where workspace_id = ${workspaceId}`
    : [];
  const kit: BrandKitInput = kitRow ?? EMPTY_KIT;
  const never = new Set(kitRow?.never_example_asset_ids ?? []);
  const scores = await signalScores(t.id);
  const only = t.is_default ? null : [...scores.keys()];
  if (only && only.length === 0) return { assets: [], kit, excluded: 0 };
  const rows = await sql<SourceRow[]>`
    select a.id, a.origin, a.is_brand_owned, a.is_past_work, a.is_product_photo, a.palette, a.embedding::text as embedding, a.analysis,
      exists (select 1 from board_items i join boards b on b.id = i.board_id where i.asset_id = a.id and b.deleted_at is null) as on_board,
      exists (select 1 from board_items i join boards b on b.id = i.board_id where i.asset_id = a.id and not b.exclude_from_taste and b.deleted_at is null) as on_included_board
    from assets a
    where a.workspace_id = ${workspaceId} and a.status = 'active' and not a.is_logo and a.analysis is not null
      ${only ? sql`and a.id = any(${only}::uuid[])` : sql``}`;
  const assets: TasteSourceAsset[] = [];
  let excluded = 0;
  for (const r of rows) {
    const brandWork = r.is_brand_owned || r.is_past_work || r.is_product_photo;
    if (isExcludedByBoards({ onBoard: r.on_board, onIncludedBoard: r.on_included_board, brandWork })) {
      excluded++;
      continue;
    }
    const generated = r.origin === "generated" || r.origin === "edited";
    const score = scores.get(r.id)?.score ?? 0;
    let wc: WeightClass;
    let boost = 1;
    if (never.has(r.id) || score < 0) wc = "rejected";
    else if (generated) {
      boost = signalBoost(score, true);
      if (boost <= 0) continue; // an unrated draft teaches nothing
      wc = "approved";
    } else {
      wc = brandWork ? "brand" : "inspiration";
      boost = signalBoost(score, false);
    }
    assets.push({ id: r.id, weightClass: wc, boost, palette: r.palette, embedding: parseVector(r.embedding), analysis: r.analysis });
  }
  return { assets, kit, excluded };
}

const lockKey = (trackId: string) => `taste:${trackId}`;

async function nextVersion(tx: TxSql, trackId: string): Promise<number> {
  const [v] = await tx<{ next: number }[]>`select coalesce(max(version), 0) + 1 as next from taste_profiles where track_id = ${trackId}`;
  return v!.next;
}

/**
 * rebuildTaste: aggregate → Claude's grammar (or the local brief) → the six dimensions → locks → new active version.
 * Returns the new profile id, or null when the thresholds say "not yet", learning is paused, or there is nothing to learn from.
 */
/** How much more a recently liked image counts when a rebuild follows a "your taste is moving" notice. */
export const DRIFT_EMPHASIS = 3;

export async function rebuildTaste(workspaceId: string, opts: { force?: boolean; reason?: string; trackId?: string | null; emphasise?: string[] } = {}): Promise<string | null> {
  const sql = serviceDb();
  const track = opts.trackId ? await getTrack(opts.trackId) : await defaultTrack(workspaceId);
  if (!track || track.workspace_id !== workspaceId) return null;
  if (track.learning_paused && !opts.force) return null;
  const { assets, kit } = await loadTasteSources(workspaceId, track);
  if (opts.emphasise?.length) {
    const recent = new Set(opts.emphasise);
    for (const a of assets) if (recent.has(a.id) && a.weightClass !== "rejected") a.boost = (a.boost ?? 1) * DRIFT_EMPHASIS;
  }
  const [last] = await sql<{ source_asset_count: number; created_at: Date }[]>`
    select source_asset_count, created_at from taste_profiles where track_id = ${track.id} and source = 'auto' order by version desc limit 1`;
  const [fb] = await sql<{ n: number }[]>`
    select count(*)::int as n from taste_signals
    where track_id = ${track.id} and kind not in ('save','upload') and created_at > ${last?.created_at ?? new Date(0)}`;
  const positiveCount = assets.filter((a) => a.weightClass !== "rejected").length;
  // A track other than the default has no library behind it: it builds as soon as it has a few positive examples.
  const due = track.is_default
    ? shouldRebuild({ assetCount: positiveCount, lastSourceCount: last?.source_asset_count ?? null, newFeedbackSinceLast: fb?.n ?? 0, force: opts.force })
    : positiveCount > 0 && (Boolean(opts.force) || (positiveCount >= 3 && (fb?.n ?? 0) > 0));
  if (!due) return null;

  const previous = await activeTaste(workspaceId, null, track.id);
  const previousDimensions = previous ? dimensionsOf(previous) : null;
  const fixed = lockedRuleTexts(track.locks, previousDimensions);
  const agg = aggregateTaste(assets, kit);
  // Taste harness v2: Claude reads the images themselves. Without it, the brief is written from the aggregates.
  const kitForClaude: BrandKitInput = fixed.length
    ? { ...kit, do_list: [...kit.do_list, ...fixed.map((f) => `Fixed by the team, keep exactly: ${f}`)] }
    : kit;
  const grammar = await synthesizeGrammar(workspaceId, kitForClaude, agg, { sources: assets, trackId: track.id, useNeverExamples: track.kind === "brand" });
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

  // The six dimensions: a local draft first, then Claude with lettering and the regions people marked.
  const base = deriveDimensions({
    grammar, palette: agg.palette, compositionRules: brief.composition_rules, lightingRules: brief.lighting_rules,
    compositionObserved: agg.composition, lightingObserved: agg.lighting, mood, fonts: kit.fonts,
    typographyObserved: agg.typography.observed, styleKeywords: agg.styleKeywords.map((k) => k.term),
  });
  const lettering = assets
    .filter((a) => a.weightClass !== "rejected" && a.analysis?.typography_observed && !/^(none|no |n\/a|not )/i.test(a.analysis.typography_observed.trim()))
    .map((a) => a.id);
  const learned = await learnDimensions({
    workspaceId,
    base,
    brandText: grammarText({ style_brief: brief.style_brief, grammar, palette: agg.palette }),
    fonts: kit.fonts.map((f) => f.family),
    letteringAssetIds: lettering,
    referenceAssetIds: agg.referenceIds,
    regions: await loadRegionsForTrack(track.id),
    fixed: [
      ...track.locks.rules,
      ...track.locks.dimensions.flatMap((d) => (previousDimensions?.[d].rules ?? []).map((text) => ({ dimension: d, text }))),
    ],
  });
  // The guarantee: whatever Claude or the local rules wrote, locked items come back word for word.
  const locked = applyLocks(previous ? { dimensions: previousDimensions, palette: previous.palette } : null, { dimensions: learned, palette: agg.palette }, track.locks);

  return sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtext(${lockKey(track.id)}))`;
    const version = await nextVersion(tx, track.id);
    await tx`update taste_profiles set track_active = false where track_id = ${track.id} and track_active`;
    const [row] = await tx<{ id: string }[]>`
      insert into taste_profiles (workspace_id, track_id, version, track_active, source, palette, composition, typography, mood, subjects,
        lighting, style_brief, negative_brief, centroid_embedding, reference_asset_ids, source_asset_count, grammar, dimensions, change_note)
      values (${workspaceId}, ${track.id}, ${version}, true, 'auto', ${tx.json(locked.palette as never)},
        ${tx.json({ rules: locked.dimensions.composition.rules, observed: agg.composition } as never)},
        ${tx.json(agg.typography as never)}, ${tx.json(mood as never)}, ${tx.json(agg.subjects as never)},
        ${tx.json({ rules: locked.dimensions.lighting.rules, observed: agg.lighting } as never)},
        ${brief.style_brief}, ${brief.negative_brief}, ${agg.centroid ? toVector(agg.centroid) : null}::vector,
        ${agg.referenceIds}, ${agg.sourceCount}, ${grammar ? tx.json(grammar as never) : null}, ${tx.json(locked.dimensions as never)},
        ${`Learned from ${agg.sourceCount} image${agg.sourceCount === 1 ? "" : "s"}${opts.reason ? ` (${opts.reason.replace(/_/g, " ")})` : ""}`})
      returning id`;
    return row!.id;
  });
}

/** Copy the track's current version (or `fromId`) as a new active version with some fields replaced. */
async function newVersionFrom(
  tx: TxSql,
  opts: { workspaceId: string; trackId: string; fromId: string; userId: string; note: string; set?: Partial<{ style_brief: string; negative_brief: string; palette: unknown; mood: unknown; dimensions: TasteDimensions }> },
): Promise<string> {
  const version = await nextVersion(tx, opts.trackId);
  await tx`update taste_profiles set track_active = false where track_id = ${opts.trackId} and track_active`;
  const s = opts.set ?? {};
  const d = s.dimensions;
  const [row] = await tx<{ id: string }[]>`
    insert into taste_profiles (workspace_id, track_id, version, track_active, source, palette, composition, typography, mood, subjects, lighting,
      style_brief, negative_brief, centroid_embedding, reference_asset_ids, source_asset_count, created_by, grammar, dimensions, change_note)
    select workspace_id, track_id, ${version}, true, 'edit',
      coalesce(${s.palette ? tx.json(s.palette as never) : null}::jsonb, palette),
      case when ${d ? tx.json(d.composition.rules as never) : null}::jsonb is null then composition
        else jsonb_set(composition, '{rules}', ${d ? tx.json(d.composition.rules as never) : null}::jsonb) end,
      typography, coalesce(${s.mood ? tx.json(s.mood as never) : null}::jsonb, mood), subjects,
      case when ${d ? tx.json(d.lighting.rules as never) : null}::jsonb is null then lighting
        else jsonb_set(lighting, '{rules}', ${d ? tx.json(d.lighting.rules as never) : null}::jsonb) end,
      coalesce(${s.style_brief ?? null}, style_brief), coalesce(${s.negative_brief ?? null}, negative_brief),
      centroid_embedding, reference_asset_ids, source_asset_count, ${opts.userId}, grammar,
      coalesce(${d ? tx.json(d as never) : null}::jsonb, dimensions), ${opts.note}
    from taste_profiles where id = ${opts.fromId} and workspace_id = ${opts.workspaceId} and track_id = ${opts.trackId}
    returning id`;
  if (!row) throw new Error("version not found");
  return row.id;
}

/** Manual edit on the Brand page: copies the active version with edited fields as a new version. */
export async function editTaste(
  workspaceId: string,
  userId: string,
  edit: { style_brief: string; negative_brief: string; palette?: { hex: string; role: "primary" | "secondary" | "accent" | "neutral"; weight: number }[]; mood?: string[] },
  trackId?: string | null,
): Promise<string> {
  const track = await resolveTrack(workspaceId, trackId, userId);
  return serviceDb().begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtext(${lockKey(track.id)}))`;
    const cur = await activeTaste(workspaceId, tx, track.id);
    if (!cur) throw new Error("no active taste profile to edit");
    // A palette edit cannot drop a locked colour.
    const palette = edit.palette ? applyLocks({ dimensions: null, palette: cur.palette }, { dimensions: dimensionsOf(cur), palette: edit.palette }, track.locks, 16).palette : undefined;
    const mood = edit.mood?.map((term) => ({ term, weight: 1 / edit.mood!.length }));
    return newVersionFrom(tx, {
      workspaceId, trackId: track.id, fromId: cur.id, userId, note: "Edited the brief",
      set: { style_brief: edit.style_brief, negative_brief: edit.negative_brief, palette, mood },
    });
  });
}

/** Add, edit or remove one rule of a dimension. Makes a new version. A locked rule must be unlocked first. */
export async function editTasteRule(workspaceId: string, userId: string, trackId: string | null | undefined, edit: RuleEdit): Promise<{ id: string; note: string }> {
  const track = await resolveTrack(workspaceId, trackId, userId);
  return serviceDb().begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtext(${lockKey(track.id)}))`;
    const cur = await activeTaste(workspaceId, tx, track.id);
    if (!cur) throw badRequest("There is no profile to edit yet. Build it first.");
    const dims = dimensionsOf(cur);
    if (edit.op !== "add") {
      const target = dims[edit.dimension].rules[edit.index];
      if (target && isRuleLocked(track.locks, edit.dimension, target)) throw badRequest("This rule is locked. Unlock it to change it.");
    }
    let result;
    try {
      result = editRule(dims, edit);
    } catch (e) {
      if (e instanceof RuleEditError) throw badRequest(e.message);
      throw e;
    }
    const id = await newVersionFrom(tx, { workspaceId, trackId: track.id, fromId: cur.id, userId, note: result.note, set: { dimensions: result.dimensions } });
    return { id, note: result.note };
  });
}

/** Restore an older version as the active one of its track (creates a new version copy). */
export async function restoreTaste(workspaceId: string, userId: string, profileId: string): Promise<string> {
  const from = await tasteById(profileId);
  if (!from || from.workspace_id !== workspaceId) throw new Error("version not found");
  const track = await resolveTrack(workspaceId, from.track_id, userId);
  const id = await serviceDb().begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtext(${lockKey(track.id)}))`;
    return newVersionFrom(tx, { workspaceId, trackId: track.id, fromId: from.id, userId, note: `Restored version ${from.version}` });
  });
  // Locks that point at rules the restored version does not have are dropped, so nothing is locked invisibly.
  const pruned = pruneLocks(track.locks, { dimensions: dimensionsOf(from), palette: from.palette });
  if (JSON.stringify(pruned) !== JSON.stringify(track.locks)) {
    await serviceDb()`update taste_tracks set locks = ${serviceDb().json(pruned as never)} where id = ${track.id}`;
  }
  return id;
}
