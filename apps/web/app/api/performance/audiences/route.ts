import { NextResponse } from "next/server";
import { route, parseBody } from "@/lib/http";
import { audienceSchema } from "@/lib/performance/schemas";
import { listAudiences, saveAudience } from "@/lib/performance/actions";
import { memberFor, memberFromQuery } from "../_shared";

export const runtime = "nodejs";

export const GET = route(async (req) => {
  const { user, workspaceId } = await memberFromQuery(req);
  return NextResponse.json({ audiences: await listAudiences(user.id, workspaceId) });
});

export const POST = route(async (req) => {
  const body = await parseBody(req, audienceSchema);
  const { user } = await memberFor(body.workspace_id, "editor");
  return NextResponse.json({ id: await saveAudience(user.id, body.workspace_id, body.name, body.notes) }, { status: 201 });
});
