import "server-only";
/**
 * The advanced taste features, server side. Each function loads what it needs, calls the pure
 * logic (explain, drift, conflicts, timeline, compare, rank, translate) and writes the result.
 * API routes check the workspace role first; functions that take `userId` also check that the
 * track is visible to that person (a personal profile is only ever its owner's).
 *
 *   explainFit(image, track, opts?)         STABLE, imported by the creative director task
 *   compareTracks(userId, ws, a, b)         compareTastes on two tracks the person can see
 *   blendTracks(input)                      a new, normal, editable track from 2 to 3
 *   trackDrift / decideDrift                "your taste seems to be moving" and its three answers
 *   trackConflicts / resolveConflict        contradictions with a one-click resolution
 *   trackTimeline / compareVersions         the story of a profile; two versions side by side
 *   modelOverview                           the preference model, held-out accuracy, recent predictions
 *   recommend / recommendationFeedback      ranked library suggestions with their reasons
 *   translateTrack                          the profile for fashion, interiors, photography, graphic design
 *   listSignals / setSignalExcluded         keep single interactions out of learning
 *   updateTrackSettings                     signal weights and the experimentation setting
 *   attributesFor / correctAttribute        what Atelier reads in an image, and people's corrections
 */
import { z } from "zod";
import type { TastePaletteEntry } from "@atelier/shared";
import { asUser, serviceDb, parseVector, toVector } from "../db";
import { badRequest, notFound } from "../http";
import { claudeJsonOr, claudeReady, imageBlock, textBlock } from "../ai/claude";
import { env } from "../env";
import { withUrls, type AssetRow } from "../assets";
import { predictionAccuracy } from "./accuracy";
import { fitTasteOf, loadImages, modelFor, neverList, tasteFor } from "./advanced-data";
import { normalizeVec } from "./aggregate";
import { blendTastes, compareTastes, MAX_BLEND_SOURCES, MIN_BLEND_SOURCES, type ComparableTaste, type TasteComparison } from "./compare";
import { findConflicts, type Conflict } from "./conflicts";
import { dimensionsOf } from "./dimensions";
import { detectDrift, DRIFT_MIN_LIKES, DRIFT_WINDOW_DAYS, DRIFT_WINDOW_SIGNALS, type DriftReport } from "./drift";
import { explainFitLocal, type FitExplanation, type FitReason } from "./explain";
import { ATTRIBUTE_KEYS, ATTRIBUTE_OPTIONS, deriveAttributes, type AttributeKey, type TasteImage } from "./features";
import { grammarText, loadClaudeImages } from "./harness";
import { setLock } from "./locks";
import { DIMENSIONS, DIMENSION_LABEL, type DimensionKey, type SignalKind, type TasteTrack, type TrackKind } from "./model";
import { DRAFT_PICK, predictDraftPick } from "./predict";
import { explainWeights, predictChoice } from "./preference-model";
import { rankRecommendations, type RankCandidate, type RankedItem } from "./rank";
import { editTasteRule, rebuildTaste } from "./rebuild";
import { activeTaste, tasteById, tasteHistory, type TasteProfile } from "./repo";
import { parseSettings, type TrackSettings } from "./settings";
import { recordSignal } from "./signals";
import { describeChange, diffVersions, evaluateVersion, REASON_LABEL, type ChangeReason, type VersionEvaluation } from "./timeline";
import { CATEGORIES, parseTranslations, translateLocal, translationSchema, type Translations } from "./translate";
import { createTrack, listTracks, resolveTrack, setTrackLocks } from "./tracks";
import { resolveWeights, scoreSignals, SIGNAL_WEIGHTS, type SignalLike, type WeightOverrides } from "./weights";

type Thumb = Pick<AssetRow, "id" | "storage_path" | "thumb_path" | "hotlink_url" | "caption">;

async function thumbs(workspaceId: string, ids: string[]): Promise<Map<string, { id: string; thumb_url: string; caption: string | null }>> {
  const unique = [...new Set(ids)];
  if (!unique.length) return new Map();
  const rows = await serviceDb()<Thumb[]>`
    select id, storage_path, thumb_path, hotlink_url, caption from assets where workspace_id = ${workspaceId} and id = any(${unique}::uuid[]) and status = 'active'`;
  return new Map((await withUrls(rows)).map((r) => [r.id, { id: r.id, thumb_url: r.thumb_url, caption: r.caption }]));
}

async function saveSettings(trackId: string, patch: Partial<TrackSettings>): Promise<TrackSettings> {
  const sql = serviceDb();
  return sql.begin(async (tx) => {
    const [row] = await tx<{ settings: unknown }[]>`select settings from taste_tracks where id = ${trackId} for update`;
    const next = { ...parseSettings(row?.settings), ...patch };
    await tx`update taste_tracks set settings = ${tx.json(next as never)} where id = ${trackId}`;
    return next;
  });
}

// ---------------------------------------------------------------------------
// A15 Why this fits
// ---------------------------------------------------------------------------

const claudeFitSchema = z.object({
  reasons: z.array(z.object({ rule: z.number().int().min(0).max(200), colour: z.string().max(40), text: z.string().min(8).max(900) })).max(6),
  caution: z.object({ rule: z.number().int().min(0).max(200), text: z.string().min(8).max(900) }),
});

/**
 * Why Atelier thinks an image fits a taste profile: 2 to 3 reasons, each tied to a named rule or
 * colour of the profile, and one reason it might not fit.
 *
 * @param image  an asset id in the workspace, or an already loaded `TasteImage`
 * @param track  the workspace and (optionally) the taste track; the default brand track when absent.
 *               Pass `userId` to respect personal-profile visibility and to use that person's own picks.
 * @param opts   `claude: true` asks Claude to look at the image (one request); otherwise, and
 *               whenever Claude is unavailable, the local explanation is returned. `source` says which.
 *
 * @example
 *   const fit = await explainFit(assetId, { workspaceId, trackId, userId });
 *   fit.reasons   // [{ kind: "rule", dimension: "lighting", rule: "Soft window light…", text: "Follows your lighting rule…" }, …]
 *   fit.caution   // { text: "…" } | null
 *   fit.source    // "claude" | "local"
 */
