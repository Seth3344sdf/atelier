import "server-only";
import { fal } from "@fal-ai/client";
import sharp from "sharp";
import { contrastText, hexToRgb, type SupportedAspectRatio } from "@atelier/shared";
import { env } from "../env";
import { aiCall, AiPermanentError, PRICES } from "./call";

export interface RefImage {
  buffer: Buffer;
  mime: string;
}

export interface GenerateInput {
  prompt: string;
  negativePrompt?: string;
  width: number;
  height: number;
  aspectRatio: SupportedAspectRatio;
  numImages: number;
  references: RefImage[];
  quality: "draft" | "final";
  palette: string[];
  seed?: number;
}

export interface ImageProvider {
  readonly name: string;
  modelFor(op: ImageOp, quality?: "draft" | "final", hasRefs?: boolean): string;
  generate(input: GenerateInput, workspaceId?: string | null): Promise<Buffer[]>;
  edit(input: { prompt: string; source: RefImage; references: RefImage[]; numImages: number; aspectRatio: SupportedAspectRatio; palette: string[] }, workspaceId?: string | null): Promise<Buffer[]>;
  inpaint(input: { prompt: string; source: RefImage; mask: Buffer; palette: string[] }, workspaceId?: string | null): Promise<Buffer[]>;
  expand(input: { prompt: string; source: RefImage; width: number; height: number }, workspaceId?: string | null): Promise<Buffer>;
  removeBackground(source: RefImage, workspaceId?: string | null): Promise<Buffer>;
  upscale(source: RefImage, factor: 2 | 4, workspaceId?: string | null): Promise<Buffer>;
}

export type ImageOp = "generate" | "edit" | "inpaint" | "expand" | "remove_bg" | "upscale";

// ---------------------------------------------------------------------------
// fal.ai
// ---------------------------------------------------------------------------
class FalImage implements ImageProvider {
  name = "fal";
  constructor() {
    fal.config({ credentials: env().FAL_KEY });
  }

  modelFor(op: ImageOp, quality: "draft" | "final" = "final", hasRefs = false): string {
    const e = env();
    switch (op) {
      case "generate":
        return quality === "draft" ? e.FAL_MODEL_DRAFT : hasRefs ? e.FAL_MODEL_FINAL : e.FAL_MODEL_FINAL_T2I;
      case "edit":
        return e.FAL_MODEL_FINAL;
      case "inpaint":
        return e.FAL_MODEL_INPAINT;
      case "expand":
        return e.FAL_MODEL_EXPAND;
      case "remove_bg":
        return e.FAL_MODEL_REMOVE_BG;
      case "upscale":
        return e.FAL_MODEL_UPSCALE;
    }
  }

  private async upload(img: RefImage): Promise<string> {
    return fal.storage.upload(new Blob([new Uint8Array(img.buffer)], { type: img.mime }));
  }

  private async run(model: string, op: string, input: Record<string, unknown>, workspaceId: string | null | undefined, outputs: number): Promise<Buffer[]> {
    return aiCall({ provider: this.name, model, operation: op, workspaceId, retries: 1 }, async (signal) => {
      const r = await fal.subscribe(model, { input, abortSignal: signal });
      const data = r.data as { images?: { url: string }[]; image?: { url: string } };
      const urls = data.images?.map((i) => i.url) ?? (data.image ? [data.image.url] : []);
      if (urls.length === 0) throw new AiPermanentError(`${model} returned no images`);
      const bufs = await Promise.all(
        urls.map(async (u) => {
          const res = await fetch(u, { signal });
          if (!res.ok) throw new Error(`download ${res.status}`);
          return Buffer.from(await res.arrayBuffer());
        }),
      );
      return { result: bufs, costUsd: (PRICES.falPerImage[model] ?? 0.04) * outputs };
    });
  }

