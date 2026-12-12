import "server-only";
/**
 * Share links: client review links, designer briefs and presentations.
 *
 * Members create and manage links through Row Level Security. The public side never does: the
 * server validates the token (`resolvePublicLink`), then reads with the service role and returns
 * only what that page may show: the chosen images, the agency's name, the comments and decisions
 * made on this link. An unknown, expired or revoked token all look the same from outside.
 */
import { z } from "zod";
import { asUser, serviceDb } from "../db";
import { env } from "../env";
import { audit } from "../audit";
import { storage } from "../storage";
import { HttpError, badRequest, notFound } from "../http";
import { getPolicies, linkExpiryDays } from "../agency/policies";
import { blockedMessage, isShareable, partitionShareable, type ShareCandidate } from "./eligibility";
import { hashPasscode, linkTokenHash, newLinkToken, openSealedToken, passcodeMatches } from "./tokens";

export const MAX_LINK_IMAGES = 60;
export type LinkKind = "review" | "brief" | "presentation";

export const createLinkSchema = z.object({
  workspace_id: z.string().uuid(),
  campaign_id: z.string().uuid().nullable().optional(),
  title: z.string().trim().min(1).max(120),
  message: z.string().trim().max(1000).optional(),
  asset_ids: z.array(z.string().uuid()).min(1).max(MAX_LINK_IMAGES),
  passcode: z.string().min(4).max(64).optional(),
  expires_in_days: z.number().int().min(1).max(90).optional(),
  allow_comments: z.boolean().default(true),
  allow_decisions: z.boolean().default(true),
  allow_download: z.boolean().default(false),
  /** The earlier round this link follows: enables side-by-side comparison. */
  parent_link_id: z.string().uuid().nullable().optional(),
});
export type CreateLinkInput = z.infer<typeof createLinkSchema>;

export interface LinkRow {
  id: string;
  workspace_id: string;
  campaign_id: string | null;
  kind: LinkKind;
  title: string;
  message: string | null;
  asset_ids: string[];
  extra_asset_ids: string[];
  replaces: Record<string, string>;
  payload: Record<string, unknown>;
  allow_comments: boolean;
  allow_decisions: boolean;
  allow_download: boolean;
  round: number;
  parent_link_id: string | null;
  expires_at: Date;
  revoked_at: Date | null;
  view_count: number;
  last_viewed_at: Date | null;
  created_by: string | null;
  created_at: Date;
}
/** Columns members may read (the sealed token and the passcode hash are server-only). */
export const LINK_COLS = `id, workspace_id, campaign_id, kind, title, message, asset_ids, extra_asset_ids, replaces, payload,
  allow_comments, allow_decisions, allow_download, round, parent_link_id, expires_at, revoked_at, view_count, last_viewed_at, created_by, created_at`;

export type LinkStatus = "live" | "expired" | "revoked";
export const linkStatus = (l: Pick<LinkRow, "expires_at" | "revoked_at">, now = new Date()): LinkStatus =>
  l.revoked_at ? "revoked" : l.expires_at.getTime() <= now.getTime() ? "expired" : "live";

export const linkUrl = (token: string) => `${env().APP_URL}/review/${token}`;

async function shareCandidates(workspaceIds: string[], ids: string[]): Promise<ShareCandidate[]> {
  if (!ids.length) return [];
  return serviceDb()<ShareCandidate[]>`
    select id, status, license, storage_path, hotlink_url from assets
    where id = any(${ids}::uuid[]) and workspace_id = any(${workspaceIds}::uuid[])`;
}

/**
 * Refuse the whole request when any chosen image may not leave the workspace: silently dropping
 * images would send the client an incomplete set without anyone noticing.
 */
export async function assertShareable(workspaceId: string, assetIds: string[]): Promise<string[]> {
  const parts = partitionShareable(assetIds, await shareCandidates([workspaceId], assetIds));
  if (parts.blocked.length) throw new HttpError(422, "not_shareable", blockedMessage(parts.blocked));
  return parts.ok;
}

/** Of these ids, the ones that may be shared (order kept). For optional extras such as references and logos. */
export async function onlyShareable(workspaceIds: string[], assetIds: string[]): Promise<string[]> {
  return partitionShareable(assetIds, await shareCandidates(workspaceIds, assetIds)).ok;
}

