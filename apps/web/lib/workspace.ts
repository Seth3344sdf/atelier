import "server-only";
import { notFound, redirect } from "next/navigation";
import { asUser } from "./db";
import { requireUser, type SessionUser } from "./auth/session";
import { forbidden, HttpError } from "./http";

export type Role = "owner" | "editor" | "viewer";

export interface Workspace {
  id: string;
  slug: string;
  name: string;
  plan: "free" | "creator" | "pro" | "team";
  seats: number;
  credits_balance: number;
  founding_member: boolean;
  founding_expires_at: Date | null;
  opt_in_showcase: boolean;
  onboarding_step: number;
  onboarding_completed_at: Date | null;
  stripe_customer_id: string | null;
  created_at: Date;
}

export interface WorkspaceCtx {
  user: SessionUser;
  ws: Workspace;
  role: Role;
}

const WS_COLS = `w.id, w.slug, w.name, w.plan, w.seats, w.credits_balance, w.founding_member, w.founding_expires_at,
  w.opt_in_showcase, w.onboarding_step, w.onboarding_completed_at, w.stripe_customer_id, w.created_at`;

export async function listWorkspaces(userId: string): Promise<(Workspace & { role: Role })[]> {
  return asUser(userId, (tx) =>
    tx.unsafe<(Workspace & { role: Role })[]>(
      `select ${WS_COLS}, m.role from workspaces w join workspace_members m on m.workspace_id = w.id
       where m.user_id = $1 order by w.created_at`,
      [userId],
    ),
  );
}

export async function findWorkspace(userId: string, slugOrId: string): Promise<{ ws: Workspace; role: Role } | null> {
  const isUuid = /^[0-9a-f-]{36}$/i.test(slugOrId);
  const rows = await asUser(userId, (tx) =>
    tx.unsafe<(Workspace & { role: Role })[]>(
      `select ${WS_COLS}, m.role from workspaces w join workspace_members m on m.workspace_id = w.id and m.user_id = $1
       where ${isUuid ? "w.id = $2::uuid" : "w.slug = $2"}`,
      [userId, slugOrId],
    ),
  );
  const r = rows[0];
  if (!r) return null;
  const { role, ...ws } = r;
  return { ws, role };
}

/** For pages under /w/[workspaceSlug]. */
export async function requireWorkspace(slug: string): Promise<WorkspaceCtx> {
  const user = await requireUser(`/w/${slug}/library`);
  const found = await findWorkspace(user.id, slug);
  if (!found) notFound();
  return { user, ...found };
}

const RANK: Record<Role, number> = { viewer: 0, editor: 1, owner: 2 };

/** For API routes: assert membership with at least `min` role. */
export async function assertWorkspace(user: SessionUser, workspaceId: string, min: Role = "editor"): Promise<{ ws: Workspace; role: Role }> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(workspaceId)) throw new HttpError(400, "bad_request", "workspace_id must be a UUID");
  const found = await findWorkspace(user.id, workspaceId);
  if (!found) throw new HttpError(404, "not_found", "Workspace not found");
  if (RANK[found.role] < RANK[min]) throw forbidden(`Requires ${min} role`);
  return found;
}

export async function defaultWorkspacePath(user: SessionUser): Promise<string> {
  const list = await listWorkspaces(user.id);
  const ws = list[0];
  if (!ws) redirect("/onboarding");
  return ws.onboarding_completed_at ? `/w/${ws.slug}/library` : `/onboarding?ws=${ws.slug}`;
}
