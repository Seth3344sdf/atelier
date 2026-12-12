import { NextResponse } from "next/server";
import { z } from "zod";
import { route, parseBody } from "@/lib/http";
import { audit } from "@/lib/audit";
import { rateLimit } from "@/lib/rate-limit";
import { importShopifyImages, shopifyProductImages } from "@/lib/performance/integrations/sync";
import { memberFor, memberFromQuery } from "../../_shared";

export const runtime = "nodejs";
export const maxDuration = 300;

/** Product images the connected shop lists, for the person to pick from. */
export const GET = route(async (req) => {
  const { workspaceId } = await memberFromQuery(req, "editor");
  return NextResponse.json({ images: await shopifyProductImages(workspaceId) });
});

const schema = z.object({ workspace_id: z.string().uuid(), urls: z.array(z.string().url().max(2000)).min(1).max(50), confirm_ownership: z.literal(true) });

/** Import the picked images as brand-owned product photos. Requires the ownership confirmation. */
export const POST = route(async (req) => {
  const body = await parseBody(req, schema);
  const { user } = await memberFor(body.workspace_id, "editor");
  await rateLimit("import", user.id);
  const r = await importShopifyImages(user.id, body.workspace_id, body.urls);
  await audit({ workspaceId: body.workspace_id, actorId: user.id, action: "performance.shopify_images", meta: r });
  return NextResponse.json(r);
});
