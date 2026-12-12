import { NextResponse } from "next/server";
import { ALLOWED_IMAGE_MIME, MAX_IMAGE_BYTES } from "@atelier/shared";
import { route, badRequest, parseForm } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { rateLimit } from "@/lib/rate-limit";
import { ingestImage, IngestError } from "@/lib/assets";
import { ingestMedia, isAnimatedGif, isMediaUpload, MAX_MEDIA_BYTES } from "@/lib/board/media";
import { audit } from "@/lib/audit";

export const runtime = "nodejs";
export const maxDuration = 300;

/**
 * Multi-file upload of the user's own files. Form fields:
 *  workspace_id, board_id?, files[] (≤20MB each, image MIME allowlist),
 *  kind = inspiration | past_work | product | logo, allow_ai_training = true|false
 */
export const POST = route(async (req) => {
  const user = await apiUser();
  const form = await parseForm(req);
  const workspaceId = String(form.get("workspace_id") ?? "");
  await assertWorkspace(user, workspaceId, "editor");
  await rateLimit("upload", user.id);
  const kind = String(form.get("kind") ?? "inspiration");
  const allowTraining = form.get("allow_ai_training") === "true";
  const boardId = (form.get("board_id") as string | null) || null;
  const files = form.getAll("files").filter((f): f is File => f instanceof File);
  if (files.length === 0) throw badRequest("No files");
  if (files.length > 100) throw badRequest("Upload at most 100 files at once");
  const owned = kind !== "inspiration";
  if (allowTraining && !owned) throw badRequest("AI training can only be allowed on brand-owned images");
  const results: { name: string; id?: string; duplicate?: boolean; error?: string }[] = [];
  for (const f of files) {
    // Motion and sound: MP4, WebM, animated GIF, MP3, WAV (poster image + playable file; not used for taste yet).
    if (isMediaUpload(f.name, f.type) || f.type === "image/gif") {
      try {
        if (f.size > MAX_MEDIA_BYTES) throw new IngestError("File exceeds 60MB");
        const buffer = Buffer.from(await f.arrayBuffer());
        if (f.type !== "image/gif" || isAnimatedGif(buffer)) {
          const r = await ingestMedia({
            workspaceId, userId: user.id, buffer, origin: "upload", license: owned ? "owned" : "third_party_saved", sourceTitle: f.name,
            isBrandOwned: owned, isPastWork: kind === "past_work", boardId, context: { filename: f.name },
          }, f.name);
          results.push({ name: f.name, ...r });
          continue;
        }
      } catch (err) {
        if (!(err instanceof IngestError)) throw err;
        results.push({ name: f.name, error: err.message });
        continue;
      }
    }
    if (f.size > MAX_IMAGE_BYTES) {
      results.push({ name: f.name, error: "File exceeds 20MB" });
      continue;
    }
    if (f.type && !(ALLOWED_IMAGE_MIME as readonly string[]).includes(f.type)) {
      results.push({ name: f.name, error: `Unsupported type ${f.type}` });
      continue;
    }
    try {
      const r = await ingestImage({
        workspaceId,
        userId: user.id,
        buffer: Buffer.from(await f.arrayBuffer()),
        origin: "upload",
        license: owned ? "owned" : "third_party_saved",
        sourceTitle: f.name,
        isBrandOwned: owned,
        isPastWork: kind === "past_work",
        isProductPhoto: kind === "product",
        isLogo: kind === "logo",
        allowAiTraining: owned && allowTraining,
        boardId,
        context: { filename: f.name },
      });
      results.push({ name: f.name, ...r });
    } catch (err) {
      if (err instanceof IngestError) results.push({ name: f.name, error: err.message });
      else throw err;
    }
  }
  await audit({ workspaceId, actorId: user.id, action: "assets.upload", meta: { count: results.filter((r) => r.id).length, kind } });
  return NextResponse.json({ results });
});
