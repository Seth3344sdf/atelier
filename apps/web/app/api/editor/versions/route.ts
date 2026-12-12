import { NextResponse } from "next/server";
import { z } from "zod";
import { uuid } from "@atelier/shared";
import { route, parseBody } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { acceptVersion, discardVersion } from "@/lib/editor/versions";

export const runtime = "nodejs";

const schema = z.object({
  workspace_id: uuid,
  version_id: uuid.optional(),
  asset_id: uuid.optional(),
  action: z.enum(["accept", "discard"]),
  how: z.enum(["keep", "export", "continue"]).default("keep"),
}).refine((v) => v.version_id || (v.action === "accept" && v.asset_id), { message: "version_id required" });

/** Keep an edit (teaches the taste profile once: `edit_accept`) or discard it (teaches nothing). */
export const POST = route(async (req) => {
  const user = await apiUser();
  const body = await parseBody(req, schema);
  await assertWorkspace(user, body.workspace_id, "editor");
  if (body.action === "discard") {
    await discardVersion(user.id, body.workspace_id, body.version_id!);
    return NextResponse.json({ ok: true, discarded: true });
  }
  const r = await acceptVersion({ workspaceId: body.workspace_id, versionId: body.version_id, assetId: body.asset_id, userId: user.id, how: body.how });
  return NextResponse.json({ ok: true, ...r });
});
