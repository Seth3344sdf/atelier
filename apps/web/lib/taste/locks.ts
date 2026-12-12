/**
 * Taste core: locks. Pure functions, no I/O, safe on the client. Unit tested in
 * tests/unit/taste-core.test.ts.
 *
 * A lock says "a rebuild may not change this". Three grains:
 *   - a whole dimension: its summary and rules are carried over from the previous version;
 *   - a single rule: the exact text stays in its dimension;
 *   - a palette colour: the hex stays in the palette with its role.
 *
 *   setLock(locks, target, on)        add or remove one lock
 *   isRuleLocked / isDimensionLocked / isColorLocked
 *   lockedItems(locks)                a flat list for display
 *   lockedRuleTexts(locks, previous)  every sentence that is fixed (what Claude is told)
 *   applyLocks(previous, next, locks) the guarantee: returns `next` with every locked item restored word for word
 */
import type { TastePaletteEntry } from "@atelier/shared";
import { DIMENSIONS, DIMENSION_LABEL, MAX_RULES, type DimensionKey, type TasteDimensions, type TasteLocks } from "./model";

export type LockTarget =
  | { type: "dimension"; dimension: DimensionKey }
  | { type: "rule"; dimension: DimensionKey; text: string }
  | { type: "color"; hex: string };

const same = (a: string, b: string) => a.trim() === b.trim();

export function isDimensionLocked(locks: TasteLocks, dimension: DimensionKey): boolean {
  return locks.dimensions.includes(dimension);
}
/** A rule is locked by its own lock or by a lock on its whole dimension. */
export function isRuleLocked(locks: TasteLocks, dimension: DimensionKey, text: string): boolean {
  return isDimensionLocked(locks, dimension) || locks.rules.some((r) => r.dimension === dimension && same(r.text, text));
}
export function isColorLocked(locks: TasteLocks, hex: string): boolean {
  return locks.colors.includes(hex.toLowerCase());
}

export function setLock(locks: TasteLocks, target: LockTarget, on: boolean): TasteLocks {
  const next: TasteLocks = { dimensions: [...locks.dimensions], rules: [...locks.rules], colors: [...locks.colors] };
  if (target.type === "dimension") {
    next.dimensions = next.dimensions.filter((d) => d !== target.dimension);
    if (on) next.dimensions.push(target.dimension);
  } else if (target.type === "rule") {
    next.rules = next.rules.filter((r) => !(r.dimension === target.dimension && same(r.text, target.text)));
    if (on) next.rules.push({ dimension: target.dimension, text: target.text.trim() });
  } else {
    const hex = target.hex.toLowerCase();
    next.colors = next.colors.filter((c) => c !== hex);
    if (on) next.colors.push(hex);
  }
  return next;
}

export function lockedItems(locks: TasteLocks): { type: LockTarget["type"]; label: string; target: LockTarget }[] {
  return [
    ...locks.dimensions.map((d) => ({ type: "dimension" as const, label: `All of ${DIMENSION_LABEL[d].toLowerCase()}`, target: { type: "dimension" as const, dimension: d } })),
    ...locks.rules.map((r) => ({ type: "rule" as const, label: `${DIMENSION_LABEL[r.dimension]}: ${r.text}`, target: { type: "rule" as const, ...r } })),
    ...locks.colors.map((hex) => ({ type: "color" as const, label: `Colour ${hex}`, target: { type: "color" as const, hex } })),
  ];
}

export function lockCount(locks: TasteLocks): number {
  return locks.dimensions.length + locks.rules.length + locks.colors.length;
}

/** Every sentence that must survive a rebuild, for the note Claude gets ("these are fixed"). */
export function lockedRuleTexts(locks: TasteLocks, previous: TasteDimensions | null): string[] {
  const out: string[] = [];
  for (const d of locks.dimensions) out.push(...(previous?.[d].rules ?? []));
  for (const r of locks.rules) out.push(r.text);
  return [...new Set(out.map((t) => t.trim()).filter(Boolean))];
}

export interface Lockable {
  dimensions: TasteDimensions;
  palette: TastePaletteEntry[];
}

/**
 * Restore every locked item in `next` from `previous`, word for word.
 * Unlocked rules give way when a dimension would exceed MAX_RULES; unlocked colours give way in the palette.
 */
export function applyLocks(previous: { dimensions: TasteDimensions | null; palette: TastePaletteEntry[] } | null, next: Lockable, locks: TasteLocks, maxPalette = 10): Lockable {
  const dimensions: TasteDimensions = { ...next.dimensions };
  for (const d of DIMENSIONS) dimensions[d] = { ...next.dimensions[d], rules: [...next.dimensions[d].rules] };

  for (const d of locks.dimensions) {
    const before = previous?.dimensions?.[d];
    if (before) dimensions[d] = { ...before, rules: [...before.rules] };
  }
  for (const lock of locks.rules) {
    if (isDimensionLocked(locks, lock.dimension) && previous?.dimensions) continue; // already carried over whole
    const dim = dimensions[lock.dimension];
    if (dim.rules.some((r) => same(r, lock.text))) continue;
    const was = previous?.dimensions?.[lock.dimension].rules.findIndex((r) => same(r, lock.text)) ?? -1;
    const at = was >= 0 ? Math.min(was, dim.rules.length) : 0;
    dim.rules.splice(at, 0, lock.text.trim());
  }
  for (const d of DIMENSIONS) {
    const dim = dimensions[d];
    // Drop unlocked rules from the end until the dimension fits.
    for (let i = dim.rules.length - 1; i >= 0 && dim.rules.length > MAX_RULES; i--) {
      if (!isRuleLocked(locks, d, dim.rules[i]!)) dim.rules.splice(i, 1);
    }
  }

  let palette = next.palette.map((p) => ({ ...p }));
  for (const hex of locks.colors) {
    if (palette.some((p) => p.hex.toLowerCase() === hex)) continue;
    const before = previous?.palette.find((p) => p.hex.toLowerCase() === hex);
    palette.push(before ? { ...before, hex } : { hex, role: "secondary", weight: 0.1 });
  }
  if (palette.length > maxPalette) {
    const locked = palette.filter((p) => isColorLocked(locks, p.hex));
    const free = palette.filter((p) => !isColorLocked(locks, p.hex)).sort((a, b) => b.weight - a.weight).slice(0, Math.max(0, maxPalette - locked.length));
    const keep = new Set([...locked, ...free]);
    palette = palette.filter((p) => keep.has(p));
  }
  return { dimensions, palette };
}

/** Drop locks that point at nothing (a rule that was removed, a colour no longer in the palette). */
export function pruneLocks(locks: TasteLocks, current: { dimensions: TasteDimensions | null; palette: { hex: string }[] }): TasteLocks {
  return {
    dimensions: [...locks.dimensions],
    rules: locks.rules.filter((r) => current.dimensions?.[r.dimension].rules.some((x) => same(x, r.text)) ?? false),
    colors: locks.colors.filter((c) => current.palette.some((p) => p.hex.toLowerCase() === c)),
  };
}
