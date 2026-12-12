import { NextResponse } from "next/server";
import { route, notFound, badRequest } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { rateLimit } from "@/lib/rate-limit";
import { listWorkspaces } from "@/lib/workspace";
import { openAsBoard } from "@/lib/dna/board";
import { canView, readOwner, sessionByToken } from "@/lib/dna/sessions";

export const runtime = "nodejs";
export const maxDuration = 120;
type Ctx = { params: Promise<{ token: string }> };

/** Open the moodboard as a board in your workspace: copies its public-domain images into your library with their licences. */
export const POST = route<Ctx>(async (_req, { params }) => {
  const user = await apiUser();
  await rateLimit("import", user.id);
  const session = await sessionByToken((await params).token);
  if (!session?.result || !canView(session, await readOwner(), user)) throw notFound("Result not found");
  const ws = (session.workspace_id && (await listWorkspaces(user.id)).find((w) => w.id === session.workspace_id && w.role !== "viewer"))
    || (await listWorkspaces(user.id)).find((w) => w.role !== "viewer");
  if (!ws) throw badRequest("You need a workspace you can edit");
  const out = await openAsBoard({ workspaceId: ws.id, userId: user.id, name: session.result.name, imageIds: session.result.moodboard });
  return NextResponse.json({ board_id: out.boardId, workspace_slug: ws.slug, images: out.assets }, { status: 201 });
});
