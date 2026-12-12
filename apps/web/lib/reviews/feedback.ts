import "server-only";
/**
 * Comments, decisions and notifications.
 *
 *  - Team members comment and decide through Row Level Security, as themselves.
 *  - A client on a review link has no account: the server has already validated the token, checks
 *    the link's permissions here and writes with the service role, tagging the row with the link.
 *  - Every client decision also becomes a taste signal (`recordSignal`) on the workspace's client
 *    profile when it has one, else on the brand profile. Signals never leave the workspace.
 */
import { z } from "zod";
import { asUser, serviceDb } from "../db";
import { env } from "../env";
import { escapeHtml, sendEmail } from "../email";
import { HttpError, badRequest, forbidden, notFound } from "../http";
import { recordSignal } from "../taste/signals";
import { advanceCampaign } from "../agency/approvals";
import { getPolicies } from "../agency/policies";
import { oncePer } from "./limits";
import type { LinkRow } from "./links";

export const MAX_COMMENTS_PER_LINK = 500;

const pinSchema = z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1) });
const nameSchema = z.string().trim().min(1).max(80);

export const clientCommentSchema = z.object({
  image: z.number().int().min(0),
  name: nameSchema,
  body: z.string().trim().min(1).max(2000),
  pin: pinSchema.nullable().optional(),
  parent_id: z.string().uuid().nullable().optional(),
});
export const clientDecisionSchema = z.object({
  image: z.number().int().min(0),
  name: nameSchema,
  decision: z.enum(["approved", "changes_requested"]),
  reason: z.string().trim().max(2000).optional(),
});

export interface CommentRow {
  id: string;
  workspace_id: string;
  link_id: string | null;
  asset_id: string;
  parent_id: string | null;
  author_kind: "team" | "client";
  author_user_id: string | null;
  author_name: string;
  body: string;
  pin: { x: number; y: number } | null;
  resolved_at: Date | null;
  created_at: Date;
}
const COMMENT_COLS = "id, workspace_id, link_id, asset_id, parent_id, author_kind, author_user_id, author_name, body, pin, resolved_at, created_at";

export interface DecisionRow {
  id: string;
  workspace_id: string;
  asset_id: string;
  campaign_id: string | null;
  link_id: string | null;
  decision: "approved" | "changes_requested" | "rejected";
  reason: string | null;
  actor_kind: "team" | "client";
  actor_user_id: string | null;
  actor_name: string;
  created_at: Date;
}

// ---------------------------------------------------------------------------
// Notifications
// ---------------------------------------------------------------------------
export async function notifyWorkspace(workspaceId: string, n: { kind: string; title: string; body?: string; href?: string; emailKey?: string }): Promise<void> {
  const sql = serviceDb();
  await sql`insert into notifications (workspace_id, kind, title, body, href) values (${workspaceId}, ${n.kind}, ${n.title.slice(0, 200)}, ${n.body?.slice(0, 500) ?? null}, ${n.href ?? null})`;
  const policies = await getPolicies(workspaceId);
  if (!policies.notify_email) return;
  // One email per subject per ten minutes: a client working through twelve images sends one, not twelve.
  if (n.emailKey && !(await oncePer(`notify:${n.emailKey}`, 600))) return;
  const to = await sql<{ email: string }[]>`
    select p.email from workspace_members m join profiles p on p.id = m.user_id
    where m.workspace_id = ${workspaceId} and p.email is not null and p.suspended_at is null
      and ${policies.notify_roles === "admins" ? sql`(m.role = 'owner' or m.title = 'administrator')` : sql`m.role in ('owner','editor')`}
    limit 25`;
  const url = n.href ? `${env().APP_URL}${n.href}` : env().APP_URL;
  for (const r of to) {
    await sendEmail({
      to: r.email, kind: `notify_${n.kind}`, subject: n.title.slice(0, 150),
      html: `<p>${escapeHtml(n.title)}</p>${n.body ? `<p>${escapeHtml(n.body)}</p>` : ""}<p><a href="${escapeHtml(url)}">Open in Atelier</a></p>`,
    });
  }
}

export async function listNotifications(userId: string, workspaceId: string) {
  const rows = await asUser(userId, (tx) => tx<{ id: string; kind: string; title: string; body: string | null; href: string | null; read_by: string[]; created_at: Date }[]>`
    select id, kind, title, body, href, read_by, created_at from notifications where workspace_id = ${workspaceId} order by created_at desc limit 60`);
  return rows.map(({ read_by, ...r }) => ({ ...r, read: read_by.includes(userId) }));
}

/** Caller has already been checked as a member of the workspace. */
export async function markNotificationsRead(userId: string, workspaceId: string): Promise<void> {
  await serviceDb()`update notifications set read_by = array_append(read_by, ${userId}::uuid)
    where workspace_id = ${workspaceId} and not (${userId}::uuid = any(read_by))`;
}