  async generate(input: GenerateInput, workspaceId?: string | null) {
    const model = this.modelFor("generate", input.quality, input.references.length > 0);
    const prompt = input.negativePrompt ? `${input.prompt}\n\nAvoid: ${input.negativePrompt}` : input.prompt;
    if (input.quality === "draft") {
      return this.run(model, "generate_draft", { prompt, image_size: { width: input.width, height: input.height }, num_images: input.numImages, num_inference_steps: 4, seed: input.seed }, workspaceId, input.numImages);
    }
    if (input.references.length > 0) {
      const image_urls = await Promise.all(input.references.slice(0, 14).map((r) => this.upload(r)));
      return this.run(model, "generate_final", { prompt, image_urls, num_images: input.numImages, aspect_ratio: input.aspectRatio, output_format: "png" }, workspaceId, input.numImages);
    }
    return this.run(model, "generate_final", { prompt, num_images: input.numImages, aspect_ratio: input.aspectRatio, output_format: "png" }, workspaceId, input.numImages);
  }

  async edit(input: Parameters<ImageProvider["edit"]>[0], workspaceId?: string | null) {
    const urls = await Promise.all([input.source, ...input.references].slice(0, 14).map((r) => this.upload(r)));
    return this.run(this.modelFor("edit"), "edit", { prompt: input.prompt, image_urls: urls, num_images: input.numImages, aspect_ratio: input.aspectRatio, output_format: "png" }, workspaceId, input.numImages);
  }

  async inpaint(input: Parameters<ImageProvider["inpaint"]>[0], workspaceId?: string | null) {
    const [image_url, mask_url] = await Promise.all([this.upload(input.source), this.upload({ buffer: input.mask, mime: "image/png" })]);
    return this.run(this.modelFor("inpaint"), "inpaint", { prompt: input.prompt, image_url, mask_url }, workspaceId, 1);
  }

  async expand(input: Parameters<ImageProvider["expand"]>[0], workspaceId?: string | null) {
    const meta = await sharp(input.source.buffer).metadata();
    const sw = meta.width ?? 1;
    const sh = meta.height ?? 1;
    const scale = Math.min(input.width / sw, input.height / sh);
    const w = Math.round(sw * scale);
    const h = Math.round(sh * scale);
    const resized = await sharp(input.source.buffer).resize(w, h).png().toBuffer();
    const image_url = await this.upload({ buffer: resized, mime: "image/png" });
    const [out] = await this.run(this.modelFor("expand"), "expand", {
      image_url,
      canvas_size: [input.width, input.height],
      original_image_size: [w, h],
      original_image_location: [Math.round((input.width - w) / 2), Math.round((input.height - h) / 2)],
      prompt: input.prompt,
    }, workspaceId, 1);
    return out!;
  }

  async removeBackground(source: RefImage, workspaceId?: string | null) {
    const [out] = await this.run(this.modelFor("remove_bg"), "remove_bg", { image_url: await this.upload(source) }, workspaceId, 1);
    return out!;
  }

  async upscale(source: RefImage, factor: 2 | 4, workspaceId?: string | null) {
    const [out] = await this.run(this.modelFor("upscale"), "upscale", { image_url: await this.upload(source), upscale_factor: factor }, workspaceId, 1);
    return out!;
  }
}

// ---------------------------------------------------------------------------
// Local preview provider (no network). Composes brand-coloured layouts from
// the references with sharp so every pipeline step can run end to end.
// ---------------------------------------------------------------------------
function esc(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]!);
}

function pick<T>(arr: T[], i: number, fallback: T): T {
  return arr.length ? arr[i % arr.length]! : fallback;
}

