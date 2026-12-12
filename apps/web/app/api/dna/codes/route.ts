import { NextResponse } from "next/server";
import { z } from "zod";
import { uuid } from "@atelier/shared";
import { route, parseBody, badRequest } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { rateLimit } from "@/lib/rate-limit";
import { audit } from "@/lib/audit";
import { createCode, listCodes } from "@/lib/dna/codes";

export const runtime = "nodejs";

export const GET = route(async (req) => {
  const user = await apiUser();
  const workspaceId = new URL(req.url).searchParams.get("workspace_id");
  if (!workspaceId) throw badRequest("workspace_id required");
  await assertWorkspace(user, workspaceId, "editor");
  return NextResponse.json({ codes: await listCodes(user.id, workspaceId) });
});

const schema = z.object({
  workspace_id: uuid,
  track_id: uuid,
  label: z.string().trim().min(1).max(60),
  expires_in_days: z.union([z.literal(7), z.literal(30), z.literal(90)]).nullish(),
  /** The person confirms they may share this profile's rules. */
  consent: z.literal(true),
});

/** Create a taste code for one profile. The code is returned once and stored only as a hash. */
export const POST = route(async (req) => {
  const user = await apiUser();
  const body = await parseBody(req, schema);
  await assertWorkspace(user, body.workspace_id, "editor");
  await rateLimit("invite", user.id);
  const out = await createCode({ userId: user.id, workspaceId: body.workspace_id, trackId: body.track_id, label: body.label, expiresInDays: body.expires_in_days ?? null });
  await audit({ workspaceId: body.workspace_id, actorId: user.id, action: "taste_code.create", targetId: out.id, meta: { track_id: body.track_id } });
  return NextResponse.json(out, { status: 201 });
});
