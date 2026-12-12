import "server-only";
/**
 * Taste codes (B20): a way to hand someone a copy of a taste profile's derived rules, with
 * permission.
 *
 *  - The owner of the data creates a code for one taste profile (track) of their workspace. Only
 *    an owner or editor who can see that track can do it, and they tick an explicit consent box.
 *  - The code is shown once and stored only as a hash. It can carry an expiry and be revoked.
 *  - Redeeming copies the profile's current version into a NEW track in the redeemer's workspace,
 *    named "From <label>". Only text and numbers are copied: palette, mood, rules, briefs and the
 *    six dimensions. Never images: no reference images, no image embedding, no visual grammar
 *    (which is written from specific images). The copy does not update when the source changes.
 *  - Revoking stops new redemptions and, when asked, deletes the copies that were made.
 */
import { asUser, serviceDb } from "../db";
import { hashToken } from "../crypto";
import { badRequest, notFound } from "../http";
import { createTrack, resolveTrack, listTracks } from "../taste/tracks";
import { randomBytes } from "node:crypto";

const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // no 0/O, 1/I/L

/** ATL-XXXX-XXXX-XXXX: 12 characters from a 31-letter alphabet (about 59 bits). */
export function newCode(): string {
  const bytes = randomBytes(12);
  const chars = [...bytes].map((b) => ALPHABET[b % ALPHABET.length]).join("");
  return `ATL-${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`;
}

export const normaliseCode = (raw: string) => raw.toUpperCase().replace(/[^A-Z0-9]/g, "").replace(/^ATL/, "");
const hashCode = (raw: string) => hashToken(`taste-code:${normaliseCode(raw)}`);

export interface TasteCode {
  id: string;
  track_id: string;
  track_name: string;
  label: string;
  code_hint: string;
  expires_at: Date | null;
  revoked_at: Date | null;
  created_at: Date;
  redemptions: number;
}

export async function listCodes(userId: string, workspaceId: string): Promise<TasteCode[]> {
  return asUser(userId, (tx) => tx<TasteCode[]>`
    select c.id, c.track_id, t.name as track_name, c.label, c.code_hint, c.expires_at, c.revoked_at, c.created_at,
      (select count(*)::int from taste_code_redemptions r where r.code_id = c.id) as redemptions
    from taste_codes c join taste_tracks t on t.id = c.track_id
    where c.workspace_id = ${workspaceId} order by c.created_at desc limit 50`);
}

export const MAX_ACTIVE_CODES = 10;

export async function createCode(input: { userId: string; workspaceId: string; trackId: string; label: string; expiresInDays?: number | null }): Promise<{ code: string; id: string }> {
  const track = await resolveTrack(input.workspaceId, input.trackId, input.userId);
  const sql = serviceDb();
  const [v] = await sql<{ id: string }[]>`select id from taste_profiles where track_id = ${track.id} and track_active`;
  if (!v) throw badRequest("This profile has nothing to share yet. Build it first.");
  const [n] = await sql<{ n: number }[]>`select count(*)::int as n from taste_codes where workspace_id = ${input.workspaceId} and revoked_at is null and (expires_at is null or expires_at > now())`;
  if ((n?.n ?? 0) >= MAX_ACTIVE_CODES) throw badRequest(`A workspace can have ${MAX_ACTIVE_CODES} active codes. Revoke one first.`);
  const label = input.label.replace(/\s+/g, " ").trim().slice(0, 60);
  if (!label) throw badRequest("Say who the taste is from");
  const code = newCode();
  const expires = input.expiresInDays ? new Date(Date.now() + input.expiresInDays * 86400_000) : null;
  const [row] = await sql<{ id: string }[]>`
    insert into taste_codes (workspace_id, track_id, created_by, label, code_hash, code_hint, expires_at)
    values (${input.workspaceId}, ${track.id}, ${input.userId}, ${label}, ${hashCode(code)}, ${code.slice(-4)}, ${expires}) returning id`;
  return { code, id: row!.id };
}

