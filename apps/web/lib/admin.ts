import "server-only";
import { FOUNDING } from "@atelier/shared";
import { serviceDb } from "./db";
import { withUrls } from "./assets";
import { candidateAssets, STRIKE_LIMIT } from "./dmca";
import { workspaceSeedMeter } from "./concierge";
import { foundingSlotsLeft } from "./billing";
import { getSessionUser, type SessionUser } from "./auth/session";
import { audit } from "./audit";
import { forbidden, notFound, unauthorized } from "./http";

/**
 * Admin tools. Every admin read goes through the service connection (admins
 * are not workspace members), so every admin *write* is audited.
 */
export async function apiAdmin(): Promise<SessionUser> {
  const user = await getSessionUser();
  if (!user) throw unauthorized();
  if (user.suspended || !user.isAdmin) throw forbidden("Admins only");
  return user;
}

export interface Overview {
  totals: { users: number; workspaces: number; assets: number; boards: number; suspended: number };
  founding: { members: number; slots_left: number; max: number };
  last30: { generations: number; failed_generations: number; images: number; credits_spent: number; exports: number; new_workspaces: number };
  ai_cost_30d: { provider: string; operation: string; calls: number; failures: number; cost_usd: number; avg_ms: number }[];
  takedowns: { received: number; actioned: number; rejected: number };
  feedback: { responses_30d: number; avg_score: number | null };
  recent_audit: { id: string; action: string; actor: string | null; workspace: string | null; created_at: string }[];
}

export async function adminOverview(): Promise<Overview> {
  const sql = serviceDb();
  const [t] = await sql<Overview["totals"][]>`
    select (select count(*)::int from profiles) as users,
           (select count(*)::int from workspaces) as workspaces,
           (select count(*)::int from assets where status = 'active') as assets,
           (select count(*)::int from boards) as boards,
           (select count(*)::int from profiles where suspended_at is not null) as suspended`;
  const [f] = await sql<{ members: number }[]>`select count(*)::int as members from workspaces where founding_member`;
  const [l] = await sql<Overview["last30"][]>`
    select (select count(*)::int from generations where created_at > now() - interval '30 days') as generations,
           (select count(*)::int from generations where status = 'failed' and created_at > now() - interval '30 days') as failed_generations,
           (select count(*)::int from assets where origin = 'generated' and created_at > now() - interval '30 days') as images,
           (select coalesce(-sum(delta), 0)::int from credit_ledger where delta < 0 and created_at > now() - interval '30 days') as credits_spent,
           (select count(*)::int from exports where created_at > now() - interval '30 days') as exports,
           (select count(*)::int from workspaces where created_at > now() - interval '30 days') as new_workspaces`;
  const cost = await sql<{ provider: string; operation: string; calls: number; failures: number; cost_usd: string; avg_ms: number }[]>`
    select provider, operation, count(*)::int as calls, count(*) filter (where not success)::int as failures,
      coalesce(sum(cost_usd), 0)::text as cost_usd, coalesce(avg(duration_ms), 0)::int as avg_ms
    from ai_cost_logs where created_at > now() - interval '30 days'
    group by provider, operation order by sum(cost_usd) desc nulls last, count(*) desc limit 30`;
  const [td] = await sql<Overview["takedowns"][]>`
    select count(*) filter (where status = 'received')::int as received, count(*) filter (where status = 'actioned')::int as actioned,
      count(*) filter (where status = 'rejected')::int as rejected from takedown_notices`;
  const [fb] = await sql<{ responses_30d: number; avg_score: string | null }[]>`
    select count(*)::int as responses_30d, round(avg(score), 1)::text as avg_score from feedback_responses where created_at > now() - interval '30 days'`;
  const recent = await sql<{ id: string; action: string; actor: string | null; workspace: string | null; created_at: Date }[]>`
    select a.id::text, a.action, p.email as actor, w.name as workspace, a.created_at
    from audit_logs a left join profiles p on p.id = a.actor_id left join workspaces w on w.id = a.workspace_id
    order by a.created_at desc limit 25`;
  return {
    totals: t!,
    founding: { members: f!.members, slots_left: await foundingSlotsLeft(), max: FOUNDING.maxBrands },
    last30: l!,
    ai_cost_30d: cost.map((c) => ({ ...c, cost_usd: Number(c.cost_usd) })),
    takedowns: td!,
    feedback: { responses_30d: fb!.responses_30d, avg_score: fb!.avg_score === null ? null : Number(fb!.avg_score) },
    recent_audit: recent.map((r) => ({ ...r, created_at: r.created_at.toISOString() })),
  };
}

