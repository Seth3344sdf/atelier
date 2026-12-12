import "server-only";
/**
 * Versions of an image and the thread kept with it (tables image_versions, edit_messages).
 *
 * Every edit adds a version whose parent is the version it started from; nothing is overwritten,
 * and going back to an older version and editing it simply starts a branch.
 *
 *   ensureVersion(ws, assetId, userId)     the version row of an image (creates the "original" row the first time)
 *   editorState(userId, ws, assetId)       versions, thread and protected layers of the image's family (read through RLS)
 *   addVersion(...)                        called when an edit finishes
 *   acceptVersion(...)                     keep / export / continue: records `edit_accept` once per version
 *   discardVersion(...)                    hides a version; records nothing
 *   addMessage(...)
 */
import { asUser, serviceDb } from "../db";
import { withUrls } from "../assets";
import { notFound, badRequest } from "../http";
import { recordSignal } from "../taste/signals";
import type { EditOp } from "./ops";

export interface VersionRow {
  id: string;
  workspace_id: string;
  root_asset_id: string;
  asset_id: string;
  parent_id: string | null;
  generation_id: string | null;
  ops: EditOp[];
  label: string;
  protection: { layers: { kind: string; pixels: number }[]; verified: boolean; changed: number; skipped?: string } | null;
  score: number | null;
  created_at: Date;
  accepted_at: Date | null;
  discarded_at: Date | null;
}

const COLS = "id, workspace_id, root_asset_id, asset_id, parent_id, generation_id, ops, label, protection, score, created_at, accepted_at, discarded_at";

/** The version row for an image; an image that has never been edited becomes the original of its own family. */
export async function ensureVersion(workspaceId: string, assetId: string, userId: string | null): Promise<VersionRow> {
  const sql = serviceDb();
  const [have] = await sql<VersionRow[]>`select ${sql.unsafe(COLS)} from image_versions where workspace_id = ${workspaceId} and asset_id = ${assetId}`;
  if (have) return have;
  const [a] = await sql<{ id: string }[]>`select id from assets where id = ${assetId} and workspace_id = ${workspaceId} and status = 'active'`;
  if (!a) throw notFound("Image not found");
  const [row] = await sql<VersionRow[]>`
    insert into image_versions (workspace_id, root_asset_id, asset_id, ops, label, created_by)
    values (${workspaceId}, ${assetId}, ${assetId}, ${sql.json([] as never)}, 'Original', ${userId})
    on conflict (workspace_id, asset_id) do update set label = image_versions.label
    returning ${sql.unsafe(COLS)}`;
  return row!;
}

export async function addVersion(input: {
  workspaceId: string; rootAssetId: string; assetId: string; parentAssetId: string; generationId?: string | null; ops: EditOp[]; label: string;
  protection?: VersionRow["protection"]; score?: number | null; userId: string | null;
}): Promise<VersionRow> {
  const sql = serviceDb();
  const [parent] = await sql<{ id: string }[]>`select id from image_versions where workspace_id = ${input.workspaceId} and asset_id = ${input.parentAssetId}`;
  // An edit that produced the very same bytes as an existing image is that image: return its version.
  const [row] = await sql<VersionRow[]>`
    insert into image_versions (workspace_id, root_asset_id, asset_id, parent_id, generation_id, ops, label, protection, score, created_by)
    values (${input.workspaceId}, ${input.rootAssetId}, ${input.assetId}, ${parent?.id ?? null}, ${input.generationId ?? null},
      ${sql.json(input.ops as never)}, ${input.label.slice(0, 80)}, ${input.protection ? sql.json(input.protection as never) : null}, ${input.score ?? null}, ${input.userId})
    on conflict (workspace_id, asset_id) do update set discarded_at = null
    returning ${sql.unsafe(COLS)}`;
  return row!;
}

export async function addMessage(input: {
  workspaceId: string; rootAssetId: string; role: "user" | "assistant"; body: string; ops?: EditOp[]; source?: "claude" | "local" | "tool" | null;
  versionId?: string | null; generationId?: string | null; userId?: string | null;
}): Promise<string> {
  const sql = serviceDb();
  const [m] = await sql<{ id: string }[]>`
    insert into edit_messages (workspace_id, root_asset_id, version_id, generation_id, role, body, ops, source, created_by)
    values (${input.workspaceId}, ${input.rootAssetId}, ${input.versionId ?? null}, ${input.generationId ?? null}, ${input.role}, ${input.body.slice(0, 2000)},
      ${sql.json((input.ops ?? []) as never)}, ${input.source ?? null}, ${input.userId ?? null})
    returning id`;
  return m!.id;
}

export interface VersionView extends Omit<VersionRow, "workspace_id"> {
  url: string;
  thumb_url: string;
  width: number | null;
  height: number | null;
  is_original: boolean;
}

export interface EditorState {
  root_asset_id: string;
  current_version_id: string;
  versions: VersionView[];
  messages: { id: string; role: "user" | "assistant"; body: string; ops: EditOp[]; source: string | null; version_id: string | null; generation_id: string | null; created_at: Date }[];
  layers: { id: string; kind: "product" | "logo"; box: { x: number; y: number; w: number; h: number }; opaque_pixels: number; width: number; height: number; created_at: Date }[];
  /** A generation for this image that has not finished yet (so a reload picks it up). */
  pending_generation_id: string | null;
}

