import { expect, test } from "@playwright/test";
import { images, IMAGE_HOST } from "./fixtures";
import { closeContexts, newBrand } from "./helpers";

test.afterEach(closeContexts);

test("uploads appear in the library; an extension save shows up within 5 s with its source", async ({ browser }) => {
  const { page, slug, wsId } = await newBrand(browser, "library");
  await page.goto(`/w/${slug}/library`);

  // Upload through the dialog.
  await page.getByTestId("open-upload").click();
  await page.getByTestId("upload-input").setInputFiles(images(0, 3));
  await expect(page.getByTestId("asset-card")).toHaveCount(3);

  // Extension: the connect page issues a scoped token; the extension then saves with it.
  const issued = await page.request.post("/api/extension/auth", { data: { label: "e2e" } });
  expect(issued.status()).toBe(200);
  const { token } = (await issued.json()) as { token: string };
  expect(token).toMatch(/^atx_/);

  const imageUrl = `${IMAGE_HOST}/img_10.jpg`;
  const t0 = Date.now();
  const saved = await page.request.post("/api/extension/save", {
    headers: { Authorization: `Bearer ${token}` },
    data: { workspace_id: wsId, image_url: imageUrl, page_url: "https://example.org/inspiration", page_title: "Inspiration", alt_text: "A bottle" },
  });
  expect(saved.status()).toBe(201);

  // Acceptance: visible in the library within 5 s of the click (timed on the library's own API,
  // so a dev-server page compile isn't counted).
  await expect
    .poll(async () => ((await (await page.request.get(`/api/assets?workspace_id=${wsId}`)).json()) as { items: unknown[] }).items.length, { timeout: 5_000, intervals: [200] })
    .toBe(4);
  expect(Date.now() - t0).toBeLessThan(5_000);

  await page.reload();
  await expect(page.getByTestId("asset-card")).toHaveCount(4);

  const card = page.getByTestId("asset-card").first();
  await card.click();
  await expect(page.getByTestId("source-link").first()).toHaveAttribute("href", "https://example.org/inspiration");

  // A wrong token is rejected.
  const bad = await page.request.post("/api/extension/save", {
    headers: { Authorization: "Bearer atx_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" },
    data: { workspace_id: wsId, image_url: imageUrl, page_url: "https://example.org/x" },
  });
  expect(bad.status()).toBe(401);
});
