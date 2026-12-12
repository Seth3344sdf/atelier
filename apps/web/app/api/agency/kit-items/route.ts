import { NextResponse } from "next/server";
import { z } from "zod";
import { MAX_IMAGE_BYTES } from "@atelier/shared";
import { route, parseForm, badRequest, uuidParam } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { rateLimit } from "@/lib/rate-limit";
import { addGuideline, addKitImage, KIT_ITEM_KINDS, listKitItems, removeKitItem } from "@/lib/agency/kit-items";

export const runtime = "nodejs";
export const maxDuration = 300;
const MAX_GUIDELINE_BYTES = 15 * 1024 * 1024;

/** Extra brand kit files, newest first. */
export const GET = route(async (req) => {
  const user = await apiUser();
  const workspaceId = new URL(req.url).searchParams.get("workspace_id");
  if (!workspaceId) throw badRequest("workspace_id required");
  await assertWorkspace(user, workspaceId, "viewer");
  return NextResponse.json({ items: await listKitItems(user.id, workspaceId) });
});

/**
 * Add files to the brand kit. Form fields: workspace_id, kind, files[] (images), or for
 * kind=guideline one `file` (PDF, .txt, .md) or `text` (pasted). All are the brand's own files.
 */
export const POST = route(async (req) => {
  const user = await apiUser();
  const form = await parseForm(req);
  const workspaceId = String(form.get("workspace_id") ?? "");
  await assertWorkspace(user, workspaceId, "editor");
  await rateLimit("upload", user.id);
  const kind = z.enum(KIT_ITEM_KINDS).parse(form.get("kind"));
  if (kind === "guideline") {
    const file = form.get("file");
    const text = form.get("text");
    if (file instanceof File) {
      if (file.size > MAX_GUIDELINE_BYTES) throw badRequest("Guideline files can be up to 15MB");
      const r = await addGuideline(user.id, workspaceId, { file: { name: file.name, mime: file.type, data: Buffer.from(await file.arrayBuffer()) } });
      return NextResponse.json({ added: [r], failed: [] }, { status: 201 });
    }
    const r = await addGuideline(user.id, workspaceId, { pastedText: typeof text === "string" ? text : "", name: String(form.get("name") ?? "Pasted guideline") });
    return NextResponse.json({ added: [r], failed: [] }, { status: 201 });
  }
  const files = form.getAll("files").filter((f): f is File => f instanceof File);
  if (files.length === 0) throw badRequest("No files");
  if (files.length > 20) throw badRequest("Add up to 20 files at once");
  const added: { id: string; asset_id: string; warning?: string }[] = [];
  const failed: { name: string; error: string }[] = [];
  for (const f of files) {
    if (f.size > MAX_IMAGE_BYTES) {
      failed.push({ name: f.name, error: "File exceeds 20MB" });
      continue;
    }
    try {
      added.push(await addKitImage(user.id, workspaceId, kind, { name: f.name, data: Buffer.from(await f.arrayBuffer()) }));
    } catch (e) {
      failed.push({ name: f.name, error: e instanceof Error ? e.message : "Could not add this file" });
    }
  }
  return NextResponse.json({ added, failed }, { status: added.length ? 201 : 400 });
});

export const DELETE = route(async (req) => {
  const user = await apiUser();
  const sp = new URL(req.url).searchParams;
  const workspaceId = sp.get("workspace_id");
  if (!workspaceId) throw badRequest("workspace_id required");
  await assertWorkspace(user, workspaceId, "editor");
  await removeKitItem(user.id, workspaceId, uuidParam(sp.get("id") ?? undefined));
  return NextResponse.json({ ok: true });
});