export async function explainFit(
  image: string | TasteImage,
  track: { workspaceId: string; trackId?: string | null; userId?: string | null },
  opts: { claude?: boolean } = {},
): Promise<FitExplanation> {
  const t = await resolveTrack(track.workspaceId, track.trackId, track.userId);
  const img = typeof image === "string" ? (await loadImages(track.workspaceId, [image])).get(image) : image;
  if (!img) throw notFound("Image not found in this workspace");
  const active = await tasteFor(track.workspaceId, t);
  if (!active) return { score: null, reasons: [], caution: { kind: "rule", strength: 0, text: `${t.name} has not learned anything yet, so there is nothing to compare this image with.` }, thin: true, source: "local", basis: { rules: 0, colours: 0, pairs: 0 } };
  const { model } = await modelFor(t, track.userId);
  const local = explainFitLocal(img, active.taste, model);
  if (!opts.claude || !claudeReady() || typeof image !== "string") return local;

  const dims = active.taste.dimensions;
  const rules = dims ? DIMENSIONS.flatMap((d) => dims[d].rules.map((text) => ({ dimension: d, text }))) : [];
  const pics = await loadClaudeImages([img.id], 640);
  const pic = pics.get(img.id);
  if (!pic || rules.length + active.taste.palette.length === 0) return local;
  const numbered = rules.map((r, i) => `${i + 1}. [${DIMENSION_LABEL[r.dimension]}] ${r.text}`).join("\n");
  const { value, source } = await claudeJsonOr(
    {
      operation: "taste_explain_fit", workspaceId: track.workspaceId, effort: "low", maxTokens: 700, timeoutMs: 45_000,
      system: "You explain, for a creative team, why one image does or does not fit their taste profile. Every reason must rest on a numbered rule or a palette colour you were given; never invent rules. Plain, short sentences. No praise.",
      content: [
        textBlock(`Profile "${active.taste.name}".\nRules:\n${numbered || "(none)"}\nPalette: ${active.taste.palette.map((p) => `${p.hex} (${p.role})`).join(", ") || "(none)"}\nNever: ${active.taste.never.slice(0, 10).join("; ") || "(nothing listed)"}`),
        imageBlock(pic),
        textBlock("Give 2 to 3 reasons this image fits, each with the number of the rule it follows (0 if it rests on a colour instead) and the palette hex it uses (empty string if none). Then one reason it might not fit, with the rule number it strains (0 if none)."),
      ],
      jsonSchema: {
        type: "object", additionalProperties: false, required: ["reasons", "caution"],
        properties: {
          reasons: { type: "array", items: { type: "object", additionalProperties: false, required: ["rule", "colour", "text"], properties: { rule: { type: "integer" }, colour: { type: "string" }, text: { type: "string" } } } },
          caution: { type: "object", additionalProperties: false, required: ["rule", "text"], properties: { rule: { type: "integer" }, text: { type: "string" } } },
        },
      },
      zod: claudeFitSchema,
    },
    () => null,
  );
  if (source !== "claude" || !value) return local;
  // Keep only reasons anchored to a real rule or a real palette colour.
  const reasons: FitReason[] = [];
  for (const r of value.reasons) {
    const rule = r.rule >= 1 ? rules[r.rule - 1] : undefined;
    const hex = active.taste.palette.find((p) => p.hex.toLowerCase() === r.colour.trim().toLowerCase())?.hex;
    if (!rule && !hex) continue;
    reasons.push({ kind: rule ? "rule" : "colour", dimension: rule?.dimension, rule: rule?.text, hex, text: r.text.trim().slice(0, 320), strength: 0.8 });
  }
  if (reasons.length < 2) return local;
  const strained = value.caution.rule >= 1 ? rules[value.caution.rule - 1] : undefined;
  return {
    ...local, reasons: reasons.slice(0, 3), thin: false, source: "claude",
    caution: { kind: strained ? "rule" : "overall", dimension: strained?.dimension, rule: strained?.text, text: value.caution.text.trim().slice(0, 320), strength: 0.6 },
  };
}

// ---------------------------------------------------------------------------
// A18 Compatibility, A19 Blending
// ---------------------------------------------------------------------------

function comparable(name: string, p: TasteProfile): ComparableTaste & { style_brief: string; negative_brief: string } {
  return { name, palette: p.palette, dimensions: dimensionsOf(p), mood: p.mood, subjects: p.subjects, centroid: p.centroid, style_brief: p.style_brief, negative_brief: p.negative_brief };
}

/** Two tracks the person can see, each with its current version (or null when it has none), read through RLS. */
async function visiblePair(userId: string, workspaceId: string, ids: string[]) {
  const tracks = await listTracks(userId, workspaceId);
  return asUser(userId, async (tx) => {
    const out: { track: TasteTrack; profile: TasteProfile | null }[] = [];
    for (const id of ids) {
      const track = tracks.find((t) => t.id === id);
      if (!track) throw notFound("Taste profile not found");
      out.push({ track, profile: await activeTaste(workspaceId, tx, id) });
    }
    return out;
  });
}

export interface TrackComparison extends TasteComparison {
  a: { id: string; name: string; kind: TrackKind; version: number | null };
  b: { id: string; name: string; kind: TrackKind; version: number | null };
}

