import { NextResponse } from "next/server";
import { z } from "zod";
import { route, parseBody, badRequest, forbidden } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { rateLimit } from "@/lib/rate-limit";
import { changeTitle, inviteWithTitle, isAdminMember, listMembers, removeMember, revokeInvite } from "@/lib/members";
import { CAPABILITIES, ROLE_CAPABILITIES, ROLE_LABEL, TITLES, type Title } from "@/lib/agency/roles";

export const runtime = "nodejs";

const title = z.enum(TITLES as unknown as [Title, ...Title[]]);

/** Members with their job roles, and what each role may do. Any member can read it. */
export const GET = route(async (req) => {
  const user = await apiUser();
  const workspaceId = new URL(req.url).searchParams.get("workspace_id");
  if (!workspaceId) throw badRequest("workspace_id required");
  const { role } = await assertWorkspace(user, workspaceId, "viewer");
  const admin = await isAdminMember(workspaceId, user.id);
  return NextResponse.json({
    ...(await listMembers(workspaceId, role, admin)),
    role,
    can_manage: admin,
    is_owner: role === "owner",
    roles: (["owner", ...TITLES] as const).map((r) => ({ id: r, label: ROLE_LABEL[r], capabilities: ROLE_CAPABILITIES[r] })),
    capabilities: CAPABILITIES,
  });
});

async function assertAdmin(workspaceId: string, userId: string) {
  if (!(await isAdminMember(workspaceId, userId))) throw forbidden("Requires an owner or administrator");
}

/** Invite someone with a job role. Owners and administrators; only the owner may invite an administrator. */
export const POST = route(async (req) => {
  const user = await apiUser();
  const body = await parseBody(req, z.object({ workspace_id: z.string().uuid(), email: z.string().trim().email().max(254), title }));
  const { role } = await assertWorkspace(user, body.workspace_id, "viewer");
  await assertAdmin(body.workspace_id, user.id);
  if (body.title === "administrator" && role !== "owner") throw forbidden("Only the owner can invite an administrator");
  await rateLimit("invite", user.id);
  const out = await inviteWithTitle({ workspaceId: body.workspace_id, email: body.email, title: body.title, invitedBy: user.id });
  return NextResponse.json({ ok: true, ...out }, { status: 201 });
});

/** Change a member's job role. */
export const PATCH = route(async (req) => {
  const user = await apiUser();
  const body = await parseBody(req, z.object({ workspace_id: z.string().uuid(), user_id: z.string().uuid(), title }));
  const { role } = await assertWorkspace(user, body.workspace_id, "viewer");
  await assertAdmin(body.workspace_id, user.id);
  await changeTitle(body.workspace_id, body.user_id, body.title, { id: user.id, role });
  return NextResponse.json({ ok: true });
});

/** ?user_id= removes a member (or leaves); ?invite_id= revokes a pending invite. */
export const DELETE = route(async (req) => {
  const user = await apiUser();
  const sp = new URL(req.url).searchParams;
  const workspaceId = sp.get("workspace_id");
  if (!workspaceId) throw badRequest("workspace_id required");
  const { role } = await assertWorkspace(user, workspaceId, "viewer");
  const inviteId = z.string().uuid().safeParse(sp.get("invite_id"));
  const userId = z.string().uuid().safeParse(sp.get("user_id"));
  if (inviteId.success) {
    await assertAdmin(workspaceId, user.id);
    await revokeInvite(workspaceId, inviteId.data, user.id);
  } else if (userId.success) {
    await removeMember(workspaceId, userId.data, { id: user.id, role });
  } else throw badRequest("Pass user_id or invite_id");
  return NextResponse.json({ ok: true });
});
