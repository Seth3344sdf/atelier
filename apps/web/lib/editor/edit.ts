import "server-only";
/**
 * Start an edit from the editor: an instruction typed under the image, or a direct tool.
 *
 *   startEdit(userId, input)   interpret → plan → run. Local steps (grade, text) finish at once and
 *                              return the new version; anything that needs the image model becomes
 *                              a normal generation (credits reserved now, settled when it finishes)
 *                              and its version appears when the job completes (lib/generation.ts).
 *
 * "Make it more me" is `ops: [{ type: "restyle" }]`; a treatment is a saved `ops` list.
 */
import { z } from "zod";
import { generateRequestSchema, uuid } from "@atelier/shared";
import { serviceDb } from "../db";
import { ingestImage, loadAssetBytes, type AssetRow } from "../assets";
import { badRequest, notFound } from "../http";
import { env } from "../env";
import { activeTaste } from "../taste/repo";
import { resolveTrack } from "../taste/tracks";
import { startGeneration } from "../generation";
import { boxMask, applyPostOps } from "./local";
import { applyProtection } from "./protect";
import { interpretInstruction } from "./interpret";
import { boxSchema, editOpsSchema, EditPlanError, executionFor, opsCredits, opsLabel, type EditOp, type EditorCtx } from "./ops";
import { acceptVersion, addMessage, addVersion, ensureVersion, type VersionRow } from "./versions";

export const editRequestSchema = z
  .object({
    workspace_id: uuid,
    asset_id: uuid,
    instruction: z.string().trim().min(3).max(1000).optional(),
    ops: editOpsSchema.optional(),
    selection: z.object({ box: boxSchema.optional(), mask_data_url: z.string().regex(/^data:image\/png;base64,/).max(15_000_000).optional() }).optional(),
    taste_track_id: uuid.nullable().optional(),
    idempotency_key: z.string().min(8).max(120).regex(/^[\w.:-]+$/).optional(),
    treatment_id: uuid.optional(),
  })
  .refine((v) => Boolean(v.instruction) !== Boolean(v.ops), { message: "Send an instruction or a list of operations, not both" });
export type EditRequest = z.infer<typeof editRequestSchema>;

export type EditResult =
  | { status: "queued"; generation_id: string; credits: number; ops: EditOp[]; reply: string; source: "claude" | "local" | "tool"; label: string }
  | { status: "done"; version: VersionRow; credits: 0; ops: EditOp[]; reply: string; source: "claude" | "local" | "tool"; label: string };

/** The palette a grade pulls toward: the chosen taste profile's, else the brand kit colours. */
export async function gradePalette(workspaceId: string, trackId: string | null | undefined, userId: string): Promise<{ hex: string; weight?: number }[]> {
  const track = await resolveTrack(workspaceId, trackId, userId).catch(() => null);
  const taste = track ? await activeTaste(workspaceId, null, track.id) : null;
  if (taste?.palette.length) return taste.palette.map((p) => ({ hex: p.hex, weight: p.weight }));
  const [kit] = await serviceDb()<{ colors: { hex: string }[] }[]>`select colors from brand_kits where workspace_id = ${workspaceId}`;
  return (kit?.colors ?? []).map((c) => ({ hex: c.hex }));
}

