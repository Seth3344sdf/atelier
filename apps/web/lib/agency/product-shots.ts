import "server-only";
/**
 * "Product shots": new photography from an existing product image. The product image is the
 * reference for every draft, and the prompt tells the model to keep the product itself unchanged.
 * Generation, credits and taste all go through the normal pipeline (`startGeneration`).
 */
import { z } from "zod";
import { creditsFor, generateRequestSchema } from "@atelier/shared";
import { asUser } from "../db";
import { audit } from "../audit";
import { badRequest, notFound } from "../http";
import { startGeneration } from "../generation";

export const PRODUCT_SCENES = {
  studio: { label: "Studio", prompt: "a clean studio product photograph on a seamless backdrop, controlled soft light, a gentle grounded shadow" },
  lifestyle: { label: "Lifestyle", prompt: "a lifestyle photograph with the product in natural use in a real, lived-in setting, natural light" },
  flat_lay: { label: "Flat lay", prompt: "a flat lay photographed from directly above, the product arranged with a few quiet complementary props on a textured surface" },
  seasonal: { label: "Seasonal", prompt: "a seasonal still life with the product among restrained props and colours that suit the current season" },
} as const;
export type ProductScene = keyof typeof PRODUCT_SCENES;
export const PRODUCT_SCENE_IDS = Object.keys(PRODUCT_SCENES) as ProductScene[];
export const PRODUCT_SHOT_DRAFTS = 4;

export const productShotSchema = z.object({
  workspace_id: z.string().uuid(),
  product_asset_id: z.string().uuid(),
  scenes: z.array(z.enum(PRODUCT_SCENE_IDS as [ProductScene, ...ProductScene[]])).min(1).max(4),
  note: z.string().trim().max(400).optional(),
  size_preset: z.string().max(40).default("ig_square"),
});

/** Four drafts in total, spread across the chosen scenes (earlier scenes get the spare ones). */
export function draftsPerScene(scenes: ProductScene[], total = PRODUCT_SHOT_DRAFTS): { scene: ProductScene; drafts: number }[] {
  const unique = [...new Set(scenes)];
  const base = Math.floor(total / unique.length);
  const extra = total % unique.length;
  return unique.map((scene, i) => ({ scene, drafts: base + (i < extra ? 1 : 0) })).filter((s) => s.drafts > 0);
}

export function productShotPrompt(scene: ProductScene, note?: string | null): string {
  return [
    `Create ${PRODUCT_SCENES[scene].prompt}.`,
    "The product is the one in the first attached image: keep its shape, proportions, colours, label and logo exactly as they are. Do not redraw, restyle or relabel it.",
    "Change only the setting, the props and the light around it.",
    note ? `Art direction: ${note}` : "",
  ].filter(Boolean).join(" ");
}

/** Credits for one shoot: the drafts use the reference-capable model, so they are charged as final images. */
export const productShotCredits = () => creditsFor("generate", PRODUCT_SHOT_DRAFTS, "final");

/**
 * HOOK FOR THE EDITOR TASK (T6): pixel-exact product protection.
 * Today a product shot relies on the prompt and the reference image to keep the product unchanged,
 * which is close but not exact. The editor task can replace this with a real implementation that
 * cuts the product out of `productAssetId`, composites it back over each output and verifies the
 * protected pixels before export. Until then it reports that nothing was protected, and the UI says so.
 */
export async function protectProductPixels(_input: { workspaceId: string; productAssetId: string; outputAssetId: string }): Promise<{ protected: false; reason: string }> {
  return { protected: false, reason: "Pixel-exact product protection is not built yet: the product is kept by reference and prompt only." };
}
export const PRODUCT_PROTECTION_AVAILABLE = false;

export async function startProductShoot(userId: string, raw: unknown): Promise<{ id: string; generation_ids: string[]; credits: number; plan: { scene: ProductScene; drafts: number }[] }> {
  const input = productShotSchema.parse(raw);
  const [product] = await asUser(userId, (tx) => tx<{ id: string; is_product_photo: boolean; license: string }[]>`
    select id, is_product_photo, license from assets where id = ${input.product_asset_id} and workspace_id = ${input.workspace_id} and status = 'active'`);
  if (!product) throw notFound("Product image not found");
  if (!product.is_product_photo) throw badRequest("Pick an image from your products. Upload product photos in the Library as “Product”.");
  const plan = draftsPerScene(input.scenes);
  const generationIds: string[] = [];
  let credits = 0;
  for (const p of plan) {
    const req = generateRequestSchema.parse({
      workspace_id: input.workspace_id,
      mode: "references",
      prompt: productShotPrompt(p.scene, input.note),
      size_preset: input.size_preset,
      num_outputs: p.drafts,
      quality: "final",
      reference_asset_ids: [product.id],
    });
    const r = await startGeneration(userId, req);
    generationIds.push(r.generationId);
    credits += r.credits;
  }
  const [row] = await asUser(userId, (tx) => tx<{ id: string }[]>`
    insert into product_shoots (workspace_id, product_asset_id, scenes, note, generation_ids, created_by)
    values (${input.workspace_id}, ${product.id}, ${plan.map((p) => p.scene)}, ${input.note || null}, ${generationIds}, ${userId}) returning id`);
  await audit({ workspaceId: input.workspace_id, actorId: userId, action: "product_shoot.started", targetType: "product_shoot", targetId: row!.id, meta: { scenes: plan, credits } });
  return { id: row!.id, generation_ids: generationIds, credits, plan };
}

export async function listProductShoots(userId: string, workspaceId: string) {
  return asUser(userId, (tx) => tx<{ id: string; product_asset_id: string; scenes: ProductScene[]; note: string | null; generation_ids: string[]; created_at: Date }[]>`
    select id, product_asset_id, scenes, note, generation_ids, created_at from product_shoots where workspace_id = ${workspaceId} order by created_at desc limit 10`);
}

/** Product images of a workspace with thumbnails, and the count for the Brand kit. */
export async function listProducts(userId: string, workspaceId: string, limit = 60) {
  const { withUrls } = await import("../assets");
  return asUser(userId, async (tx) => {
    const [n] = await tx<{ n: number }[]>`select count(*)::int as n from assets where workspace_id = ${workspaceId} and status = 'active' and is_product_photo`;
    const rows = await tx<{ id: string; storage_path: string | null; thumb_path: string | null; hotlink_url: string | null; source_title: string | null; width: number | null; height: number | null }[]>`
      select id, storage_path, thumb_path, hotlink_url, source_title, width, height from assets
      where workspace_id = ${workspaceId} and status = 'active' and is_product_photo order by created_at desc limit ${limit}`;
    const items = (await withUrls(rows)).map((r) => ({ id: r.id, thumb_url: r.thumb_url, title: r.source_title, width: r.width, height: r.height }));
    return { count: n?.n ?? 0, items };
  });
}

