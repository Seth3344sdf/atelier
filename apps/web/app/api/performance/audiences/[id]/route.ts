import { NextResponse } from "next/server";
import { route, parseBody, uuidParam } from "@/lib/http";
import { audienceUpdateSchema } from "@/lib/performance/schemas";
import { deleteAudience, updateAudience } from "@/lib/performance/actions";
import { memberFor, memberFromQuery } from "../../_shared";

export const runtime = "nodejs";
type Ctx = { params: Promise<{ id: string }> };

export const PATCH = route<Ctx>(async (req, { params }) => {
  const id = uuidParam((await params).id);
  const body = await parseBody(req, audienceUpdateSchema);
  const { user } = await memberFor(body.workspace_id, "editor");
  await updateAudience(user.id, body.workspace_id, id, body.notes);
  return NextResponse.json({ ok: true });
});

/** Removes the segment and its notes; imported results keep their audience label. */
export const DELETE = route<Ctx>(async (req, { params }) => {
  const id = uuidParam((await params).id);
  const { user, workspaceId } = await memberFromQuery(req, "editor");
  await deleteAudience(user.id, workspaceId, id);
  return NextResponse.json({ ok: true });
});
