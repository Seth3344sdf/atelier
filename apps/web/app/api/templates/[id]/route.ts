import { NextResponse } from "next/server";
import { z } from "zod";
import { route, parseBody, uuidParam } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { getTemplate, instantiateTemplate } from "@/lib/templates";
import { rateLimit } from "@/lib/rate-limit";

export const runtime = "nodejs";
type Ctx = { params: Promise<{ id: string }> };

export const GET = route<Ctx>(async (_req, { params }) => {
  const user = await apiUser();
  return NextResponse.json(await getTemplate(user.id, uuidParam((await params).id)));
});

const useSchema = z.object({ workspace_id: z.string().uuid(), name: z.string().trim().min(1).max(80).optional() });

/** Use a template: copies it into the workspace as a new moodboard. */
export const POST = route<Ctx>(async (req, { params }) => {
  const user = await apiUser();
  const templateId = uuidParam((await params).id);
  const body = await parseBody(req, useSchema);
  await assertWorkspace(user, body.workspace_id, "editor");
  await rateLimit("import", user.id);
  const out = await instantiateTemplate({ userId: user.id, workspaceId: body.workspace_id, templateId, name: body.name });
  return NextResponse.json({ board_id: out.boardId, copied: out.copied, skipped: out.skipped }, { status: 201 });
});