/** `compareTastes` on two tracks of one workspace. Both must be visible to `userId`; otherwise 404. */
export async function compareTracks(userId: string, workspaceId: string, aId: string, bId: string): Promise<TrackComparison> {
  if (aId === bId) throw badRequest("Choose two different profiles");
  const [a, b] = await visiblePair(userId, workspaceId, [aId, bId]);
  const side = (x: { track: TasteTrack; profile: TasteProfile | null }) => ({ id: x.track.id, name: x.track.name, kind: x.track.kind, version: x.profile?.version ?? null });
  const empty = (name: string): ComparableTaste => ({ name, palette: [], dimensions: null });
  const cmp = compareTastes(a!.profile ? comparable(a!.track.name, a!.profile) : empty(a!.track.name), b!.profile ? comparable(b!.track.name, b!.profile) : empty(b!.track.name));
  return { ...cmp, a: side(a!), b: side(b!) };
}

export async function blendTracks(input: { workspaceId: string; userId: string; name: string; kind: TrackKind; sources: { trackId: string; weight: number }[] }) {
  const ids = input.sources.map((s) => s.trackId);
  if (ids.length < MIN_BLEND_SOURCES || ids.length > MAX_BLEND_SOURCES || new Set(ids).size !== ids.length) throw badRequest(`Choose ${MIN_BLEND_SOURCES} to ${MAX_BLEND_SOURCES} different profiles to blend`);
  const loaded = await visiblePair(input.userId, input.workspaceId, ids);
  const missing = loaded.find((l) => !l.profile);
  if (missing) throw badRequest(`${missing.track.name} has not learned anything yet, so there is nothing to blend from it.`);
  // A blend that draws on someone's personal profile stays personal to them unless they choose otherwise knowingly.
  const result = blendTastes(loaded.map((l, i) => ({ id: l.track.id, weight: input.sources[i]!.weight, taste: comparable(l.track.name, l.profile!) })));
  const track = await createTrack({ workspaceId: input.workspaceId, userId: input.userId, kind: input.kind, name: input.name });
  const refs = [...new Set(loaded.flatMap((l) => l.profile!.reference_asset_ids.slice(0, 4)))].slice(0, 8);
  const sql = serviceDb();
  const blend = { sources: result.sources, rules: result.rules, conflicts: result.conflicts, created_at: new Date().toISOString() };
  const d = result.dimensions;
  const note = `Blended from ${result.sources.map((s) => `${s.name} (${Math.round(s.weight * 100)}%)`).join(", ")}`;
  await sql.begin(async (tx) => {
    await tx`
      insert into taste_profiles (workspace_id, track_id, version, track_active, source, palette, composition, typography, mood, subjects, lighting,
        style_brief, negative_brief, centroid_embedding, reference_asset_ids, source_asset_count, created_by, grammar, dimensions, change_note, change_reason)
      values (${input.workspaceId}, ${track.id}, 1, true, 'blend', ${tx.json(result.palette as never)},
        ${tx.json({ rules: d.composition.rules, observed: [] } as never)}, ${tx.json({ fonts: [], observed: [] } as never)},
        ${tx.json(result.mood as never)}, ${tx.json(result.subjects as never)}, ${tx.json({ rules: d.lighting.rules, observed: [] } as never)},
        ${result.style_brief}, ${result.negative_brief}, ${result.centroid ? toVector(result.centroid) : null}::vector, ${refs},
        ${loaded.reduce((n, l) => n + l.profile!.source_asset_count, 0)}, ${input.userId}, null, ${tx.json(d as never)}, ${note}, 'blend')`;
    await tx`update taste_tracks set blend = ${tx.json(blend as never)} where id = ${track.id}`;
  });
  return { track: { id: track.id, name: track.name, kind: track.kind }, blend };
}

// ---------------------------------------------------------------------------
// A16 Drift
// ---------------------------------------------------------------------------

interface RecentRow extends SignalLike { asset_id: string; created_at: Date }

/**
 * The recent window: the signals of the last 30 days, at most the latest 40, and never more than
 * the newer half of everything the profile has recorded (in a young workspace "the last 30 days"
 * is all there is, and comparing a profile with everything it was built from shows nothing).
 * When the month has been quiet, the latest signals are used whatever their age.
 * Passive views are left out (they are worth nothing and would only crowd the window). Library
 * saves count as likes here: what someone keeps collecting is the earliest sign of a move.
 */
async function recentScores(track: TasteTrack): Promise<{ assetId: string; score: number; at: Date }[]> {
  const sql = serviceDb();
  const since = new Date(Date.now() - DRIFT_WINDOW_DAYS * 86_400_000);
  const [count] = await sql<{ n: number }[]>`
    select count(*)::int as n from taste_signals where track_id = ${track.id} and not excluded and asset_id is not null and kind <> 'view'`;
  const limit = Math.min(DRIFT_WINDOW_SIGNALS, Math.max(DRIFT_MIN_LIKES, Math.floor((count?.n ?? 0) / 2)));
  let rows: RecentRow[] = (await sql<RecentRow[]>`
    select asset_id, kind, user_id, created_at from taste_signals
    where track_id = ${track.id} and not excluded and asset_id is not null and kind <> 'view' and created_at >= ${since}
    order by created_at desc, id limit ${limit}`).reverse();
  if (rows.length < DRIFT_MIN_LIKES) {
    rows = (await sql<RecentRow[]>`
      select asset_id, kind, user_id, created_at from taste_signals
      where track_id = ${track.id} and not excluded and asset_id is not null and kind <> 'view'
      order by created_at desc, id limit ${limit}`).reverse();
  }
  const overrides = parseSettings(track.settings).weights;
  const by = new Map<string, RecentRow[]>();
  for (const r of rows) (by.get(r.asset_id) ?? by.set(r.asset_id, []).get(r.asset_id)!).push(r);
  return [...by].map(([assetId, list]) => ({ assetId, score: scoreSignals(list, overrides).score, at: list[list.length - 1]!.created_at }));
}

