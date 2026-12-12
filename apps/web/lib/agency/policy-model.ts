/**
 * Workspace policies (stored in `workspaces.policies`). Pure: schema, defaults and the checks that
 * depend only on the policy. The database-backed read and write live in ./policies.
 */
import { z } from "zod";

export const DEFAULT_LINK_DAYS = 14;
export const MAX_LINK_DAYS = 90;

export const policiesSchema = z.object({
  /** Who may export: any editor, or only owners and administrators. */
  export_roles: z.enum(["editors", "admins"]).default("editors"),
  /** A campaign's export waits until the campaign is approved. */
  export_requires_approval: z.boolean().default(false),
  /** Members who must approve a campaign internally before it goes to the client. */
  internal_approvers: z.array(z.string().uuid()).max(10).default([]),
  /** A campaign is only approved once the client has approved every image on a review link. */
  client_approval_required: z.boolean().default(false),
  /** Longest life of a share link, in days. */
  link_expiry_max_days: z.number().int().min(1).max(MAX_LINK_DAYS).default(30),
  /** Every share link must have a passcode. */
  passcode_required: z.boolean().default(false),
  /** Email the team when a client comments or decides. In-app notifications are always written. */
  notify_email: z.boolean().default(true),
  /** Who gets those emails. */
  notify_roles: z.enum(["admins", "editors"]).default("editors"),
});
export type Policies = z.infer<typeof policiesSchema>;
export const policiesPatchSchema = policiesSchema.partial();

export const DEFAULT_POLICIES: Policies = policiesSchema.parse({});

/** Stored JSON may be older than the schema or hand-edited: fall back field by field, never throw. */
export function parsePolicies(raw: unknown): Policies {
  const base = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(policiesSchema.shape) as (keyof Policies)[]) {
    const r = policiesSchema.shape[key].safeParse(base[key]);
    out[key] = r.success ? r.data : DEFAULT_POLICIES[key];
  }
  return out as Policies;
}

/** The expiry a new link gets: the requested number of days, clamped to the policy maximum. */
export function linkExpiryDays(policies: Policies, requested?: number | null): number {
  const want = requested && requested > 0 ? Math.round(requested) : DEFAULT_LINK_DAYS;
  return Math.max(1, Math.min(want, policies.link_expiry_max_days));
}

export function exportBlock(policies: Policies, who: { isAdmin: boolean }, campaign?: { approval_state: string } | null): string | null {
  if (policies.export_roles === "admins" && !who.isAdmin) return "Only owners and administrators can export in this workspace.";
  if (campaign && policies.export_requires_approval && campaign.approval_state !== "approved") {
    return "This workspace exports a campaign only after it is approved.";
  }
  return null;
}
