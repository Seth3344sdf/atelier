import "server-only";
import { serviceDb } from "./db";
import { env } from "./env";
import { sendInvite } from "./concierge";
import { syncSeats } from "./billing";
import { audit } from "./audit";
import { assertSeatQuota } from "./plan-limits";
import { HttpError, badRequest, forbidden, notFound } from "./http";
import type { Role } from "./workspace";

export interface MemberView {
  user_id: string;
  email: string | null;
  full_name: string | null;
  role: Role;
  joined_at: string;
}
export interface InviteView {
  id: string;
  email: string;
  role: Role;
  created_at: string;
  expires_at: string;
}

/** Members are visible to everyone in the workspace; pending invites to owners only. */
export async function listMembers(workspaceId: string, callerRole: Role): Promise<{ members: MemberView[]; invites: InviteView[] }> {
  const sql = serviceDb();
  const members = await sql<{ user_id: string; email: string | null; full_name: string | null; role: Role; created_at: Date }[]>`
    select m.user_id, p.email, p.full_name, m.role, m.created_at
    from workspace_members m left join profiles p on p.id = m.user_id
    where m.workspace_id = ${workspaceId}
    order by case m.role when 'owner' then 0 when 'editor' then 1 else 2 end, m.created_at`;
  const invites = callerRole === "owner"
    ? await sql<{ id: string; email: string; role: Role; created_at: Date; expires_at: Date }[]>`
        select id, email, role, created_at, expires_at from workspace_invites
        where workspace_id = ${workspaceId} and accepted_at is null and expires_at > now()
        order by created_at desc`
    : [];
  return {
    members: members.map((m) => ({ user_id: m.user_id, email: m.email, full_name: m.full_name, role: m.role, joined_at: m.created_at.toISOString() })),
    invites: invites.map((i) => ({ ...i, created_at: i.created_at.toISOString(), expires_at: i.expires_at.toISOString() })),
  };
}

export async function inviteMember(opts: { workspaceId: string; email: string; role: "editor" | "viewer"; invitedBy: string }): Promise<{ dev_invite_url?: string }> {
  const email = opts.email.trim().toLowerCase();
  const sql = serviceDb();
  const [existing] = await sql<{ n: number }[]>`
    select count(*)::int as n from workspace_members m join profiles p on p.id = m.user_id
    where m.workspace_id = ${opts.workspaceId} and lower(p.email) = ${email}`;
  if (existing && existing.n > 0) throw badRequest("That person is already a member");
  // Re-inviting the same address doesn't take a second seat.
  await serviceDb()`delete from workspace_invites where workspace_id = ${opts.workspaceId} and email = ${email} and accepted_at is null`;
  await assertSeatQuota(opts.workspaceId);
  const [pending] = await sql<{ n: number }[]>`
    select count(*)::int as n from workspace_invites where workspace_id = ${opts.workspaceId}
      and accepted_at is null and expires_at > now()`;
  if (pending && pending.n >= 50) throw new HttpError(429, "too_many_invites", "Too many pending invites");
  const url = await sendInvite({ ...opts, email, kind: "member" });
  // Without an email provider, show the link in dev so the flow stays testable.
  const devLink = !env().RESEND_API_KEY && env().NODE_ENV !== "production";
  return devLink ? { dev_invite_url: url } : {};
}

export async function revokeInvite(workspaceId: string, inviteId: string, actorId: string): Promise<void> {
  const rows = await serviceDb()`delete from workspace_invites where id = ${inviteId} and workspace_id = ${workspaceId} and accepted_at is null returning id`;
  if (rows.length === 0) throw notFound("Invite not found");
  await audit({ workspaceId, actorId, action: "invite.revoked", targetType: "invite", targetId: inviteId });
}

export async function changeRole(workspaceId: string, userId: string, role: "editor" | "viewer", actorId: string): Promise<void> {
  const sql = serviceDb();
  const [m] = await sql<{ role: Role }[]>`select role from workspace_members where workspace_id = ${workspaceId} and user_id = ${userId}`;
  if (!m) throw notFound("Member not found");
  if (m.role === "owner") throw forbidden("The owner's role can't be changed");
  await sql`update workspace_members set role = ${role} where workspace_id = ${workspaceId} and user_id = ${userId}`;
  await audit({ workspaceId, actorId, action: "member.role_changed", targetType: "user", targetId: userId, meta: { role } });
}

/** Owners remove anyone but themselves; anyone else may leave. */
export async function removeMember(workspaceId: string, userId: string, actor: { id: string; role: Role }): Promise<void> {
  const sql = serviceDb();
  const [m] = await sql<{ role: Role }[]>`select role from workspace_members where workspace_id = ${workspaceId} and user_id = ${userId}`;
  if (!m) throw notFound("Member not found");
  if (m.role === "owner") throw forbidden("The owner can't be removed");
  if (actor.role !== "owner" && actor.id !== userId) throw forbidden();
  await sql`delete from workspace_members where workspace_id = ${workspaceId} and user_id = ${userId}`;
  await audit({ workspaceId, actorId: actor.id, action: actor.id === userId ? "member.left" : "member.removed", targetType: "user", targetId: userId });
  await syncSeats(workspaceId);
}
