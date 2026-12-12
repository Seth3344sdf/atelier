import "server-only";
/**
 * Taste tracks: the taste profiles a workspace keeps (table `taste_tracks`).
 *
 * A track is brand | personal | professional | client. Every workspace has exactly one default
 * brand track (created on first use); `taste_profiles` rows are the versions of a track.
 * A personal track belongs to one member and Row Level Security shows it only to them.
 *
 *   listTracks(userId, workspaceId)            the tracks this person can see, default first
 *   getTrack(trackId, userId?)                 one track; with a userId, null when they may not see it
 *   defaultTrack(workspaceId)                  the default brand track (created if missing)
 *   resolveTrack(workspaceId, trackId, userId) the track to use for a request: `trackId` when given
 *                                              and visible, else the default; throws 404 otherwise
 *   createTrack / renameTrack / deleteTrack / resetTrack
 *   setTrackLocks / setLearningPaused
 *
 * Callers check the workspace role first (`assertWorkspace(user, workspaceId, "editor")`);
 * these functions check that the track belongs to the workspace and is visible to the person.
 */
import { asUser, serviceDb, type TxSql } from "../db";
import { badRequest, notFound } from "../http";
import { NO_LOCKS, TRACK_KIND_LABEL, parseLocks, type TasteLocks, type TasteTrack, type TrackKind } from "./model";

export type { TasteTrack, TrackKind } from "./model";

/** A workspace keeps at most this many tracks (per person for personal ones). */
export const MAX_TRACKS = 12;

interface Row extends Omit<TasteTrack, "locks"> {
  locks: unknown;
}
const COLS = "id, workspace_id, kind, name, owner_user_id, is_default, locks, learning_paused, created_at, settings, translations, blend";
const map = (r: Row): TasteTrack => ({ ...r, locks: parseLocks(r.locks) });

export async function defaultTrack(workspaceId: string): Promise<TasteTrack> {
  const sql = serviceDb();
  await sql`select public.default_taste_track(${workspaceId}::uuid)`;
  const rows = await sql.unsafe<Row[]>(`select ${COLS} from taste_tracks where workspace_id = $1 and is_default`, [workspaceId]);
  if (!rows[0]) throw notFound("Workspace not found");
  return map(rows[0]);
}

export async function listTracks(userId: string, workspaceId: string): Promise<TasteTrack[]> {
  await defaultTrack(workspaceId);
  const rows = await asUser(userId, (tx) =>
    tx.unsafe<Row[]>(`select ${COLS} from taste_tracks where workspace_id = $1 order by is_default desc, created_at, id`, [workspaceId]));
  return rows.map(map);
}

export async function getTrack(trackId: string, userId?: string | null): Promise<TasteTrack | null> {
  const read = (q: TxSql | ReturnType<typeof serviceDb>) => q.unsafe<Row[]>(`select ${COLS} from taste_tracks where id = $1`, [trackId]);
  const rows = userId ? await asUser(userId, (tx) => read(tx)) : await read(serviceDb());
  return rows[0] ? map(rows[0]) : null;
}

export async function resolveTrack(workspaceId: string, trackId: string | null | undefined, userId?: string | null): Promise<TasteTrack> {
  if (!trackId) return defaultTrack(workspaceId);
  const t = await getTrack(trackId, userId);
  if (!t || t.workspace_id !== workspaceId) throw notFound("Taste profile not found");
  return t;
}

function cleanName(name: string): string {
  const n = name.trim().replace(/\s+/g, " ");
  if (n.length < 1 || n.length > 60) throw badRequest("Give the profile a name of up to 60 characters");
  return n;
}

async function assertNameFree(userId: string, workspaceId: string, name: string, exceptId?: string) {
  const visible = await listTracks(userId, workspaceId);
  if (visible.some((t) => t.id !== exceptId && t.name.toLowerCase() === name.toLowerCase())) throw badRequest(`There is already a profile called “${name}”`);
  return visible;
}

/**
 * Create a track. A personal track belongs to `userId`. With `seedFromTrackId` the new track starts
 * as a copy of that track's current version (source `seed`); otherwise it starts empty and learns
 * from the signals recorded against it.
 */
export async function createTrack(input: { workspaceId: string; userId: string; kind: TrackKind; name?: string; seedFromTrackId?: string | null }): Promise<TasteTrack> {
  const name = cleanName(input.name?.trim() || TRACK_KIND_LABEL[input.kind]);
  const visible = await assertNameFree(input.userId, input.workspaceId, name);
  if (visible.length >= MAX_TRACKS) throw badRequest(`A workspace keeps up to ${MAX_TRACKS} taste profiles. Delete one first.`);
  const seed = input.seedFromTrackId ? await resolveTrack(input.workspaceId, input.seedFromTrackId, input.userId) : null;
  const created = await asUser(input.userId, (tx) =>
    tx.unsafe<Row[]>(
      `insert into taste_tracks (workspace_id, kind, name, owner_user_id, created_by) values ($1, $2, $3, $4, $5) returning ${COLS}`,
      [input.workspaceId, input.kind, name, input.kind === "personal" ? input.userId : null, input.userId],
    ));
  const track = map(created[0]!);
  if (seed) {
    await serviceDb()`
      insert into taste_profiles (workspace_id, track_id, version, track_active, source, palette, composition, typography, mood, subjects, lighting,
        style_brief, negative_brief, centroid_embedding, reference_asset_ids, source_asset_count, created_by, grammar, dimensions, change_note)
      select workspace_id, ${track.id}, 1, true, 'seed', palette, composition, typography, mood, subjects, lighting,
        style_brief, negative_brief, centroid_embedding, reference_asset_ids, source_asset_count, ${input.userId}, grammar, dimensions,
        ${`Started as a copy of ${seed.name}`}
      from taste_profiles where track_id = ${seed.id} and track_active`;
  }
  return track;
}

