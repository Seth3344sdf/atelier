import { NextResponse } from "next/server";
import { route, parseBody, uuidParam, notFound } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { rateLimit } from "@/lib/rate-limit";
import { briefActionSchema } from "@/lib/director/model";
import { deleteBrief, extendBrief, getBrief } from "@/lib/director/store";

export const runtime = "nodejs";
export const maxDuration = 300;
type Ctx = { params: Promise<{ id: string }> };

export const GET = route<Ctx>(async (_req, { params }) => {
  const user = await apiUser();
  const brief = await getBrief(user.id, uuidParam((await params).id));
  if (!brief) throw notFound("Brief not found");
  return NextResponse.json(brief);
});

/** "Three more, different from these" or "Push this one further". */
export const POST = route<Ctx>(async (req, { params }) => {
  const user = await apiUser();
  const id = uuidParam((await params).id);
  const body = await parseBody(req, briefActionSchema);
  const brief = await getBrief(user.id, id);
  if (!brief) throw notFound("Brief not found");
  await assertWorkspace(user, brief.workspace_id, "editor");
  await rateLimit("generate", user.id);
  return NextResponse.json(await extendBrief(user.id, id, body));
});

export const DELETE = route<Ctx>(async (_req, { params }) => {
  const user = await apiUser();
  const id = uuidParam((await params).id);
  const brief = await getBrief(user.id, id);
  if (!brief) throw notFound("Brief not found");
  await assertWorkspace(user, brief.workspace_id, "editor");
  await deleteBrief(user.id, id);
  return NextResponse.json({ ok: true });
});
