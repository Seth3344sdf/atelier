import "server-only";
/**
 * Client workspaces. A workspace can be marked as the client of an agency workspace. That link
 * groups workspaces in the switcher and lets presentations carry the agency's name and logo. It
 * grants no access: every workspace keeps its own members, library, taste and credits, and Row
 * Level Security never looks at the link.
 */
import { z } from "zod";
import { serviceDb } from "../db";
import { audit } from "../audit";
import { HttpError, badRequest, forbidden, notFound } from "../http";
import { isWorkspaceAdmin, type Level } from "./roles";

export const MAX_CLIENT_WORKSPACES = 40;

export interface SwitcherWorkspace {
  id: string;
  slug: string;
  name: string;
  role: Level;
  client_name: string | null;
  agency_workspace_id: string | null;
}
export interface WorkspaceGroup {
  /** The agency workspace when the person belongs to it; null for workspaces that stand alone. */
  agency: SwitcherWorkspace | null;
  clients: SwitcherWorkspace[];
}

/**
 * Group a person's workspaces: each agency they belong to with its clients, then the rest.
 * A client workspace whose agency the person is not a member of is listed on its own: the
 * agency's name is not theirs to see here. Pure.
 */
export function groupWorkspaces(all: SwitcherWorkspace[]): { groups: WorkspaceGroup[]; standalone: SwitcherWorkspace[] } {
  const byId = new Map(all.map((w) => [w.id, w]));
  const groups = new Map<string, WorkspaceGroup>();
  const standalone: SwitcherWorkspace[] = [];
  for (const w of all) {
    if (w.agency_workspace_id && byId.has(w.agency_workspace_id)) {
      const g = groups.get(w.agency_workspace_id) ?? { agency: byId.get(w.agency_workspace_id)!, clients: [] };
      g.clients.push(w);
      groups.set(w.agency_workspace_id, g);
    }
  }
  for (const w of all) {
    if (groups.has(w.id)) continue;
    if (w.agency_workspace_id && byId.has(w.agency_workspace_id)) continue;
    standalone.push(w);
  }
  return { groups: [...groups.values()], standalone };
}

export async function listMyWorkspaces(userId: string): Promise<SwitcherWorkspace[]> {
  return serviceDb()<SwitcherWorkspace[]>`
    select w.id, w.slug, w.name, m.role, w.client_name, w.agency_workspace_id
    from workspaces w join workspace_members m on m.workspace_id = w.id
    where m.user_id = ${userId} order by w.created_at`;
}

async function adminOf(workspaceId: string, userId: string): Promise<boolean> {
  const [m] = await serviceDb()<{ role: Level; title: string | null }[]>`select role, title from workspace_members where workspace_id = ${workspaceId} and user_id = ${userId}`;
  return Boolean(m && isWorkspaceAdmin(m));
}

export interface ClientInfo {
  workspace: { id: string; name: string; client_name: string | null; brand_accent: string | null; agency: { id: string; name: string; slug: string | null } | null };
  /** Client workspaces of this workspace that the caller belongs to. */
  clients: { id: string; slug: string; name: string; client_name: string | null; created_at: Date }[];
  can_manage: boolean;
}

export async function clientInfo(userId: string, workspaceId: string): Promise<ClientInfo> {
  const sql = serviceDb();
  const [w] = await sql<{ id: string; name: string; client_name: string | null; brand_accent: string | null; agency_workspace_id: string | null }[]>`
    select id, name, client_name, brand_accent, agency_workspace_id from workspaces where id = ${workspaceId}`;
  if (!w) throw notFound("Workspace not found");
  let agency: ClientInfo["workspace"]["agency"] = null;
  if (w.agency_workspace_id) {
    // The agency's name is on every review page of this workspace, so members may see it. Its slug only if they belong to it.
    const [a] = await sql<{ id: string; name: string; slug: string; member: boolean }[]>`
      select a.id, a.name, a.slug, exists (select 1 from workspace_members m where m.workspace_id = a.id and m.user_id = ${userId}) as member
      from workspaces a where a.id = ${w.agency_workspace_id}`;
    if (a) agency = { id: a.id, name: a.name, slug: a.member ? a.slug : null };
  }
  const clients = await sql<ClientInfo["clients"]>`
    select c.id, c.slug, c.name, c.client_name, c.created_at from workspaces c
    join workspace_members m on m.workspace_id = c.id and m.user_id = ${userId}
    where c.agency_workspace_id = ${workspaceId} order by c.created_at`;
  return { workspace: { id: w.id, name: w.name, client_name: w.client_name, brand_accent: w.brand_accent, agency }, clients, can_manage: await adminOf(workspaceId, userId) };
}