export interface CreatedLink {
  id: string;
  url: string;
  expires_at: string;
  round: number;
}

/** Caller must already have checked editor access (`assertWorkspace`); the insert also runs under RLS. */
export async function createLink(
  userId: string,
  input: CreateLinkInput,
  doc?: { kind: Exclude<LinkKind, "review">; payload: Record<string, unknown>; extraAssetIds?: string[] },
): Promise<CreatedLink> {
  const sql = serviceDb();
  const ws = input.workspace_id;
  if (input.campaign_id) {
    const [c] = await sql`select id from campaigns where id = ${input.campaign_id} and workspace_id = ${ws}`;
    if (!c) throw notFound("Campaign not found");
  }
  const assetIds = await assertShareable(ws, input.asset_ids);
  const policies = await getPolicies(ws);
  if (policies.passcode_required && !input.passcode) throw badRequest("This workspace requires a passcode on every share link");
  const days = linkExpiryDays(policies, input.expires_in_days);

  let round = 1;
  let replaces: Record<string, string> = {};
  let extra: string[] = doc?.extraAssetIds ?? [];
  if (input.parent_link_id) {
    const [parent] = await sql<{ id: string; round: number; asset_ids: string[] }[]>`
      select id, round, asset_ids from review_links where id = ${input.parent_link_id} and workspace_id = ${ws} and kind = 'review'`;
    if (!parent) throw notFound("The earlier review link was not found");
    round = parent.round + 1;
    replaces = await pairWithPrevious(assetIds, parent.asset_ids);
    extra = [...extra, ...(await onlyShareable([ws], [...new Set(Object.values(replaces))]))];
    replaces = Object.fromEntries(Object.entries(replaces).filter(([, prev]) => extra.includes(prev)));
  }

  const t = newLinkToken();
  const [row] = await asUser(userId, (tx) => tx<{ id: string; expires_at: Date }[]>`
    insert into review_links (workspace_id, campaign_id, kind, title, message, token_hash, token_sealed, passcode_hash, asset_ids,
      extra_asset_ids, replaces, payload, allow_comments, allow_decisions, allow_download, round, parent_link_id, expires_at, created_by)
    values (${ws}, ${input.campaign_id ?? null}, ${doc?.kind ?? "review"}, ${input.title}, ${input.message || null}, ${t.hash}, ${t.sealed},
      ${input.passcode ? hashPasscode(input.passcode) : null}, ${assetIds}, ${extra}, ${tx.json(replaces as never)}, ${tx.json((doc?.payload ?? {}) as never)},
      ${doc ? false : input.allow_comments}, ${doc ? false : input.allow_decisions}, ${input.allow_download}, ${round}, ${input.parent_link_id ?? null},
      now() + make_interval(days => ${days}), ${userId})
    returning id, expires_at`);
  await audit({
    workspaceId: ws, actorId: userId, action: "review_link.created", targetType: "review_link", targetId: row!.id,
    meta: { kind: doc?.kind ?? "review", images: assetIds.length, days, passcode: Boolean(input.passcode), campaign_id: input.campaign_id ?? null },
  });
  return { id: row!.id, url: linkUrl(t.token), expires_at: row!.expires_at.toISOString(), round };
}

/**
 * Which image of the previous round does each new image replace? An edit of an earlier image
 * replaces that image; otherwise images pair by position when the picture in that slot changed.
 */
async function pairWithPrevious(current: string[], previous: string[]): Promise<Record<string, string>> {
  const rows = await serviceDb()<{ id: string; source_asset_id: string | null }[]>`
    select a.id, g.source_asset_id from assets a left join generations g on g.id = a.generation_id where a.id = any(${current}::uuid[])`;
  const source = new Map(rows.map((r) => [r.id, r.source_asset_id]));
  const out: Record<string, string> = {};
  const used = new Set<string>();
  for (const id of current) {
    const src = source.get(id);
    if (src && previous.includes(src) && !used.has(src)) {
      out[id] = src;
      used.add(src);
    }
  }
  current.forEach((id, i) => {
    const prev = previous[i];
    if (!out[id] && prev && prev !== id && !used.has(prev) && !current.includes(prev)) {
      out[id] = prev;
      used.add(prev);
    }
  });
  return out;
}

