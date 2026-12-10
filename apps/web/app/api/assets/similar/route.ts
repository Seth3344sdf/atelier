import { NextResponse } from "next/server";
import { route, badRequest } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { similarAssets } from "@/lib/library";
import { embeddingProvider } from "@/lib/providers/embedding";

export const GET = route(async (req) => {
  const user = await apiUser();
  const p = new URL(req.url).searchParams;
  const workspaceId = p.get("workspace_id");
  if (!workspaceId) throw badRequest("workspace_id required");
  await assertWorkspace(user, workspaceId, "viewer");
  const assetId = p.get("asset_id") ?? undefined;
  const text = p.get("q") ?? undefined;
  if (!assetId && !text) throw badRequest("asset_id or q required");
  const items = await similarAssets(user.id, workspaceId, { assetId, text, k: Number(p.get("k") ?? 24) });
  return NextResponse.json({ items, textSearch: Boolean(text) && embeddingProvider().supportsText });
});
