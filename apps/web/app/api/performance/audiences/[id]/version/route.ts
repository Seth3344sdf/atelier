import { NextResponse } from "next/server";
import { route, parseBody, uuidParam } from "@/lib/http";
import { audit } from "@/lib/audit";
import { rateLimit } from "@/lib/rate-limit";
import { audienceVersionSchema } from "@/lib/performance/schemas";
import { audienceVersion } from "@/lib/performance/actions";
import { memberFor } from "../../../_shared";

export const runtime = "nodejs";
type Ctx = { params: Promise<{ id: string }> };

/** Make a version of a linked creative for this audience: a normal generation with the audience notes in the prompt. */
export const POST = route<Ctx>(async (req, { params }) => {
  const id = uuidParam((await params).id);
  const body = await parseBody(req, audienceVersionSchema);
  const { user } = await memberFor(body.workspace_id, "editor");
  await rateLimit("generate", user.id);
  const r = await audienceVersion(user.id, body.workspace_id, id, body.creative_id);
  await audit({ workspaceId: body.workspace_id, actorId: user.id, action: "performance.audience_version", targetId: r.generation_id, meta: { audience_id: id, creative_id: body.creative_id, credits: r.credits } });
  return NextResponse.json(r, { status: 202 });
});
