/**
 * Finding preferences that contradict each other. Pure, safe on the client. Unit tested in
 * tests/unit/taste-advanced.test.ts.
 *
 *   findConflicts(input)   three kinds, each with its evidence and the ways to settle it:
 *     rule_vs_rule        two rules of the profile pull against each other
 *     approval_vs_never   images that were approved recently match something the profile rules out
 *     lock_vs_approvals   a locked colour, or a locked rule, that recent approvals no longer follow
 *
 * A resolution is data (`ResolutionAction`); lib/taste/insights.ts applies it after recomputing the
 * conflict on the server, so a stale or forged request cannot remove an unrelated rule.
 */
import { hexDeltaE, type TastePaletteEntry } from "@atelier/shared";
import { imageTerms, type TasteImage } from "./features";
import { isColorLocked, isRuleLocked, type LockTarget } from "./locks";
import { DIMENSIONS, DIMENSION_LABEL, type DimensionKey, type TasteDimensions, type TasteLocks } from "./model";
import { axisSides, isNegativeRule, ruleConflict, sharedTokens, shortHash, tokenSet, tokens } from "./text";

export type ResolutionAction =
  | { type: "remove_rule"; dimension: DimensionKey; text: string }
  | { type: "unlock"; target: LockTarget }
  | { type: "exclude_signals"; assetIds: string[] }
  | { type: "dismiss" };

export interface Conflict {
  /** Stable for the same contradiction, so a dismissal sticks. */
  id: string;
  kind: "rule_vs_rule" | "approval_vs_never" | "lock_vs_approvals";
  title: string;
  detail: string;
  evidence: { text: string; assetId?: string }[];
  resolutions: { key: string; label: string; action: ResolutionAction }[];
}

export interface ConflictInput {
  dimensions: TasteDimensions | null;
  palette: TastePaletteEntry[];
  locks: TasteLocks;
  /** The grammar's "never" list (not editable rule by rule). */
  never: string[];
  /** Recently approved or favourited images, newest first. */
  approved: TasteImage[];
}

/** A locked colour is "not followed" when fewer than this share of recent approvals come near it. */
export const LOCK_FOLLOW_SHARE = 0.25;
export const MIN_APPROVALS_FOR_LOCK_CHECK = 4;
/** Rules longer than this many content words are not matched against each other by single opposite words. */
export const PLAIN_RULE_TOKENS = 8;
const short = (s: string) => (s.length > 70 ? `${s.slice(0, 67)}…` : s);

