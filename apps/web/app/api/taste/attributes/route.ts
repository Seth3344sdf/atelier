import { NextResponse } from "next/server";
import { z } from "zod";
import { uuid } from "@atelier/shared";
import { route, parseBody, badRequest } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { attributesFor, correctAttribute } from "@/lib/taste/insights";
import { ATTRIBUTE_KEYS } from "@/lib/taste/features";

export const runtime = "nodejs";

/** What Atelier reads in one image: each attribute with its confidence, the model that produced it, and any correction. */
export const GET = route(async (req) => {
  const user = await apiUser();
  const p = new URL(req.url).searchParams;
  const workspaceId = p.get("workspace_id") ?? "";
  await assertWorkspace(user, workspaceId, "viewer");
  const assetId = p.get("asset_id");
  if (!uuid.safeParse(assetId).success) throw badRequest("asset_id is not valid");
  return NextResponse.json({ attributes: await attributesFor(user.id, workspaceId, assetId!) });
});

const schema = z.object({ workspace_id: uuid, asset_id: uuid, key: z.enum(ATTRIBUTE_KEYS), value: z.string().max(260) });

/** Correct one attribute. The model's reading is kept beside it; the correction is what learning uses from then on. */
export const PUT = route(async (req) => {
  const user = await apiUser();
  const body = await parseBody(req, schema);
  await assertWorkspace(user, body.workspace_id, "editor");
  return NextResponse.json({ attributes: await correctAttribute({ userId: user.id, workspaceId: body.workspace_id, assetId: body.asset_id, key: body.key, value: body.value }) });
});