/** Everything the editor shows for one image. Reads go through Row Level Security. */
export async function editorState(userId: string, workspaceId: string, assetId: string): Promise<EditorState> {
  const current = await asUser(userId, async (tx) => {
    const [a] = await tx<{ id: string }[]>`select id from assets where id = ${assetId} and workspace_id = ${workspaceId} and status = 'active'`;
    return a ?? null;
  });
  if (!current) throw notFound("Image not found");
  const me = await ensureVersion(workspaceId, assetId, userId);
  return asUser(userId, async (tx) => {
    const versions = await tx<(VersionRow & { storage_path: string | null; thumb_path: string | null; hotlink_url: string | null; width: number | null; height: number | null })[]>`
      select ${tx.unsafe(COLS.split(", ").map((c) => `v.${c}`).join(", "))}, a.storage_path, a.thumb_path, a.hotlink_url, a.width, a.height
      from image_versions v join assets a on a.id = v.asset_id and a.status = 'active'
      where v.workspace_id = ${workspaceId} and v.root_asset_id = ${me.root_asset_id} and (v.discarded_at is null or v.id = ${me.id})
      order by v.created_at, v.id`;
    const messages = await tx<EditorState["messages"]>`
      select id, role, body, ops, source, version_id, generation_id, created_at from edit_messages
      where workspace_id = ${workspaceId} and root_asset_id = ${me.root_asset_id} order by created_at, id limit 200`;
    const layers = await tx<EditorState["layers"]>`
      select id, kind, box, opaque_pixels, width, height, created_at from protected_layers where workspace_id = ${workspaceId} and root_asset_id = ${me.root_asset_id} order by kind`;
    const [pending] = await tx<{ id: string }[]>`
      select id from generations where workspace_id = ${workspaceId} and status in ('queued','running') and params->'editor'->>'root_asset_id' = ${me.root_asset_id}
      order by created_at desc limit 1`;
    const withU = await withUrls(versions);
    return {
      root_asset_id: me.root_asset_id,
      current_version_id: me.id,
      versions: withU.map(({ storage_path: _s, thumb_path: _t, hotlink_url: _h, media_url: _m, workspace_id: _w, ...v }) => ({ ...v, is_original: v.asset_id === v.root_asset_id })),
      messages,
      layers,
      pending_generation_id: pending?.id ?? null,
    };
  });
}

/**
 * Keep an edited version (also called when it is exported or edited further). Records one
 * `edit_accept` signal for the taste track the edit was made with; a second call does nothing.
 * The original is never "accepted": only edits teach.
 */
export async function acceptVersion(input: { workspaceId: string; versionId?: string; assetId?: string; userId: string; how: "keep" | "export" | "continue" }): Promise<{ accepted: boolean; signal_id: string | null }> {
  const sql = serviceDb();
  if (!input.versionId && !input.assetId) throw badRequest("version_id or asset_id required");
  const [v] = await sql<(VersionRow & { track: string | null })[]>`
    select ${sql.unsafe(COLS.split(", ").map((c) => `v.${c}`).join(", "))}, g.params->>'taste_track_id' as track
    from image_versions v left join generations g on g.id = v.generation_id
    where v.workspace_id = ${input.workspaceId} and ${input.versionId ? sql`v.id = ${input.versionId}` : sql`v.asset_id = ${input.assetId!}`}`;
  if (!v) {
    if (input.versionId) throw notFound("Version not found");
    return { accepted: false, signal_id: null };
  }
  if (v.asset_id === v.root_asset_id || v.accepted_at || v.discarded_at) return { accepted: false, signal_id: null };
  const claimed = await sql`update image_versions set accepted_at = now() where id = ${v.id} and accepted_at is null returning id`;
  if (claimed.length === 0) return { accepted: false, signal_id: null };
  const signalId = await recordSignal({
    workspaceId: input.workspaceId, kind: "edit_accept", assetId: v.asset_id, userId: input.userId, trackId: v.track, generationId: v.generation_id,
    source: "editor", meta: { how: input.how, ops: v.ops.map((o) => o.type), version_id: v.id },
  });
  return { accepted: true, signal_id: signalId };
}

/** Discard an edited version: it leaves the strip. Nothing is recorded, and the image stays in the library. */
export async function discardVersion(userId: string, workspaceId: string, versionId: string): Promise<void> {
  const rows = await asUser(userId, (tx) => tx`
    update image_versions set discarded_at = now() where id = ${versionId} and workspace_id = ${workspaceId} and asset_id <> root_asset_id and accepted_at is null returning id`);
  if (rows.length === 0) throw badRequest("Only an edit that has not been kept can be discarded");
}

/** The operations from the original down to this version, oldest first. */
export async function opsChain(workspaceId: string, assetId: string): Promise<EditOp[][]> {
  const rows = await serviceDb()<{ ops: EditOp[]; depth: number }[]>`
    with recursive chain as (
      select id, parent_id, ops, 0 as depth from image_versions where workspace_id = ${workspaceId} and asset_id = ${assetId}
      union all
      select p.id, p.parent_id, p.ops, c.depth + 1 from image_versions p join chain c on p.id = c.parent_id where c.depth < 40
    ) select ops, depth from chain order by depth desc`;
  return rows.map((r) => r.ops).filter((o) => o.length > 0);
}