export async function revokeCode(input: { userId: string; workspaceId: string; codeId: string; removeCopies: boolean }): Promise<{ removed: number }> {
  // Visibility of the code (workspace member who can see the track) is checked by Row Level Security.
  const [code] = await asUser(input.userId, (tx) => tx<{ id: string }[]>`select id from taste_codes where id = ${input.codeId} and workspace_id = ${input.workspaceId}`);
  if (!code) throw notFound("Code not found");
  const sql = serviceDb();
  await sql`update taste_codes set revoked_at = coalesce(revoked_at, now()) where id = ${code.id}`;
  if (!input.removeCopies) return { removed: 0 };
  const copies = await sql<{ track_id: string }[]>`select track_id from taste_code_redemptions where code_id = ${code.id} and track_id is not null`;
  const ids = copies.map((c) => c.track_id);
  // Only non-default tracks are ever created by a redemption, so deleting them cannot remove a workspace's brand default.
  const gone = ids.length ? await sql`delete from taste_tracks where id = any(${ids}::uuid[]) and not is_default` : { count: 0 };
  return { removed: gone.count };
}

export async function redeemCode(input: { userId: string; workspaceId: string; code: string }): Promise<{ trackId: string; name: string; from: string }> {
  const sql = serviceDb();
  if (normaliseCode(input.code).length !== 12) throw badRequest("That does not look like a taste code");
  const [code] = await sql<{ id: string; workspace_id: string; track_id: string; label: string; expires_at: Date | null; revoked_at: Date | null }[]>`
    select id, workspace_id, track_id, label, expires_at, revoked_at from taste_codes where code_hash = ${hashCode(input.code)}`;
  // One message for unknown, revoked and expired codes: a guesser learns nothing.
  if (!code || code.revoked_at || (code.expires_at && code.expires_at < new Date())) throw notFound("That code is not valid. It may have expired or been revoked.");
  if (code.workspace_id === input.workspaceId) throw badRequest("This code comes from this workspace: the profile is already here.");
  const [done] = await sql<{ track_id: string | null }[]>`select track_id from taste_code_redemptions where code_id = ${code.id} and workspace_id = ${input.workspaceId}`;
  if (done?.track_id) throw badRequest("This workspace has already applied that code.");
  const existing = new Set((await listTracks(input.userId, input.workspaceId)).map((t) => t.name.toLowerCase()));
  let name = `From ${code.label}`.slice(0, 60);
  for (let i = 2; existing.has(name.toLowerCase()) && i < 20; i++) name = `From ${code.label}`.slice(0, 56) + ` ${i}`;
  const track = await createTrack({ workspaceId: input.workspaceId, userId: input.userId, kind: "professional", name });
  try {
    // Derived text and numbers only. No centroid_embedding, no reference_asset_ids, no grammar.
    const copied = await sql`
      insert into taste_profiles (workspace_id, track_id, version, track_active, source, palette, composition, typography, mood, subjects, lighting,
        style_brief, negative_brief, reference_asset_ids, source_asset_count, created_by, dimensions, change_note)
      select ${input.workspaceId}, ${track.id}, 1, true, 'seed', palette,
        jsonb_build_object('rules', coalesce(composition->'rules', '[]'::jsonb)),
        jsonb_build_object('fonts', coalesce(typography->'fonts', '[]'::jsonb)),
        mood, subjects, jsonb_build_object('rules', coalesce(lighting->'rules', '[]'::jsonb)),
        style_brief, negative_brief, '{}', 0, ${input.userId}, dimensions, ${`Copied with a taste code from ${code.label}. Rules only, no images.`}
      from taste_profiles where track_id = ${code.track_id} and track_active`;
    if (copied.count === 0) throw badRequest("The profile behind this code is empty");
    await sql`
      insert into taste_code_redemptions (code_id, workspace_id, user_id, track_id) values (${code.id}, ${input.workspaceId}, ${input.userId}, ${track.id})
      on conflict (code_id, workspace_id) do update set track_id = excluded.track_id, user_id = excluded.user_id, created_at = now()`;
  } catch (e) {
    await sql`delete from taste_tracks where id = ${track.id}`;
    throw e;
  }
  return { trackId: track.id, name, from: code.label };
}
