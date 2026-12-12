import { NextResponse } from "next/server";
import { z } from "zod";
import { uuid } from "@atelier/shared";
import { route, parseBody } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { audit } from "@/lib/audit";
import { redeemCode } from "@/lib/dna/codes";
import { dnaRateLimit } from "@/lib/dna/sessions";

export const runtime = "nodejs";

const schema = z.object({ workspace_id: uuid, code: z.string().trim().min(8).max(40) });

/** Apply a taste code: copies the profile's rules (never images) into a new profile in your workspace. */
export const POST = route(async (req) => {
  const user = await apiUser();
  const body = await parseBody(req, schema);
  await assertWorkspace(user, body.workspace_id, "editor");
  await dnaRateLimit("redeem", user.id);
  const out = await redeemCode({ userId: user.id, workspaceId: body.workspace_id, code: body.code });
  await audit({ workspaceId: body.workspace_id, actorId: user.id, action: "taste_code.redeem", targetId: out.trackId, meta: { from: out.from } });
  return NextResponse.json({ track_id: out.trackId, name: out.name, from: out.from }, { status: 201 });
});
