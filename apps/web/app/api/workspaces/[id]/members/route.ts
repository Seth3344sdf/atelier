import { NextResponse } from "next/server";
import { z } from "zod";
import { route, parseBody, uuidParam, badRequest } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { listMembers, inviteMember, changeRole, removeMember, revokeInvite } from "@/lib/members";
import { rateLimit } from "@/lib/rate-limit";

export const runtime = "nodejs";
type Ctx = { params: Promise<{ id: string }> };

export const GET = route<Ctx>(async (_req, { params }) => {
  const user = await apiUser();
  const { ws, role } = await assertWorkspace(user, uuidParam((await params).id), "viewer");
  return NextResponse.json({ ...(await listMembers(ws.id, role)), role });
});

const inviteSchema = z.object({ email: z.string().trim().email().max(254), role: z.enum(["editor", "viewer"]).default("editor") });

export const POST = route<Ctx>(async (req, { params }) => {
  const user = await apiUser();
  const { ws } = await assertWorkspace(user, uuidParam((await params).id), "owner");
  await rateLimit("invite", user.id);
  const body = await parseBody(req, inviteSchema);
  const out = await inviteMember({ workspaceId: ws.id, email: body.email, role: body.role, invitedBy: user.id });
  return NextResponse.json({ ok: true, ...out }, { status: 201 });
});

const patchSchema = z.object({ user_id: z.string().uuid(), role: z.enum(["editor", "viewer"]) });

export const PATCH = route<Ctx>(async (req, { params }) => {
  const user = await apiUser();
  const { ws } = await assertWorkspace(user, uuidParam((await params).id), "owner");
  const body = await parseBody(req, patchSchema);
  await changeRole(ws.id, body.user_id, body.role, user.id);
  return NextResponse.json({ ok: true });
});

/** ?user_id= removes a member (or leaves); ?invite_id= revokes a pending invite. */
export const DELETE = route<Ctx>(async (req, { params }) => {
  const user = await apiUser();
  const sp = new URL(req.url).searchParams;
  const inviteId = sp.get("invite_id");
  const userId = sp.get("user_id");
  if (inviteId) {
    const { ws } = await assertWorkspace(user, uuidParam((await params).id), "owner");
    await revokeInvite(ws.id, uuidParam(inviteId), user.id);
  } else if (userId) {
    const { ws, role } = await assertWorkspace(user, uuidParam((await params).id), "viewer");
    await removeMember(ws.id, uuidParam(userId), { id: user.id, role });
  } else throw badRequest("Pass user_id or invite_id");
  return NextResponse.json({ ok: true });
});