async function slugOf(workspaceId: string): Promise<string> {
  const [w] = await serviceDb()<{ slug: string }[]>`select slug from workspaces where id = ${workspaceId}`;
  return w?.slug ?? "";
}

// ---------------------------------------------------------------------------
// Client (share link) writes
// ---------------------------------------------------------------------------
function linkImage(link: Pick<LinkRow, "asset_ids">, index: number): string {
  const id = link.asset_ids[index];
  if (!id) throw notFound("That image is not part of this review");
  return id;
}

export async function addClientComment(link: LinkRow, raw: unknown): Promise<CommentRow> {
  if (link.kind !== "review" || !link.allow_comments) throw forbidden("Comments are switched off for this link");
  const input = clientCommentSchema.parse(raw);
  const assetId = linkImage(link, input.image);
  const sql = serviceDb();
  const [n] = await sql<{ n: number }[]>`select count(*)::int as n from review_comments where link_id = ${link.id}`;
  if ((n?.n ?? 0) >= MAX_COMMENTS_PER_LINK) throw new HttpError(429, "too_many_comments", "This review has reached its comment limit");
  if (input.parent_id) {
    const [p] = await sql`select id from review_comments where id = ${input.parent_id} and link_id = ${link.id} and asset_id = ${assetId} and parent_id is null`;
    if (!p) throw notFound("That comment is not part of this review");
  }
  const rows = await sql.unsafe<CommentRow[]>(
    `insert into review_comments (workspace_id, link_id, asset_id, parent_id, author_kind, author_name, body, pin)
     values ($1, $2, $3, $4, 'client', $5, $6, $7::text::jsonb) returning ${COMMENT_COLS}`,
    [link.workspace_id, link.id, assetId, input.parent_id ?? null, input.name, input.body, input.pin ? JSON.stringify(input.pin) : null],
  );
  await notifyWorkspace(link.workspace_id, {
    kind: "review_comment", title: `${input.name} commented on “${link.title}”`, body: input.body.slice(0, 280),
    href: `/w/${await slugOf(link.workspace_id)}/approvals/${link.id}`, emailKey: `link:${link.id}`,
  });
  return rows[0]!;
}

export async function addClientDecision(link: LinkRow, raw: unknown): Promise<DecisionRow> {
  if (link.kind !== "review" || !link.allow_decisions) throw forbidden("Decisions are switched off for this link");
  const input = clientDecisionSchema.parse(raw);
  const assetId = linkImage(link, input.image);
  const reason = input.reason?.trim() || null;
  if (input.decision === "changes_requested" && (!reason || reason.length < 3)) throw badRequest("Say what should change");
  const sql = serviceDb();
  const [row] = await sql<DecisionRow[]>`
    insert into creative_decisions (workspace_id, asset_id, campaign_id, link_id, decision, reason, actor_kind, actor_name)
    values (${link.workspace_id}, ${assetId}, ${link.campaign_id}, ${link.id}, ${input.decision}, ${reason}, 'client', ${input.name})
    returning id, workspace_id, asset_id, campaign_id, link_id, decision, reason, actor_kind, actor_user_id, actor_name, created_at`;
  await recordClientSignal(link, assetId, input.decision, reason);
  if (link.campaign_id) await advanceCampaign(link.campaign_id).catch((e: unknown) => console.warn("[reviews] could not advance the campaign:", e));
  await notifyWorkspace(link.workspace_id, {
    kind: "review_decision",
    title: `${input.name} ${input.decision === "approved" ? "approved an image" : "requested changes"} on “${link.title}”`,
    body: reason?.slice(0, 280) ?? undefined,
    href: `/w/${await slugOf(link.workspace_id)}/approvals/${link.id}`, emailKey: `link:${link.id}`,
  });
  return row!;
}

/**
 * One signal per image per link: a client who changes their mind replaces their earlier signal
 * rather than stacking a second one. Goes to the workspace's client profile when there is one.
 */
async function recordClientSignal(link: LinkRow, assetId: string, decision: "approved" | "changes_requested", reason: string | null): Promise<void> {
  const sql = serviceDb();
  try {
    await sql`delete from taste_signals where workspace_id = ${link.workspace_id} and asset_id = ${assetId} and source = 'review' and meta->>'link_id' = ${link.id}`;
    const [track] = await sql<{ id: string }[]>`select id from taste_tracks where workspace_id = ${link.workspace_id} and kind = 'client' order by created_at limit 1`;
    await recordSignal({
      workspaceId: link.workspace_id, kind: decision === "approved" ? "approve" : "reject", assetId, trackId: track?.id ?? null,
      note: reason, source: "review", meta: { link_id: link.id, decision, by: "client" },
    });
  } catch (e) {
    // The decision is already stored; a signal that could not be written must not fail the client's request.
    console.warn("[reviews] could not record the taste signal:", e instanceof Error ? e.message : e);
  }
}

