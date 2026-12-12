import { NextResponse } from "next/server";
import { route, parseBody } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { rateLimit } from "@/lib/rate-limit";
import { briefRequestSchema } from "@/lib/director/model";
import { createBrief, listBriefs } from "@/lib/director/store";

export const runtime = "nodejs";
export const maxDuration = 300;

/** Briefs the workspace has asked the director about, newest first. */
export const GET = route(async (req) => {
  const user = await apiUser();
  const workspaceId = new URL(req.url).searchParams.get("workspace_id") ?? "";
  await assertWorkspace(user, workspaceId, "viewer");
  return NextResponse.json({ briefs: await listBriefs(user.id, workspaceId) });
});

/** A short brief in, three directions out (most aligned, controlled variation, experimental), scored against the chosen profile. */
export const POST = route(async (req) => {
  const user = await apiUser();
  const body = await parseBody(req, briefRequestSchema);
  await assertWorkspace(user, body.workspace_id, "editor");
  await rateLimit("generate", user.id);
  return NextResponse.json(await createBrief(user.id, body), { status: 201 });
});