export interface LinkSummary extends Omit<LinkRow, "payload" | "replaces" | "extra_asset_ids"> {
  status: LinkStatus;
  has_passcode: boolean;
  campaign_name: string | null;
  open_comments: number;
  approved: number;
  changes_requested: number;
  cover_ids: string[];
}

export async function listLinks(userId: string, workspaceId: string, opts: { campaignId?: string | null } = {}): Promise<LinkSummary[]> {
  const rows = await asUser(userId, (tx) => tx.unsafe<(LinkRow & { campaign_name: string | null; open_comments: number })[]>(
    `select ${LINK_COLS.split(",").map((c) => `l.${c.trim()}`).join(", ")}, c.name as campaign_name,
       (select count(*)::int from review_comments rc where rc.link_id = l.id and rc.resolved_at is null and rc.parent_id is null) as open_comments
     from review_links l left join campaigns c on c.id = l.campaign_id
     where l.workspace_id = $1 ${opts.campaignId ? "and l.campaign_id = $2" : ""}
     order by l.created_at desc limit 200`,
    opts.campaignId ? [workspaceId, opts.campaignId] : [workspaceId],
  ));
  if (!rows.length) return [];
  const sql = serviceDb();
  const ids = rows.map((r) => r.id);
  const pass = await sql<{ id: string }[]>`select id from review_links where id = any(${ids}::uuid[]) and passcode_hash is not null`;
  const withPass = new Set(pass.map((p) => p.id));
  const decisions = await sql<{ link_id: string; asset_id: string; decision: string }[]>`
    select distinct on (link_id, asset_id) link_id, asset_id, decision from creative_decisions
    where link_id = any(${ids}::uuid[]) and actor_kind = 'client' order by link_id, asset_id, created_at desc`;
  return rows.map(({ payload: _p, replaces: _r, extra_asset_ids: _e, ...r }) => {
    const mine = decisions.filter((d) => d.link_id === r.id && r.asset_ids.includes(d.asset_id));
    return {
      ...r,
      status: linkStatus(r),
      has_passcode: withPass.has(r.id),
      approved: mine.filter((d) => d.decision === "approved").length,
      changes_requested: mine.filter((d) => d.decision !== "approved").length,
      cover_ids: r.asset_ids.slice(0, 4),
    };
  });
}

export async function getLink(userId: string, linkId: string): Promise<(LinkRow & { status: LinkStatus; has_passcode: boolean }) | null> {
  const [row] = await asUser(userId, (tx) => tx.unsafe<LinkRow[]>(`select ${LINK_COLS} from review_links where id = $1`, [linkId]));
  if (!row) return null;
  const [p] = await serviceDb()<{ has: boolean }[]>`select passcode_hash is not null as has from review_links where id = ${linkId}`;
  return { ...row, status: linkStatus(row), has_passcode: Boolean(p?.has) };
}

/** The full link again, for an editor who needs to copy it. */
export async function revealLinkUrl(workspaceId: string, linkId: string): Promise<string> {
  const [row] = await serviceDb()<{ token_sealed: string }[]>`select token_sealed from review_links where id = ${linkId} and workspace_id = ${workspaceId}`;
  const token = row ? openSealedToken(row.token_sealed) : null;
  if (!token) throw notFound("Link not found");
  return linkUrl(token);
}

export const updateLinkSchema = z.object({
  revoke: z.literal(true).optional(),
  expires_in_days: z.number().int().min(1).max(90).optional(),
  allow_comments: z.boolean().optional(),
  allow_decisions: z.boolean().optional(),
  allow_download: z.boolean().optional(),
  /** A new passcode, or null to remove it (refused when policy requires one). */
  passcode: z.string().min(4).max(64).nullable().optional(),
});

