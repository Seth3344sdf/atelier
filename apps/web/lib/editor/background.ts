import "server-only";
/**
 * "Change background" (D5): cut the subject out, make or pick a new background, composite, and
 * nudge the light on the subject toward the new setting. The subject's pixels come from the
 * original cut-out, not from a model's redraw; with a protected product layer they are restored
 * exactly afterwards (lib/editor/protect.ts).
 */
import sharp from "sharp";
import type { SupportedAspectRatio } from "@atelier/shared";
import type { ImageProvider, RefImage } from "../providers/image";
import { applyGains, matchLightGains, meanRgb } from "./composite";

export function backgroundPrompt(description: string, brand: { styleBrief?: string | null; paletteHex?: string[] }): string {
  const what = description.trim() || "a setting in the brand's own style";
  return [
    `Create an empty background scene for a product photograph: ${what}.`,
    "No product, no people, no hands, no text, no logos. Keep the middle of the frame clear and uncluttered, with a plausible surface or space where a subject could sit.",
    brand.styleBrief ? `Brand style: ${brand.styleBrief.trim().slice(0, 600)}` : "",
    brand.paletteHex?.length ? `Palette: ${brand.paletteHex.slice(0, 6).join(", ")}.` : "",
  ].filter(Boolean).join("\n");
}

export async function compositeOnBackground(cut: Buffer, background: Buffer, width: number, height: number): Promise<Buffer> {
  const bg = await sharp(background).rotate().resize(width, height, { fit: "cover", position: "attention" }).removeAlpha().png().toBuffer();
  const { data } = await sharp(cut).resize(width, height, { fit: "fill" }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const subject = new Uint8Array(data.buffer, data.byteOffset, data.length);
  const bgRaw = await sharp(bg).raw().toBuffer();
  const sMean = meanRgb(subject, 4);
  const bMean = meanRgb(new Uint8Array(bgRaw.buffer, bgRaw.byteOffset, bgRaw.length), 3);
  const lit = sMean && bMean ? applyGains(subject, matchLightGains(sMean, bMean)) : subject;
  const layer = await sharp(Buffer.from(lit.buffer, lit.byteOffset, lit.length), { raw: { width, height, channels: 4 } }).png().toBuffer();
  return sharp(bg).composite([{ input: layer, left: 0, top: 0 }]).png().toBuffer();
}

export async function runBackground(input: {
  provider: ImageProvider; workspaceId: string; source: RefImage; width: number; height: number; ratio: SupportedAspectRatio;
  native: { width: number; height: number }; description: string; backgroundImage: Buffer | null; palette: string[]; styleBrief: string | null;
}): Promise<Buffer> {
  const cut = await input.provider.removeBackground(input.source, input.workspaceId);
  const bg = input.backgroundImage ?? (await input.provider.generate({
    prompt: backgroundPrompt(input.description, { styleBrief: input.styleBrief, paletteHex: input.palette }),
    width: input.native.width, height: input.native.height, aspectRatio: input.ratio, numImages: 1, references: [], quality: "final", palette: input.palette,
  }, input.workspaceId))[0];
  if (!bg) throw new Error("no background was produced");
  return compositeOnBackground(cut, bg, input.width, input.height);
}
