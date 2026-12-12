import { NextResponse } from "next/server";
import { z } from "zod";
import { uuid } from "@atelier/shared";
import { route, parseBody } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { rateLimit } from "@/lib/rate-limit";
import { whyPanel } from "@/lib/editor/why";

export const runtime = "nodejs";
export const maxDuration = 120;

const schema = z.object({ workspace_id: uuid, asset_id: uuid, taste_track_id: uuid.nullable().optional() });

/** Why an image does or does not fit the taste: the rule it strains, defects found, and one edit that would fix it. */
export const POST = route(async (req) => {
  const user = await apiUser();
  const body = await parseBody(req, schema);
  await assertWorkspace(user, body.workspace_id, "viewer");
  await rateLimit("default", user.id);
  return NextResponse.json(await whyPanel(user.id, { workspaceId: body.workspace_id, assetId: body.asset_id, trackId: body.taste_track_id }));
});