export async function trackDrift(workspaceId: string, track: TasteTrack): Promise<{ report: DriftReport; show: boolean; decision: TrackSettings["drift"]; profile_version: number | null }> {
  const profile = await activeTaste(workspaceId, null, track.id);
  const settings = parseSettings(track.settings);
  const none: DriftReport = { enough: false, likes: 0, rejections: 0, score: 0, moving: false, palette: null, newSubjects: [], rejectedRules: [], headline: null, signature: "none" };
  if (!profile) return { report: none, show: false, decision: settings.drift, profile_version: null };
  const scores = await recentScores(track);
  const images = await loadImages(workspaceId, scores.map((s) => s.assetId));
  const report = detectDrift({
    recent: scores.flatMap((s) => (images.get(s.assetId) ? [{ image: images.get(s.assetId)!, score: s.score }] : [])),
    profile: { palette: profile.palette, dimensions: dimensionsOf(profile), subjects: profile.subjects, mood: profile.mood, style_brief: profile.style_brief },
  });
  const d = settings.drift;
  const silenced = d && ((d.decision === "keep" && d.signature === report.signature) || (d.decision === "snooze" && d.until !== null && new Date(d.until).getTime() > Date.now()));
  return { report, show: report.moving && !silenced && !track.learning_paused, decision: d, profile_version: profile.version };
}

export const DRIFT_SNOOZE_DAYS = 7;

/**
 * Update: rebuild now, giving the recently liked images extra weight so the profile actually moves
 * toward them (an ordinary rebuild weighs the whole library evenly and would barely shift).
 * Keep: say nothing more about this drift. Not now: ask again in a week.
 */
export async function decideDrift(workspaceId: string, track: TasteTrack, action: "update" | "keep" | "snooze"): Promise<{ version_id: string | null }> {
  const { report } = await trackDrift(workspaceId, track);
  const now = new Date();
  if (action === "update") {
    const liked = (await recentScores(track)).filter((s) => s.score > 0).map((s) => s.assetId);
    const id = await rebuildTaste(workspaceId, { force: true, reason: "your taste moved", trackId: track.id, emphasise: liked });
    if (!id) throw badRequest("There is nothing new to learn from yet.");
    await serviceDb()`update taste_profiles set change_reason = 'drift_update' where id = ${id}`;
    // Whatever drift is still measurable right after the update has just been answered: stay quiet until it changes.
    const fresh = (await resolveTrack(workspaceId, track.id));
    const after = await trackDrift(workspaceId, fresh);
    await saveSettings(track.id, { drift: { decision: "keep", signature: after.report.signature, at: now.toISOString(), until: null } });
    return { version_id: id };
  }
  await saveSettings(track.id, {
    drift: { decision: action, signature: report.signature, at: now.toISOString(), until: action === "snooze" ? new Date(now.getTime() + DRIFT_SNOOZE_DAYS * 86_400_000).toISOString() : null },
  });
  return { version_id: null };
}

// ---------------------------------------------------------------------------
// A21 Conflicts
// ---------------------------------------------------------------------------

export const CONFLICT_APPROVALS = 24;

export async function trackConflicts(workspaceId: string, track: TasteTrack): Promise<{ conflicts: (Conflict & { evidence: (Conflict["evidence"][number] & { thumb_url?: string })[] })[]; dismissed: number; approvals: number }> {
  const profile = await activeTaste(workspaceId, null, track.id);
  if (!profile) return { conflicts: [], dismissed: 0, approvals: 0 };
  const sql = serviceDb();
  const rows = await sql<{ asset_id: string }[]>`
    select asset_id from (
      select distinct on (asset_id) asset_id, kind, created_at from taste_signals
      where track_id = ${track.id} and not excluded and asset_id is not null and kind in ('approve','favourite','reject','dislike')
      order by asset_id, created_at desc) latest
    where kind in ('approve','favourite') order by created_at desc limit ${CONFLICT_APPROVALS}`;
  const images = await loadImages(workspaceId, rows.map((r) => r.asset_id));
  const approved = rows.flatMap((r) => (images.get(r.asset_id) ? [images.get(r.asset_id)!] : []));
  const all = findConflicts({ dimensions: dimensionsOf(profile), palette: profile.palette, locks: track.locks, never: neverList(profile), approved });
  const dismissed = new Set(parseSettings(track.settings).dismissed_conflicts);
  const open = all.filter((c) => !dismissed.has(c.id));
  const t = await thumbs(workspaceId, open.flatMap((c) => c.evidence.flatMap((e) => (e.assetId ? [e.assetId] : []))));
  return {
    conflicts: open.map((c) => ({ ...c, evidence: c.evidence.map((e) => ({ ...e, thumb_url: e.assetId ? t.get(e.assetId)?.thumb_url : undefined })) })),
    dismissed: all.length - open.length,
    approvals: approved.length,
  };
}

/** Apply one resolution. The conflict is recomputed here, so only a resolution the server itself offers can run. */
export async function resolveConflict(input: { workspaceId: string; track: TasteTrack; userId: string; conflictId: string; resolution: string }): Promise<{ applied: string }> {
  const { conflicts } = await trackConflicts(input.workspaceId, input.track);
  const conflict = conflicts.find((c) => c.id === input.conflictId);
  const res = conflict?.resolutions.find((r) => r.key === input.resolution);
  if (!conflict || !res) throw badRequest("That conflict has already been settled. Reload to see what is left.");
  const a = res.action;
  if (a.type === "remove_rule") {
    const profile = await activeTaste(input.workspaceId, null, input.track.id);
    const index = profile ? dimensionsOf(profile)[a.dimension].rules.findIndex((r) => r.trim() === a.text.trim()) : -1;
    if (index < 0) throw badRequest("That rule is no longer in the profile.");
    const r = await editTasteRule(input.workspaceId, input.userId, input.track.id, { op: "remove", dimension: a.dimension, index });
    await serviceDb()`update taste_profiles set change_reason = 'conflict_resolution', change_note = ${`Settled a conflict: removed a ${DIMENSION_LABEL[a.dimension].toLowerCase()} rule`} where id = ${r.id}`;
  } else if (a.type === "unlock") {
    await setTrackLocks({ workspaceId: input.workspaceId, trackId: input.track.id, userId: input.userId, locks: setLock(input.track.locks, a.target, false) });
  } else if (a.type === "exclude_signals") {
    await asUser(input.userId, (tx) => tx`
      update taste_signals set excluded = true, excluded_by = ${input.userId}, excluded_at = now()
      where track_id = ${input.track.id} and asset_id = any(${a.assetIds}::uuid[]) and kind in ('approve','favourite') and not excluded`);
  } else {
    const s = parseSettings(input.track.settings);
    await saveSettings(input.track.id, { dismissed_conflicts: [...new Set([...s.dismissed_conflicts, conflict.id])].slice(-200) });
  }
  return { applied: res.label };
}

