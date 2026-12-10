/** Platform size presets. Pixel sizes are exact export targets. */
export type SizePresetId =
  | "ig_post"
  | "ig_square"
  | "story"
  | "fb_feed"
  | "fb_ig_landscape"
  | "linkedin_post"
  | "linkedin_landscape"
  | "x_post"
  | "pinterest_pin"
  | "youtube_thumb"
  | "display_300x250"
  | "display_728x90"
  | "display_160x600"
  | "custom";

export interface SizePreset {
  id: SizePresetId;
  label: string;
  platform: string;
  width: number;
  height: number;
  /** Social presets are included in "All social sizes". */
  social: boolean;
}

export const SIZE_PRESETS: readonly SizePreset[] = [
  { id: "ig_post", label: "Instagram post (4:5)", platform: "instagram", width: 1080, height: 1350, social: true },
  { id: "ig_square", label: "Instagram square", platform: "instagram", width: 1080, height: 1080, social: true },
  { id: "story", label: "Instagram/TikTok story & reel", platform: "instagram", width: 1080, height: 1920, social: true },
  { id: "fb_feed", label: "Facebook feed", platform: "facebook", width: 1080, height: 1350, social: true },
  { id: "fb_ig_landscape", label: "Facebook/Instagram landscape", platform: "facebook", width: 1200, height: 628, social: true },
  { id: "linkedin_post", label: "LinkedIn post", platform: "linkedin", width: 1200, height: 1200, social: true },
  { id: "linkedin_landscape", label: "LinkedIn landscape", platform: "linkedin", width: 1200, height: 627, social: true },
  { id: "x_post", label: "X post", platform: "x", width: 1600, height: 900, social: true },
  { id: "pinterest_pin", label: "Pinterest pin", platform: "pinterest", width: 1000, height: 1500, social: true },
  { id: "youtube_thumb", label: "YouTube thumbnail", platform: "youtube", width: 1280, height: 720, social: true },
  { id: "display_300x250", label: "Display 300×250", platform: "display", width: 300, height: 250, social: false },
  { id: "display_728x90", label: "Display 728×90", platform: "display", width: 728, height: 90, social: false },
  { id: "display_160x600", label: "Display 160×600", platform: "display", width: 160, height: 600, social: false },
] as const;

export const SOCIAL_PRESET_IDS: SizePresetId[] = SIZE_PRESETS.filter((p) => p.social).map((p) => p.id);

export const MAX_CUSTOM_DIMENSION = 4096;
export const MIN_CUSTOM_DIMENSION = 64;

export function getPreset(id: string): SizePreset | undefined {
  return SIZE_PRESETS.find((p) => p.id === id);
}

/** Resolve a preset id (or "custom:WxH") into exact pixel dimensions. */
export function resolveSize(id: string, custom?: { width: number; height: number }): {
  id: string;
  width: number;
  height: number;
} {
  const m = /^custom:(\d+)x(\d+)$/.exec(id);
  if (m) {
    return { id, ...clampCustom(Number(m[1]), Number(m[2])) };
  }
  if (id === "custom") {
    if (!custom) throw new Error("custom size requires width and height");
    const c = clampCustom(custom.width, custom.height);
    return { id: `custom:${c.width}x${c.height}`, ...c };
  }
  const p = getPreset(id);
  if (!p) throw new Error(`unknown size preset: ${id}`);
  return { id: p.id, width: p.width, height: p.height };
}

function clampCustom(w: number, h: number) {
  const clamp = (n: number) =>
    Math.max(MIN_CUSTOM_DIMENSION, Math.min(MAX_CUSTOM_DIMENSION, Math.round(n)));
  return { width: clamp(w), height: clamp(h) };
}

/** Aspect ratios the generation models accept natively. */
export const SUPPORTED_ASPECT_RATIOS = [
  "21:9",
  "16:9",
  "3:2",
  "4:3",
  "5:4",
  "1:1",
  "4:5",
  "3:4",
  "2:3",
  "9:16",
] as const;
export type SupportedAspectRatio = (typeof SUPPORTED_ASPECT_RATIOS)[number];

export function ratioValue(r: string): number {
  const [a, b] = r.split(":").map(Number);
  if (!a || !b) throw new Error(`bad ratio ${r}`);
  return a / b;
}

/**
 * Closest supported aspect ratio, compared in log space so 2:1 vs 1:2 are
 * treated symmetrically.
 */
export function closestAspectRatio(width: number, height: number): SupportedAspectRatio {
  const target = Math.log(width / height);
  let best: SupportedAspectRatio = "1:1";
  let bestDiff = Infinity;
  for (const r of SUPPORTED_ASPECT_RATIOS) {
    const d = Math.abs(Math.log(ratioValue(r)) - target);
    if (d < bestDiff) {
      bestDiff = d;
      best = r;
    }
  }
  return best;
}

