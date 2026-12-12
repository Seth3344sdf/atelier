import { NextResponse } from "next/server";
import { route, parseBody, badRequest } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { rateLimit } from "@/lib/rate-limit";
import { listProducts, listProductShoots, productShotCredits, productShotSchema, startProductShoot, PRODUCT_SCENES, PRODUCT_SHOT_DRAFTS, PRODUCT_PROTECTION_AVAILABLE } from "@/lib/agency/product-shots";

export const runtime = "nodejs";
export const maxDuration = 300;

/** The workspace's product images (with the count), recent product shoots, the scenes and what a shoot costs. */
export const GET = route(async (req) => {
  const user = await apiUser();
  const workspaceId = new URL(req.url).searchParams.get("workspace_id");
  if (!workspaceId) throw badRequest("workspace_id required");
  await assertWorkspace(user, workspaceId, "viewer");
  const [products, shoots] = await Promise.all([listProducts(user.id, workspaceId), listProductShoots(user.id, workspaceId)]);
  return NextResponse.json({
    products, shoots,
    scenes: Object.entries(PRODUCT_SCENES).map(([id, s]) => ({ id, label: s.label })),
    drafts: PRODUCT_SHOT_DRAFTS, credits: productShotCredits(), pixel_protection: PRODUCT_PROTECTION_AVAILABLE,
  });
});

/** Start a product shoot: four drafts from one product image across the chosen scenes. */
export const POST = route(async (req) => {
  const user = await apiUser();
  const body = await parseBody(req, productShotSchema);
  await assertWorkspace(user, body.workspace_id, "editor");
  await rateLimit("generate", user.id);
  return NextResponse.json(await startProductShoot(user.id, body), { status: 202 });
});
