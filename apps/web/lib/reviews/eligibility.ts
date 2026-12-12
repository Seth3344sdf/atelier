/**
 * Which library images may leave the workspace on a share link (review, brief, presentation).
 *
 * The rule is an allowlist, not a blocklist: an image is shareable only when it is active, stored by
 * Atelier (never hotlinked) and its licence is one the brand may show to other people. Saved
 * third-party web images and hotlinked stock therefore can never appear on a public page
 * (founder's constraint 4). The same check runs when a link is made and every time an image is served.
 *
 * Pure: no database, safe to import anywhere.
 */
export const SHAREABLE_LICENSES = ["owned", "generated", "cc0", "cc_by"] as const;

export interface ShareCandidate {
  id: string;
  status: string;
  license: string;
  storage_path: string | null;
  hotlink_url: string | null;
}

export type ShareBlock = "missing" | "removed" | "third_party_saved" | "hotlinked" | "licence";

export function shareBlock(a: ShareCandidate | undefined | null): ShareBlock | null {
  if (!a) return "missing";
  if (a.status !== "active") return "removed";
  if (a.license === "third_party_saved") return "third_party_saved";
  if (a.hotlink_url || !a.storage_path || a.license === "unsplash") return "hotlinked";
  if (!(SHAREABLE_LICENSES as readonly string[]).includes(a.license)) return "licence";
  return null;
}

export const isShareable = (a: ShareCandidate | undefined | null): boolean => shareBlock(a) === null;

export interface SharePartition {
  ok: string[];
  blocked: { id: string; reason: ShareBlock }[];
}

/** Split the ids someone asked to share into those that may be shared and those that may not, keeping the asked order. */
export function partitionShareable(askedIds: string[], rows: ShareCandidate[]): SharePartition {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const out: SharePartition = { ok: [], blocked: [] };
  for (const id of [...new Set(askedIds)]) {
    const reason = shareBlock(byId.get(id));
    if (reason) out.blocked.push({ id, reason });
    else out.ok.push(id);
  }
  return out;
}

const REASON_TEXT: Record<ShareBlock, string> = {
  missing: "not in this workspace",
  removed: "removed from the library",
  third_party_saved: "saved from the web (private to your workspace)",
  hotlinked: "hotlinked stock (it can only be shown inside Atelier)",
  licence: "under a licence that does not allow sharing",
};

/** One sentence for the person making the link: what was blocked and why. */
export function blockedMessage(blocked: SharePartition["blocked"]): string {
  if (blocked.length === 0) return "";
  const counts = new Map<ShareBlock, number>();
  for (const b of blocked) counts.set(b.reason, (counts.get(b.reason) ?? 0) + 1);
  const parts = [...counts].map(([reason, n]) => `${n} ${REASON_TEXT[reason]}`);
  const n = blocked.length;
  return `${n} image${n === 1 ? "" : "s"} can't be shared outside the workspace: ${parts.join("; ")}. Remove ${n === 1 ? "it" : "them"} from the selection and try again.`;
}