export async function startEdit(userId: string, input: EditRequest): Promise<EditResult> {
  const sql = serviceDb();
  const [asset] = await sql<Pick<AssetRow, "id" | "storage_path" | "hotlink_url" | "mime" | "width" | "height" | "caption">[]>`
    select id, storage_path, hotlink_url, mime, width, height, caption from assets where id = ${input.asset_id} and workspace_id = ${input.workspace_id} and status = 'active'`;
  if (!asset) throw notFound("Image not found");
  const parent = await ensureVersion(input.workspace_id, asset.id, userId);
  const hasSelection = Boolean(input.selection?.box || input.selection?.mask_data_url);

  const read = input.ops
    ? { ops: input.ops, reply: "", source: "tool" as const }
    : await interpretInstruction({ workspaceId: input.workspace_id, text: input.instruction!, hasSelection });
  let exec;
  try {
    exec = executionFor(read.ops);
  } catch (e) {
    if (e instanceof EditPlanError) throw badRequest(e.message);
    throw e;
  }
  if (exec.needsSelection && !hasSelection) throw badRequest("Mark the area first: draw a box or paint over it.");
  const label = opsLabel(read.ops);
  const reply = read.reply || `${label}.`;

  // Editing further from an edit means that edit was good enough to build on.
  await acceptVersion({ workspaceId: input.workspace_id, versionId: parent.id, userId, how: "continue" }).catch(() => null);
  // A typed instruction is kept as the person wrote it; a direct tool is one quiet line in the thread, not a conversation with itself.
  const tool = read.source === "tool";
  if (!tool) await addMessage({ workspaceId: input.workspace_id, rootAssetId: parent.root_asset_id, role: "user", body: input.instruction ?? label, ops: read.ops, source: read.source, userId });

  if (exec.pipeline === "local") {
    const palette = exec.postOps.some((o) => o.type === "grade") ? await gradePalette(input.workspace_id, input.taste_track_id, userId) : [];
    if (exec.postOps.some((o) => o.type === "grade") && palette.length === 0) throw badRequest("There is no palette to grade toward yet. Add brand colours or build a taste profile first.");
    const { buffer } = await loadAssetBytes(asset);
    const edited = await applyPostOps(buffer, exec.postOps, palette);
    const guarded = await applyProtection(edited, input.workspace_id, parent.root_asset_id);
    const { id } = await ingestImage({ workspaceId: input.workspace_id, userId, asService: true, buffer: guarded.buffer, origin: "edited", license: "generated", caption: asset.caption });
    const version = await addVersion({ workspaceId: input.workspace_id, rootAssetId: parent.root_asset_id, assetId: id, parentAssetId: asset.id, ops: read.ops, label, protection: guarded.protection, userId });
    await addMessage({ workspaceId: input.workspace_id, rootAssetId: parent.root_asset_id, role: "assistant", body: `${label}. No credit used.`, ops: read.ops, source: "tool", versionId: version.id, userId });
    return { status: "done", version, credits: 0, ops: read.ops, reply, source: read.source, label };
  }

  const first = exec.aiOps[0]!;
  const base = { workspace_id: input.workspace_id, source_asset_id: asset.id, use_taste: true, taste_track_id: input.taste_track_id ?? undefined, num_outputs: 1, quality: "final" as const, idempotency_key: input.idempotency_key };
  const ctx: EditorCtx = { root_asset_id: parent.root_asset_id, parent_asset_id: asset.id, ops: read.ops, pipeline: exec.pipeline, post_ops: exec.postOps, source: read.source, treatment_id: input.treatment_id };
  let req;
  let outputs: number | undefined;
  switch (exec.pipeline) {
    case "inpaint": {
      const mask = input.selection?.mask_data_url ?? `data:image/png;base64,${(await boxMask(input.selection!.box!, asset.width ?? 1024, asset.height ?? 1024)).toString("base64")}`;
      req = generateRequestSchema.parse({ ...base, mode: "inpaint", prompt: exec.prompt, mask_data_url: mask });
      break;
    }
    case "background": {
      const op = first as Extract<EditOp, { type: "background" }>;
      ctx.background = { description: op.description, asset_id: op.asset_id };
      req = generateRequestSchema.parse({ ...base, mode: "edit", prompt: `Replace the background with ${op.description || "a setting in the brand's own style"}. Keep the subject exactly as it is.` });
      break;
    }
    case "restyle":
      outputs = env().MORE_ME_CANDIDATES;
      ctx.candidates = outputs;
      req = generateRequestSchema.parse({ ...base, mode: "edit", prompt: `${exec.prompt}. Use the other attached images only as examples of the brand's style; take no objects from them.` });
      break;
    case "expand":
      req = generateRequestSchema.parse({ ...base, mode: "expand", size_preset: (first as Extract<EditOp, { type: "expand" }>).size_preset });
      break;
    case "upscale":
      req = generateRequestSchema.parse({ ...base, mode: "upscale", upscale_factor: (first as Extract<EditOp, { type: "upscale" }>).factor });
      break;
    case "remove_bg":
      req = generateRequestSchema.parse({ ...base, mode: "remove_bg" });
      break;
    default:
      req = generateRequestSchema.parse({ ...base, mode: "edit", prompt: exec.prompt });
  }
  const r = await startGeneration(userId, req, { editor: ctx, outputs, tasteReferences: exec.pipeline === "restyle" ? 3 : undefined });
  if (!r.repeated) {
    await addMessage({ workspaceId: input.workspace_id, rootAssetId: parent.root_asset_id, role: "assistant", body: tool ? `${label}. ${r.credits} credit${r.credits === 1 ? "" : "s"}.` : reply, ops: read.ops, source: read.source, generationId: r.generationId, userId });
  }
  return { status: "queued", generation_id: r.generationId, credits: r.credits, ops: read.ops, reply, source: read.source, label };
}

export { opsCredits };
