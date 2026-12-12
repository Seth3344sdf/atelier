import { NextResponse } from "next/server";
import { z } from "zod";
import { uuid } from "@atelier/shared";
import { route, parseBody, badRequest, uuidParam } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { rateLimit } from "@/lib/rate-limit";
import { audit } from "@/lib/audit";
import { boxSchema } from "@/lib/editor/ops";
import { createLayer, removeLayer, stampVersion } from "@/lib/editor/protect";

export const runtime = "nodejs";
export const maxDuration = 120;

const schema = z.object({ workspace_id: uuid, asset_id: uuid, kind: z.enum(["product", "logo"]), box: boxSchema.optional() });

/**
 * Protect the product (cut out of the original image) or add the logo (the original file) as a
 * locked layer. From then on every edit of this image has the layer composited back and verified.
 */
export const POST = route(async (req) => {
  const user = await apiUser();
  const body = await parseBody(req, schema);
  await assertWorkspace(user, body.workspace_id, "editor");
  await rateLimit("generate", user.id);
  const layer = await createLayer(user.id, { workspaceId: body.workspace_id, assetId: body.asset_id, kind: body.kind, box: body.box });
  await audit({ workspaceId: body.workspace_id, actorId: user.id, action: "editor.protect", targetId: layer.root_asset_id, meta: { kind: body.kind, pixels: layer.opaque_pixels } });
  // The logo is new pixels, so it gets a version straight away; the product is already in the picture.
  const stamped = body.kind === "logo" ? await stampVersion(user.id, body.workspace_id, body.asset_id, "Logo added") : null;
  return NextResponse.json({ ...layer, version_asset_id: stamped?.asset_id ?? null }, { status: 201 });
});

export const DELETE = route(async (req) => {
  const user = await apiUser();
  const p = new URL(req.url).searchParams;
  const workspaceId = p.get("workspace_id");
  if (!workspaceId) throw badRequest("workspace_id required");
  await assertWorkspace(user, workspaceId, "editor");
  await removeLayer(user.id, workspaceId, uuidParam(p.get("id") ?? undefined));
  return NextResponse.json({ ok: true });
});

