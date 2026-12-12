import { NextResponse } from "next/server";
import { route, badRequest, notFound, uuidParam } from "@/lib/http";
import { estimateForAsset } from "@/lib/performance/service";
import { memberFromQuery } from "../_shared";

export const runtime = "nodejs";

/** Likely CTR range for a library image, or progress toward the evidence threshold. */
export const GET = route(async (req) => {
  const { user, workspaceId, params } = await memberFromQuery(req);
  const assetId = params.get("asset_id");
  if (!assetId) throw badRequest("asset_id required");
  const r = await estimateForAsset(user.id, workspaceId, uuidParam(assetId));
  if (!r) throw notFound("Image not found");
  return NextResponse.json(r);
});
