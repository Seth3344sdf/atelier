import { NextResponse } from "next/server";
import { route, parseBody, uuidParam, notFound } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { asUser } from "@/lib/db";
import { withUrls, type AssetRow } from "@/lib/assets";
import { getLink, revealLinkUrl, updateLink, updateLinkSchema } from "@/lib/reviews/links";
import { isShareable } from "@/lib/reviews/eligibility";
import { listComments } from "@/lib/reviews/feedback";
import { advanceCampaign } from "@/lib/agency/approvals";

export const runtime = "nodejs";
type Ctx = { params: Promise<{ id: string }> };

/** One share link for the team: its images, every comment thread and every decision. Editors also get the link itself. */
export const GET = route<Ctx>(async (_req, { params }) => {
  const user = await apiUser();
  const id = uuidParam((await params).id);
  const link = await getLink(user.id, id);
  if (!link) throw notFound("Link not found");
  const { role } = await assertWorkspace(user, link.workspace_id, "viewer");
  const ids = [...new Set([...link.asset_ids, ...Object.values(link.replaces)])];
  const { assets, decisions, parent, campaign } = await asUser(user.id, async (tx) => {
    const rows = ids.length
      ? await tx<Pick<AssetRow, "id" | "storage_path" | "thumb_path" | "hotlink_url" | "width" | "height" | "status" | "license">[]>`
          select id, storage_path, thumb_path, hotlink_url, width, height, status, license from assets where id = any(${ids}::uuid[])`
      : [];
    const d = await tx<{ id: string; asset_id: string; decision: string; reason: string | null; actor_kind: string; actor_user_id: string | null; actor_name: string; created_at: Date }[]>`
      select id, asset_id, decision, reason, actor_kind, actor_user_id, actor_name, created_at from creative_decisions where link_id = ${id} order by created_at`;
    const [p] = link.parent_link_id ? await tx<{ id: string; title: string; round: number }[]>`select id, title, round from review_links where id = ${link.parent_link_id}` : [];
    const [c] = link.campaign_id ? await tx<{ id: string; name: string }[]>`select id, name from campaigns where id = ${link.campaign_id}` : [];
    return { assets: await withUrls(rows), decisions: d, parent: p ?? null, campaign: c ?? null };
  });
  const byId = new Map(assets.map((a) => [a.id, a]));
  const comments = await listComments(user.id, { workspaceId: link.workspace_id, linkId: id, assetIds: link.asset_ids });
  const { payload, ...rest } = link;
  const { logo_asset_id: _l, ...document } = payload;
  return NextResponse.json({
    link: { ...rest, document: link.kind === "review" ? null : document },
    url: role !== "viewer" && link.status === "live" ? await revealLinkUrl(link.workspace_id, id) : null,
    images: link.asset_ids.map((assetId, key) => {
      const a = byId.get(assetId);
      const prevId = link.replaces[assetId];
      const prev = prevId ? byId.get(prevId) : undefined;
      return {
        key, asset_id: assetId, url: a?.url ?? null, thumb_url: a?.thumb_url ?? null, width: a?.width ?? null, height: a?.height ?? null,
        available: isShareable(a), previous_url: prev && isShareable(prev) ? prev.url : null,
      };
    }),
    comments,
    decisions,
    parent,
    campaign,
    can_edit: role !== "viewer",
  });
});

/** Revoke, extend, change what reviewers may do, or set / remove the passcode. Editors only. */
export const PATCH = route<Ctx>(async (req, { params }) => {
  const user = await apiUser();
  const id = uuidParam((await params).id);
  const body = await parseBody(req, updateLinkSchema);
  const link = await getLink(user.id, id);
  if (!link) throw notFound("Link not found");
  await assertWorkspace(user, link.workspace_id, "editor");
  await updateLink(user.id, link.workspace_id, id, body);
  if (link.campaign_id && body.revoke) await advanceCampaign(link.campaign_id);
  return NextResponse.json({ ok: true });
});
