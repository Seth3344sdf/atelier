import type { SelectionRect } from "./types";

/** Crop a captureVisibleTab PNG to the CSS-pixel rect the user dragged, in the service worker (OffscreenCanvas). */
export async function cropDataUrl(dataUrl: string, rect: SelectionRect): Promise<string> {
  const blob = await (await fetch(dataUrl)).blob();
  const bmp = await createImageBitmap(blob);
  const r = scaleRect(rect, bmp.width, bmp.height);
  const canvas = new OffscreenCanvas(r.width, r.height);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas unavailable");
  ctx.drawImage(bmp, r.x, r.y, r.width, r.height, 0, 0, r.width, r.height);
  const out = await canvas.convertToBlob({ type: "image/png" });
  const buf = new Uint8Array(await out.arrayBuffer());
  let bin = "";
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return `data:image/png;base64,${btoa(bin)}`;
}

/** CSS px → device px, clamped to the captured bitmap. Pure, unit-tested. */
export function scaleRect(rect: SelectionRect, bmpW: number, bmpH: number) {
  const dpr = rect.devicePixelRatio || 1;
  const x = Math.max(0, Math.round(rect.x * dpr));
  const y = Math.max(0, Math.round(rect.y * dpr));
  const width = Math.max(1, Math.min(bmpW - x, Math.round(rect.width * dpr)));
  const height = Math.max(1, Math.min(bmpH - y, Math.round(rect.height * dpr)));
  return { x, y, width, height };
}
