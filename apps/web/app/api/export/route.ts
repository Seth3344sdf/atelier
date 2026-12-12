import { NextResponse } from "next/server";
import { exportRequestSchema } from "@atelier/shared";
import { route, parseBody } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { rateLimit } from "@/lib/rate-limit";
import { startExport, expandPresets } from "@/lib/export-pipeline";
import { audit } from "@/lib/audit";
import { assertCanExport } from "@/lib/agency/policies";

export const runtime = "nodejs";

/**
 * Resize/crop/expand images to platform sizes, optionally with a logo/text
 * overlay, into a ZIP named brand_campaign_preset_WxH.ext. Poll /api/exports/:id.
 */
export const POST = route(async (req) => {
  const user = await apiUser();
  const body = await parseBody(req, exportRequestSchema);
  await assertWorkspace(user, body.workspace_id, "editor");
  await assertCanExport(body.workspace_id, user.id); // "who can export" covers exports outside campaigns too
  await rateLimit("export", user.id);
  const { exportId } = await startExport(user.id, body);
  await audit({ workspaceId: body.workspace_id, actorId: user.id, action: "export.start", targetId: exportId, meta: { assets: body.asset_ids.length, presets: expandPresets(body).length } });
  return NextResponse.json({ id: exportId }, { status: 202 });
});