// ---------------------------------------------------------------------------
// A17 Timeline, version comparison and evaluation
// ---------------------------------------------------------------------------

export interface TimelineEntry {
  id: string;
  version: number;
  created_at: Date;
  is_active: boolean;
  source: string;
  reason: ChangeReason;
  reason_label: string;
  note: string | null;
  /** What changed against the parent version, in words. */
  summary: string;
  parent_version: number | null;
  palette: TastePaletteEntry[];
  rule_count: number;
  source_asset_count: number;
  evaluation: VersionEvaluation | null;
}

export async function trackTimeline(userId: string, workspaceId: string, track: TasteTrack): Promise<{ entries: TimelineEntry[]; held_out_pairs: number }> {
  const history = await asUser(userId, (tx) => tasteHistory(workspaceId, tx, track.id));
  const byId = new Map(history.map((h) => [h.id, h]));
  // Evaluate each version on the held-out comparisons (never used to fit anything). Stored, and refreshed when more arrive.
  const fitted = await modelFor(track, null);
  const held = fitted.comparisons.filter((c) => c.holdout);
  const sql = serviceDb();
  const evaluations = new Map<string, VersionEvaluation | null>();
  for (const h of history) {
    let ev = h.evaluation;
    if (held.length && (!ev || ev.pairs !== held.length)) {
      ev = evaluateVersion({ palette: h.palette, centroid: h.centroid }, held, fitted.images);
      if (ev) await sql`update taste_profiles set evaluation = ${sql.json(ev as never)} where id = ${h.id}`;
    }
    evaluations.set(h.id, ev ?? null);
  }
  const like = (p: TasteProfile) => ({ palette: p.palette, dimensions: dimensionsOf(p), style_brief: p.style_brief, negative_brief: p.negative_brief, mood: p.mood });
  const entries = history.map((h): TimelineEntry => {
    const parent = h.parent_id ? byId.get(h.parent_id) ?? null : null;
    const dims = dimensionsOf(h);
    const reason = (h.change_reason ?? "edit") as ChangeReason;
    return {
      id: h.id, version: h.version, created_at: h.created_at, is_active: h.track_active, source: h.source, reason,
      reason_label: REASON_LABEL[reason] ?? "Changed", note: h.change_note,
      summary: describeChange(diffVersions(parent ? like(parent) : null, like(h)), !parent),
      parent_version: parent?.version ?? null, palette: h.palette,
      rule_count: DIMENSIONS.reduce((n, d) => n + dims[d].rules.length, 0), source_asset_count: h.source_asset_count,
      evaluation: evaluations.get(h.id) ?? null,
    };
  });
  return { entries, held_out_pairs: held.length };
}

export async function compareVersions(userId: string, workspaceId: string, aId: string, bId: string) {
  const [a, b] = await asUser(userId, async (tx) => [await tasteById(aId, tx), await tasteById(bId, tx)]);
  if (!a || !b || a.workspace_id !== workspaceId || b.workspace_id !== workspaceId || a.track_id !== b.track_id) throw notFound("Version not found");
  const [older, newer] = a.version <= b.version ? [a, b] : [b, a];
  const side = (p: TasteProfile) => {
    const dims = dimensionsOf(p);
    return {
      id: p.id, version: p.version, created_at: p.created_at, palette: p.palette, style_brief: p.style_brief, negative_brief: p.negative_brief,
      mood: p.mood.map((m) => m.term), rules: Object.fromEntries(DIMENSIONS.map((d) => [d, dims[d].rules])) as Record<DimensionKey, string[]>,
      reason_label: REASON_LABEL[(p.change_reason ?? "edit") as ChangeReason] ?? "Changed", note: p.change_note, evaluation: p.evaluation,
    };
  };
  const like = (p: TasteProfile) => ({ palette: p.palette, dimensions: dimensionsOf(p), style_brief: p.style_brief, negative_brief: p.negative_brief, mood: p.mood });
  const diff = diffVersions(like(older), like(newer));
  return { older: side(older), newer: side(newer), diff, summary: describeChange(diff) };
}

// ---------------------------------------------------------------------------
// A22 The preference model and its record
// ---------------------------------------------------------------------------

