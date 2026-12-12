import "server-only";
import { serviceDb } from "./db";
import { env } from "./env";
import { sendInvite } from "./concierge";
import { syncSeats } from "./billing";
import { audit } from "./audit";
import { assertSeatQuota } from "./plan-limits";
import { HttpError, badRequest, forbidden, notFound } from "./http";
import type { Role } from "./workspace";
import { TITLE_LEVEL, isWorkspaceAdmin, roleName, type RoleName, type Title } from "./agency/roles";

export interface MemberView {
  user_id: string;
  email: string | null;
  full_name: string | null;
  role: Role;
  /** Job role: owner, administrator, creative_director, designer, editor, reviewer, client or viewer. */
  title: RoleName;
  joined_at: string;
}
export interface InviteView {
  id: string;
  email: string;
  role: Role;
  title: RoleName;
  created_at: string;
  expires_at: string;
}

/** Members are visible to everyone in the workspace; pending invites to owners only. */
export async function listMembers(workspaceId: string, callerRole: Role, callerIsAdmin = false): Promise<{ members: MemberView[]; invites: InviteView[] }> {
  const sql = serviceDb();
  const members = await sql<{ user_id: string; email: string | null; full_name: string | null; role: Role; title: string | null; created_at: Date }[]>`
    select m.user_id, p.email, p.full_name, m.role, m.title, m.created_at
    from workspace_members m left join profiles p on p.id = m.user_id
    where m.workspace_id = ${workspaceId}
    order by case m.role when 'owner' then 0 when 'editor' then 1 else 2 end, m.created_at`;
  const invites = callerRole === "owner" || callerIsAdmin
    ? await sql<{ id: string; email: string; role: Role; title: string | null; created_at: Date; expires_at: Date }[]>`
        select id, email, role, title, created_at, expires_at from workspace_invites
        where workspace_id = ${workspaceId} and accepted_at is null and expires_at > now()
        order by created_at desc`
    : [];
  return {
    members: members.map((m) => ({ user_id: m.user_id, email: m.email, full_name: m.full_name, role: m.role, title: roleName(m), joined_at: m.created_at.toISOString() })),
    invites: invites.map((i) => ({ ...i, title: roleName(i), created_at: i.created_at.toISOString(), expires_at: i.expires_at.toISOString() })),
  };
}

export async function inviteMember(opts: { workspaceId: string; email: string; role: "editor" | "viewer"; invitedBy: string; title?: Title }): Promise<{ dev_invite_url?: string }> {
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
  const url = await sendInvite({ workspaceId: opts.workspaceId, email, role: opts.role, invitedBy: opts.invitedBy, kind: "member" });
  // The job role travels on the invite; a database trigger gives it to the member when they accept.
  if (opts.title) await sql`update workspace_invites set title = ${opts.title} where workspace_id = ${opts.workspaceId} and email = ${email} and accepted_at is null`;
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

/** Invite someone by job role. The permission level follows from the title. Callers check the inviter is an owner or administrator. */
export async function inviteWithTitle(opts: { workspaceId: string; email: string; title: Title; invitedBy: string }): Promise<{ dev_invite_url?: string }> {
  return inviteMember({ workspaceId: opts.workspaceId, email: opts.email, role: TITLE_LEVEL[opts.title], invitedBy: opts.invitedBy, title: opts.title });
}

/**
 * Change a member's job role (and with it their permission level). The owner's role never changes
 * here, and only the owner may make or unmake an administrator, so an administrator cannot hand
 * out their own powers or remove a fellow administrator's.
 */
export async function changeTitle(workspaceId: string, userId: string, title: Title, actor: { id: string; role: Role }): Promise<void> {
  const sql = serviceDb();
  const [m] = await sql<{ role: Role; title: string | null }[]>`select role, title from workspace_members where workspace_id = ${workspaceId} and user_id = ${userId}`;
  if (!m) throw notFound("Member not found");
  if (m.role === "owner") throw forbidden("The owner's role can't be changed");
  if ((title === "administrator" || m.title === "administrator") && actor.role !== "owner") throw forbidden("Only the owner can make or unmake an administrator");
  if (userId === actor.id && actor.role !== "owner") throw forbidden("You can't change your own role");
  await sql`update workspace_members set role = ${TITLE_LEVEL[title]}, title = ${title} where workspace_id = ${workspaceId} and user_id = ${userId}`;
  await audit({ workspaceId, actorId: actor.id, action: "member.role_changed", targetType: "user", targetId: userId, meta: { role: TITLE_LEVEL[title], title } });
}

/** Is this person an owner or administrator of the workspace? */
export async function isAdminMember(workspaceId: string, userId: string): Promise<boolean> {
  const [m] = await serviceDb()<{ role: Role; title: string | null }[]>`select role, title from workspace_members where workspace_id = ${workspaceId} and user_id = ${userId}`;
  return Boolean(m && isWorkspaceAdmin(m));
}

/** Owners remove anyone but themselves; anyone else may leave. */
export async function removeMember(workspaceId: string, userId: string, actor: { id: string; role: Role }): Promise<void> {
  const sql = serviceDb();
  const [m] = await sql<{ role: Role; title: string | null }[]>`select role, title from workspace_members where workspace_id = ${workspaceId} and user_id = ${userId}`;
  if (!m) throw notFound("Member not found");
  if (m.role === "owner") throw forbidden("The owner can't be removed");
  if (actor.role !== "owner" && actor.id !== userId) {
    // An administrator may remove anyone except the owner and other administrators.
    if (!(await isAdminMember(workspaceId, actor.id)) || m.title === "administrator") throw forbidden();
  }
  await sql`delete from workspace_members where workspace_id = ${workspaceId} and user_id = ${userId}`;
  await audit({ workspaceId, actorId: actor.id, action: actor.id === userId ? "member.left" : "member.removed", targetType: "user", targetId: userId });
  await syncSeats(workspaceId);
}
