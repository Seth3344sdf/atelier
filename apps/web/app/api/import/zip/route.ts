import { NextResponse } from "next/server";
import { MAX_ZIP_BYTES } from "@atelier/shared";
import { route, badRequest, parseForm } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { rateLimit } from "@/lib/rate-limit";
import { readZipImages } from "@/lib/imports/zip";
import { importKindSchema, ingestOwnFile, type ImportItemResult } from "@/lib/imports/common";
import { audit } from "@/lib/audit";

export const runtime = "nodejs";
export const maxDuration = 300;

/**
 * Import a ZIP the user exported themselves (e.g. a Cosmos Premium export,
 * an Are.na channel download, or a folder of their own work). Nothing is
 * fetched from the web: only files inside the ZIP become assets. A JSON/CSV
 * manifest inside the ZIP, if present, supplies source links.
 */
export const POST = route(async (req) => {
  const user = await apiUser();
  const form = await parseForm(req);
  const workspaceId = String(form.get("workspace_id") ?? "");
  await assertWorkspace(user, workspaceId, "editor");
  await rateLimit("import", user.id);
  const kind = importKindSchema.parse(form.get("kind") ?? undefined);
  const allowTraining = form.get("allow_ai_training") === "true" && kind !== "inspiration";
  const boardId = (form.get("board_id") as string | null) || null;
  const file = form.get("file");
  if (!(file instanceof File)) throw badRequest("Attach a .zip file");
  if (file.size > MAX_ZIP_BYTES) throw badRequest("ZIP exceeds 500MB");
  if (!/\.zip$/i.test(file.name) && file.type && !/zip/.test(file.type)) throw badRequest("Not a ZIP file");

  let parsed;
  try {
    parsed = await readZipImages(Buffer.from(await file.arrayBuffer()));
  } catch (e) {
    throw badRequest(e instanceof Error ? `Could not read ZIP: ${e.message}` : "Could not read ZIP");
  }
  const results: ImportItemResult[] = parsed.skipped.map((s) => ({ name: s.name, error: s.reason }));
  for (const img of parsed.images) {
    results.push(
      await ingestOwnFile({
        workspaceId,
        userId: user.id,
        boardId,
        kind,
        allowTraining,
        origin: "zip_import",
        name: img.name,
        buffer: img.buffer,
        sourceUrl: img.meta.sourceUrl,
        sourcePageUrl: img.meta.sourcePageUrl,
        title: img.meta.title,
        tags: img.meta.tags,
      }),
    );
  }
  const imported = results.filter((r) => r.id && !r.duplicate).length;
  await audit({ workspaceId, actorId: user.id, action: "assets.import_zip", meta: { file: file.name, imported, total: results.length } });
  return NextResponse.json({ imported, duplicates: results.filter((r) => r.duplicate).length, failed: results.filter((r) => r.error).length, results });
});