export async function modelOverview(userId: string, workspaceId: string, track: TasteTrack, scope: "me" | "everyone", rankGenerationId?: string | null) {
  const sql = serviceDb();
  // Predict for recent sets of drafts that nobody has picked from yet (no Claude here: viewing a page costs nothing).
  const waiting = await sql<{ id: string }[]>`
    select g.id from generations g join taste_profiles p on p.id = g.taste_profile_id
    where g.workspace_id = ${workspaceId} and p.track_id = ${track.id} and g.status = 'done' and cardinality(g.output_asset_ids) >= 2
      and g.created_at > now() - interval '30 days'
      and not exists (select 1 from taste_predictions x where x.workspace_id = g.workspace_id and x.context = ${DRAFT_PICK} and x.subject_id = g.id::text)
    order by g.created_at desc limit 4`;
  for (const w of waiting) await predictDraftPick({ workspaceId, generationId: w.id }).catch(() => null);

  const fitted = await modelFor(track, scope === "me" ? userId : null, { fallback: false });
  const m = fitted.model;
  const versions = await asUser(userId, (tx) => tx<{ version: number; train_pairs: number; holdout_pairs: number; holdout_correct: number; baseline_correct: number; created_at: Date }[]>`
    select version, train_pairs, holdout_pairs, holdout_correct, baseline_correct, created_at from taste_models
    where track_id = ${track.id} and user_id is not distinct from ${scope === "me" ? userId : null}::uuid order by version desc limit 12`);
  const predictions = await asUser(userId, (tx) => tx<{
    id: string; context: string; subject_id: string; candidates: string[]; predicted_id: string; chosen_id: string | null; correct: boolean | null;
    confidence: number | null; model_version: string | null; profile_version: number | null; baseline_id: string | null; baseline_correct: boolean | null;
    holdout: boolean; created_at: Date; resolved_at: Date | null; meta: { reason?: string | null; decided_by?: string } | null;
  }[]>`
    select id, context, subject_id, candidates, predicted_id, chosen_id, correct, confidence, model_version, profile_version, baseline_id, baseline_correct,
      holdout, created_at, resolved_at, meta
    from taste_predictions p
    where workspace_id = ${workspaceId} and track_id = ${track.id} and context in ('draft_pick','draft_rank')
      and not (context = 'draft_rank' and exists (select 1 from taste_predictions m where m.workspace_id = p.workspace_id and m.context = 'draft_pick' and m.subject_id = p.subject_id))
    order by created_at desc limit 8`);
  const t = await thumbs(workspaceId, predictions.flatMap((p) => p.candidates));
  // "How would this model rank that set of drafts?" Nothing is stored: the recorded prediction for a set is made once, elsewhere.
  let ranking: { id: string; probability: number }[] | null = null;
  if (rankGenerationId && m) {
    const [g] = await asUser(userId, (tx) => tx<{ output_asset_ids: string[] }[]>`select output_asset_ids from generations where id = ${rankGenerationId} and workspace_id = ${workspaceId}`);
    if (g) {
      const images = await loadImages(workspaceId, g.output_asset_ids ?? []);
      const active = await tasteFor(workspaceId, track);
      const p = predictChoice(m, (g.output_asset_ids ?? []).flatMap((id) => (images.get(id) ? [images.get(id)!] : [])), { palette: active?.profile.palette ?? [] });
      ranking = p ? p.ranked.map((r) => ({ id: r.id, probability: r.probability })) : null;
    }
  }
  return {
    scope,
    ranking,
    model: m
      ? {
          label: fitted.label, train_pairs: m.trainPairs, holdout_pairs: m.holdoutPairs, holdout_correct: m.holdoutCorrect,
          baseline_pairs: m.baselinePairs, baseline_correct: m.baselineCorrect, learned: explainWeights(m),
        }
      : null,
    evidence: { signals: fitted.evidence.signalCount, comparisons: fitted.comparisons.length, sets: fitted.evidence.sets.length },
    versions,
    accuracy: await asUser(userId, (tx) => predictionAccuracy(workspaceId, track.id, tx)),
    predictions: predictions.map((p) => ({
      ...p, reason: p.meta?.reason ?? null, decided_by: p.meta?.decided_by ?? (p.context === "draft_rank" ? "brand_match" : "model"), meta: undefined,
      drafts: p.candidates.flatMap((id) => (t.get(id) ? [t.get(id)!] : [])),
    })),
  };
}

// ---------------------------------------------------------------------------
// Recommendations (ranking from real features)
// ---------------------------------------------------------------------------

export const RECOMMENDATION_POOL = 240;

export async function recommend(input: { userId: string; workspaceId: string; track: TasteTrack; boardId?: string | null; limit?: number }): Promise<{
  items: (RankedItem & { thumb_url: string; caption: string | null })[]; experimentation: number; model: string | null; pool: number; board: { id: string; name: string } | null; has_profile: boolean;
}> {
  const settings = parseSettings(input.track.settings);
  const active = await tasteFor(input.workspaceId, input.track);
  if (!active) return { items: [], experimentation: settings.experimentation, model: null, pool: 0, board: null, has_profile: false };
  const sql = serviceDb();
  // The board is read as the person, so a board that is "only me" for someone else is not found.
  let board: { id: string; name: string; centroid: number[] | null; assetIds: string[] } | null = null;
  if (input.boardId) {
    const found = await asUser(input.userId, (tx) => tx<{ id: string; name: string }[]>`select id, name from boards where id = ${input.boardId!} and workspace_id = ${input.workspaceId} and deleted_at is null`);
    if (!found[0]) throw notFound("Board not found");
    const items = await sql<{ asset_id: string; embedding: string | null }[]>`
      select i.asset_id, a.embedding::text as embedding from board_items i join assets a on a.id = i.asset_id where i.board_id = ${found[0].id} and i.asset_id is not null`;
    let acc: number[] | null = null;
    for (const it of items) {
      const e = parseVector(it.embedding);
      if (!e) continue;
      const n = normalizeVec(e);
      acc ??= new Array<number>(n.length).fill(0);
      for (let i = 0; i < n.length; i++) acc[i]! += n[i]!;
    }
    board = { ...found[0], centroid: acc ? normalizeVec(acc) : null, assetIds: items.map((i) => i.asset_id) };
  }
  const pool = await sql<{ id: string }[]>`
    select id from assets where workspace_id = ${input.workspaceId} and status = 'active' and not is_logo and analysis is not null
      and origin not in ('generated','edited') ${board?.assetIds.length ? sql`and id <> all(${board.assetIds}::uuid[])` : sql``}
    order by created_at desc limit ${RECOMMENDATION_POOL}`;
  const ids = pool.map((p) => p.id);
  const images = await loadImages(input.workspaceId, ids);
  const signals = ids.length
    ? await sql<(SignalLike & { asset_id: string; created_at: Date })[]>`
        select asset_id, kind, user_id, created_at from taste_signals where track_id = ${input.track.id} and asset_id = any(${ids}::uuid[]) and not excluded order by created_at`
    : [];
  const by = new Map<string, (SignalLike & { asset_id: string; created_at: Date })[]>();
  for (const s of signals) (by.get(s.asset_id) ?? by.set(s.asset_id, []).get(s.asset_id)!).push(s);
  const overrides = settings.weights;
  const acted = new Set<SignalKind>(["approve", "favourite", "region_like", "export", "edit_accept"]);
  const candidates: RankCandidate[] = ids.flatMap((id) => {
    const img = images.get(id);
    if (!img) return [];
    const list = by.get(id) ?? [];
    const views = list.filter((s) => s.kind === "view");
    return [{ ...img, signalScore: scoreSignals(list, overrides).score, acted: list.some((s) => acted.has(s.kind)), shownCount: views.length, lastShownAt: views.length ? views[views.length - 1]!.created_at : null }];
  });
  const { model, label } = await modelFor(input.track, input.userId);
  const ranked = rankRecommendations(candidates, { taste: active.taste, model, board: board ? { centroid: board.centroid, name: board.name } : null, experimentation: settings.experimentation, limit: Math.min(24, input.limit ?? 12) });
  const t = await thumbs(input.workspaceId, ranked.map((r) => r.id));
  return {
    items: ranked.flatMap((r) => (t.get(r.id) ? [{ ...r, thumb_url: t.get(r.id)!.thumb_url, caption: t.get(r.id)!.caption }] : [])),
    experimentation: settings.experimentation, model: label, pool: candidates.length, board: board ? { id: board.id, name: board.name } : null, has_profile: true,
  };
}