/**
 * Native generation size for a ratio: long side ~1024-1536, multiples of 16.
 * The result is then cropped/expanded to the exact preset pixels.
 */
export function generationSizeForRatio(ratio: SupportedAspectRatio, longSide = 1344): {
  width: number;
  height: number;
} {
  const v = ratioValue(ratio);
  const round16 = (n: number) => Math.max(256, Math.round(n / 16) * 16);
  return v >= 1
    ? { width: round16(longSide), height: round16(longSide / v) }
    : { width: round16(longSide * v), height: round16(longSide) };
}

/**
 * How to go from a source of (sw, sh) to an exact target (tw, th).
 * "crop": scale to cover then crop. "expand": the crop would remove more than
 * `maxCropFraction` of the source along one axis, so outpaint instead.
 */
export function fitStrategy(
  sw: number,
  sh: number,
  tw: number,
  th: number,
  maxCropFraction = 0.35,
): { mode: "crop" | "expand"; cropFraction: number } {
  const sr = sw / sh;
  const tr = tw / th;
  const cropFraction = sr > tr ? 1 - tr / sr : 1 - sr / tr;
  return { mode: cropFraction > maxCropFraction ? "expand" : "crop", cropFraction };
}

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Subject-aware crop rectangle. Scales source to cover the target ratio,
 * centres the window on the subject (bbox in 0..1 normalised coordinates) or
 * the image centre, and clamps to the image bounds.
 */
export function smartCropRect(
  sw: number,
  sh: number,
  tw: number,
  th: number,
  subject?: Box | null,
): Box & { subjectFullyVisible: boolean } {
  const tr = tw / th;
  let cw = sw;
  let ch = sw / tr;
  if (ch > sh) {
    ch = sh;
    cw = sh * tr;
  }
  const s = subject
    ? {
        x: subject.x * sw,
        y: subject.y * sh,
        width: subject.width * sw,
        height: subject.height * sh,
      }
    : null;
  const cx = s ? s.x + s.width / 2 : sw / 2;
  // Center-weighted with a slight upward bias (faces/products tend to sit high).
  const cy = s ? s.y + s.height / 2 : sh * 0.45;
  const x = Math.min(Math.max(0, cx - cw / 2), sw - cw);
  const y = Math.min(Math.max(0, cy - ch / 2), sh - ch);
  const rect = {
    x: Math.round(x),
    y: Math.round(y),
    width: Math.round(Math.min(cw, sw)),
    height: Math.round(Math.min(ch, sh)),
  };
  const subjectFullyVisible = s
    ? s.x >= rect.x - 1 &&
      s.y >= rect.y - 1 &&
      s.x + s.width <= rect.x + rect.width + 1 &&
      s.y + s.height <= rect.y + rect.height + 1
    : true;
  return { ...rect, subjectFullyVisible };
}

export function exportFileName(
  brand: string,
  campaign: string,
  presetId: string,
  width: number,
  height: number,
  ext: string,
): string {
  const slug = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "untitled";
  return `${slug(brand)}_${slug(campaign)}_${presetId.replace(/[^a-z0-9_]+/gi, "-")}_${width}x${height}.${ext}`;
}

/** Campaign channels → the export presets each one needs. */
export const CHANNELS = {
  instagram: { label: "Instagram", presets: ["ig_post", "ig_square", "story"] },
  facebook: { label: "Facebook", presets: ["fb_feed", "fb_ig_landscape"] },
  tiktok: { label: "TikTok / Reels", presets: ["story"] },
  linkedin: { label: "LinkedIn", presets: ["linkedin_post", "linkedin_landscape"] },
  x: { label: "X", presets: ["x_post"] },
  pinterest: { label: "Pinterest", presets: ["pinterest_pin"] },
  youtube: { label: "YouTube", presets: ["youtube_thumb"] },
  display: { label: "Display ads", presets: ["display_300x250", "display_728x90", "display_160x600"] },
} as const satisfies Record<string, { label: string; presets: readonly SizePresetId[] }>;
export type ChannelId = keyof typeof CHANNELS;
export const CHANNEL_IDS = Object.keys(CHANNELS) as ChannelId[];

export function presetsForChannels(channels: readonly string[]): SizePresetId[] {
  const out: SizePresetId[] = [];
  for (const c of channels) {
    const def = CHANNELS[c as ChannelId];
    if (def) for (const p of def.presets) if (!out.includes(p)) out.push(p);
  }
  return out;
}

/** The size a campaign generates at: the first channel's lead format (4:5 post by default). */
export function campaignGenerationPreset(channels: readonly string[]): SizePresetId {
  const first = channels.map((c) => CHANNELS[c as ChannelId]).find(Boolean);
  return first?.presets[0] ?? "ig_post";
}
