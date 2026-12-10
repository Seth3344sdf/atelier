import { NextResponse } from "next/server";
import { z } from "zod";
import { ALLOWED_IMAGE_MIME, MAX_IMAGE_BYTES } from "@atelier/shared";
import { route, parseBody, badRequest } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { rateLimit } from "@/lib/rate-limit";
import { importTargetSchema, ingestOwnFile, type ImportItemResult } from "@/lib/imports/common";
import { audit } from "@/lib/audit";

export const runtime = "nodejs";
export const maxDuration = 300;

const bodySchema = importTargetSchema.extend({
  /** Short-lived token from Google Identity Services (drive.file scope, granted to the Picker). Used once, never stored. */
  access_token: z.string().min(10).max(4096),
  files: z
    .array(z.object({ id: z.string().regex(/^[A-Za-z0-9_-]{10,200}$/), name: z.string().max(300), mimeType: z.string().max(100) }))
    .min(1)
    .max(100),
});

/**
 * Files the user picked in the Google Drive Picker. The Picker grants
 * per-file access (drive.file), so we can only read exactly what was chosen.
 */
export const POST = route(async (req) => {
  const user = await apiUser();
  const body = await parseBody(req, bodySchema);
  await assertWorkspace(user, body.workspace_id, "editor");
  await rateLimit("import", user.id);
  const results: ImportItemResult[] = [];
  for (const f of body.files) {
    if (!(ALLOWED_IMAGE_MIME as readonly string[]).includes(f.mimeType)) {
      results.push({ name: f.name, error: `Unsupported type ${f.mimeType}` });
      continue;
    }
    const res = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(f.id)}?alt=media`, {
      headers: { Authorization: `Bearer ${body.access_token}` },
      signal: AbortSignal.timeout(60_000),
    }).catch(() => null);
    if (!res || !res.ok) {
      if (res?.status === 401) throw badRequest("Google authorisation expired — pick the files again");
      results.push({ name: f.name, error: `Drive download failed (${res?.status ?? "network"})` });
      continue;
    }
    const len = Number(res.headers.get("content-length") ?? 0);
    if (len > MAX_IMAGE_BYTES) {
      results.push({ name: f.name, error: "File exceeds 20MB" });
      continue;
    }
    const buffer = Buffer.from(await res.arrayBuffer());
    results.push(
      await ingestOwnFile({
        workspaceId: body.workspace_id,
        userId: user.id,
        boardId: body.board_id,
        kind: body.kind,
        allowTraining: body.allow_ai_training,
        origin: "drive",
        name: f.name,
        buffer,
      }),
    );
  }
  await audit({ workspaceId: body.workspace_id, actorId: user.id, action: "assets.import_drive", meta: { count: results.filter((r) => r.id).length } });
  return NextResponse.json({ results });
});
