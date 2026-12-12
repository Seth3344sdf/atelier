import "server-only";
/**
 * Loading what the advanced taste features work on, and keeping the fitted preference model.
 * Callers check workspace access first; everything here reads with the service role and is
 * scoped to one workspace and one track.
 *
 *   loadImages(workspaceId, ids)        images as `TasteImage`, with people's attribute corrections applied
 *   tasteFor(workspaceId, track)        the active version as `FitTaste` (plus the version itself)
 *   loadEvidence(track, userId?)        the track's live signals as choice sets and per-image scores
 *                                       (signals excluded from learning are left out)
 *   modelFor(track, userId?)            the fitted preference model for the track (everyone's choices)
 *                                       or for one person on it; refitted only when the evidence changed;
 *                                       every fit is stored in `taste_models` with its held-out result
 */
import { serviceDb, parseVector } from "../db";
import { activeTaste, type TasteProfile } from "./repo";
import { dimensionsOf } from "./dimensions";
import type { FitTaste } from "./explain";
import { applyCorrections, type AttributeKey, type ImageAnalysis, type TasteImage } from "./features";
import type { SignalKind, TasteTrack } from "./model";
import { buildComparisons, fitPreferenceModel, MODEL_VERSION, type ChoiceSet, type Comparison, type PointEvidence, type PreferenceModel } from "./preference-model";
import { parseSettings } from "./settings";
import { scoreSignals, type SignalLike } from "./weights";
import { shortHash } from "./text";

interface ImageRow {
  id: string;
  palette: { hex: string; proportion: number }[] | null;
  embedding: string | null;
  analysis: ImageAnalysis | null;
  tags: string[] | null;
  brand_match: number | null;
  caption: string | null;
}

export async function loadImages(workspaceId: string, ids: string[]): Promise<Map<string, TasteImage>> {
  const out = new Map<string, TasteImage>();
  const unique = [...new Set(ids)];
  if (unique.length === 0) return out;
  const sql = serviceDb();
  const rows = await sql<ImageRow[]>`
    select id, palette, embedding::text as embedding, analysis, tags, brand_match, caption
    from assets where workspace_id = ${workspaceId} and id = any(${unique}::uuid[]) and status = 'active'`;
  const fixes = await sql<{ asset_id: string; key: AttributeKey; value: string }[]>`
    select asset_id, key, value from taste_attributes where workspace_id = ${workspaceId} and asset_id = any(${unique}::uuid[]) and source = 'correction'`;
  const byAsset = new Map<string, Partial<Record<AttributeKey, string>>>();
  for (const f of fixes) byAsset.set(f.asset_id, { ...(byAsset.get(f.asset_id) ?? {}), [f.key]: f.value });
  for (const r of rows) {
    const image: TasteImage = { id: r.id, palette: r.palette, embedding: parseVector(r.embedding), analysis: r.analysis, tags: r.tags ?? [], brand_match: r.brand_match, caption: r.caption };
    out.set(r.id, applyCorrections(image, byAsset.get(r.id)));
  }
  return out;
}

/** The profile's "never" list: the grammar's, plus the avoid list split into items. */
export function neverList(p: Pick<TasteProfile, "grammar" | "negative_brief">): string[] {
  return [...new Set([...(p.grammar?.never ?? []), ...p.negative_brief.split(/[,;]\s*/).map((s) => s.trim()).filter((s) => s.length >= 4)])].slice(0, 30);
}

export function fitTasteOf(name: string, p: TasteProfile): FitTaste {
  return { name, palette: p.palette, dimensions: dimensionsOf(p), centroid: p.centroid, never: neverList(p) };
}

export async function tasteFor(workspaceId: string, track: Pick<TasteTrack, "id" | "name">): Promise<{ profile: TasteProfile; taste: FitTaste } | null> {
  const profile = await activeTaste(workspaceId, null, track.id);
  return profile ? { profile, taste: fitTasteOf(track.name, profile) } : null;
}

export interface Evidence {
  sets: ChoiceSet[];
  points: PointEvidence[];
  /** Fingerprint of everything the model depends on. */
  key: string;
  signalCount: number;
}

interface SignalRow extends SignalLike {
  asset_id: string;
  generation_id: string | null;
  created_at: Date;
}

const POSITIVE: SignalKind[] = ["approve", "favourite"];
const NEGATIVE: SignalKind[] = ["reject", "dislike"];

