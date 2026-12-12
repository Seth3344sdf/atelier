import "server-only";
/**
 * What a share page may show, and nothing else. Built after the token (and passcode, when set)
 * has been validated. Images are named by their position on the link, never by library id, and
 * the response carries no workspace id, slug, member, campaign or storage path.
 */
import { cookies } from "next/headers";
import { serviceDb } from "../db";
import { env } from "../env";
import { isShareable, type ShareCandidate } from "./eligibility";
import { agencyName, publicAssetId, type PublicLink } from "./links";
import { linkFeedback } from "./feedback";
import { passCookieName, passCookieValid, passCookieValue } from "./tokens";

export interface PublicImage {
  key: number;
  width: number | null;
  height: number | null;
  /** False when the image has since been removed: the page shows a neutral placeholder. */
  available: boolean;
  has_previous: boolean;
  decision: { decision: "approved" | "changes_requested" | "rejected"; reason: string | null; by: string; at: string } | null;
}
export interface PublicComment {
  id: string;
  image: number;
  parent_id: string | null;
  author: string;
  from: "team" | "client";
  body: string;
  pin: { x: number; y: number } | null;
  resolved: boolean;
  at: string;
}
export interface PublicReview {
  kind: "review" | "brief" | "presentation";
  title: string;
  message: string | null;
  agency_name: string;
  round: number;
  expires_at: string;
  permissions: { comment: boolean; decide: boolean; download: boolean };
  images: PublicImage[];
  comments: PublicComment[];
  /** Briefs and presentations: the frozen document. */
  document: Record<string, unknown> | null;
  has_logo: boolean;
}

export const PUBLIC_HEADERS = { "X-Robots-Tag": "noindex, nofollow, noarchive", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } as const;

export async function passcodeSatisfied(link: PublicLink): Promise<boolean> {
  if (!link.passcode_hash) return true;
  const store = await cookies();
  return passCookieValid(store.get(passCookieName(link.id))?.value, link.id, link.passcode_hash);
}

export async function grantPasscode(link: PublicLink): Promise<void> {
  if (!link.passcode_hash) return;
  const store = await cookies();
  store.set(passCookieName(link.id), passCookieValue(link.id, link.passcode_hash), {
    httpOnly: true, sameSite: "lax", secure: env().APP_URL.startsWith("https"), path: "/", maxAge: 12 * 3600,
  });
}

export async function publicView(link: PublicLink): Promise<PublicReview> {
  const ids = [...link.asset_ids, ...link.extra_asset_ids];
  const rows = ids.length
    ? await serviceDb()<(ShareCandidate & { width: number | null; height: number | null })[]>`
        select id, status, license, storage_path, hotlink_url, width, height from assets where id = any(${ids}::uuid[])`
    : [];
  const byId = new Map(rows.map((r) => [r.id, r]));
  const { comments, decisions } = link.kind === "review" ? await linkFeedback(link) : { comments: [], decisions: [] };
  const decisionBy = new Map(decisions.map((d) => [d.asset_id, d]));
  const indexOf = new Map(link.asset_ids.map((id, i) => [id, i]));
  const { logo_asset_id: _logo, ...document } = link.payload as Record<string, unknown>;
  return {
    kind: link.kind,
    title: link.title,
    message: link.message,
    agency_name: await agencyName(link.workspace_id),
    round: link.round,
    expires_at: link.expires_at.toISOString(),
    permissions: { comment: link.kind === "review" && link.allow_comments, decide: link.kind === "review" && link.allow_decisions, download: link.allow_download },
    images: link.asset_ids.map((id, key) => {
      const a = byId.get(id);
      const d = decisionBy.get(id);
      const prev = publicAssetId(link, key, "previous");
      return {
        key, width: a?.width ?? null, height: a?.height ?? null, available: isShareable(a),
        has_previous: Boolean(prev && isShareable(byId.get(prev))),
        decision: d ? { decision: d.decision, reason: d.reason, by: d.actor_name, at: d.created_at.toISOString() } : null,
      };
    }),
    comments: comments.flatMap((c) => {
      const image = indexOf.get(c.asset_id);
      return image === undefined ? [] : [{ id: c.id, image, parent_id: c.parent_id, author: c.author_name, from: c.author_kind, body: c.body, pin: c.pin, resolved: Boolean(c.resolved_at), at: c.created_at.toISOString() }];
    }),
    document: link.kind === "review" ? null : document,
    has_logo: Boolean(publicAssetId(link, 0, "logo") && isShareable(byId.get(publicAssetId(link, 0, "logo")!))),
  };
}