export async function renameTrack(input: { workspaceId: string; trackId: string; userId: string; name: string }): Promise<TasteTrack> {
  const track = await resolveTrack(input.workspaceId, input.trackId, input.userId);
  const name = cleanName(input.name);
  await assertNameFree(input.userId, input.workspaceId, name, track.id);
  const rows = await asUser(input.userId, (tx) => tx.unsafe<Row[]>(`update taste_tracks set name = $2 where id = $1 returning ${COLS}`, [track.id, name]));
  if (!rows[0]) throw notFound("Taste profile not found");
  return map(rows[0]);
}

export async function setTrackLocks(input: { workspaceId: string; trackId: string; userId: string; locks: TasteLocks }): Promise<TasteTrack> {
  const track = await resolveTrack(input.workspaceId, input.trackId, input.userId);
  const rows = await asUser(input.userId, (tx) => tx<Row[]>`
    update taste_tracks set locks = ${tx.json(input.locks as never)} where id = ${track.id}
    returning id, workspace_id, kind, name, owner_user_id, is_default, locks, learning_paused, created_at, settings, translations, blend`);
  if (!rows[0]) throw notFound("Taste profile not found");
  return map(rows[0]);
}

export async function setLearningPaused(input: { workspaceId: string; trackId: string; userId: string; paused: boolean }): Promise<TasteTrack> {
  const track = await resolveTrack(input.workspaceId, input.trackId, input.userId);
  const rows = await asUser(input.userId, (tx) =>
    tx.unsafe<Row[]>(`update taste_tracks set learning_paused = $2 where id = $1 returning ${COLS}`, [track.id, input.paused]));
  if (!rows[0]) throw notFound("Taste profile not found");
  return map(rows[0]);
}

/**
 * Delete a track with its versions, signals and predictions. The last brand track cannot be
 * deleted; deleting the default one makes the oldest other brand track the default.
 */
export async function deleteTrack(input: { workspaceId: string; trackId: string; userId: string }): Promise<{ deleted: TasteTrack; newDefaultId: string | null }> {
  const track = await resolveTrack(input.workspaceId, input.trackId, input.userId);
  return serviceDb().begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtext(${`taste-tracks:${input.workspaceId}`}))`;
    let newDefaultId: string | null = null;
    if (track.kind === "brand") {
      const others = await tx<{ id: string }[]>`
        select id from taste_tracks where workspace_id = ${input.workspaceId} and kind = 'brand' and id <> ${track.id} order by created_at, id`;
      if (others.length === 0) throw badRequest("This is the only brand profile. Reset it instead, or create another brand profile first.");
      if (track.is_default) {
        newDefaultId = others[0]!.id;
        await tx`update taste_tracks set is_default = false where id = ${track.id}`;
        await tx`update taste_profiles set is_active = false where track_id = ${track.id} and is_active`;
        await tx`update taste_tracks set is_default = true where id = ${newDefaultId}`;
        // `is_active` means "current version of the default track": hand it to the new default.
        await tx`update taste_profiles set is_active = track_active where track_id = ${newDefaultId} and track_active`;
      }
    }
    await tx`delete from taste_tracks where id = ${track.id}`;
    return { deleted: track, newDefaultId };
  });
}

/**
 * "Reset what Atelier learned": removes the track's signals (and the ratings behind them), its
 * predictions, its learned versions and its locks. The brand kit and every image stay.
 */
export async function resetTrack(input: { workspaceId: string; trackId: string; userId: string }): Promise<{ signals: number; versions: number; predictions: number }> {
  const track = await resolveTrack(input.workspaceId, input.trackId, input.userId);
  return serviceDb().begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtext(${`taste:${track.id}`}))`;
    // Ratings are deleted with their signals (taste_signals.feedback_id cascades), so a rating
    // that no longer teaches anything is not left looking active on the image.
    const [before] = await tx<{ n: number }[]>`select count(*)::int as n from taste_signals where track_id = ${track.id}`;
    await tx`delete from taste_feedback where id in (select feedback_id from taste_signals where track_id = ${track.id} and feedback_id is not null)`;
    await tx`delete from taste_signals where track_id = ${track.id}`;
    const signals = { count: before?.n ?? 0 };
    const predictions = await tx`delete from taste_predictions where track_id = ${track.id}`;
    const versions = await tx`delete from taste_profiles where track_id = ${track.id}`;
    await tx`update taste_tracks set locks = ${tx.json(NO_LOCKS as never)} where id = ${track.id}`;
    return { signals: signals.count, versions: versions.count, predictions: predictions.count };
  });
}