export function findConflicts(input: ConflictInput): Conflict[] {
  const out: Conflict[] = [];
  const dims = input.dimensions;
  const rules = dims ? DIMENSIONS.flatMap((d) => dims[d].rules.map((text) => ({ dimension: d, text }))) : [];

  // 1. Rules against each other.
  for (let i = 0; i < rules.length; i++) {
    for (let j = i + 1; j < rules.length; j++) {
      const a = rules[i]!;
      const b = rules[j]!;
      const c = ruleConflict(a.text, b.text);
      if (!c) continue;
      // One word from the lexicon stands for a whole rule only when the rule is short. A long rule
      // describes one subject or scene ("celestial subjects are cold chrome ... and white"), and a
      // single word in it does not contradict another rule's "black".
      if (c.axis && Math.max(tokenSet(a.text).size, tokenSet(b.text).size) > PLAIN_RULE_TOKENS) continue;
      const res: Conflict["resolutions"] = [];
      for (const [keep, drop, key] of [[a, b, "keep_first"], [b, a, "keep_second"]] as const) {
        if (!isRuleLocked(input.locks, drop.dimension, drop.text)) res.push({ key, label: `Keep “${short(keep.text)}”`, action: { type: "remove_rule", dimension: drop.dimension, text: drop.text } });
      }
      res.push({ key: "dismiss", label: "Keep both", action: { type: "dismiss" } });
      out.push({
        id: `rr-${shortHash([a.text, b.text].sort().join("|"))}`,
        kind: "rule_vs_rule",
        title: a.dimension === b.dimension ? `Two ${DIMENSION_LABEL[a.dimension].toLowerCase()} rules pull against each other` : `A ${DIMENSION_LABEL[a.dimension].toLowerCase()} rule and a ${DIMENSION_LABEL[b.dimension].toLowerCase()} rule pull against each other`,
        detail: c.why,
        evidence: [{ text: a.text }, { text: b.text }],
        resolutions: res,
      });
    }
  }

  const approvedTerms = input.approved.map((img) => ({ img, terms: new Set(imageTerms(img)) }));

  // 2. Approvals that break a "never".
  const nevers = [
    ...rules.filter((r) => isNegativeRule(r.text)).map((r) => ({ ...r, editable: true as const })),
    ...input.never.filter((n) => !rules.some((r) => r.text === n)).map((text) => ({ text, dimension: null, editable: false as const })),
  ];
  for (const n of nevers) {
    const nt = tokens(n.text);
    const sides = axisSides(n.text);
    const hits = approvedTerms.filter(({ terms }) => {
      const shared = sharedTokens(nt, terms);
      return shared.length >= 2 || (shared.length >= 1 && sides.some((s) => terms.has(s.term)));
    });
    if (hits.length < 2) continue;
    const ids = hits.map((h) => h.img.id);
    const res: Conflict["resolutions"] = [];
    if (n.editable && n.dimension && !isRuleLocked(input.locks, n.dimension, n.text)) res.push({ key: "remove_rule", label: "Remove the rule", action: { type: "remove_rule", dimension: n.dimension, text: n.text } });
    res.push({ key: "exclude", label: "Keep the rule; stop learning from these approvals", action: { type: "exclude_signals", assetIds: ids } });
    res.push({ key: "dismiss", label: "Leave as it is", action: { type: "dismiss" } });
    out.push({
      id: `an-${shortHash(`${n.text}|${[...ids].sort().join(",")}`)}`,
      kind: "approval_vs_never",
      title: `${hits.length} recent approvals match something the profile rules out`,
      detail: `The profile says “${short(n.text)}”.`,
      evidence: hits.slice(0, 4).map((h) => ({ assetId: h.img.id, text: h.img.analysis?.caption ?? h.img.caption ?? [h.img.analysis?.lighting, h.img.analysis?.composition].filter(Boolean).join("; ") ?? "Approved image" })),
      resolutions: res,
    });
  }

  // 3. Locks that recent approvals no longer follow.
  if (input.approved.length >= MIN_APPROVALS_FOR_LOCK_CHECK) {
    for (const hex of input.locks.colors) {
      if (!isColorLocked(input.locks, hex)) continue;
      const withPalette = input.approved.filter((a) => a.palette?.length);
      if (withPalette.length < MIN_APPROVALS_FOR_LOCK_CHECK) break;
      const near = withPalette.filter((a) => a.palette!.some((s) => s.proportion >= 0.04 && hexDeltaE(s.hex, hex) <= 25));
      if (near.length / withPalette.length >= LOCK_FOLLOW_SHARE) continue;
      out.push({
        id: `lc-${shortHash(`${hex}|${withPalette.length}|${near.length}`)}`,
        kind: "lock_vs_approvals",
        title: `The locked colour ${hex.toUpperCase()} is missing from what you approve`,
        detail: `${near.length} of your last ${withPalette.length} approved images use a colour near ${hex.toUpperCase()}. The lock keeps it in the palette at every rebuild.`,
        evidence: withPalette.filter((a) => !near.includes(a)).slice(0, 4).map((a) => ({ assetId: a.id, text: `Main colours ${a.palette!.slice(0, 3).map((s) => s.hex.toUpperCase()).join(", ")}` })),
        resolutions: [
          { key: "unlock", label: "Unlock the colour", action: { type: "unlock", target: { type: "color", hex } } },
          { key: "dismiss", label: "Keep the lock", action: { type: "dismiss" } },
        ],
      });
    }
    for (const lock of input.locks.rules) {
      if (isNegativeRule(lock.text)) continue;
      const sides = axisSides(lock.text);
      if (!sides.length) continue;
      const against = approvedTerms.filter(({ terms }) => {
        const got = axisSides(terms);
        return sides.some((s) => got.some((g) => g.axis.key === s.axis.key && g.side !== s.side));
      });
      if (against.length < 3 || against.length / approvedTerms.length < 0.5) continue;
      out.push({
        id: `lr-${shortHash(`${lock.text}|${against.length}`)}`,
        kind: "lock_vs_approvals",
        title: `A locked ${DIMENSION_LABEL[lock.dimension].toLowerCase()} rule goes against what you approve`,
        detail: `“${short(lock.text)}” is locked, but ${against.length} of your last ${approvedTerms.length} approved images read the other way.`,
        evidence: against.slice(0, 4).map((h) => ({ assetId: h.img.id, text: [h.img.analysis?.lighting, h.img.analysis?.composition, (h.img.analysis?.mood ?? []).join(", ")].filter(Boolean).join("; ") })),
        resolutions: [
          { key: "unlock", label: "Unlock the rule", action: { type: "unlock", target: { type: "rule", dimension: lock.dimension, text: lock.text } } },
          { key: "exclude", label: "Keep the lock; stop learning from these approvals", action: { type: "exclude_signals", assetIds: against.map((h) => h.img.id) } },
          { key: "dismiss", label: "Keep the lock", action: { type: "dismiss" } },
        ],
      });
    }
  }
  return out;
}
