import { NextResponse } from "next/server";
import { MAX_IMAGE_BYTES, MAX_ZIP_BYTES } from "@atelier/shared";
import { route, parseForm, badRequest, uuidParam } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { rateLimit } from "@/lib/rate-limit";
import { addPastCampaign, listPastCampaigns, removePastCampaign } from "@/lib/agency/past-campaigns";

export const runtime = "nodejs";
export const maxDuration = 300;

export const GET = route(async (req) => {
  const user = await apiUser();
  const workspaceId = new URL(req.url).searchParams.get("workspace_id");
  if (!workspaceId) throw badRequest("workspace_id required");
  await assertWorkspace(user, workspaceId, "viewer");
  return NextResponse.json({ past_campaigns: await listPastCampaigns(user.id, workspaceId) });
});

/**
 * "Add a past campaign". Form fields: workspace_id, name, ran_on? (YYYY-MM-DD), results_note?,
 * files[] (images) and/or zip (one .zip of images). The brand's own work only.
 */
export const POST = route(async (req) => {
  const user = await apiUser();
  const form = await parseForm(req);
  const workspaceId = String(form.get("workspace_id") ?? "");
  await assertWorkspace(user, workspaceId, "editor");
  await rateLimit("import", user.id);
  const files = form.getAll("files").filter((f): f is File => f instanceof File && f.size > 0);
  for (const f of files) if (f.size > MAX_IMAGE_BYTES) throw badRequest(`${f.name} exceeds 20MB`);
  const zip = form.get("zip");
  if (zip instanceof File && zip.size > MAX_ZIP_BYTES) throw badRequest("ZIP exceeds 500MB");
  const out = await addPastCampaign(user.id, {
    workspaceId,
    name: String(form.get("name") ?? ""),
    ranOn: (form.get("ran_on") as string | null) || null,
    resultsNote: (form.get("results_note") as string | null) || null,
    files: await Promise.all(files.map(async (f) => ({ name: f.name, data: Buffer.from(await f.arrayBuffer()) }))),
    zip: zip instanceof File && zip.size > 0 ? { name: zip.name, data: Buffer.from(await zip.arrayBuffer()) } : null,
  });
  return NextResponse.json(out, { status: 201 });
});

export const DELETE = route(async (req) => {
  const user = await apiUser();
  const sp = new URL(req.url).searchParams;
  const workspaceId = sp.get("workspace_id");
  if (!workspaceId) throw badRequest("workspace_id required");
  await assertWorkspace(user, workspaceId, "editor");
  await removePastCampaign(user.id, workspaceId, uuidParam(sp.get("id") ?? undefined));
  return NextResponse.json({ ok: true });
});
