import "server-only";
/**
 * The taste signal ledger (table `taste_signals`): one place for everything Atelier learns from.
 *
 *   recordSignal(input)                    append one signal; returns its id, or null when the
 *                                          track's learning is paused
 *   SIGNAL_WEIGHTS                         what each kind is worth (re-exported from ./weights)
 *   signalScores(trackId)                  net score per image for a track (used by rebuilds)
 *   listRegions(userId, workspaceId, assetId)   the boxes people drew on one image
 *   removeRegion(userId, workspaceId, signalId)
 *   signalCounts(tx, trackId)              how many of each kind, for the Brand page
 *   (listing and excluding single interactions: lib/taste/insights.ts)
 *
 * How signals arrive:
 *  - ratings (approve / reject / favourite): written to `taste_feedback` by the rating buttons;
 *    a database trigger copies each one here, into the track the image was generated with.
 *    Do not also call recordSignal for those.
 *  - library saves and uploads: a database trigger on `assets` (kinds `save`, `upload`).
 *  - everything else: call recordSignal from server code after you have checked workspace access:
 *
 *      await recordSignal({ workspaceId, kind: "export", assetId, userId, source: "export" });
 *      await recordSignal({ workspaceId, kind: "edit_accept", assetId, userId, trackId, source: "editor" });
 *      await recordSignal({ workspaceId, kind: "quiz_pick", userId, trackId, meta: { image: "q-014" }, source: "quiz" });
 *
 * `trackId` is optional: without it the signal goes to the workspace's default brand track.
 * Signals never cross workspaces and are never used to train a shared model.
 */
import { asUser, serviceDb, type TxSql } from "../db";
import { badRequest, notFound } from "../http";
import { SIGNAL_KINDS, regionBoxSchema, type RegionAspect, type RegionBox, type SignalKind } from "./model";
import { scoreSignals, type SignalScore } from "./weights";
import { defaultTrack, resolveTrack } from "./tracks";
import { parseSettings } from "./settings";

export { SIGNAL_WEIGHTS, PASSIVE_CAP, scoreSignals } from "./weights";
export type { SignalKind } from "./model";

export interface RecordSignalInput {
  workspaceId: string;
  kind: SignalKind;
  /** The library image the signal is about. Optional for signals about images outside the library (quiz sets). */
  assetId?: string | null;
  userId?: string | null;
  /** Defaults to the workspace's default brand track. */
  trackId?: string | null;
  generationId?: string | null;
  /** Required for region_like / region_dislike: the box as fractions of the image. */
  region?: RegionBox | null;
  aspects?: RegionAspect[];
  note?: string | null;
  /** Where it came from, e.g. "export", "editor", "quiz", "review". */
  source?: string;
  meta?: Record<string, unknown>;
}

const REGION_KINDS: SignalKind[] = ["region_like", "region_dislike"];

export async function recordSignal(input: RecordSignalInput): Promise<string | null> {
  if (!SIGNAL_KINDS.includes(input.kind)) throw badRequest(`Unknown signal kind: ${String(input.kind)}`);
  const isRegion = REGION_KINDS.includes(input.kind);
  if (isRegion !== Boolean(input.region)) throw badRequest(isRegion ? "A region signal needs its box" : "Only region signals carry a box");
  const region = input.region ? regionBoxSchema.parse(input.region) : null;
  let track = await resolveTrack(input.workspaceId, input.trackId);
  // Nobody else's behaviour teaches a personal profile: such a signal goes to the brand track instead.
  if (track.kind === "personal" && track.owner_user_id !== (input.userId ?? null)) track = await defaultTrack(input.workspaceId);
  if (track.learning_paused) return null;
  const sql = serviceDb();
  if (input.assetId) {
    const [a] = await sql<{ id: string }[]>`select id from assets where id = ${input.assetId} and workspace_id = ${input.workspaceId}`;
    if (!a) throw notFound("Image not found in this workspace");
  }
  const [row] = await sql<{ id: string }[]>`
    insert into taste_signals (workspace_id, track_id, user_id, asset_id, generation_id, kind, region, aspects, note, source, meta)
    values (${input.workspaceId}, ${track.id}, ${input.userId ?? null}, ${input.assetId ?? null}, ${input.generationId ?? null}, ${input.kind},
      ${region ? sql.json(region as never) : null}, ${input.aspects ?? []}, ${input.note?.slice(0, 500) ?? null}, ${(input.source ?? "app").slice(0, 40)},
      ${sql.json((input.meta ?? {}) as never)})
    returning id`;
  return row!.id;
}

/** Net score per image for one track. Images with no signals are absent. */
export async function signalScores(trackId: string): Promise<Map<string, SignalScore>> {
  const sql = serviceDb();
  // Interactions someone excluded from learning are left out; the track's own weight table applies.
  const rows = await sql<{ asset_id: string; kind: SignalKind; user_id: string | null; created_at: Date }[]>`
    select asset_id, kind, user_id, created_at from taste_signals where track_id = ${trackId} and asset_id is not null and not excluded order by created_at`;
  const [t] = await sql<{ settings: unknown }[]>`select settings from taste_tracks where id = ${trackId}`;
  const overrides = parseSettings(t?.settings).weights;
  const byAsset = new Map<string, typeof rows[number][]>();
  for (const r of rows) {
    const list = byAsset.get(r.asset_id) ?? [];
    list.push(r);
    byAsset.set(r.asset_id, list);
  }
  return new Map([...byAsset].map(([id, list]) => [id, scoreSignals(list, overrides)]));
}

export interface RegionSignal {
  id: string;
  track_id: string;
  asset_id: string;
  kind: "region_like" | "region_dislike";
  region: RegionBox;
  aspects: RegionAspect[];
  note: string | null;
  user_id: string | null;
  created_at: Date;
}

/** Regions on one image, read through Row Level Security (a personal track's regions stay with its owner). */
export async function listRegions(userId: string, workspaceId: string, assetId: string): Promise<RegionSignal[]> {
  return asUser(userId, (tx) => tx<RegionSignal[]>`
    select id, track_id, asset_id, kind, region, aspects, note, user_id, created_at from taste_signals
    where workspace_id = ${workspaceId} and asset_id = ${assetId} and kind in ('region_like','region_dislike')
    order by created_at`);
}

export async function removeRegion(userId: string, workspaceId: string, signalId: string): Promise<void> {
  const rows = await asUser(userId, (tx) => tx`
    delete from taste_signals where id = ${signalId} and workspace_id = ${workspaceId} and kind in ('region_like','region_dislike') returning id`);
  if (rows.length === 0) throw notFound("That region is already gone");
}

export async function signalCounts(tx: TxSql, trackId: string): Promise<Partial<Record<SignalKind, number>>> {
  const rows = await tx<{ kind: SignalKind; n: number }[]>`select kind, count(*)::int as n from taste_signals where track_id = ${trackId} group by kind`;
  return Object.fromEntries(rows.map((r) => [r.kind, r.n]));
}
