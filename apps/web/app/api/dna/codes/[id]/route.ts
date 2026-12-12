import { NextResponse } from "next/server";
import { route, uuidParam, badRequest } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { audit } from "@/lib/audit";
import { revokeCode } from "@/lib/dna/codes";

export const runtime = "nodejs";
type Ctx = { params: Promise<{ id: string }> };

/** Revoke a code. `?remove_copies=1` also deletes the copies made from it in other workspaces. */
export const DELETE = route<Ctx>(async (req, { params }) => {
  const user = await apiUser();
  const p = new URL(req.url).searchParams;
  const workspaceId = p.get("workspace_id");
  if (!workspaceId) throw badRequest("workspace_id required");
  await assertWorkspace(user, workspaceId, "editor");
  const codeId = uuidParam((await params).id);
  const out = await revokeCode({ userId: user.id, workspaceId, codeId, removeCopies: p.get("remove_copies") === "1" });
  await audit({ workspaceId, actorId: user.id, action: "taste_code.revoke", targetId: codeId, meta: { removed_copies: out.removed } });
  return NextResponse.json({ revoked: true, removed_copies: out.removed });
});