export async function localCompose(opts: { width: number; height: number; palette: string[]; references: RefImage[]; caption: string; variant: number }): Promise<Buffer> {
  const { width: W, height: H, variant } = opts;
  const pal = opts.palette.length ? opts.palette : ["#1f2937", "#f5f5f4", "#e11d48"];
  const c1 = pick(pal, variant, "#1f2937");
  const c2 = pick(pal, variant + 1, "#f5f5f4");
  const accent = pick(pal, variant + 2, "#e11d48");
  const angle = [0, 45, 90, 135][variant % 4]!;
  const bg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
    <defs><linearGradient id="g" gradientTransform="rotate(${angle} .5 .5)"><stop offset="0" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/></linearGradient></defs>
    <rect width="100%" height="100%" fill="url(#g)"/></svg>`);
  const layers: sharp.OverlayOptions[] = [];
  const ref = opts.references.length ? opts.references[variant % opts.references.length]! : null;
  const pad = Math.round(Math.min(W, H) * 0.07);
  const heroW = Math.round(W - pad * 2);
  const heroH = Math.round(H * (variant % 2 === 0 ? 0.62 : 0.55));
  if (ref) {
    const [r, g, b] = hexToRgb(c1);
    const hero = await sharp(ref.buffer)
      .rotate()
      .resize(heroW, heroH, { fit: "cover", position: sharp.strategy.attention })
      .modulate({ saturation: 0.9 })
      .tint({ r: Math.round((r + 255 * 2) / 3), g: Math.round((g + 255 * 2) / 3), b: Math.round((b + 255 * 2) / 3) })
      .png()
      .toBuffer();
    const radius = Math.round(Math.min(heroW, heroH) * 0.04);
    const mask = Buffer.from(`<svg width="${heroW}" height="${heroH}"><rect width="${heroW}" height="${heroH}" rx="${radius}" ry="${radius}"/></svg>`);
    const rounded = await sharp(hero).composite([{ input: mask, blend: "dest-in" }]).png().toBuffer();
    layers.push({ input: rounded, left: pad, top: variant % 2 === 0 ? pad : H - heroH - pad });
  }
  const fontSize = Math.max(14, Math.round(Math.min(W, H) * 0.045));
  const textY = variant % 2 === 0 ? Math.min(H - pad, pad + heroH + pad + fontSize) : pad + fontSize * 1.5;
  const words = opts.caption.split(/\s+/).slice(0, 9).join(" ");
  const textColor = contrastText(variant % 2 === 0 ? c2 : c1);
  layers.push({
    input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
      <rect x="${pad}" y="${textY - fontSize * 1.6}" width="${Math.round(fontSize * 0.5)}" height="${Math.round(fontSize * 2)}" fill="${accent}"/>
      <text x="${pad + fontSize}" y="${textY}" font-family="Helvetica, Arial, sans-serif" font-size="${fontSize}" font-weight="700" fill="${textColor}">${esc(words)}</text>
      <text x="${W - pad}" y="${H - Math.round(pad / 2)}" text-anchor="end" font-family="Helvetica, Arial, sans-serif" font-size="${Math.max(9, Math.round(fontSize * 0.35))}" fill="${textColor}" opacity="0.6">LOCAL PREVIEW</text>
    </svg>`),
    left: 0,
    top: 0,
  });
  return sharp(bg).composite(layers).png().toBuffer();
}

/** The user's own instruction from an assembled prompt ("Task: … for Brand: <instruction>"). */
export function previewCaption(prompt: string): string {
  const first = prompt.split("\n")[0] ?? "";
  const m = /^Task:[^:]*:\s*(.+)$/.exec(first);
  return (m?.[1] ?? first).split(/[.,]/)[0]?.trim() ?? "";
}

