import { NextResponse } from "next/server";
import { route, parseBody, notFound, uuidParam } from "@/lib/http";
import { workspaceOnly } from "@/lib/performance/schemas";
import { variationProposals } from "@/lib/performance/service";
import { memberFor, memberFromQuery } from "../../../_shared";

export const runtime = "nodejs";
export const maxDuration = 120;
type Ctx = { params: Promise<{ id: string }> };

/** Proposals already written for this creative, or the basic local ones. Never calls Claude. */
export const GET = route<Ctx>(async (req, { params }) => {
  const id = uuidParam((await params).id);
  const { user, workspaceId } = await memberFromQuery(req);
  const r = await variationProposals(user.id, workspaceId, id, { generate: false });
  if (!r) throw notFound("Creative not found");
  return NextResponse.json(r);
});

/** Write three proposals (Claude, or the local templates) and keep them. */
export const POST = route<Ctx>(async (req, { params }) => {
  const id = uuidParam((await params).id);
  const body = await parseBody(req, workspaceOnly);
  const { user } = await memberFor(body.workspace_id, "editor");
  const r = await variationProposals(user.id, body.workspace_id, id, { generate: true });
  if (!r) throw notFound("Creative not found");
  return NextResponse.json(r);
});
