/**
 * Recap arithmetic (B17 monthly, B18 yearly): pure functions, no I/O.
 *
 *   parsePeriod("2026-12" | "2026")     the UTC range a recap covers
 *   enoughActivity(counts)              below MIN_RECAP_EVENTS a recap says "not enough yet"
 *   profileShift(before, after)         what changed between two versions of a taste profile
 *   topColours(assets)                  merged palette of a set of images
 */
import { buildPalette, type PaletteColour } from "./profile";

export interface Period {
  kind: "month" | "year";
  /** "2026-12" or "2026". */
  key: string;
  label: string;
  from: Date;
  to: Date;
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export function parsePeriod(value: string | null | undefined, now = new Date()): Period | null {
  const v = (value ?? "").trim();
  const m = /^(\d{4})-(\d{2})$/.exec(v);
  if (m) {
    const y = Number(m[1]), mo = Number(m[2]);
    if (y < 2020 || y > 2100 || mo < 1 || mo > 12) return null;
    const from = new Date(Date.UTC(y, mo - 1, 1));
    if (from > now) return null;
    return { kind: "month", key: v, label: `${MONTHS[mo - 1]} ${y}`, from, to: new Date(Date.UTC(y, mo, 1)) };
  }
  const yy = /^(\d{4})$/.exec(v);
  if (yy) {
    const y = Number(yy[1]);
    if (y < 2020 || y > 2100) return null;
    const from = new Date(Date.UTC(y, 0, 1));
    if (from > now) return null;
    return { kind: "year", key: v, label: String(y), from, to: new Date(Date.UTC(y + 1, 0, 1)) };
  }
  return null;
}

export const monthKey = (d: Date) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
export const monthLabel = (key: string) => { const [y, m] = key.split("-"); return `${MONTHS[Number(m) - 1]} ${y}`; };

export interface RecapCounts {
  saved: number;
  uploaded: number;
  made: number;
  approved: number;
  rejected: number;
  favourites: number;
  exported: number;
}

/** A recap needs at least this many things to have happened; fewer and the numbers would be noise. */
export const MIN_RECAP_EVENTS = 5;
export const totalEvents = (c: RecapCounts) => c.saved + c.uploaded + c.made + c.approved + c.rejected + c.favourites + c.exported;
export const enoughActivity = (c: RecapCounts) => totalEvents(c) >= MIN_RECAP_EVENTS;

export interface VersionLike {
  version: number;
  mood: { term: string }[];
  palette: { hex: string }[];
}

export interface ProfileShift {
  changed: boolean;
  versions: number;
  moodAdded: string[];
  moodDropped: string[];
  coloursAdded: string[];
  coloursDropped: string[];
  summary: string;
}

export function profileShift(before: VersionLike | null, after: VersionLike | null, versionsInPeriod: number): ProfileShift {
  const none: ProfileShift = { changed: false, versions: versionsInPeriod, moodAdded: [], moodDropped: [], coloursAdded: [], coloursDropped: [], summary: "" };
  if (!after) return { ...none, summary: "There was no taste profile yet." };
  if (!before) {
    return { ...none, changed: true, moodAdded: after.mood.map((m) => m.term).slice(0, 5), coloursAdded: after.palette.map((p) => p.hex).slice(0, 6), summary: "The profile was built for the first time." };
  }
  if (before.version === after.version) return { ...none, summary: "The profile did not change." };
  const bm = new Set(before.mood.map((m) => m.term.toLowerCase())), am = new Set(after.mood.map((m) => m.term.toLowerCase()));
  const bp = new Set(before.palette.map((p) => p.hex.toLowerCase())), ap = new Set(after.palette.map((p) => p.hex.toLowerCase()));
  const moodAdded = [...am].filter((t) => !bm.has(t)).slice(0, 5);
  const moodDropped = [...bm].filter((t) => !am.has(t)).slice(0, 5);
  const coloursAdded = [...ap].filter((h) => !bp.has(h)).slice(0, 6);
  const coloursDropped = [...bp].filter((h) => !ap.has(h)).slice(0, 6);
  const changed = moodAdded.length + moodDropped.length + coloursAdded.length + coloursDropped.length > 0;
  const bits: string[] = [];
  if (moodAdded.length) bits.push(`gained ${moodAdded.join(", ")}`);
  if (moodDropped.length) bits.push(`let go of ${moodDropped.join(", ")}`);
  if (coloursAdded.length) bits.push(`${coloursAdded.length} new colour${coloursAdded.length === 1 ? "" : "s"} in the palette`);
  return {
    changed, versions: versionsInPeriod, moodAdded, moodDropped, coloursAdded, coloursDropped,
    summary: changed ? `The profile ${bits.join("; ")}.` : "The profile was rebuilt, and its mood and palette stayed the same.",
  };
}

export function topColours(assets: { palette: { hex: string; proportion: number }[] | null }[], size = 6): PaletteColour[] {
  return buildPalette(assets.flatMap((a) => (a.palette?.length ? [{ palette: a.palette }] : [])), size);
}

/** Licences whose images may appear on a card that leaves the workspace (constraint 4): never saved third-party or hotlinked stock. */
export const SHAREABLE_LICENSES = ["owned", "generated", "cc0"] as const;
export const isShareable = (a: { license: string; origin: string; hotlink_url?: string | null }) =>
  (SHAREABLE_LICENSES as readonly string[]).includes(a.license) && a.origin !== "stock_unsplash" && !a.hotlink_url;
