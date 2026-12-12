/**
 * Click-to-select without a model: pick the connected area whose colour is close to the clicked
 * pixel (a "magic wand"). Pure (tests/unit/editor-ops.test.ts). It selects by colour, not by
 * object, and the UI says so; a box or the brush is there for everything it cannot isolate.
 */
export function floodSelect(rgba: Uint8ClampedArray | Uint8Array, w: number, h: number, x: number, y: number, tolerance = 32): Uint8Array {
  const mask = new Uint8Array(w * h);
  if (x < 0 || y < 0 || x >= w || y >= h) return mask;
  const s = (y * w + x) * 4;
  const sr = rgba[s]!, sg = rgba[s + 1]!, sb = rgba[s + 2]!;
  const tol2 = tolerance * tolerance * 3;
  const stack = [y * w + x];
  mask[y * w + x] = 1;
  while (stack.length) {
    const p = stack.pop()!;
    const px = p % w, py = (p - px) / w;
    for (const [nx, ny] of [[px - 1, py], [px + 1, py], [px, py - 1], [px, py + 1]] as const) {
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      const q = ny * w + nx;
      if (mask[q]) continue;
      const i = q * 4;
      const dr = rgba[i]! - sr, dg = rgba[i + 1]! - sg, db = rgba[i + 2]! - sb;
      if (dr * dr + dg * dg + db * db > tol2) continue;
      mask[q] = 1;
      stack.push(q);
    }
  }
  return mask;
}

export function maskCoverage(mask: Uint8Array): number {
  let n = 0;
  for (const v of mask) n += v;
  return mask.length ? n / mask.length : 0;
}
