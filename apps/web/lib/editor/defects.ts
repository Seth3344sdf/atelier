/**
 * Local checks on a generated image that need no AI and are reliable enough to show as a badge:
 *   blank        the picture is one flat colour (a failed render)
 *   letterbox    solid bars along two opposite edges (the model drew a frame instead of filling the size)
 * Stray text, watermarks and anatomy errors are NOT checked here: without a model those detectors
 * are guesses, so they come only from Claude's review when it ran.
 * Pure (tests/unit/editor-ops.test.ts) and safe on the client; `localDefects` (checks.ts) reads a file with sharp.
 */
export type LocalDefect = "blank" | "letterbox";

export const DEFECT_LABEL: Record<string, string> = {
  blank: "Blank image",
  letterbox: "Bars at the edges",
  stray_text: "Stray text",
  ui_chrome: "App interface drawn in",
  watermark: "Watermark",
  artifact: "Artifacts",
  artifacts: "Artifacts",
  off_palette: "Off palette",
};
export const defectLabel = (d: string) => DEFECT_LABEL[d] ?? d.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());

function stdev(grey: Uint8Array, w: number, x0: number, y0: number, x1: number, y1: number): number {
  let sum = 0, sq = 0, n = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const v = grey[y * w + x]!; sum += v; sq += v * v; n++; }
  if (n === 0) return 0;
  const mean = sum / n;
  return Math.sqrt(Math.max(0, sq / n - mean * mean));
}

/** `grey` is one byte per pixel, row by row. */
export function detectDefects(grey: Uint8Array, w: number, h: number): LocalDefect[] {
  if (w < 16 || h < 16) return [];
  const whole = stdev(grey, w, 0, 0, w, h);
  if (whole < 2.5) return ["blank"];
  const bh = Math.max(2, Math.round(h * 0.05)), bw = Math.max(2, Math.round(w * 0.05));
  const flat = 1.2;
  const middle = stdev(grey, w, bw, bh, w - bw, h - bh);
  const rows = stdev(grey, w, 0, 0, w, bh) < flat && stdev(grey, w, 0, h - bh, w, h) < flat;
  const cols = stdev(grey, w, 0, 0, bw, h) < flat && stdev(grey, w, w - bw, 0, w, h) < flat;
  // Bars on all four sides with a busy middle is a deliberate plain backdrop far more often than a defect.
  if ((rows !== cols) && middle > 12) return ["letterbox"];
  return [];
}