/** "seen": the list was shown (a passive view, weight 0, used only for recent exposure). "dislike": an explicit not-for-me. */
export async function recommendationFeedback(input: { userId: string; workspaceId: string; track: TasteTrack; action: "seen" | "dislike" | "like"; assetIds: string[] }): Promise<number> {
  const kind: SignalKind = input.action === "seen" ? "view" : input.action === "dislike" ? "dislike" : "favourite";
  let n = 0;
  for (const assetId of [...new Set(input.assetIds)].slice(0, 24)) {
    const id = await recordSignal({ workspaceId: input.workspaceId, kind, assetId, userId: input.userId, trackId: input.track.id, source: "recommendations" });
    if (id) n++;
  }
  return n;
}

// ---------------------------------------------------------------------------
// A23 Translations
// ---------------------------------------------------------------------------

// Claude's answer is accepted generously and trimmed to the stored shape afterwards: rejecting a good
// translation because one rule ran long would silently fall back to the basic version.
const looseTranslation = z.object({ summary: z.string().max(1200), rules: z.array(z.string().min(3).max(800)).min(1).max(12) })
  .transform((t) => translationSchema.parse({ summary: t.summary.trim().slice(0, 300), rules: t.rules.slice(0, 6).map((r) => r.trim().slice(0, 220)) }));
const claudeTranslations = z.object({ fashion: looseTranslation, interiors: looseTranslation, photography: looseTranslation, graphic_design: looseTranslation });

export async function translateTrack(workspaceId: string, track: TasteTrack): Promise<Translations> {
  const active = await tasteFor(workspaceId, track);
  if (!active) throw badRequest("This profile has not learned anything yet, so there is nothing to translate.");
  const p = active.profile;
  const local = translateLocal({ palette: p.palette, dimensions: active.taste.dimensions, mood: p.mood });
  const one = { type: "object", additionalProperties: false, required: ["summary", "rules"], properties: { summary: { type: "string" }, rules: { type: "array", items: { type: "string" } } } };
  const { value, source } = await claudeJsonOr(
    {
      operation: "taste_translate", workspaceId, effort: "medium", maxTokens: 1800, timeoutMs: 60_000,
      system: "You are an art director. You are given one taste profile and express the SAME taste for four fields. Each field gets one sentence of summary (under 40 words) and 4 to 6 short, concrete rules (under 30 words each) a practitioner in that field could follow tomorrow (materials, cuts, furniture, lenses, grids, typefaces by class). Stay faithful to the profile: do not add preferences it does not imply. No brand names. Plain language.",
      content: `The profile:\n${grammarText({ style_brief: p.style_brief, grammar: p.grammar, palette: p.palette, dimensions: active.taste.dimensions })}\n\nAvoid: ${p.negative_brief || "(nothing listed)"}\n\nWrite it for fashion, interiors, photography and graphic design.`,
      jsonSchema: { type: "object", additionalProperties: false, required: [...CATEGORIES], properties: Object.fromEntries(CATEGORIES.map((c) => [c, one])) },
      zod: claudeTranslations,
    },
    () => local,
  );
  const translations: Translations = { ...value, source, profile_version: p.version, model: source === "claude" ? env().ANTHROPIC_MODEL : null, built_at: new Date().toISOString() };
  const sql = serviceDb();
  await sql`update taste_tracks set translations = ${sql.json(translations as never)} where id = ${track.id}`;
  return translations;
}

export function translationsOf(track: TasteTrack): Translations | null {
  return parseTranslations(track.translations);
}

// ---------------------------------------------------------------------------
// Single interactions, weights, attributes
// ---------------------------------------------------------------------------

