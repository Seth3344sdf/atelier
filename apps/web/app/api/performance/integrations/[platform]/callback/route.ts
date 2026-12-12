import { NextResponse } from "next/server";
import { route, notFound } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { audit } from "@/lib/audit";
import { env } from "@/lib/env";
import { completeConnection, isIntegrationPlatform, openState } from "@/lib/performance/integrations/sync";
import { verifyShopifyHmac } from "@/lib/performance/integrations/shopify";

export const runtime = "nodejs";
type Ctx = { params: Promise<{ platform: string }> };

/** OAuth redirect target. The sealed state ties the answer to the signed-in owner who started it. */
export const GET = route<Ctx>(async (req, { params }) => {
  const platform = (await params).platform;
  if (!isIntegrationPlatform(platform)) throw notFound();
  const user = await apiUser();
  const q = new URL(req.url).searchParams;
  const state = openState(q.get("state") ?? "", platform, user.id);
  const back = (slug: string, result: string) => NextResponse.redirect(`${env().APP_URL}/w/${slug}/performance/import?connect=${platform}&result=${result}`);
  if (!state) return NextResponse.redirect(`${env().APP_URL}/app`);
  await assertWorkspace(user, state.workspaceId, "owner");
  // TikTok returns the code as auth_code.
  const code = q.get("code") ?? q.get("auth_code");
  if (!code || q.get("error")) return back(state.workspaceSlug, "cancelled");
  if (platform === "shopify" && (!verifyShopifyHmac(q, env().SHOPIFY_CLIENT_SECRET ?? "") || q.get("shop") !== state.shop)) return back(state.workspaceSlug, "failed");
  try {
    await completeConnection(state, code);
  } catch (e) {
    console.warn(`[performance] ${platform} connection failed:`, e instanceof Error ? e.message : e);
    return back(state.workspaceSlug, "failed");
  }
  await audit({ workspaceId: state.workspaceId, actorId: user.id, action: "performance.connect", meta: { platform, manage: Boolean(state.manage) } });
  return back(state.workspaceSlug, "connected");
});
