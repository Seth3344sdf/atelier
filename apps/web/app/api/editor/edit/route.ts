import { NextResponse } from "next/server";
import { route, parseBody } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { rateLimit } from "@/lib/rate-limit";
import { audit } from "@/lib/audit";
import { editRequestSchema, startEdit } from "@/lib/editor/edit";

export const runtime = "nodejs";
export const maxDuration = 120;

/**
 * One edit of one image: a typed instruction (turned into structured operations) or a direct tool
 * (`ops`). Local steps return the new version at once (`status: "done"`, no credit); anything else
 * returns a generation to poll (`status: "queued"`), with the credits it reserved.
 */
export const POST = route(async (req) => {
  const user = await apiUser();
  const body = await parseBody(req, editRequestSchema);
  await assertWorkspace(user, body.workspace_id, "editor");
  await rateLimit("generate", user.id);
  const key = req.headers.get("idempotency-key");
  const r = await startEdit(user.id, { ...body, idempotency_key: body.idempotency_key ?? (key && /^[\w.:-]{8,120}$/.test(key) ? key : undefined) });
  await audit({ workspaceId: body.workspace_id, actorId: user.id, action: "editor.edit", targetId: body.asset_id, meta: { ops: r.ops.map((o) => o.type), source: r.source, credits: r.credits } });
  return NextResponse.json(r, { status: r.status === "queued" ? 202 : 200 });
});