// ---------------------------------------------------------------------------
// Takedowns
// ---------------------------------------------------------------------------

export interface NoticeView {
  id: string;
  status: "received" | "actioned" | "rejected";
  complainant_name: string;
  complainant_email: string;
  work_description: string;
  infringing_url: string;
  signature: string;
  admin_notes: string | null;
  created_at: string;
  resolved_at: string | null;
  candidates: { id: string; thumb_url: string; status: string; source_url: string | null; workspace: string | null; saver: string | null; saver_strikes: number }[];
}

export async function listNotices(status: string | null): Promise<NoticeView[]> {
  const sql = serviceDb();
  const notices = await sql<(Omit<NoticeView, "candidates" | "created_at" | "resolved_at"> & { asset_id: string | null; created_at: Date; resolved_at: Date | null })[]>`
    select id, status, complainant_name, complainant_email, work_description, infringing_url, signature, admin_notes, asset_id, created_at, resolved_at
    from takedown_notices where (${status}::text is null or status = ${status}) order by created_at desc limit 100`;
  const out: NoticeView[] = [];
  for (const n of notices) {
    const found = await candidateAssets(n.infringing_url);
    const ids = [...new Set([...(n.asset_id ? [n.asset_id] : []), ...found.map((c) => c.id)])];
    const rows = ids.length
      ? await sql<{ id: string; status: string; storage_path: string | null; thumb_path: string | null; hotlink_url: string | null; source_url: string | null; workspace: string | null; saver: string | null; saver_id: string | null }[]>`
          select a.id, a.status, a.storage_path, a.thumb_path, a.hotlink_url, a.source_url, w.name as workspace, p.email as saver, a.created_by as saver_id
          from assets a left join workspaces w on w.id = a.workspace_id left join profiles p on p.id = a.created_by
          where a.id = any(${ids}::uuid[])`
      : [];
    const strikes = rows.length
      ? await sql<{ user_id: string; n: number }[]>`select user_id, count(*)::int as n from user_strikes
          where user_id = any(${rows.map((r) => r.saver_id).filter((x): x is string => Boolean(x))}::uuid[]) group by user_id`
      : [];
    const byUser = new Map(strikes.map((s) => [s.user_id, s.n]));
    // Removed assets have no bytes left; show an empty thumbnail for them.
    const live = await withUrls(rows.filter((r) => r.status === "active"));
    const thumbs = new Map(live.map((r) => [r.id, r.thumb_url]));
    out.push({
      ...n,
      created_at: n.created_at.toISOString(),
      resolved_at: n.resolved_at?.toISOString() ?? null,
      candidates: rows.map((r) => ({
        id: r.id, thumb_url: thumbs.get(r.id) ?? "", status: r.status, source_url: r.source_url, workspace: r.workspace, saver: r.saver,
        saver_strikes: r.saver_id ? byUser.get(r.saver_id) ?? 0 : 0,
      })),
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Users
// ---------------------------------------------------------------------------

export interface AdminUser {
  id: string;
  email: string | null;
  full_name: string | null;
  is_admin: boolean;
  suspended_at: string | null;
  strikes: number;
  workspaces: string[];
  created_at: string;
}

export async function searchUsers(q: string): Promise<AdminUser[]> {
  const like = `%${q.replace(/[%_\\]/g, (m) => `\\${m}`)}%`;
  const rows = await serviceDb()<{ id: string; email: string | null; full_name: string | null; is_admin: boolean; suspended_at: Date | null; strikes: number; workspaces: string[] | null; created_at: Date }[]>`
    select p.id, p.email, p.full_name, p.is_admin, p.suspended_at, p.created_at,
      (select count(*)::int from user_strikes s where s.user_id = p.id) as strikes,
      (select array_agg(w.name order by w.created_at) from workspace_members m join workspaces w on w.id = m.workspace_id where m.user_id = p.id) as workspaces
    from profiles p
    where ${q} = '' or p.email ilike ${like} or p.full_name ilike ${like}
    order by (p.suspended_at is not null) desc, p.created_at desc limit 50`;
  return rows.map((r) => ({ ...r, workspaces: r.workspaces ?? [], suspended_at: r.suspended_at?.toISOString() ?? null, created_at: r.created_at.toISOString() }));
}

export async function setSuspended(userId: string, suspended: boolean, adminId: string, reason?: string): Promise<void> {
  if (userId === adminId) throw forbidden("You can't suspend yourself");
  const sql = serviceDb();
  const rows = await sql`update profiles set suspended_at = ${suspended ? sql`coalesce(suspended_at, now())` : null} where id = ${userId} returning id`;
  if (rows.length === 0) throw notFound("User not found");
  if (suspended) await sql`update extension_tokens set revoked_at = now() where user_id = ${userId} and revoked_at is null`;
  await audit({ actorId: adminId, action: suspended ? "user.suspended" : "user.unsuspended", targetType: "user", targetId: userId, meta: { reason: reason ?? null } });
}

export { STRIKE_LIMIT };

// ---------------------------------------------------------------------------
// Concierge
// ---------------------------------------------------------------------------

export interface ConciergeRow {
  id: string;
  slug: string;
  name: string;
  founding_member: boolean;
  founding_expires_at: string | null;
  concierge_consent: string | null;
  owner_email: string | null;
  owner_is_admin: boolean;
  invite_pending: boolean;
  taste_version: number | null;
  starter_pack: string | null;
  credits: number;
  seed: Awaited<ReturnType<typeof workspaceSeedMeter>>;
  created_at: string;
}

export async function listConcierge(): Promise<ConciergeRow[]> {
  const sql = serviceDb();
  const rows = await sql<(Omit<ConciergeRow, "seed" | "created_at" | "founding_expires_at"> & { created_at: Date; founding_expires_at: Date | null })[]>`
    select w.id, w.slug, w.name, w.founding_member, w.founding_expires_at, w.concierge_consent, w.credits_balance as credits, w.created_at,
      p.email as owner_email, coalesce(p.is_admin, false) as owner_is_admin,
      exists (select 1 from workspace_invites i where i.workspace_id = w.id and i.role = 'owner' and i.accepted_at is null and i.expires_at > now()) as invite_pending,
      (select max(version) from taste_profiles t where t.workspace_id = w.id) as taste_version,
      (select g.status from generations g where g.workspace_id = w.id and g.params ? 'starter_pack' order by g.created_at desc limit 1) as starter_pack
    from workspaces w left join profiles p on p.id = w.owner_id
    where w.concierge_consent is not null
    order by w.created_at desc limit 100`;
  const out: ConciergeRow[] = [];
  for (const r of rows) {
    out.push({ ...r, created_at: r.created_at.toISOString(), founding_expires_at: r.founding_expires_at?.toISOString() ?? null, seed: await workspaceSeedMeter(r.id) });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Founding-brand feedback
// ---------------------------------------------------------------------------

export async function listFeedback(): Promise<{ id: string; workspace: string; email: string | null; week_start: string; score: number | null; message: string | null; created_at: string }[]> {
  const rows = await serviceDb()<{ id: string; workspace: string; email: string | null; week_start: Date; score: number | null; message: string | null; created_at: Date }[]>`
    select f.id, w.name as workspace, p.email, f.week_start, f.score, f.message, f.created_at
    from feedback_responses f join workspaces w on w.id = f.workspace_id left join profiles p on p.id = f.user_id
    order by f.created_at desc limit 200`;
  return rows.map((r) => ({ ...r, week_start: r.week_start.toISOString().slice(0, 10), created_at: r.created_at.toISOString() }));
}