/** The track's evidence. With `userId`, only that person's own signals. */
export async function loadEvidence(track: Pick<TasteTrack, "id" | "workspace_id" | "settings">, userId?: string | null): Promise<Evidence> {
  const sql = serviceDb();
  const rows = await sql<SignalRow[]>`
    select s.asset_id, s.kind, s.user_id, s.created_at, coalesce(s.generation_id, a.generation_id) as generation_id
    from taste_signals s join assets a on a.id = s.asset_id
    where s.track_id = ${track.id} and not s.excluded and a.status = 'active'
      ${userId ? sql`and s.user_id = ${userId}` : sql``}
    order by s.created_at, s.id`;
  const overrides = parseSettings(track.settings).weights;
  const byAsset = new Map<string, SignalRow[]>();
  const byGeneration = new Map<string, SignalRow[]>();
  for (const r of rows) {
    (byAsset.get(r.asset_id) ?? byAsset.set(r.asset_id, []).get(r.asset_id)!).push(r);
    if (r.generation_id && (POSITIVE.includes(r.kind) || NEGATIVE.includes(r.kind))) (byGeneration.get(r.generation_id) ?? byGeneration.set(r.generation_id, []).get(r.generation_id)!).push(r);
  }
  const points: PointEvidence[] = [...byAsset].map(([assetId, list]) => ({ assetId, score: scoreSignals(list, overrides).score, at: list[list.length - 1]!.created_at }));
  const sets: ChoiceSet[] = [];
  if (byGeneration.size) {
    const gens = await sql<{ id: string; output_asset_ids: string[] }[]>`
      select id, output_asset_ids from generations where workspace_id = ${track.workspace_id} and id = any(${[...byGeneration.keys()]}::uuid[])`;
    for (const g of gens) {
      const ratings = byGeneration.get(g.id)!;
      // The latest rating per image decides which side it is on.
      const latest = new Map<string, SignalRow>();
      for (const r of ratings) latest.set(r.asset_id, r);
      const picked = [...latest.values()].filter((r) => POSITIVE.includes(r.kind)).map((r) => r.asset_id);
      const rejected = [...latest.values()].filter((r) => NEGATIVE.includes(r.kind)).map((r) => r.asset_id);
      const shown = [...new Set([...(g.output_asset_ids ?? []), ...picked, ...rejected])];
      if (picked.length && shown.length >= 2) sets.push({ id: g.id, shown, picked, rejected, at: ratings[ratings.length - 1]!.created_at });
    }
    sets.sort((a, b) => a.id.localeCompare(b.id));
  }
  const [fix] = await sql<{ n: number; latest: Date | null }[]>`
    select count(*)::int as n, max(updated_at) as latest from taste_attributes where workspace_id = ${track.workspace_id} and source = 'correction'`;
  const last = rows[rows.length - 1]?.created_at;
  const key = shortHash([MODEL_VERSION, rows.length, last ? new Date(last).getTime() : 0, JSON.stringify(overrides), fix?.n ?? 0, fix?.latest ? new Date(fix.latest).getTime() : 0, rows.map((r) => r.kind[0]).join("")].join(":"));
  return { sets, points, key, signalCount: rows.length };
}

export interface FittedModel {
  model: PreferenceModel | null;
  /** The stored row's version number; null when there is no model. */
  version: number | null;
  /** "pairwise-logit-1 v3" for prediction records. */
  label: string | null;
  comparisons: Comparison[];
  images: Map<string, TasteImage>;
  evidence: Evidence;
  /** Whose choices: one person's, or everyone's on the track. */
  scope: "person" | "track";
}

/**
 * The preference model for a track. With `userId` it is fitted on that person's choices alone;
 * when they have too few (fitPreferenceModel returns null) it falls back to everyone's on the
 * track and says so in `scope`.
 */
export async function modelFor(track: TasteTrack, userId?: string | null, opts: { fallback?: boolean } = {}): Promise<FittedModel> {
  const fit = async (who: string | null): Promise<FittedModel> => {
    const sql = serviceDb();
    const evidence = await loadEvidence(track, who);
    const comparisons = buildComparisons(evidence);
    const ids = [...new Set(comparisons.flatMap((c) => [c.winner, c.loser]))];
    const images = await loadImages(track.workspace_id, ids);
    const scope = who ? ("person" as const) : ("track" as const);
    const [stored] = await sql<{ version: number; params: PreferenceModel; evidence_key: string }[]>`
      select version, params, evidence_key from taste_models
      where track_id = ${track.id} and user_id is not distinct from ${who}::uuid order by version desc limit 1`;
    if (stored && stored.evidence_key === evidence.key && stored.params?.version === MODEL_VERSION) {
      return { model: stored.params, version: stored.version, label: `${MODEL_VERSION} v${stored.version}`, comparisons, images, evidence, scope };
    }
    const taste = await activeTaste(track.workspace_id, null, track.id);
    const model = fitPreferenceModel(images, comparisons, { palette: taste?.palette ?? [] });
    if (!model) return { model: null, version: null, label: null, comparisons, images, evidence, scope };
    const version = (stored?.version ?? 0) + 1;
    await sql`
      insert into taste_models (workspace_id, track_id, user_id, version, model_version, params, evidence_key, train_pairs, holdout_pairs, holdout_correct, baseline_correct)
      values (${track.workspace_id}, ${track.id}, ${who}, ${version}, ${MODEL_VERSION}, ${sql.json(model as never)}, ${evidence.key},
        ${model.trainPairs}, ${model.holdoutPairs}, ${model.holdoutCorrect}, ${model.baselineCorrect})
      on conflict do nothing`;
    // Keep the last 20 fits per track and person: enough to show how the model changed, without growing for ever.
    await sql`delete from taste_models where track_id = ${track.id} and user_id is not distinct from ${who}::uuid and version <= ${version - 20}`;
    return { model, version, label: `${MODEL_VERSION} v${version}`, comparisons, images, evidence, scope };
  };
  if (userId) {
    const own = await fit(userId);
    if (own.model || opts.fallback === false) return own;
  }
  return fit(null);
}
