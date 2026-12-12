/**
 * Visual characteristics and how the creatives that have them performed (pure).
 *
 * Each linked creative gets a set of yes/no attributes from its image analysis (palette, light,
 * composition, background, subjects, tags, visible text, brand match). For every attribute we pool
 * the results of the creatives with it and without it and compare CTR, CVR and ROAS.
 *
 * This is correlation, not cause: ads differ in audience, budget and timing as well as in looks.
 * "Clears the bar" means all of:
 *   - at least MIN_GROUP creatives on each side,
 *   - at least MIN_IMPRESSIONS impressions (CTR) or MIN_CLICKS clicks (CVR) on each side,
 *   - a two-proportion z-test at p < 0.01 (stricter than 0.05 because many attributes are compared
 *     and impressions of one creative are not independent),
 *   - creative by creative it holds too: taking every pair of one creative with the characteristic and
 *     one without, the side that is ahead overall wins at least three pairs in four. This stops one
 *     large creative from carrying the comparison, which pooled impressions alone would allow.
 */
import { hexToRgb, rgbToHsl, rgbToLab } from "@atelier/shared";
import { addTotals, ctr, cvr, EMPTY_TOTALS, roas, type Totals } from "./metrics";
import { twoProportionZ } from "./stats";
import type { AbVariable } from "./variations";

export const ATTRIBUTE_RULES = { minGroup: 3, minImpressions: 1000, minClicks: 100, alpha: 0.01, pairWins: 0.75, maxTags: 6 } as const;

export interface AssetFeatures {
  analysis: Record<string, unknown> | null;
  palette: { hex: string; proportion: number }[] | null;
  tags: string[];
  brand_match: number | null;
}
export interface AttributeInput {
  creative_id: string;
  totals: Totals;
  asset: AssetFeatures;
}
export type AttributeGroup = "palette" | "light" | "composition" | "background" | "subjects" | "text" | "brand" | "tags";

interface Def {
  key: string;
  label: string;
  group: AttributeGroup;
  test: (a: AssetFeatures) => boolean | null;
}

const text = (a: AssetFeatures, ...keys: string[]) =>
  keys.map((k) => {
    const v = a.analysis?.[k];
    return Array.isArray(v) ? v.join(" ") : typeof v === "string" ? v : "";
  }).join(" ").toLowerCase();
const has = (keys: string[], re: RegExp) => (a: AssetFeatures) => (a.analysis ? re.test(text(a, ...keys)) : null);

function paletteStats(a: AssetFeatures): { warm: number; cool: number; lightness: number; saturation: number } | null {
  if (!a.palette?.length) return null;
  let warm = 0, cool = 0, light = 0, sat = 0, total = 0;
  for (const p of a.palette) {
    const rgb = hexToRgb(p.hex);
    const [h, s] = rgbToHsl(rgb);
    const L = rgbToLab(rgb)[0];
    const w = p.proportion;
    total += w;
    light += L * w;
    sat += s * w;
    // Hue only counts when the colour is visibly coloured.
    if (s > 0.18 && L > 12 && L < 95) {
      if (h < 70 || h >= 320) warm += w;
      else if (h >= 150 && h < 290) cool += w;
    }
  }
  if (!(total > 0)) return null;
  return { warm: warm / total, cool: cool / total, lightness: light / total, saturation: sat / total };
}

export const BRAND_MATCH_HIGH = 0.6;

