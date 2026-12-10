import { NextResponse } from "next/server";
import { brandKitUpdateSchema, uuid } from "@atelier/shared";
import { route, parseBody, badRequest } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { getBrandKit, updateBrandKit } from "@/lib/brand-kit";
import { workspaceSeedMeter } from "@/lib/concierge";
import { maybeQueueTasteRebuild } from "@/lib/processing";
import { audit } from "@/lib/audit";

export const runtime = "nodejs";

export const GET = route(async (req) => {
  const user = await apiUser();
  const workspaceId = new URL(req.url).searchParams.get("workspace_id") ?? "";
  await assertWorkspace(user, workspaceId, "viewer");
  const [kit, meter] = await Promise.all([getBrandKit(user.id, workspaceId), workspaceSeedMeter(workspaceId)]);
  return NextResponse.json({ ...kit, seed: meter });
});

const patchSchema = brandKitUpdateSchema.extend({ workspace_id: uuid });

export const PATCH = route(async (req) => {
  const user = await apiUser();
  const { workspace_id, ...patch } = await parseBody(req, patchSchema);
  await assertWorkspace(user, workspace_id, "editor");
  if (Object.keys(patch).length === 0) throw badRequest("Nothing to update");
  await updateBrandKit(user.id, workspace_id, patch);
  await audit({ workspaceId: workspace_id, actorId: user.id, action: "brand_kit.update", meta: { fields: Object.keys(patch) } });
  // Kit colours/fonts/never-examples feed the taste profile.
  if (patch.colors || patch.fonts || patch.never_example_asset_ids || patch.dont_list) await maybeQueueTasteRebuild(workspace_id, "brand_kit");
  return NextResponse.json({ ok: true });
});