// ---------------------------------------------------------------------------
// Team writes (Row Level Security)
// ---------------------------------------------------------------------------
async function displayName(userId: string): Promise<string> {
  const [p] = await serviceDb()<{ name: string | null }[]>`select coalesce(nullif(full_name, ''), email) as name from profiles where id = ${userId}`;
  return (p?.name ?? "A teammate").slice(0, 80);
}

export const teamCommentSchema = z.object({
  workspace_id: z.string().uuid(),
  link_id: z.string().uuid().nullable().optional(),
  asset_id: z.string().uuid(),
  body: z.string().trim().min(1).max(2000),
  pin: pinSchema.nullable().optional(),
  parent_id: z.string().uuid().nullable().optional(),
});

export async function addTeamComment(userId: string, input: z.infer<typeof teamCommentSchema>): Promise<CommentRow> {
  const name = await displayName(userId);
  return asUser(userId, async (tx) => {
    if (input.link_id) {
      const [l] = await tx<{ asset_ids: string[] }[]>`select asset_ids from review_links where id = ${input.link_id} and workspace_id = ${input.workspace_id}`;
      if (!l || !l.asset_ids.includes(input.asset_id)) throw notFound("That image is not part of this review");
    }
    if (input.parent_id) {
      const [p] = await tx`select id from review_comments where id = ${input.parent_id} and workspace_id = ${input.workspace_id} and asset_id = ${input.asset_id} and parent_id is null`;
      if (!p) throw notFound("Comment not found");
    }
    const rows = await tx.unsafe<CommentRow[]>(
      `insert into review_comments (workspace_id, link_id, asset_id, parent_id, author_kind, author_user_id, author_name, body, pin)
       values ($1, $2, $3, $4, 'team', $5, $6, $7, $8::text::jsonb) returning ${COMMENT_COLS}`,
      [input.workspace_id, input.link_id ?? null, input.asset_id, input.parent_id ?? null, userId, name, input.body, input.pin ? JSON.stringify(input.pin) : null],
    );
    return rows[0]!;
  });
}

/** Resolve or reopen a thread (editors; enforced by RLS: a viewer's update matches no row). */
export async function setCommentResolved(userId: string, workspaceId: string, commentId: string, resolved: boolean): Promise<void> {
  const rows = await asUser(userId, (tx) => tx`
    update review_comments set resolved_at = ${resolved ? new Date() : null}, resolved_by = ${resolved ? userId : null}
    where id = ${commentId} and workspace_id = ${workspaceId} and parent_id is null returning id`);
  if (rows.length === 0) throw notFound("Comment not found, or you can't resolve it");
}

export async function deleteComment(userId: string, workspaceId: string, commentId: string): Promise<void> {
  const rows = await asUser(userId, (tx) => tx`delete from review_comments where id = ${commentId} and workspace_id = ${workspaceId} returning id`);
  if (rows.length === 0) throw notFound("Comment not found, or you can't delete it");
}

export const teamDecisionSchema = z.object({
  workspace_id: z.string().uuid(),
  asset_id: z.string().uuid(),
  link_id: z.string().uuid().nullable().optional(),
  campaign_id: z.string().uuid().nullable().optional(),
  decision: z.enum(["approved", "changes_requested", "rejected"]),
  reason: z.string().trim().max(2000).optional(),
});