export const newClientSchema = z.object({ client_name: z.string().trim().min(2).max(80) });

function slugify(name: string): string {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 36);
  return base.length >= 3 ? base : "client";
}

/**
 * "New client workspace" from an agency workspace. The new workspace is empty and separate: its
 * own brand kit, library, taste profile and credit balance (zero: no free credits are granted, so
 * this cannot be used to farm them). The creator is its owner; nobody else is added.
 */
export async function createClientWorkspace(userId: string, agencyWorkspaceId: string, raw: unknown): Promise<{ id: string; slug: string }> {
  const input = newClientSchema.parse(raw);
  if (!(await adminOf(agencyWorkspaceId, userId))) throw forbidden("Only an owner or administrator can add client workspaces");
  const sql = serviceDb();
  const [agency] = await sql<{ agency_workspace_id: string | null }[]>`select agency_workspace_id from workspaces where id = ${agencyWorkspaceId}`;
  if (!agency) throw notFound("Workspace not found");
  if (agency.agency_workspace_id) throw badRequest("A client workspace can't have clients of its own. Create it from the agency workspace.");
  const [n] = await sql<{ n: number }[]>`select count(*)::int as n from workspaces where agency_workspace_id = ${agencyWorkspaceId}`;
  if ((n?.n ?? 0) >= MAX_CLIENT_WORKSPACES) throw new HttpError(409, "too_many_clients", `An agency can keep up to ${MAX_CLIENT_WORKSPACES} client workspaces`);
  const slug = `${slugify(input.client_name)}-${Math.random().toString(36).slice(2, 8)}`;
  const id = await sql.begin(async (tx) => {
    const [ws] = await tx<{ id: string }[]>`
      insert into workspaces (slug, name, owner_id, credits_balance, agency_workspace_id, client_name)
      values (${slug}, ${input.client_name}, ${userId}, 0, ${agencyWorkspaceId}, ${input.client_name}) returning id`;
    await tx`insert into workspace_members (workspace_id, user_id, role) values (${ws!.id}, ${userId}, 'owner')`;
    await tx`insert into brand_kits (workspace_id, brand_name) values (${ws!.id}, ${input.client_name})`;
    return ws!.id;
  });
  await audit({ workspaceId: agencyWorkspaceId, actorId: userId, action: "client_workspace.created", targetType: "workspace", targetId: id, meta: { client_name: input.client_name } });
  await audit({ workspaceId: id, actorId: userId, action: "workspace.created_as_client", meta: { agency_workspace_id: agencyWorkspaceId } });
  return { id, slug };
}

export const clientPatchSchema = z.object({
  client_name: z.string().trim().min(2).max(80).optional(),
  brand_accent: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable().optional(),
  /** Mark this workspace as a client of an agency workspace you own or administer, or null to detach it. */
  agency_workspace_id: z.string().uuid().nullable().optional(),
});

export async function updateClientSettings(userId: string, workspaceId: string, raw: unknown): Promise<void> {
  const patch = clientPatchSchema.parse(raw);
  if (!(await adminOf(workspaceId, userId))) throw forbidden("Only an owner or administrator can change this");
  const sql = serviceDb();
  if (patch.agency_workspace_id) {
    if (patch.agency_workspace_id === workspaceId) throw badRequest("A workspace can't be its own client");
    // Both sides must agree: the caller has to run the agency workspace too.
    if (!(await adminOf(patch.agency_workspace_id, userId))) throw forbidden("You need to be an owner or administrator of the agency workspace as well");
    const [a] = await sql<{ agency_workspace_id: string | null }[]>`select agency_workspace_id from workspaces where id = ${patch.agency_workspace_id}`;
    if (a?.agency_workspace_id) throw badRequest("That workspace is itself a client");
    const [kids] = await sql<{ n: number }[]>`select count(*)::int as n from workspaces where agency_workspace_id = ${workspaceId}`;
    if ((kids?.n ?? 0) > 0) throw badRequest("This workspace has clients of its own, so it can't become a client");
  }
  if (patch.client_name !== undefined) await sql`update workspaces set client_name = ${patch.client_name} where id = ${workspaceId}`;
  if (patch.brand_accent !== undefined) await sql`update workspaces set brand_accent = ${patch.brand_accent} where id = ${workspaceId}`;
  if (patch.agency_workspace_id !== undefined) {
    await sql`update workspaces set agency_workspace_id = ${patch.agency_workspace_id},
      client_name = case when ${patch.agency_workspace_id}::uuid is null then null else coalesce(client_name, name) end where id = ${workspaceId}`;
  }
  await audit({ workspaceId, actorId: userId, action: "workspace.client_settings", meta: patch });
}