class LocalImage implements ImageProvider {
  name = "local";
  modelFor(op: ImageOp) {
    return `local-${op}`;
  }
  private call<T>(op: string, workspaceId: string | null | undefined, fn: () => Promise<T>) {
    return aiCall({ provider: this.name, model: this.modelFor(op as ImageOp), operation: op, workspaceId, retries: 0 }, async () => ({ result: await fn(), costUsd: 0 }));
  }
  async generate(input: GenerateInput, workspaceId?: string | null) {
    return this.call("generate", workspaceId, () =>
      Promise.all(
        Array.from({ length: input.numImages }, (_, i) =>
          localCompose({ width: input.width, height: input.height, palette: input.palette, references: input.references, caption: previewCaption(input.prompt), variant: (input.seed ?? 0) + i }),
        ),
      ),
    );
  }
  async edit(input: Parameters<ImageProvider["edit"]>[0], workspaceId?: string | null) {
    return this.call("edit", workspaceId, async () => {
      const meta = await sharp(input.source.buffer).metadata();
      const w = meta.width ?? 1024;
      const h = meta.height ?? 1024;
      return Promise.all(
        Array.from({ length: input.numImages }, async (_, i) => {
          const [r, g, b] = hexToRgb(pick(input.palette, i, "#888888"));
          return sharp(input.source.buffer).rotate().resize(w, h).modulate({ brightness: 1 + (i - 1) * 0.04, saturation: 0.85 + i * 0.1 }).tint({ r: (r + 510) / 3, g: (g + 510) / 3, b: (b + 510) / 3 }).png().toBuffer();
        }),
      );
    });
  }
  async inpaint(input: Parameters<ImageProvider["inpaint"]>[0], workspaceId?: string | null) {
    return this.call("inpaint", workspaceId, async () => {
      const src = sharp(input.source.buffer).rotate();
      const meta = await src.metadata();
      const w = meta.width ?? 1024;
      const h = meta.height ?? 1024;
      const base = await src.clone().resize(w, h).png().toBuffer();
      const filled = await sharp(base).blur(Math.max(8, Math.round(Math.min(w, h) / 30))).png().toBuffer();
      const alpha = await sharp(input.mask).resize(w, h).greyscale().blur(3).toColourspace("b-w").raw().toBuffer();
      const fill = await sharp(filled).removeAlpha().joinChannel(alpha, { raw: { width: w, height: h, channels: 1 } }).png().toBuffer();
      return [await sharp(base).composite([{ input: fill }]).png().toBuffer()];
    });
  }
  async expand(input: Parameters<ImageProvider["expand"]>[0], workspaceId?: string | null) {
    return this.call("expand", workspaceId, () => blurFillExpand(input.source.buffer, input.width, input.height));
  }
  async removeBackground(source: RefImage, workspaceId?: string | null) {
    return this.call("remove_bg", workspaceId, () => keyOutBackground(source.buffer));
  }
  async upscale(source: RefImage, factor: 2 | 4, workspaceId?: string | null) {
    return this.call("upscale", workspaceId, async () => {
      const meta = await sharp(source.buffer).metadata();
      return sharp(source.buffer).rotate().resize(Math.round((meta.width ?? 512) * factor), null, { kernel: "lanczos3" }).sharpen({ sigma: 0.8 }).png().toBuffer();
    });
  }
}

/** Outpaint fallback: source centred on a blurred, scaled copy of itself. */
export async function blurFillExpand(src: Buffer, W: number, H: number): Promise<Buffer> {
  const meta = await sharp(src).rotate().metadata();
  const sw = meta.width ?? W;
  const sh = meta.height ?? H;
  const scale = Math.min(W / sw, H / sh);
  const w = Math.max(1, Math.round(sw * scale));
  const h = Math.max(1, Math.round(sh * scale));
  const bg = await sharp(src).rotate().resize(W, H, { fit: "cover" }).blur(Math.max(10, Math.round(Math.min(W, H) / 18))).modulate({ brightness: 0.95 }).png().toBuffer();
  const fg = await sharp(src).rotate().resize(w, h).png().toBuffer();
  return sharp(bg).composite([{ input: fg, left: Math.round((W - w) / 2), top: Math.round((H - h) / 2) }]).png().toBuffer();
}

/** Background removal fallback: alpha-key pixels close to the border colour. */
export async function keyOutBackground(src: Buffer): Promise<Buffer> {
  const { data, info } = await sharp(src).rotate().removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width: w, height: h } = info;
  let r = 0, g = 0, b = 0, n = 0;
  for (let x = 0; x < w; x++) for (const y of [0, h - 1]) { const i = (y * w + x) * 3; r += data[i]!; g += data[i + 1]!; b += data[i + 2]!; n++; }
  for (let y = 0; y < h; y++) for (const x of [0, w - 1]) { const i = (y * w + x) * 3; r += data[i]!; g += data[i + 1]!; b += data[i + 2]!; n++; }
  r /= n; g /= n; b /= n;
  const alpha = Buffer.alloc(w * h);
  for (let p = 0; p < w * h; p++) {
    const d = Math.hypot(data[p * 3]! - r, data[p * 3 + 1]! - g, data[p * 3 + 2]! - b);
    alpha[p] = d < 28 ? 0 : d < 56 ? Math.round(((d - 28) / 28) * 255) : 255;
  }
  return sharp(data, { raw: { width: w, height: h, channels: 3 } }).joinChannel(alpha, { raw: { width: w, height: h, channels: 1 } }).png().toBuffer();
}

let provider: ImageProvider | null = null;
export function imageProvider(): ImageProvider {
  provider ??= env().imageProvider === "fal" ? new FalImage() : new LocalImage();
  return provider;
}
