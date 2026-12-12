import "server-only";
import { fal } from "@fal-ai/client";
import sharp from "sharp";
import { randomInt } from "node:crypto";
import { hexToRgb, type SupportedAspectRatio } from "@atelier/shared";
import { env } from "../env";
import { aiCall, AiPermanentError, PRICES } from "./call";
import type { ModelSpec } from "../editor/router";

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
  /** A model chosen by hand (Advanced). Ignored unless the adapter declares it for generating. */
  model?: string;
}

/**
 * One interface for every image provider. An adapter declares what each of its models can do, what
 * it costs, how long it takes and what it cannot do (`models()`); the editor's router
 * (lib/editor/router.ts) chooses among those declarations and nothing else.
 */
export interface ImageProvider {
  readonly name: string;
  models(): ModelSpec[];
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

  models(): ModelSpec[] {
    const e = env();
    const cost = (id: string) => PRICES.falPerImage[id] ?? 0.04;
    const specs: ModelSpec[] = [
      { id: e.FAL_MODEL_DRAFT, label: "Draft model", ops: ["generate"], tier: "draft", maxReferences: 0, goodAt: ["photo"], costUsd: cost(e.FAL_MODEL_DRAFT), latency: "seconds", restrictions: ["No reference images", "Unreliable lettering"] },
      { id: e.FAL_MODEL_FINAL_T2I, label: "Final model", ops: ["generate"], tier: "final", maxReferences: 0, goodAt: ["photo", "illustration"], costUsd: cost(e.FAL_MODEL_FINAL_T2I), latency: "tens of seconds", restrictions: ["No reference images"] },
      { id: e.FAL_MODEL_FINAL, label: "Final model with references", ops: ["generate", "edit"], tier: "final", maxReferences: 14, goodAt: ["photo", "illustration"], costUsd: cost(e.FAL_MODEL_FINAL), latency: "tens of seconds", restrictions: ["Needs at least one attached image", "Fixed aspect ratios; results are cropped or extended to the exact size"] },
      { id: e.FAL_MODEL_INPAINT, label: "Fill model", ops: ["inpaint"], tier: "final", maxReferences: 0, goodAt: ["photo"], costUsd: cost(e.FAL_MODEL_INPAINT), latency: "tens of seconds", restrictions: ["Repaints only the masked area"] },
      { id: e.FAL_MODEL_EXPAND, label: "Expand model", ops: ["expand"], tier: "final", maxReferences: 0, goodAt: ["photo"], costUsd: cost(e.FAL_MODEL_EXPAND), latency: "tens of seconds", restrictions: [] },
      { id: e.FAL_MODEL_REMOVE_BG, label: "Cut-out model", ops: ["remove_bg"], tier: "final", maxReferences: 0, goodAt: ["photo"], costUsd: cost(e.FAL_MODEL_REMOVE_BG), latency: "seconds", restrictions: [] },
      { id: e.FAL_MODEL_UPSCALE, label: "Upscale model", ops: ["upscale"], tier: "final", maxReferences: 0, goodAt: ["photo"], costUsd: cost(e.FAL_MODEL_UPSCALE), latency: "minutes", restrictions: ["2× or 4× only"] },
    ];
    if (e.FAL_MODEL_LETTERING) specs.push({ id: e.FAL_MODEL_LETTERING, label: "Lettering model", ops: ["generate"], tier: "final", maxReferences: 0, goodAt: ["lettering", "illustration"], costUsd: cost(e.FAL_MODEL_LETTERING), latency: "tens of seconds", restrictions: ["No reference images"] });
    if (e.FAL_MODEL_ILLUSTRATION) specs.push({ id: e.FAL_MODEL_ILLUSTRATION, label: "Illustration model", ops: ["generate"], tier: "final", maxReferences: 0, goodAt: ["illustration"], costUsd: cost(e.FAL_MODEL_ILLUSTRATION), latency: "tens of seconds", restrictions: ["No reference images"] });
    return specs;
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
    const prompt = input.negativePrompt ? `${input.prompt}\n\nAvoid: ${input.negativePrompt}` : input.prompt;
    // A model picked by hand is honoured only when it is declared for generating in this price tier.
    const picked = input.model ? this.models().find((m) => m.id === input.model && m.ops.includes("generate") && m.tier === input.quality) : undefined;
    if (picked && picked.id !== env().FAL_MODEL_DRAFT) {
      if (picked.maxReferences > 0 && input.references.length > 0) {
        const image_urls = await Promise.all(input.references.slice(0, picked.maxReferences).map((r) => this.upload(r)));
        return this.run(picked.id, "generate_final", { prompt, image_urls, num_images: input.numImages, aspect_ratio: input.aspectRatio, output_format: "png" }, workspaceId, input.numImages);
      }
      if (picked.maxReferences === 0) return this.run(picked.id, "generate_final", { prompt, num_images: input.numImages, aspect_ratio: input.aspectRatio, output_format: "png" }, workspaceId, input.numImages);
    }
    const model = this.modelFor("generate", input.quality, input.references.length > 0);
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
// Local preview provider (no network). Re-frames the brand's own references with
// sharp (a different crop, zoom and light grade per variant) so every pipeline
// step runs end to end without an AI key. A small "Preview" mark keeps it honest.
// ---------------------------------------------------------------------------
function pick<T>(arr: T[], i: number, fallback: T): T {
  return arr.length ? arr[i % arr.length]! : fallback;
}

export async function localCompose(opts: { width: number; height: number; palette: string[]; references: RefImage[]; caption: string; variant: number; salt?: number }): Promise<Buffer> {
  const { width: W, height: H, variant } = opts;
  // A per-run salt picks the reference, zoom and framing, so two runs (or two prompts) never
  // return byte-identical images, which content de-duplication would collapse into one asset.
  const salt = opts.salt ?? 0;
  const pal = opts.palette.length ? opts.palette : ["#3e2b1c", "#d9ceb7"];
  const c1 = pick(pal, variant, "#3e2b1c");
  const c2 = pick(pal, variant + 1, "#d9ceb7");
  const ref = opts.references.length ? opts.references[(variant + salt) % opts.references.length]! : null;
  const positions = [sharp.strategy.attention, sharp.strategy.entropy, "centre", "north", "south"] as const;
  let base: Buffer;
  if (ref) {
    // Zoom in a little on alternate variants so the same reference gives a different frame.
    const zoom = [1, 1.18, 1.08, 1.3][variant % 4]! + (salt ? 0.02 + ((salt * (variant + 7)) % 97) / 1000 : 0);
    const zw = Math.round(W * zoom), zh = Math.round(H * zoom);
    let img = sharp(ref.buffer).rotate().resize(zw, zh, { fit: "cover", position: positions[(variant + salt) % positions.length] });
    if ((variant + salt) % 3 === 1) img = img.flop();
    const framed = await img.png().toBuffer();
    const fx = salt ? ((salt >> 4) % 101) / 100 : 0.5, fy = salt ? ((salt >> 9) % 101) / 100 : 0.5;
    base = await sharp(framed)
      .extract({ left: Math.round((zw - W) * fx), top: Math.round((zh - H) * fy), width: W, height: H })
      .modulate({ saturation: 0.96, brightness: 1 + ((variant % 3) - 1) * 0.025 })
      .linear(1.04, -4)
      .png()
      .toBuffer();
  } else {
    base = await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
      <defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${c2}"/><stop offset="1" stop-color="${c1}"/></linearGradient></defs>
      <rect width="100%" height="100%" fill="url(#g)"/></svg>`)).png().toBuffer();
  }
  const mark = Math.max(9, Math.round(Math.min(W, H) * 0.018));
  const pad = Math.round(mark * 1.6);
  const overlay = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
    <rect width="100%" height="100%" fill="${c1}" opacity="${ref ? 0.07 : 0}"/>
    <text x="${W - pad}" y="${H - pad}" text-anchor="end" font-family="Helvetica, Arial, sans-serif" font-size="${mark}" letter-spacing="${mark * 0.12}" fill="#ffffff" opacity="0.7">Preview</text>
  </svg>`);
  return sharp(base).composite([{ input: overlay, left: 0, top: 0, blend: "over" }]).png().toBuffer();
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
  models(): ModelSpec[] {
    const ops: ImageOp[] = ["generate", "edit", "inpaint", "expand", "remove_bg", "upscale"];
    const restrictions = ["Not an image model: it re-frames your own references so the flow can be tried without a key"];
    const spec = (op: ImageOp, tier: "draft" | "final"): ModelSpec => ({ id: `local-${op}`, label: "Local preview", ops: [op], tier, maxReferences: 14, goodAt: [], costUsd: 0, latency: "seconds", restrictions });
    return [...ops.map((op) => spec(op, "final")), spec("generate", "draft")];
  }
  private call<T>(op: string, workspaceId: string | null | undefined, fn: () => Promise<T>) {
    return aiCall({ provider: this.name, model: this.modelFor(op as ImageOp), operation: op, workspaceId, retries: 0 }, async () => ({ result: await fn(), costUsd: 0 }));
  }
  async generate(input: GenerateInput, workspaceId?: string | null) {
    const salt = input.seed ?? randomInt(1, 1_000_000);
    return this.call("generate", workspaceId, () =>
      Promise.all(
        Array.from({ length: input.numImages }, (_, i) =>
          localCompose({ width: input.width, height: input.height, palette: input.palette, references: input.references, caption: previewCaption(input.prompt), variant: i, salt }),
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