const DEFS: Def[] = [
  { key: "palette_warm", label: "Warm palette", group: "palette", test: (a) => { const p = paletteStats(a); return p ? p.warm >= 0.3 && p.warm > p.cool : null; } },
  { key: "palette_cool", label: "Cool palette", group: "palette", test: (a) => { const p = paletteStats(a); return p ? p.cool >= 0.3 && p.cool > p.warm : null; } },
  { key: "palette_dark", label: "Dark overall", group: "palette", test: (a) => { const p = paletteStats(a); return p ? p.lightness < 40 : null; } },
  { key: "palette_light", label: "Light overall", group: "palette", test: (a) => { const p = paletteStats(a); return p ? p.lightness > 70 : null; } },
  { key: "light_natural", label: "Natural light", group: "light", test: has(["lighting"], /natural|daylight|sun|window|golden hour|outdoor/) },
  { key: "light_studio", label: "Studio light", group: "light", test: has(["lighting"], /studio|softbox|flash|strobe|product lighting/) },
  { key: "light_soft", label: "Soft, diffused light", group: "light", test: has(["lighting"], /soft|diffus|even light|overcast/) },
  { key: "light_low_key", label: "Low-key, dramatic light", group: "light", test: has(["lighting"], /low-key|low key|dramatic|moody|chiaroscuro|hard light|single key/) },
  { key: "comp_close", label: "Close-up framing", group: "composition", test: has(["composition", "camera"], /close-up|close up|closeup|macro|tight crop|tightly/) },
  { key: "comp_centred", label: "Centred subject", group: "composition", test: has(["composition"], /cent(er|re)d|central|symmetr/) },
  { key: "comp_space", label: "Generous negative space", group: "composition", test: has(["composition"], /negative space|empty space|minimal|breathing room|copy space/) },
  { key: "comp_flat_lay", label: "Flat lay or overhead", group: "composition", test: has(["composition", "camera"], /flat lay|flat-lay|overhead|top-down|top down|bird's/) },
  { key: "bg_plain", label: "Plain background", group: "background", test: has(["background"], /plain|clean|solid|seamless|uncluttered|studio|white background|backdrop/) },
  { key: "bg_scene", label: "Real-world setting", group: "background", test: has(["background"], /environment|outdoor|interior|street|landscape|room|kitchen|nature|textured|location|lifestyle/) },
  { key: "subject_person", label: "A person is visible", group: "subjects", test: (a) => (a.analysis || a.tags.length ? /\b(person|people|woman|women|man|men|model|face|hands?|portrait|girl|boy|child|couple)\b/.test(`${text(a, "subjects", "caption")} ${a.tags.join(" ").toLowerCase()}`) : null) },
  { key: "has_text", label: "Text in the image", group: "text", test: (a) => { if (!a.analysis) return null; const t = a.analysis.typography_observed; return typeof t === "string" && t.trim().length > 0 && !/^(none|no text|n\/a|no visible)/i.test(t.trim()); } },
  { key: "brand_high", label: `Brand match ${Math.round(BRAND_MATCH_HIGH * 100)}% or higher`, group: "brand", test: (a) => (a.brand_match === null ? null : a.brand_match >= BRAND_MATCH_HIGH) },
];

/** Which A/B variable would test an attribute group directly. */
export const GROUP_VARIABLE: Partial<Record<AttributeGroup, AbVariable>> = {
  palette: "colour", light: "light", composition: "crop", background: "background", text: "headline_area",
};

export function deriveAttributes(a: AssetFeatures): Record<string, boolean | null> {
  return Object.fromEntries(DEFS.map((d) => [d.key, d.test(a)]));
}

export interface Side {
  creatives: number;
  impressions: number;
  clicks: number;
  conversions: number;
  spend: number;
  ctr: number | null;
  cvr: number | null;
  roas: number | null;
}
export interface RateTest {
  /** Relative difference of "with" against "without" (0.2 = 20% higher). */
  lift: number | null;
  p: number | null;
  clears: boolean;
  /** Why it does not clear, in words. */
  note: string;
}
export interface AttributeRow {
  key: string;
  label: string;
  group: AttributeGroup;
  variable: AbVariable | null;
  with: Side;
  without: Side;
  ctr: RateTest;
  cvr: RateTest;
  /** false when either side has fewer than minGroup creatives: shown, but greyed and never ranked. */
  enough: boolean;
}

function side(rows: AttributeInput[]): Side & { ctrs: number[]; cvrs: number[] } {
  const t = rows.reduce((acc, r) => addTotals(acc, r.totals), EMPTY_TOTALS);
  return {
    creatives: rows.length, impressions: t.impressions, clicks: t.clicks, conversions: t.conversions, spend: t.spend,
    ctr: ctr(t), cvr: cvr(t), roas: roas(t).value,
    ctrs: rows.flatMap((r) => (r.totals.impressions > 0 ? [r.totals.clicks / r.totals.impressions] : [])),
    cvrs: rows.flatMap((r) => (r.totals.clicks > 0 ? [r.totals.conversions / r.totals.clicks] : [])),
  };
}

/** Share of (with, without) creative pairs in which the "with" creative has the higher rate; ties count half. */
export function pairWinShare(withRates: number[], withoutRates: number[]): number | null {
  if (withRates.length === 0 || withoutRates.length === 0) return null;
  let wins = 0;
  for (const a of withRates) for (const b of withoutRates) wins += a > b ? 1 : a === b ? 0.5 : 0;
  return wins / (withRates.length * withoutRates.length);
}

function rateTest(x1: number, n1: number, x2: number, n2: number, r1s: number[], r2s: number[], minN: number, unit: string, enough: boolean): RateTest {
  const r1 = n1 > 0 ? x1 / n1 : null;
  const r2 = n2 > 0 ? x2 / n2 : null;
  const lift = r1 !== null && r2 !== null && r2 > 0 ? r1 / r2 - 1 : null;
  if (!enough) return { lift, p: null, clears: false, note: `Fewer than ${ATTRIBUTE_RULES.minGroup} creatives on one side` };
  if (n1 < minN || n2 < minN) return { lift, p: null, clears: false, note: `Fewer than ${minN.toLocaleString("en-US")} ${unit} on one side` };
  const t = twoProportionZ(x1, n1, x2, n2);
  if (!t) return { lift, p: null, clears: false, note: "No variation to test" };
  if (t.p >= ATTRIBUTE_RULES.alpha) return { lift, p: t.p, clears: false, note: "Gap is within what chance could produce" };
  const share = pairWinShare(r1s, r2s);
  const ahead = share === null || lift === null ? null : lift >= 0 ? share : 1 - share;
  if (ahead === null || ahead < ATTRIBUTE_RULES.pairWins) return { lift, p: t.p, clears: false, note: "Not consistent creative by creative (a few large creatives carry it)" };
  return { lift, p: t.p, clears: true, note: "Clears the bar" };
}

export function attributeTable(inputs: AttributeInput[]): AttributeRow[] {
  const derived = inputs.map((i) => ({ input: i, attrs: deriveAttributes(i.asset) }));
  const defs: { key: string; label: string; group: AttributeGroup; get: (d: (typeof derived)[number]) => boolean | null }[] = DEFS.map((d) => ({
    key: d.key, label: d.label, group: d.group, get: (x) => x.attrs[d.key] ?? null,
  }));
  // Tags worth comparing: on at least minGroup creatives and missing from at least minGroup.
  const tagCount = new Map<string, number>();
  for (const i of inputs) for (const t of new Set(i.asset.tags.map((x) => x.toLowerCase()))) tagCount.set(t, (tagCount.get(t) ?? 0) + 1);
  const tags = [...tagCount.entries()]
    .filter(([, n]) => n >= ATTRIBUTE_RULES.minGroup && inputs.length - n >= ATTRIBUTE_RULES.minGroup)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, ATTRIBUTE_RULES.maxTags);
  for (const [t] of tags) {
    defs.push({ key: `tag:${t}`, label: `Tagged "${t}"`, group: "tags", get: (x) => x.input.asset.tags.some((y) => y.toLowerCase() === t) });
  }

  const rows: AttributeRow[] = [];
  for (const d of defs) {
    const known = derived.filter((x) => d.get(x) !== null);
    const w = side(known.filter((x) => d.get(x) === true).map((x) => x.input));
    const wo = side(known.filter((x) => d.get(x) === false).map((x) => x.input));
    if (w.creatives === 0 || wo.creatives === 0) continue;
    const enough = w.creatives >= ATTRIBUTE_RULES.minGroup && wo.creatives >= ATTRIBUTE_RULES.minGroup;
    const { ctrs: wc, cvrs: wv, ...withSide } = w;
    const { ctrs: oc, cvrs: ov, ...withoutSide } = wo;
    rows.push({
      key: d.key, label: d.label, group: d.group, variable: GROUP_VARIABLE[d.group] ?? null,
      with: withSide, without: withoutSide,
      ctr: rateTest(w.clicks, w.impressions, wo.clicks, wo.impressions, wc, oc, ATTRIBUTE_RULES.minImpressions, "impressions", enough),
      cvr: rateTest(w.conversions, w.clicks, wo.conversions, wo.clicks, wv, ov, ATTRIBUTE_RULES.minClicks, "clicks", enough),
      enough,
    });
  }
  const rank = (r: AttributeRow) => (r.ctr.clears || r.cvr.clears ? 2 : r.enough ? 1 : 0);
  return rows.sort((a, b) => rank(b) - rank(a) || Math.abs(b.ctr.lift ?? 0) - Math.abs(a.ctr.lift ?? 0));
}

/** Templated sentences used when Claude is not configured (and as the shape Claude must return). */
export interface AttributeNarrative {
  headline: string;
  findings: string[];
  caveat: string;
}

const pc = (v: number | null) => (v === null ? "n/a" : `${(v * 100).toFixed(2)}%`);
export const CORRELATION_CAVEAT = "These are correlations across your past ads, not proof that the look caused the result: audience, budget and timing differ too. Test the strongest one directly before acting on it.";

export function localNarrative(rows: AttributeRow[], linked: number): AttributeNarrative {
  const usable = rows.filter((r) => r.enough);
  if (usable.length === 0) {
    return {
      headline: "Not enough linked creatives to compare visual characteristics yet.",
      findings: [`${linked} linked creative${linked === 1 ? "" : "s"} so far. A characteristic is only compared when at least ${ATTRIBUTE_RULES.minGroup} creatives have it and ${ATTRIBUTE_RULES.minGroup} do not.`],
      caveat: CORRELATION_CAVEAT,
    };
  }
  const clear = usable.filter((r) => r.ctr.clears || r.cvr.clears);
  const sentence = (r: AttributeRow) => {
    const metric = r.ctr.clears || !r.cvr.clears ? "CTR" : "CVR";
    const t = metric === "CTR" ? r.ctr : r.cvr;
    const a = metric === "CTR" ? r.with.ctr : r.with.cvr;
    const b = metric === "CTR" ? r.without.ctr : r.without.cvr;
    const dir = (t.lift ?? 0) >= 0 ? "higher" : "lower";
    return `${r.label}: ${metric} ${pc(a)} across ${r.with.creatives} creatives against ${pc(b)} across ${r.without.creatives} without it (${Math.abs((t.lift ?? 0) * 100).toFixed(0)}% ${dir}; ${t.clears ? "clears the bar" : t.note.toLowerCase()}).`;
  };
  const headline = clear.length
    ? `${clear.length} characteristic${clear.length === 1 ? "" : "s"} moved with results across ${linked} linked creatives.`
    : `No visual characteristic clearly moved with results across ${linked} linked creatives.`;
  const picks = (clear.length ? clear : usable).slice(0, 3);
  return { headline, findings: picks.map(sentence), caveat: CORRELATION_CAVEAT };
}