export async function addTeamDecision(userId: string, input: z.infer<typeof teamDecisionSchema>): Promise<DecisionRow> {
  const reason = input.reason?.trim() || null;
  if (input.decision !== "approved" && (!reason || reason.length < 3)) throw badRequest("Say why, so the history is useful later");
  const name = await displayName(userId);
  return asUser(userId, async (tx) => {
    let campaignId = input.campaign_id ?? null;
    if (input.link_id) {
      const [l] = await tx<{ campaign_id: string | null; asset_ids: string[] }[]>`select campaign_id, asset_ids from review_links where id = ${input.link_id} and workspace_id = ${input.workspace_id}`;
      if (!l || !l.asset_ids.includes(input.asset_id)) throw notFound("That image is not part of this review");
      campaignId = l.campaign_id;
    } else if (campaignId) {
      const [c] = await tx`select id from campaigns where id = ${campaignId} and workspace_id = ${input.workspace_id}`;
      if (!c) throw notFound("Campaign not found");
    }
    const [row] = await tx<DecisionRow[]>`
      insert into creative_decisions (workspace_id, asset_id, campaign_id, link_id, decision, reason, actor_kind, actor_user_id, actor_name)
      values (${input.workspace_id}, ${input.asset_id}, ${campaignId}, ${input.link_id ?? null}, ${input.decision}, ${reason}, 'team', ${userId}, ${name})
      returning id, workspace_id, asset_id, campaign_id, link_id, decision, reason, actor_kind, actor_user_id, actor_name, created_at`;
    return row!;
  });
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------
export async function listComments(userId: string, where: { workspaceId: string; linkId?: string | null; assetIds?: string[] }): Promise<CommentRow[]> {
  return asUser(userId, (tx) => tx.unsafe<CommentRow[]>(
    `select ${COMMENT_COLS} from review_comments where workspace_id = $1
       ${where.linkId ? "and (link_id = $2 or (link_id is null and asset_id = any($3::uuid[])))" : "and asset_id = any($3::uuid[]) and $2::uuid is null"}
     order by created_at limit 1000`,
    [where.workspaceId, where.linkId ?? null, where.assetIds ?? []],
  ));
}

/** Comments and the latest client decision per image, for the public page. Service read after token validation. */
export async function linkFeedback(link: Pick<LinkRow, "id" | "asset_ids">): Promise<{ comments: CommentRow[]; decisions: DecisionRow[] }> {
  const sql = serviceDb();
  const comments = await sql.unsafe<CommentRow[]>(`select ${COMMENT_COLS} from review_comments where link_id = $1 order by created_at limit 1000`, [link.id]);
  const decisions = await sql<DecisionRow[]>`
    select distinct on (asset_id) id, workspace_id, asset_id, campaign_id, link_id, decision, reason, actor_kind, actor_user_id, actor_name, created_at
    from creative_decisions where link_id = ${link.id} and actor_kind = 'client' order by asset_id, created_at desc`;
  return { comments, decisions };
}

export const historyQuerySchema = z.object({
  workspace_id: z.string().uuid(),
  who: z.enum(["all", "client", "team"]).default("all"),
  decision: z.enum(["all", "approved", "changes_requested", "rejected"]).default("all"),
  campaign_id: z.string().uuid().optional(),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});

export interface HistoryEntry {
  id: string;
  asset_id: string;
  decision: "approved" | "changes_requested" | "rejected";
  reason: string | null;
  actor_kind: "team" | "client";
  actor_name: string;
  campaign_id: string | null;
  campaign_name: string | null;
  link_id: string | null;
  link_title: string | null;
  /** "review" for decisions made in a review, "rating" for the approve / reject buttons on generated images. */
  via: "review" | "rating";
  created_at: Date;
}

/**
 * Every decision in the workspace, newest first: review decisions (client and team) together with
 * the approve / reject ratings people give generated images. Read through Row Level Security.
 */
export async function decisionHistory(userId: string, q: z.infer<typeof historyQuerySchema>): Promise<{ entries: HistoryEntry[]; totals: Record<string, number> }> {
  return asUser(userId, async (tx) => {
    const rows = await tx<HistoryEntry[]>`
      select * from (
        select d.id::text as id, d.asset_id, d.decision, d.reason, d.actor_kind, d.actor_name, d.campaign_id, c.name as campaign_name,
          d.link_id, l.title as link_title, 'review' as via, d.created_at
        from creative_decisions d left join campaigns c on c.id = d.campaign_id left join review_links l on l.id = d.link_id
        where d.workspace_id = ${q.workspace_id}
        union all
        select f.id::text, f.asset_id, case f.rating when 'rejected' then 'rejected' else 'approved' end, f.reason, 'team',
          coalesce(nullif(p.full_name, ''), p.email, 'A teammate'), g.campaign_id, c.name, null::uuid, null::text, 'rating', f.created_at
        from taste_feedback f left join profiles p on p.id = f.user_id left join generations g on g.id = f.generation_id
          left join campaigns c on c.id = g.campaign_id
        where f.workspace_id = ${q.workspace_id} and f.asset_id is not null and f.rating in ('approved','rejected')
      ) h
      where true
        ${q.who !== "all" ? tx`and h.actor_kind = ${q.who}` : tx``}
        ${q.decision !== "all" ? tx`and h.decision = ${q.decision}` : tx``}
        ${q.campaign_id ? tx`and h.campaign_id = ${q.campaign_id}` : tx``}
        ${q.from ? tx`and h.created_at >= ${q.from}::date` : tx``}
        ${q.to ? tx`and h.created_at < ${q.to}::date + 1` : tx``}
      order by h.created_at desc limit ${q.limit}`;
    const totals = await tx<{ decision: string; n: number }[]>`
      select decision, count(*)::int as n from (
        select decision from creative_decisions where workspace_id = ${q.workspace_id}
        union all
        select case rating when 'rejected' then 'rejected' else 'approved' end from taste_feedback
        where workspace_id = ${q.workspace_id} and asset_id is not null and rating in ('approved','rejected')
      ) t group by decision`;
    return { entries: rows, totals: Object.fromEntries(totals.map((t) => [t.decision, t.n])) };
  });
}
