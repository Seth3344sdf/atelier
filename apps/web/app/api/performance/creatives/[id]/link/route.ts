import { NextResponse } from "next/server";
import { route, parseBody, notFound, uuidParam } from "@/lib/http";
import { audit } from "@/lib/audit";
import { linkSchema } from "@/lib/performance/schemas";
import { setLink } from "@/lib/performance/repo";
import { memberFor } from "../../../_shared";

export const runtime = "nodejs";
type Ctx = { params: Promise<{ id: string }> };

/** Link an ad to a library image by hand, or unlink it (asset_id: null). */
export const POST = route<Ctx>(async (req, { params }) => {
  const id = uuidParam((await params).id);
  const body = await parseBody(req, linkSchema);
  const { user } = await memberFor(body.workspace_id, "editor");
  if (!(await setLink(user.id, body.workspace_id, id, body.asset_id))) throw notFound("Creative or image not found");
  await audit({ workspaceId: body.workspace_id, actorId: user.id, action: body.asset_id ? "performance.link" : "performance.unlink", targetId: id, meta: { asset_id: body.asset_id } });
  return NextResponse.json({ ok: true });
});