export async function listSignals(userId: string, workspaceId: string, track: TasteTrack, limit = 40) {
  const rows = await asUser(userId, (tx) => tx<{ id: string; kind: SignalKind; asset_id: string | null; user_id: string | null; source: string; note: string | null; excluded: boolean; created_at: Date }[]>`
    select id, kind, asset_id, user_id, source, note, excluded, created_at from taste_signals
    where workspace_id = ${workspaceId} and track_id = ${track.id} order by created_at desc, id limit ${Math.min(100, limit)}`);
  const [count] = await asUser(userId, (tx) => tx<{ total: number; excluded: number }[]>`
    select count(*)::int as total, count(*) filter (where excluded)::int as excluded from taste_signals where workspace_id = ${workspaceId} and track_id = ${track.id}`);
  const weights = resolveWeights(parseSettings(track.settings).weights);
  const t = await thumbs(workspaceId, rows.flatMap((r) => (r.asset_id ? [r.asset_id] : [])));
  return {
    total: count?.total ?? 0, excluded: count?.excluded ?? 0,
    signals: rows.map((r) => ({
      id: r.id, kind: r.kind, label: SIGNAL_WEIGHTS[r.kind]?.label ?? r.kind, weight: weights[r.kind] ?? 0, source: r.source, note: r.note, excluded: r.excluded,
      created_at: r.created_at, mine: r.user_id === userId, thumb_url: r.asset_id ? t.get(r.asset_id)?.thumb_url ?? null : null, asset_id: r.asset_id,
    })),
  };
}

/** Keep one interaction out of learning, or let it back in. Written as the person, so RLS decides whether they may. */
export async function setSignalExcluded(userId: string, workspaceId: string, signalId: string, excluded: boolean): Promise<void> {
  const rows = await asUser(userId, (tx) => tx`
    update taste_signals set excluded = ${excluded}, excluded_by = ${excluded ? userId : null}, excluded_at = ${excluded ? new Date() : null}
    where id = ${signalId} and workspace_id = ${workspaceId} returning id`);
  if (rows.length === 0) throw notFound("That interaction was not found");
}

export async function updateTrackSettings(track: TasteTrack, patch: { weights?: WeightOverrides | null; experimentation?: number }): Promise<TrackSettings> {
  const next: Partial<TrackSettings> = {};
  if (patch.weights !== undefined) {
    // Stored only where they differ from the defaults, and only within bounds (parseSettings clamps).
    const resolved = resolveWeights(patch.weights);
    next.weights = Object.fromEntries(Object.entries(resolved).filter(([k, v]) => v !== SIGNAL_WEIGHTS[k as SignalKind].weight)) as WeightOverrides;
  }
  if (patch.experimentation !== undefined) next.experimentation = Math.max(0, Math.min(1, patch.experimentation));
  return saveSettings(track.id, next);
}

export interface AttributeRow {
  key: AttributeKey;
  value: string;
  confidence: number;
  model_version: string;
  source: "model" | "correction";
  original_value: string | null;
  corrected_at: Date | null;
}

/** What Atelier reads in one image. Model rows are created on first read and never overwrite a correction. */
export async function attributesFor(userId: string, workspaceId: string, assetId: string): Promise<AttributeRow[]> {
  const sql = serviceDb();
  const [a] = await asUser(userId, (tx) => tx<{ id: string; palette: TasteImage["palette"]; analysis: TasteImage["analysis"]; tags: string[] | null; processing: { analyze_model?: string } | null }[]>`
    select id, palette, analysis, tags, processing from assets where id = ${assetId} and workspace_id = ${workspaceId} and status = 'active'`);
  if (!a) throw notFound("Image not found in this workspace");
  const derived = deriveAttributes({ palette: a.palette, analysis: a.analysis, tags: a.tags ?? [] }, a.processing?.analyze_model);
  for (const d of derived) {
    await sql`
      insert into taste_attributes (workspace_id, asset_id, key, value, confidence, model_version)
      values (${workspaceId}, ${assetId}, ${d.key}, ${d.value}, ${d.confidence}, ${d.model_version})
      on conflict (asset_id, key) do update set value = excluded.value, confidence = excluded.confidence, model_version = excluded.model_version
        where taste_attributes.source = 'model' and (taste_attributes.value, taste_attributes.model_version) is distinct from (excluded.value, excluded.model_version)`;
  }
  const rows = await asUser(userId, (tx) => tx<AttributeRow[]>`
    select key, value, confidence, model_version, source, original_value, corrected_at from taste_attributes where asset_id = ${assetId} and workspace_id = ${workspaceId}`);
  return ATTRIBUTE_KEYS.flatMap((k) => rows.filter((r) => r.key === k));
}

export async function correctAttribute(input: { userId: string; workspaceId: string; assetId: string; key: AttributeKey; value: string }): Promise<AttributeRow[]> {
  const value = input.value.trim().replace(/\s+/g, " ");
  if (value.length < 1 || value.length > 240) throw badRequest("Write the correction in up to 240 characters.");
  const options = ATTRIBUTE_OPTIONS[input.key];
  if (options && !options.includes(value.toLowerCase())) throw badRequest(`Choose one of: ${options.join(", ")}.`);
  await attributesFor(input.userId, input.workspaceId, input.assetId);
  const v = options ? value.toLowerCase() : value;
  const rows = await asUser(input.userId, (tx) => tx`
    insert into taste_attributes (workspace_id, asset_id, key, value, confidence, model_version, source, corrected_by, corrected_at)
    values (${input.workspaceId}, ${input.assetId}, ${input.key}, ${v}, 1, 'person', 'correction', ${input.userId}, now())
    on conflict (asset_id, key) do update set
      original_value = case when taste_attributes.source = 'model' then taste_attributes.value else taste_attributes.original_value end,
      value = excluded.value, confidence = 1, source = 'correction', corrected_by = excluded.corrected_by, corrected_at = now()
    returning id`);
  if (rows.length === 0) throw notFound("Image not found in this workspace");
  return attributesFor(input.userId, input.workspaceId, input.assetId);
}

/** For callers that only need the profile as `FitTaste` (the director task). */
export { fitTasteOf };
