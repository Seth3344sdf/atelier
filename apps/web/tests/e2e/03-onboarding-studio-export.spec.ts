import { expect, test, type Page } from "@playwright/test";
import JSZip from "jszip";
import sharp from "sharp";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { FIXTURES, images } from "./fixtures";
import { closeContexts, newBrand, type Brand } from "./helpers";

test.afterAll(closeContexts);

test.describe.configure({ mode: "serial" });

let brand: Brand;

async function seedTarget(page: Page, n: number) {
  await expect(page.getByTestId("seed-target")).toHaveText(new RegExp(`^${n}\\b`), { timeout: 60_000 });
}

interface Gen {
  status: string;
  width: number;
  height: number;
  outputs: { width: number; height: number }[];
}
async function latestGeneration(page: Page, wsId: string): Promise<Gen> {
  const r = await page.request.get(`/api/generations?workspace_id=${wsId}&limit=1`);
  return ((await r.json()) as { generations: Gen[] }).generations[0]!;
}

test("onboarding: 7 steps in under 5 minutes, ending with a starter pack of 8", async ({ browser }) => {
  brand = await newBrand(browser, "onboarding");
  const { page } = brand;
  const t0 = Date.now();

  await page.fill("#brand", "Kiln & Sun");
  await page.fill("#site", "kilnandsun.example");
  await page.selectOption("#industry", "Home & interiors");
  await page.fill("#voice", "warm, sun-faded, calm");
  await page.getByTestId("onboarding-next").click();

  await page.getByTestId("upload-inspiration").setInputFiles(images(20, 40));
  await seedTarget(page, 20);
  await page.getByTestId("onboarding-next").click();

  await page.getByTestId("upload-past_work").setInputFiles(images(40, 50));
  await seedTarget(page, 10);
  await page.getByTestId("onboarding-next").click();

  await page.getByTestId("upload-product").setInputFiles(images(50, 55));
  await seedTarget(page, 5);
  await page.getByTestId("upload-logo").setInputFiles(path.join(FIXTURES, "logo.png"));
  await expect(page.getByTestId("logo-preview")).toBeVisible();
  await page.getByTestId("onboarding-next").click();

  // Colours are pre-filled from the uploaded images.
  await expect(page.getByTestId("colors-editor").locator(".font-mono").first()).toHaveText(/^#[0-9a-f]{6}$/i);
  await page.getByLabel("Font 1").fill("Fraunces");
  await page.getByTestId("onboarding-next").click();

  await page.getByTestId("upload-never").setInputFiles(images(55, 58));
  await seedTarget(page, 3);
  await page.getByTestId("dont-input").fill("neon, clip-art");
  await page.getByTestId("dont-input").press("Enter");
  await page.getByTestId("onboarding-next").click();

  await expect(page.getByTestId("taste-reveal")).toBeVisible({ timeout: 120_000 });
  await expect(page.getByTestId("taste-palette")).toBeVisible();
  await expect(page.locator("[data-testid=generation-grid][data-status=done]")).toBeVisible({ timeout: 120_000 });
  await expect(page.getByTestId("gen-output")).toHaveCount(8);

  const starter = await latestGeneration(page, brand.wsId);
  expect(starter.outputs).toHaveLength(8);
  for (const o of starter.outputs) expect([o.width, o.height]).toEqual([1080, 1350]);

  await page.getByTestId("onboarding-finish").click();
  await page.waitForURL(new RegExp(`/w/${brand.slug}$`));
  expect(Date.now() - t0).toBeLessThan(5 * 60_000);
});

test("studio: “Generate 4 Instagram posts…” returns 4 × 1080×1350 in under 60 s", async () => {
  const { page, slug, wsId } = brand;
  await page.goto(`/w/${slug}/studio`);
  await page.getByTestId("prompt").fill("Generate 4 Instagram posts of our product on a beach");
  await page.getByTestId("format-picker").getByRole("radio", { name: "Post 4:5" }).click();
  await page.getByTestId("count").getByRole("radio", { name: "4", exact: true }).click();
  const t0 = Date.now();
  await page.getByTestId("generate").click();
  await expect(page.locator("[data-testid=generation-grid][data-status=done]").first()).toBeVisible({ timeout: 60_000 });
  expect(Date.now() - t0).toBeLessThan(60_000);

  const gen = await latestGeneration(page, wsId);
  expect(gen.status).toBe("done");
  expect(gen.outputs).toHaveLength(4);
  for (const o of gen.outputs) expect([o.width, o.height]).toEqual([1080, 1350]);
});

test("export: one image to 8 sizes in one ZIP, every file at its exact size", async () => {
  const { page, slug } = brand;
  await page.goto(`/w/${slug}/library`);
  const card = page.getByTestId("asset-card").first();
  await card.hover();
  await card.getByRole("button", { name: "Select" }).click();
  await page.getByTestId("bulk-export").click();
  await page.fill("#ex-name", "Summer Launch");
  await page.getByTestId("start-export").click();
  await expect(page.getByTestId("export-done")).toBeVisible({ timeout: 90_000 });
  // Acceptance: no subject cut off in at least 7 of 8 sizes (the pipeline checks each crop).
  const summary = await page.getByTestId("export-done").locator("p").first().textContent();
  const [, visible, total] = summary!.match(/subject fully visible in (\d+)\/(\d+)/)!;
  expect(Number(total)).toBe(8);
  expect(Number(visible)).toBeGreaterThanOrEqual(7);

  const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("download-export").click()]);
  const zip = await JSZip.loadAsync(await readFile((await download.path())!));
  const files = Object.values(zip.files).filter((f) => !f.dir);
  expect(files).toHaveLength(8);
  for (const f of files) {
    const m = f.name.match(/_(\d+)x(\d+)\.(jpg|png|webp)$/);
    expect(m, f.name).not.toBeNull();
    const meta = await sharp(await f.async("nodebuffer")).metadata();
    expect([meta.width, meta.height], f.name).toEqual([Number(m![1]), Number(m![2])]);
    expect(f.name, "named brand_campaign_preset_WxH").toMatch(/summer[-_]launch/i);
  }
});