export async function updateLink(userId: string, workspaceId: string, linkId: string, patch: z.infer<typeof updateLinkSchema>): Promise<void> {
  const link = await getLink(userId, linkId);
  if (!link || link.workspace_id !== workspaceId) throw notFound("Link not found");
  const policies = await getPolicies(workspaceId);
  if (patch.passcode === null && policies.passcode_required) throw badRequest("This workspace requires a passcode on every share link");
  await asUser(userId, async (tx) => {
    if (patch.revoke) await tx`update review_links set revoked_at = coalesce(revoked_at, now()) where id = ${linkId}`;
    if (patch.expires_in_days) {
      if (link.revoked_at) throw badRequest("A revoked link can't be extended. Create a new one.");
      await tx`update review_links set expires_at = now() + make_interval(days => ${linkExpiryDays(policies, patch.expires_in_days)}) where id = ${linkId}`;
    }
    if (link.kind === "review") {
      if (patch.allow_comments !== undefined) await tx`update review_links set allow_comments = ${patch.allow_comments} where id = ${linkId}`;
      if (patch.allow_decisions !== undefined) await tx`update review_links set allow_decisions = ${patch.allow_decisions} where id = ${linkId}`;
    }
    if (patch.allow_download !== undefined) await tx`update review_links set allow_download = ${patch.allow_download} where id = ${linkId}`;
    if (patch.passcode !== undefined) await tx`update review_links set passcode_hash = ${patch.passcode ? hashPasscode(patch.passcode) : null} where id = ${linkId}`;
  });
  await audit({
    workspaceId, actorId: userId, action: patch.revoke ? "review_link.revoked" : "review_link.updated", targetType: "review_link", targetId: linkId,
    meta: { ...patch, passcode: patch.passcode === undefined ? undefined : patch.passcode ? "set" : "removed" },
  });
}

// ---------------------------------------------------------------------------
// Public side
// ---------------------------------------------------------------------------
export interface PublicLink extends LinkRow {
  passcode_hash: string | null;
}

/** The live link for a token, or null. Unknown, expired and revoked are indistinguishable. */
export async function resolvePublicLink(token: string): Promise<PublicLink | null> {
  const hash = linkTokenHash(token);
  if (!hash) return null;
  const rows = await serviceDb().unsafe<PublicLink[]>(
    `select ${LINK_COLS}, passcode_hash from review_links where token_hash = $1 and revoked_at is null and expires_at > now()`, [hash]);
  return rows[0] ?? null;
}

export const checkPasscode = (link: PublicLink, passcode: string): boolean => Boolean(link.passcode_hash) && passcodeMatches(passcode, link.passcode_hash!);

/** The name shown on the page: the agency's when this is a client workspace, else the workspace's own. */
export async function agencyName(workspaceId: string): Promise<string> {
  const [r] = await serviceDb()<{ name: string }[]>`
    select coalesce(a.name, w.name) as name from workspaces w left join workspaces a on a.id = w.agency_workspace_id where w.id = ${workspaceId}`;
  return r?.name ?? "";
}

export async function recordView(linkId: string): Promise<void> {
  await serviceDb()`update review_links set view_count = view_count + 1, last_viewed_at = now() where id = ${linkId}`;
}

export type ImageVariant = "current" | "previous" | "logo";

/** Which library image a public image request names, or null when the link does not include it. */
export function publicAssetId(link: Pick<LinkRow, "asset_ids" | "extra_asset_ids" | "replaces" | "payload">, key: number, variant: ImageVariant): string | null {
  if (variant === "logo") {
    const id = typeof link.payload.logo_asset_id === "string" ? link.payload.logo_asset_id : null;
    return id && link.extra_asset_ids.includes(id) ? id : null;
  }
  const id = Number.isInteger(key) && key >= 0 ? link.asset_ids[key] : undefined;
  if (!id) return null;
  if (variant === "current") return id;
  const prev = link.replaces[id];
  return prev && link.extra_asset_ids.includes(prev) ? prev : null;
}

/**
 * Bytes for one image of a link. The image must be named by the link and must still be shareable
 * now (it may have been removed, or re-licensed, since the link was made).
 */
export async function loadPublicImage(link: PublicLink, key: number, variant: ImageVariant, size: "thumb" | "full"): Promise<{ buffer: Buffer; mime: string } | null> {
  const id = publicAssetId(link, key, variant);
  if (!id) return null;
  const [a] = await serviceDb()<(ShareCandidate & { thumb_path: string | null; mime: string | null })[]>`
    select id, status, license, storage_path, hotlink_url, thumb_path, mime from assets where id = ${id}`;
  if (!isShareable(a)) return null;
  const useThumb = size === "thumb" && a!.thumb_path;
  try {
    return { buffer: await storage().get("assets", useThumb ? a!.thumb_path! : a!.storage_path!), mime: useThumb ? "image/webp" : a!.mime ?? "image/jpeg" };
  } catch {
    return null;
  }
}
