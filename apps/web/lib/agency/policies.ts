import "server-only";
import { serviceDb } from "../db";
import { audit } from "../audit";
import { forbidden } from "../http";
import { isWorkspaceAdmin, type Level } from "./roles";
import { exportBlock, parsePolicies, policiesPatchSchema, type Policies } from "./policy-model";

export * from "./policy-model";

export async function getPolicies(workspaceId: string): Promise<Policies> {
  const [w] = await serviceDb()<{ policies: unknown }[]>`select policies from workspaces where id = ${workspaceId}`;
  return parsePolicies(w?.policies);
}

/** The caller's level and title in a workspace (service read: call only after `assertWorkspace`). */
export async function memberRole(workspaceId: string, userId: string): Promise<{ role: Level; title: string | null } | null> {
  const [m] = await serviceDb()<{ role: Level; title: string | null }[]>`
    select role, title from workspace_members where workspace_id = ${workspaceId} and user_id = ${userId}`;
  return m ?? null;
}

/** Owners and administrators only. */
export async function assertWorkspaceAdmin(workspaceId: string, userId: string): Promise<void> {
  const m = await memberRole(workspaceId, userId);
  if (!m || !isWorkspaceAdmin(m)) throw forbidden("Requires an owner or administrator");
}

export async function updatePolicies(workspaceId: string, userId: string, patch: unknown): Promise<Policies> {
  await assertWorkspaceAdmin(workspaceId, userId);
  const clean = policiesPatchSchema.parse(patch);
  const sql = serviceDb();
  if (clean.internal_approvers?.length) {
    const ok = await sql<{ user_id: string }[]>`
      select user_id from workspace_members where workspace_id = ${workspaceId} and user_id = any(${clean.internal_approvers}::uuid[]) and role in ('owner','editor')`;
    if (ok.length !== new Set(clean.internal_approvers).size) throw forbidden("Approvers must be owners or editors of this workspace");
  }
  const next = parsePolicies({ ...(await getPolicies(workspaceId)), ...clean });
  await sql`update workspaces set policies = ${sql.json(next as never)} where id = ${workspaceId}`;
  await audit({ workspaceId, actorId: userId, action: "policies.updated", meta: clean });
  return next;
}

/**
 * The export gate. Call before starting any export:
 *   await assertCanExport(workspaceId, user.id, campaign)   // campaign optional
 */
export async function assertCanExport(workspaceId: string, userId: string, campaign?: { approval_state: string } | null): Promise<void> {
  const [policies, m] = await Promise.all([getPolicies(workspaceId), memberRole(workspaceId, userId)]);
  const reason = exportBlock(policies, { isAdmin: Boolean(m && isWorkspaceAdmin(m)) }, campaign);
  if (reason) throw forbidden(reason);
}
