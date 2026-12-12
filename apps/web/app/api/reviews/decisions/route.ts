import { NextResponse } from "next/server";
import { route, parseBody } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { rateLimit } from "@/lib/rate-limit";
import { asUser } from "@/lib/db";
import { withUrls, type AssetRow } from "@/lib/assets";
import { addTeamDecision, decisionHistory, historyQuerySchema, teamDecisionSchema } from "@/lib/reviews/feedback";

export const runtime = "nodejs";

/** Approved and rejected creative history: every decision, who made it, when, and why. Filters: who, decision, campaign_id, from, to. */
export const GET = route(async (req) => {
  const user = await apiUser();
  const q = historyQuerySchema.parse(Object.fromEntries(new URL(req.url).searchParams));
  await assertWorkspace(user, q.workspace_id, "viewer");
  const { entries, totals } = await decisionHistory(user.id, q);
  const ids = [...new Set(entries.map((e) => e.asset_id))];
  const assets = ids.length
    ? await asUser(user.id, async (tx) => withUrls(await tx<Pick<AssetRow, "id" | "storage_path" | "thumb_path" | "hotlink_url">[]>`
        select id, storage_path, thumb_path, hotlink_url from assets where id = any(${ids}::uuid[]) and status = 'active'`))
    : [];
  const thumb = new Map(assets.map((a) => [a.id, a.thumb_url]));
  const campaigns = await asUser(user.id, (tx) => tx<{ id: string; name: string }[]>`select id, name from campaigns where workspace_id = ${q.workspace_id} order by created_at desc limit 100`);
  return NextResponse.json({ entries: entries.map((e) => ({ ...e, thumb_url: thumb.get(e.asset_id) ?? null })), totals, campaigns });
});

/** A team member records a decision on an image, in a review or on its own. Any member may decide as themselves. */
export const POST = route(async (req) => {
  const user = await apiUser();
  const body = await parseBody(req, teamDecisionSchema);
  await assertWorkspace(user, body.workspace_id, "viewer");
  await rateLimit("default", user.id);
  return NextResponse.json({ decision: await addTeamDecision(user.id, body) }, { status: 201 });
});
