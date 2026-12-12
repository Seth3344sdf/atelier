import { NextResponse } from "next/server";
import { route, notFound } from "@/lib/http";
import { connectUrl, isIntegrationPlatform } from "@/lib/performance/integrations/sync";
import { memberFromQuery } from "../../../_shared";

export const runtime = "nodejs";
type Ctx = { params: Promise<{ platform: string }> };

/** Start OAuth: returns the platform's consent URL (503 when the server has no keys for it). Owner only. */
export const GET = route<Ctx>(async (req, { params }) => {
  const platform = (await params).platform;
  if (!isIntegrationPlatform(platform)) throw notFound();
  const { user, workspaceId, ws, params: q } = await memberFromQuery(req, "owner");
  const url = connectUrl({ platform, workspaceId, workspaceSlug: ws.slug, userId: user.id, shop: q.get("shop"), manage: q.get("manage") === "1" });
  return NextResponse.json({ url });
});
