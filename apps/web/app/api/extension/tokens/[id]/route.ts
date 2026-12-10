import { NextResponse } from "next/server";
import { route, uuidParam } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { serviceDb } from "@/lib/db";
import { audit } from "@/lib/audit";

export const runtime = "nodejs";

/** Revoke one of the caller's own extension tokens. */
export const DELETE = route<{ params: Promise<{ id: string }> }>(async (_req, { params }) => {
  const user = await apiUser();
  const id = uuidParam((await params).id);
  await serviceDb()`update extension_tokens set revoked_at = now() where id = ${id} and user_id = ${user.id} and revoked_at is null`;
  await audit({ workspaceId: null, actorId: user.id, action: "extension.token_revoked", meta: { tokenId: id } });
  return NextResponse.json({ ok: true });
});
