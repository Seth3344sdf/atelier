import "server-only";
/**
 * The workspace activity log: who did what, when. Built on `audit_logs` (written by `lib/audit`).
 * Owners and administrators only; callers check that before calling. Never includes IP addresses.
 */
import { z } from "zod";
import { serviceDb } from "../db";

export const activityQuerySchema = z.object({
  workspace_id: z.string().uuid(),
  action: z.string().max(60).optional(),
  actor: z.string().uuid().optional(),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(5000).default(100),
});
export type ActivityQuery = z.infer<typeof activityQuerySchema>;

export interface ActivityEntry {
  id: number;
  action: string;
  actor_id: string | null;
  actor: string;
  target_type: string | null;
  target_id: string | null;
  meta: Record<string, unknown>;
  created_at: Date;
}

/** Plain words for the actions people will look for. Anything else is shown as its own name. */
const ACTION_LABEL: Record<string, string> = {
  "assets.upload": "Uploaded images",
  "assets.import_zip": "Imported a ZIP",
  "campaign.create": "Created a campaign",
  "campaign.generate": "Generated campaign options",
  "campaign.export": "Exported a campaign",
  "campaign.delete": "Deleted a campaign",
  "campaign.submitted": "Sent a campaign for review",
  "campaign.withdrawn": "Withdrew a campaign from review",
  "campaign.approved": "Approved a campaign",
  "campaign.changes_requested": "Requested changes on a campaign",
  "campaign.approval_state": "Campaign moved to a new approval state",
  "campaign.seasonal": "Made a seasonal version",
  "review_link.created": "Created a share link",
  "review_link.revoked": "Revoked a share link",
  "review_link.updated": "Changed a share link",
  "policies.updated": "Changed workspace policies",
  "member.role_changed": "Changed a member's role",
  "member.removed": "Removed a member",
  "member.left": "Left the workspace",
  "invite.sent": "Invited someone",
  "invite.revoked": "Revoked an invite",
  "workspace.updated": "Changed workspace settings",
  "workspace.client_settings": "Changed client settings",
  "client_workspace.created": "Created a client workspace",
  "consistency.checked": "Ran a consistency check",
  "brand_rules.suggested": "Added suggested brand rules",
  "brand_kit.item_added": "Added a brand kit file",
  "brand_kit.item_removed": "Removed a brand kit file",
  "past_campaign.added": "Added a past campaign",
  "past_campaign.removed": "Removed a past campaign",
  "product_shoot.started": "Started product shots",
  "private_model.requested": "Asked about a private model",
};
export const actionLabel = (action: string): string => ACTION_LABEL[action] ?? action.replace(/[._]/g, " ");

export async function listActivity(q: ActivityQuery): Promise<{ entries: (ActivityEntry & { label: string })[]; next_before: number | null; actions: string[] }> {
  const sql = serviceDb();
  const rows = await sql<ActivityEntry[]>`
    select l.id::int as id, l.action, l.actor_id, coalesce(nullif(p.full_name, ''), p.email, case when l.actor_id is null then 'Atelier' else 'A former member' end) as actor,
      l.target_type, l.target_id, l.meta, l.created_at
    from audit_logs l left join profiles p on p.id = l.actor_id
    where l.workspace_id = ${q.workspace_id}
      ${q.action ? sql`and l.action = ${q.action}` : sql``}
      ${q.actor ? sql`and l.actor_id = ${q.actor}` : sql``}
      ${q.from ? sql`and l.created_at >= ${q.from}::date` : sql``}
      ${q.to ? sql`and l.created_at < ${q.to}::date + 1` : sql``}
      ${q.before ? sql`and l.id < ${q.before}` : sql``}
    order by l.id desc limit ${q.limit + 1}`;
  const page = rows.slice(0, q.limit);
  const actions = await sql<{ action: string }[]>`select distinct action from audit_logs where workspace_id = ${q.workspace_id} order by action limit 200`;
  return {
    entries: page.map((r) => ({ ...r, label: actionLabel(r.action) })),
    next_before: rows.length > q.limit ? page[page.length - 1]!.id : null,
    actions: actions.map((a) => a.action),
  };
}

/** One CSV cell: quoted, and never starting with a character a spreadsheet would run as a formula. */
export function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? "" : typeof v === "string" ? v : v instanceof Date ? v.toISOString() : JSON.stringify(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

export function activityCsv(entries: (ActivityEntry & { label: string })[]): string {
  const head = ["when", "who", "what", "action", "target_type", "target_id", "details"];
  const lines = entries.map((e) => [e.created_at, e.actor, e.label, e.action, e.target_type, e.target_id, Object.keys(e.meta ?? {}).length ? e.meta : ""].map(csvCell).join(","));
  return [head.join(","), ...lines].join("\r\n") + "\r\n";
}
