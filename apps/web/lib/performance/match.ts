/**
 * Match an imported ad to a library image (pure).
 *
 * In order, stopping at the first rule that gives exactly one image:
 *  1. auto_id   - the ad name, file name or ad id contains an Atelier id: the full asset UUID, or the
 *                 short tag `atl-xxxxxxxx` (first 8+ hex characters of the asset id).
 *  2. auto_file - the export's image / file name equals the image's original file name (extension,
 *                 case and punctuation ignored).
 *  3. auto_name - the ad name equals the image's original file name in the same way.
 * Ambiguous matches (two images with the same name) are left for the manual link.
 */
import { normaliseName } from "./detect";

export type LinkSource = "auto_id" | "auto_file" | "auto_name" | "manual";
export interface MatchCandidate {
  id: string;
  /** Original file name or title stored with the asset. */
  title: string | null;
}
export interface CreativeToMatch {
  external_id: string;
  name: string;
  file_name: string | null;
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const SHORT = /(?:^|[^a-z0-9])atl-([0-9a-f]{8,32})(?![0-9a-f])/gi;

/** The tag Atelier puts in export file names so later imports match: atl-<first 8 hex of the asset id>. */
export function atelierTag(assetId: string): string {
  return `atl-${assetId.replace(/-/g, "").slice(0, 8).toLowerCase()}`;
}

/** Atelier ids found in a string: full UUIDs and short-tag prefixes (hex, no dashes). */
export function extractAtelierIds(text: string): { full: string[]; prefixes: string[] } {
  const full = [...text.matchAll(UUID)].map((m) => m[0].toLowerCase());
  const prefixes = [...text.matchAll(SHORT)].map((m) => m[1]!.toLowerCase());
  return { full, prefixes };
}

function unique<T>(xs: T[]): T | null {
  return xs.length === 1 ? xs[0]! : null;
}

export function matchCreative(c: CreativeToMatch, assets: MatchCandidate[]): { assetId: string; source: LinkSource } | null {
  const hay = [c.name, c.file_name ?? "", c.external_id].join(" ");
  const ids = extractAtelierIds(hay);
  if (ids.full.length || ids.prefixes.length) {
    const byId = assets.filter((a) => {
      const compact = a.id.replace(/-/g, "").toLowerCase();
      return ids.full.includes(a.id.toLowerCase()) || ids.prefixes.some((p) => compact.startsWith(p));
    });
    const one = unique(byId);
    if (one) return { assetId: one.id, source: "auto_id" };
  }
  const titled = assets.filter((a) => a.title && normaliseName(a.title).length >= 3);
  if (c.file_name) {
    const want = normaliseName(c.file_name.split(/[\\/]/).pop() ?? c.file_name);
    const one = want.length >= 3 ? unique(titled.filter((a) => normaliseName(a.title!) === want)) : null;
    if (one) return { assetId: one.id, source: "auto_file" };
  }
  const wantName = normaliseName(c.name);
  const one = wantName.length >= 3 ? unique(titled.filter((a) => normaliseName(a.title!) === wantName)) : null;
  return one ? { assetId: one.id, source: "auto_name" } : null;
}
