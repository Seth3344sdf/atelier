import { NextResponse } from "next/server";
import { route, parseBody, badRequest } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { rateLimit } from "@/lib/rate-limit";
import { asUser } from "@/lib/db";
import { withUrls, type AssetRow } from "@/lib/assets";
import { createLink, createLinkSchema, listLinks } from "@/lib/reviews/links";
import { advanceCampaign } from "@/lib/agency/approvals";
import { getPolicies } from "@/lib/agency/policies";

export const runtime = "nodejs";

/** Share links of a workspace (review links, briefs, presentations), newest first. ?campaign_id= narrows to one campaign. */
export const GET = route(async (req) => {
  const user = await apiUser();
  const sp = new URL(req.url).searchParams;
  const workspaceId = sp.get("workspace_id");
  if (!workspaceId) throw badRequest("workspace_id required");
  await assertWorkspace(user, workspaceId, "viewer");
  const links = await listLinks(user.id, workspaceId, { campaignId: sp.get("campaign_id") });
  const ids = [...new Set(links.flatMap((l) => l.cover_ids))];
  const covers = ids.length
    ? await asUser(user.id, async (tx) => withUrls(await tx<Pick<AssetRow, "id" | "storage_path" | "thumb_path" | "hotlink_url">[]>`
        select id, storage_path, thumb_path, hotlink_url from assets where id = any(${ids}::uuid[]) and status = 'active'`))
    : [];
  const thumb = new Map(covers.map((c) => [c.id, c.thumb_url]));
  const policies = await getPolicies(workspaceId);
  return NextResponse.json({
    links: links.map(({ cover_ids, ...l }) => ({ ...l, image_count: l.asset_ids.length, cover_urls: cover_ids.map((id) => thumb.get(id)).filter(Boolean) })),
    policy: { link_expiry_max_days: policies.link_expiry_max_days, passcode_required: policies.passcode_required },
  });
});

/**
 * Create a client review link from a selection of images. Refused (422) when any image is a saved
 * third-party image or hotlinked stock: those never leave the workspace.
 */
export const POST = route(async (req) => {
  const user = await apiUser();
  const body = await parseBody(req, createLinkSchema);
  await assertWorkspace(user, body.workspace_id, "editor");
  await rateLimit("invite", user.id);
  const link = await createLink(user.id, body);
  // A live review link is what "client review" waits on.
  if (body.campaign_id) await advanceCampaign(body.campaign_id);
  return NextResponse.json(link, { status: 201 });
});
