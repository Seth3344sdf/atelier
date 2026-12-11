import { expect, test, type Page } from "@playwright/test";
import { images } from "./fixtures";
import { closeContexts, newBrand, uploadFiles } from "./helpers";

test.afterEach(closeContexts);

interface EditorWindow {
  __atelierEditor: {
    getCurrentPageShapesSorted(): { id: string; type: string }[];
    getCurrentPageShapes(): { id: string; type: string; props: { name?: string } }[];
    getSortedChildIdsForParent(id: string): string[];
    select(...ids: string[]): void;
  };
}

async function selectImages(page: Page, from: number, to: number): Promise<number> {
  return page.evaluate(([a, b]) => {
    const ed = (window as unknown as EditorWindow).__atelierEditor;
    const ids = ed.getCurrentPageShapesSorted().filter((s) => s.type === "atelier-image").map((s) => s.id).slice(a, b);
    ed.select(...ids);
    return ids.length;
  }, [from, to] as const);
}

test("board: 20 images, 2 frames and tags persist after reload", async ({ browser }) => {
  const { page, slug, wsId } = await newBrand(browser, "board");
  await uploadFiles(page, wsId, images(0, 20));

  await page.goto(`/w/${slug}/boards`);
  await page.getByTestId("new-board").click();
  await page.fill('input[aria-label="Board name"]', "Summer moodboard");
  await page.getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/boards\/[0-9a-f-]{36}/);
  const boardId = page.url().split("/").pop()!;

  const panel = page.getByTestId("panel-asset");
  await expect(panel.first()).toBeVisible();
  while ((await panel.count()) < 20) {
    await page.getByRole("button", { name: "Load more" }).click();
    await page.waitForTimeout(500);
  }
  const canvas = page.getByTestId("board-canvas");
  await expect(canvas).toBeVisible();
  // Drop targets assume the full canvas width.
  if (await page.getByTestId("assistant-panel").isVisible()) await page.getByTestId("toggle-assistant").click();
  await expect(page.getByTestId("assistant-panel")).toBeHidden();
  await page.waitForFunction(() => Boolean((window as unknown as Partial<EditorWindow>).__atelierEditor));
  // Synthetic HTML5 drag-and-drop occasionally loses a drop in headless Chromium, so each
  // drop is confirmed in the editor (and the drag repeated once if it never landed).
  const imageCount = () =>
    page.evaluate(() => (window as unknown as EditorWindow).__atelierEditor.getCurrentPageShapes().filter((s) => s.type === "atelier-image").length);
  let redrags = 0;
  const lost: number[] = [];
  for (let i = 0; i < 20; i++) {
    const col = i % 5;
    const row = Math.floor(i / 5);
    const target = { x: 150 + col * 150 + (i < 10 ? 0 : 60), y: 120 + row * 180 };
    for (let attempt = 0; attempt < 2; attempt++) {
      await panel.nth(i).dragTo(canvas, { targetPosition: target });
      const landed = await expect.poll(imageCount, { timeout: 3_000 }).toBe(i + 1).then(() => true, () => false);
      if (landed) break;
      redrags++;
      lost.push(i);
    }
  }
  if (redrags) console.log(`[e2e] board: ${redrags} lost synthetic drop(s) repeated (drag #${lost.join(", #")})`);
  expect(redrags).toBeLessThanOrEqual(3);
  await expect(page.getByTestId("board-image")).toHaveCount(20);

  expect(await selectImages(page, 0, 10)).toBe(10);
  await page.getByTestId("frame-selection").click();
  expect(await selectImages(page, 10, 20)).toBe(10);
  await page.getByTestId("frame-selection").click();
  expect(await selectImages(page, 0, 20)).toBe(20);
  page.once("dialog", (d) => void d.accept("e2e-summer, warm"));
  await page.getByTestId("tag-selection").click();
  await expect(page.getByTestId("save-state")).toHaveText("Saved", { timeout: 20_000 });

  await page.reload();
  await expect(page.getByTestId("board-image")).toHaveCount(20, { timeout: 60_000 });
  const frames = await page.evaluate(() => {
    const ed = (window as unknown as EditorWindow).__atelierEditor;
    return ed.getCurrentPageShapes().filter((s) => s.type === "frame").map((f) => ed.getSortedChildIdsForParent(f.id).length);
  });
  expect(frames.sort()).toEqual([10, 10]);

  const tagged = await page.request.get(`/api/assets?workspace_id=${wsId}&tag=e2e-summer`);
  expect(((await tagged.json()) as { items: unknown[] }).items).toHaveLength(20);
  const onBoard = await page.request.get(`/api/assets?workspace_id=${wsId}&board_id=${boardId}`);
  expect(((await onBoard.json()) as { items: unknown[] }).items).toHaveLength(20);
});

test("board assistant: quick actions, attachments, and a clear answer without Claude", async ({ browser }) => {
  const { page, slug, wsId } = await newBrand(browser, "assist");
  await page.goto(`/w/${slug}/boards`);
  await page.getByTestId("new-board").click();
  await page.fill('input[aria-label="Board name"]', "Assistant board");
  await page.getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/boards\/[0-9a-f-]{36}/);
  const boardId = page.url().split("/").pop()!;
  await uploadFiles(page, wsId, images(0, 6), { boardId });
  await page.reload();
  await expect(page.getByTestId("board-image")).toHaveCount(6, { timeout: 60_000 });
  await page.waitForFunction(() => Boolean((window as unknown as Partial<EditorWindow>).__atelierEditor));

  // Closed by default on a narrow window like this one; the toolbar button opens it.
  const panel = page.getByTestId("assistant-panel");
  if (!(await panel.isVisible())) await page.getByTestId("toggle-assistant").click();
  await expect(panel).toBeVisible();
  const count = (type: string) =>
    page.evaluate((t) => (window as unknown as EditorWindow).__atelierEditor.getCurrentPageShapes().filter((s) => s.type === t).length, type);

  // Quick actions work on the selection, without AI, and undo in one step.
  expect(await selectImages(page, 0, 2)).toBe(2);
  await panel.getByRole("button", { name: "Swatches" }).click();
  await expect.poll(() => count("atelier-swatch")).toBeGreaterThan(0);
  await page.keyboard.press("Control+z");
  await expect.poll(() => count("atelier-swatch")).toBe(0);
  expect(await selectImages(page, 0, 3)).toBe(3);
  await panel.getByRole("button", { name: "Frame" }).click();
  await expect.poll(() => count("frame")).toBe(1);
  await panel.getByRole("button", { name: "Sort by colour" }).click();
  await expect.poll(() => count("atelier-image")).toBe(6);

  // An attached image is saved to the library and shown in the composer.
  await panel.locator("input[type=file]").setInputFiles(images(6, 7));
  await expect(page.getByTestId("assistant-attachments").locator("img")).toHaveCount(1, { timeout: 30_000 });

  // This test server runs without Claude: the assistant says so instead of failing.
  await page.getByTestId("assistant-input").fill("Sort everything by colour");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("assistant-messages")).toContainText("needs a Claude API key", { timeout: 30_000 });
  await expect(page.getByTestId("assistant-attachments")).toHaveCount(0);

  // Closing is remembered.
  await panel.getByRole("button", { name: "Close assistant" }).click();
  await expect(panel).toBeHidden();
  await page.reload();
  await expect(page.getByTestId("board-image")).toHaveCount(6, { timeout: 60_000 });
  await expect(page.getByTestId("assistant-panel")).toBeHidden();
  await page.getByTestId("toggle-assistant").click();
  await expect(page.getByTestId("assistant-panel")).toBeVisible();
});
