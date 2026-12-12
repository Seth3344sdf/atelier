/**
 * Creative boards (T5): grid view, source and licence on the board, votes and comments, the ideas
 * panel (basic no-AI path), boards list housekeeping, private boards, sharing and export, saving
 * without silent overwrites, smart search and "For this board".
 * Runs on local providers only (see playwright.config.ts): no Claude, no fal.ai.
 */
import { expect, test, type Page } from "@playwright/test";
import { images } from "./fixtures";
import { db } from "./db";
import { closeContexts, newBrand, newContext, signIn, uploadFiles } from "./helpers";

test.afterEach(closeContexts);

interface Ed {
  getCurrentPageShapes(): { id: string; type: string; x: number; y: number; props: { assetId?: string; w?: number; h?: number; text?: string; name?: string } }[];
  getCurrentPageShapesSorted(): { id: string; type: string; props: { assetId?: string } }[];
  select(...ids: string[]): void;
  selectNone(): void;
  createShape(s: unknown): void;
  getSelectedShapeIds(): string[];
}
type W = { __atelierEditor: Ed };

async function createBoard(page: Page, wsId: string, name: string, extra: Record<string, unknown> = {}): Promise<string> {
  const res = await page.request.post("/api/boards", { data: { workspace_id: wsId, name, is_moodboard: true, ...extra } });
  expect(res.status()).toBe(201);
  return ((await res.json()) as { id: string }).id;
}
/** Wait until every image of the workspace is embedded and analysed (jobs may run after the upload returns). */
async function processed(wsId: string, n: number) {
  await expect.poll(async () => (await db()<{ n: number }[]>`select count(*)::int as n from assets where workspace_id = ${wsId} and embedding is not null and analysis is not null`)[0]!.n, { timeout: 120_000 }).toBeGreaterThanOrEqual(n);
}
async function openBoard(page: Page, slug: string, boardId: string, expectImages: number) {
  await page.goto(`/w/${slug}/boards/${boardId}`);
  await page.waitForFunction(() => Boolean((window as unknown as Partial<W>).__atelierEditor));
  if (expectImages) await expect.poll(() => shapeCount(page, "atelier-image")).toBe(expectImages);
  await expect(page.getByTestId("save-state")).toHaveText("Saved", { timeout: 20_000 });
}
const shapeCount = (page: Page, type: string) => page.evaluate((t) => (window as unknown as W).__atelierEditor.getCurrentPageShapes().filter((s) => s.type === t).length, type);
const selectFirstImage = (page: Page) => page.evaluate(() => {
  const ed = (window as unknown as W).__atelierEditor;
  const s = ed.getCurrentPageShapesSorted().find((x) => x.type === "atelier-image")!;
  ed.select(s.id);
  return s.props.assetId!;
});

test("grid view, source and licence, votes and comments", async ({ browser }) => {
  const { page, slug, wsId } = await newBrand(browser, "boards-grid");
  const boardId = await createBoard(page, wsId, "Grid board");
  await uploadFiles(page, wsId, images(0, 6), { kind: "past_work", boardId });
  await openBoard(page, slug, boardId, 6);

  // Canvas: one image selected shows where it came from and how it may be used.
  const assetId = await selectFirstImage(page);
  await expect(page.getByTestId("rights-origin")).toHaveText("Uploaded");
  await expect(page.getByTestId("rights-license")).toContainText("Owned by your brand");
  await expect(page.getByTestId("rights-source")).toHaveText("No source link");
  await expect(page.getByTestId("rights-training")).toHaveText("Not allowed");

  // Grid: a masonry of the same images, same selection.
  await page.getByTestId("view-grid").click();
  await expect(page.getByTestId("grid-tile")).toHaveCount(6);
  await expect(page.locator(`[data-testid=grid-tile][data-asset="${assetId}"]`)).toHaveAttribute("data-selected", "true");
  const second = page.getByTestId("grid-tile").nth(1);
  const secondAsset = (await second.getAttribute("data-asset"))!;
  await second.locator("button").first().click();
  await expect(second).toHaveAttribute("data-selected", "true");
  expect(await page.evaluate(() => (window as unknown as W).__atelierEditor.getSelectedShapeIds().length)).toBe(1);

  // Vote, then sort by votes: the voted image comes first.
  await second.getByTestId("grid-vote").click();
  await expect(second.getByTestId("grid-vote")).toHaveText("1");
  await page.getByTestId("grid-sort-votes").click();
  await expect(page.getByTestId("grid-tile").first()).toHaveAttribute("data-asset", secondAsset);

  // Comment on the image, reply, resolve.
  await page.getByTestId("grid-tile").first().getByTestId("grid-comment").click();
  await expect(page.getByTestId("comments-panel")).toContainText("About this image");
  await page.getByTestId("comment-input").fill("Is this too dark for the hero?");
  await page.getByTestId("comment-input-send").click();
  await expect(page.getByTestId("comment-thread")).toHaveCount(1);
  await page.getByTestId("comment-reply").click();
  await page.getByTestId("reply-input").fill("Keep it.");
  await page.getByTestId("reply-input-send").click();
  await expect(page.getByTestId("comment")).toHaveCount(2);
  await expect(page.getByTestId("toggle-comments")).toHaveText("1");
  await page.getByTestId("comment-resolve").click();
  await expect(page.getByTestId("comments-resolved-toggle")).toContainText("1 resolved");
  await expect(page.getByTestId("toggle-comments")).toHaveText("Comments");

  // The view is remembered on the board; opening an image returns to the canvas with it selected.
  await page.reload();
  await expect(page.getByTestId("grid-tile")).toHaveCount(6);
  await expect(page.locator(`[data-testid=grid-tile][data-asset="${secondAsset}"]`).getByTestId("grid-vote")).toHaveText("1");
  await page.getByTestId("grid-tile").nth(2).locator("button").first().dblclick();
  await expect(page.getByTestId("board-grid")).toBeHidden();
  await expect(page.getByTestId("asset-rights")).toBeVisible();
  await expect.poll(async () => (await db()<{ view_mode: string }[]>`select view_mode from boards where id = ${boardId}`)[0]!.view_mode).toBe("canvas");
});

test("ideas: describe, organise, duplicates, gaps, brief and identity on the basic path", async ({ browser }) => {
  const { page, slug, wsId } = await newBrand(browser, "boards-ideas");
  const boardId = await createBoard(page, wsId, "Ideas board");
  await uploadFiles(page, wsId, images(0, 8), { kind: "past_work", boardId });
  await processed(wsId, 8);
  await openBoard(page, slug, boardId, 8);
  if (await page.getByTestId("assistant-panel").isVisible()) await page.getByTestId("toggle-assistant").click();
  await page.getByTestId("toggle-ideas").click();
  const idea = (k: string) => page.getByTestId(`idea-${k}`);

  await page.getByTestId("idea-run-describe").click();
  await expect(page.getByTestId("idea-description")).toContainText("8 references");
  // Local output is labelled as basic, never as AI.
  await expect(idea("describe").getByTestId("idea-source")).toHaveAttribute("data-source", "local");
  await expect(idea("describe").getByTestId("idea-source")).toContainText("made without AI");

  await page.getByTestId("idea-run-organise").click();
  await expect(page.getByTestId("idea-organised")).toContainText("Made");
  const frames = await shapeCount(page, "frame");
  expect(frames).toBeGreaterThanOrEqual(2);
  expect(await shapeCount(page, "atelier-image")).toBe(8);
  await page.getByTestId("idea-organise-undo").click();
  expect(await shapeCount(page, "frame")).toBe(0);

  // Place one image a second time: it is reported, and "Keep one of each" removes the copy.
  await page.evaluate(() => {
    const ed = (window as unknown as W).__atelierEditor;
    const s = ed.getCurrentPageShapes().find((x) => x.type === "atelier-image")!;
    ed.createShape({ type: "atelier-image", x: s.x + 2000, y: s.y, props: { assetId: s.props.assetId, w: s.props.w, h: s.props.h } });
  });
  await expect.poll(async () => (await db()<{ n: number }[]>`select count(*)::int as n from board_items where board_id = ${boardId} and kind = 'image'`)[0]!.n, { timeout: 20_000 }).toBe(9);
  await page.getByTestId("idea-run-duplicates").click();
  await expect(page.getByTestId("dup-exact")).toBeVisible();
  await page.getByTestId("dup-remove-exact").click();
  expect(await shapeCount(page, "atelier-image")).toBe(8);

  await page.getByTestId("idea-run-gaps").click();
  await expect(idea("gaps").getByTestId("idea-gap").first()).toBeVisible();
  expect(await idea("gaps").getByTestId("idea-gap").count()).toBeGreaterThanOrEqual(3);
  await idea("gaps").getByTestId("idea-gap-search").first().click();
  await expect(idea("gaps").getByTestId("idea-gap-search").first()).not.toHaveText("Searching…");

  await page.getByTestId("idea-run-brief").click();
  await expect(page.getByTestId("brief-result")).toContainText("Not stated on the board");
  expect(await page.evaluate(() => (window as unknown as W).__atelierEditor.getCurrentPageShapes().filter((s) => s.type === "atelier-note" && (s.props.text ?? "").startsWith("BRIEF: Ideas board")).length)).toBe(1);

  await page.getByTestId("idea-run-identity").click();
  await expect(page.getByTestId("identity-result")).toContainText("Logo direction");
  await page.getByTestId("identity-save-kit").click();
  await page.getByTestId("identity-confirm-kit").click();
  await expect.poll(async () => (await db()<{ n: number }[]>`select coalesce(jsonb_array_length(colors), 0)::int as n from brand_kits where workspace_id = ${wsId}`)[0]?.n ?? 0).toBeGreaterThanOrEqual(2);

  // The brief has a printable page that says how it was made; the description shows in the boards list.
  await page.goto(`/w/${slug}/boards/${boardId}/brief`);
  await expect(page.getByTestId("board-sheet")).toContainText("Ideas board");
  await expect(page.getByTestId("sheet-source")).toContainText("Basic version made without AI");
  await expect(page.getByTestId("sheet-print")).toBeVisible();
  await page.goto(`/w/${slug}/boards`);
  await expect(page.getByTestId("board-description")).toContainText("8 references");
  await expect(page.getByTestId("board-description")).toContainText("basic, no AI");
});

test("boards list: folders, favourite, duplicate, archive, bin and restore; private boards", async ({ browser }) => {
  const { page, slug, wsId } = await newBrand(browser, "boards-list");
  await db()`update workspaces set plan = 'team' where id = ${wsId}`;
  const boardId = await createBoard(page, wsId, "Client moodboard");
  await uploadFiles(page, wsId, images(0, 2), { kind: "past_work", boardId });
  await page.goto(`/w/${slug}/boards`);
  const card = page.locator(`[data-testid=board-card][data-board="${boardId}"]`);
  await expect(card).toBeVisible();

  await card.getByTestId("board-favourite").click();
  await expect(card.getByTestId("board-favourite")).toHaveAttribute("aria-pressed", "true");

  // Folder, then a folder inside it; move the board in.
  await page.getByTestId("new-folder").click();
  await page.getByTestId("folder-name").fill("Clients");
  await page.getByTestId("folder-save").click();
  await page.getByTestId("folder").getByRole("button", { name: /^Clients/ }).click();
  await expect(page.getByTestId("folder-path")).toContainText("Clients");
  await page.getByTestId("new-folder").click();
  await page.getByTestId("folder-name").fill("Acme");
  await page.getByTestId("folder-save").click();
  await expect(page.getByTestId("folder")).toContainText("Acme");
  await page.getByRole("button", { name: "All boards" }).click();
  await card.getByTestId("card-menu").click();
  await page.getByTestId("card-move").click();
  await page.getByTestId("move-target").filter({ hasText: "Clients / Acme" }).click();
  await expect(card).toBeHidden();
  await page.getByTestId("folder").getByRole("button", { name: /^Clients/ }).click();
  await page.getByTestId("folder").getByRole("button", { name: /^Acme/ }).click();
  await expect(card).toBeVisible();

  // Duplicate, archive the copy, bin the original, restore it.
  await card.getByTestId("card-menu").click();
  await page.getByTestId("card-duplicate").click();
  const copy = page.getByTestId("board-card").filter({ hasText: "Client moodboard (copy)" });
  await expect(copy).toBeVisible();
  await copy.getByTestId("card-menu").click();
  await page.getByTestId("card-archive").click();
  await expect(copy).toBeHidden();
  await card.getByTestId("card-menu").click();
  await page.getByTestId("card-bin").click();
  await expect(card).toBeHidden();
  await page.getByTestId("boards-scope-archived").click();
  await expect(page.getByTestId("board-card")).toHaveCount(1);
  await expect(page.getByTestId("board-card")).toContainText("(copy)");
  await page.getByTestId("boards-scope-bin").click();
  await expect(card).toBeVisible();
  expect((await page.request.get(`/api/boards/${boardId}`)).status()).toBe(404);
  await card.getByTestId("board-restore").click();
  await expect(card).toBeHidden();
  expect((await page.request.get(`/api/boards/${boardId}`)).status()).toBe(200);

  // A private board: its creator sees it, another editor of the workspace does not.
  await page.getByTestId("boards-scope-active").click();
  await page.getByTestId("new-board").click();
  await page.fill('input[aria-label="Board name"]', "Only mine");
  await page.getByTestId("new-board-private").check();
  await page.getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/boards\/[0-9a-f-]{36}/);
  const privateId = page.url().split("/").pop()!;
  await expect(page.getByTestId("board-private-badge")).toBeVisible();

  const other = await newBrand(browser, "boards-mate");
  const [mate] = await db()<{ id: string }[]>`select owner_id as id from workspaces where id = ${other.wsId}`;
  await db()`insert into workspace_members (workspace_id, user_id, role) values (${wsId}, ${mate!.id}, 'editor')`;
  expect((await other.page.request.get(`/api/boards/${privateId}`)).status()).toBe(404);
  const listed = (await (await other.page.request.get(`/api/boards?workspace_id=${wsId}`)).json()) as { boards: { id: string }[] };
  expect(listed.boards.map((b) => b.id)).toContain(boardId);
  expect(listed.boards.map((b) => b.id)).not.toContain(privateId);
  // Only the creator may change who sees a board.
  expect((await other.page.request.patch(`/api/boards/${boardId}`, { data: { visibility: "private" } })).status()).toBe(403);
  // The creator opens it up from the board menu.
  await page.getByTestId("board-menu").click();
  await page.getByTestId("menu-visibility").click();
  await expect(page.getByTestId("board-private-badge")).toBeHidden();
  expect((await other.page.request.get(`/api/boards/${privateId}`)).status()).toBe(200);
});

test("share and export never include saved web images", async ({ browser }) => {
  const { page, slug, wsId } = await newBrand(browser, "boards-share");
  const boardId = await createBoard(page, wsId, "Share board");
  await uploadFiles(page, wsId, images(0, 3), { kind: "past_work", boardId });
  const [savedId] = await uploadFiles(page, wsId, images(3, 4), { kind: "inspiration", boardId });
  await openBoard(page, slug, boardId, 4);

  // The saved image says so on the board.
  await page.evaluate((id) => {
    const ed = (window as unknown as W).__atelierEditor;
    ed.select(ed.getCurrentPageShapes().find((s) => s.props.assetId === id)!.id);
  }, savedId!);
  await expect(page.getByTestId("rights-license")).toContainText("Never shared, exported or used for training");

  await page.getByTestId("board-menu").click();
  await page.getByTestId("menu-share").click();
  await page.getByTestId("share-create").click();
  await expect(page.getByTestId("share-summary")).toContainText("3 images shared");
  await expect(page.getByTestId("share-summary")).toContainText("1 left out");
  const url = await page.getByTestId("share-url").inputValue();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("share-result")).toBeHidden();
  expect(url).toMatch(/\/review\/[A-Za-z0-9_-]{40,}/);
  const [link] = await db()<{ asset_ids: string[] }[]>`select asset_ids from review_links where workspace_id = ${wsId}`;
  expect(link!.asset_ids).toHaveLength(3);
  expect(link!.asset_ids).not.toContain(savedId);

  // A stranger can open it by link only; it asks search engines to stay away.
  const guest = await (await newContext(browser)).newPage();
  const res = await guest.goto(new URL(url).pathname);
  expect(res!.status()).toBe(200);
  await expect(guest.getByText("Share board").first()).toBeVisible();
  expect((await guest.locator('meta[name="robots"]').getAttribute("content")) ?? res!.headers()["x-robots-tag"] ?? "").toContain("noindex");

  const zip = await page.request.get(`/api/boards/${boardId}/export?format=zip`);
  expect(zip.status()).toBe(200);
  expect(zip.headers()["content-type"]).toBe("application/zip");
  expect(zip.headers()["x-atelier-left-out"]).toBe("1");
  const png = await page.request.get(`/api/boards/${boardId}/export?format=png`);
  expect(png.headers()["content-type"]).toBe("image/png");
  expect(png.headers()["x-atelier-left-out"]).toBe("1");
  expect((await png.body()).byteLength).toBeGreaterThan(5000);
  // From the menu: the download happens and the toast says what was held back.
  const download = page.waitForEvent("download");
  await page.getByTestId("board-menu").click();
  await page.getByTestId("menu-export-zip").click();
  expect((await download).suggestedFilename()).toBe("Share board.zip");
  await expect(page.getByText(/1 image was left out/)).toBeVisible();
});

test("saving: a failed save is kept and retried; a newer version is never overwritten silently", async ({ browser }) => {
  const { page, slug, wsId, email } = await newBrand(browser, "boards-save");
  const boardId = await createBoard(page, wsId, "Save board");
  await uploadFiles(page, wsId, images(0, 2), { kind: "past_work", boardId });
  await openBoard(page, slug, boardId, 2);
  const addNote = (p: Page, text: string) => p.evaluate((t) => {
    const ed = (window as unknown as W & { __atelierEditor: { run?: unknown } }).__atelierEditor as unknown as { createShape(s: unknown): void; markHistoryStoppingPoint(n: string): void };
    ed.createShape({ type: "atelier-note", x: 4000 + Math.random() * 500, y: 0, props: { w: 200, h: 160, text: t, color: "#fff4b8" } });
  }, text);

  // The server fails: the board says so, keeps the change, and saves it on retry.
  await page.route(`**/api/boards/${boardId}`, (r) => (r.request().method() === "PUT" ? r.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "internal", message: "Something went wrong" }) }) : r.continue()));
  await page.evaluate(() => { (window as unknown as W).__atelierEditor.selectNone(); });
  await addNote(page, "kept through a failed save");
  await page.keyboard.press("Alt+KeyN");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("save-state")).toContainText("Not saved", { timeout: 20_000 });
  await expect(page.getByTestId("save-retry")).toBeVisible();
  await page.unroute(`**/api/boards/${boardId}`);
  // The automatic retry may get there first; either way the change must be saved.
  await page.getByTestId("save-retry").click({ timeout: 3000 }).catch(() => undefined);
  await expect(page.getByTestId("save-state")).toHaveText("Saved", { timeout: 20_000 });
  const saved = await db()<{ n: number }[]>`select count(*)::int as n from board_items where board_id = ${boardId} and kind = 'note'`;
  expect(saved[0]!.n).toBeGreaterThanOrEqual(2);

  // The same person in a second tab saves a newer version; the first tab is told and chooses.
  const second = await (await newContext(browser)).newPage();
  await signIn(second, email);
  await openBoard(second, slug, boardId, 2);
  await second.keyboard.press("Alt+KeyN");
  await second.keyboard.press("Escape");
  await expect(second.getByTestId("save-state")).toHaveText("Saved", { timeout: 20_000 });
  const theirs = (await db()<{ n: number }[]>`select count(*)::int as n from board_items where board_id = ${boardId} and kind = 'note'`)[0]!.n;

  await page.keyboard.press("Alt+KeyN");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("conflict-dialog")).toBeVisible({ timeout: 20_000 });
  expect((await db()<{ n: number }[]>`select count(*)::int as n from board_items where board_id = ${boardId} and kind = 'note'`)[0]!.n).toBe(theirs);
  await page.getByTestId("conflict-load").click();
  await expect(page.getByTestId("conflict-dialog")).toBeHidden();
  await expect.poll(() => shapeCount(page, "atelier-note")).toBe(theirs);
  // And the other way: keep mine.
  await second.keyboard.press("Alt+KeyN");
  await second.keyboard.press("Escape");
  await expect(second.getByTestId("save-state")).toHaveText("Saved", { timeout: 20_000 });
  await page.keyboard.press("Alt+KeyN");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("conflict-dialog")).toBeVisible({ timeout: 20_000 });
  const mine = await shapeCount(page, "atelier-note");
  await page.getByTestId("conflict-keep").click();
  await expect(page.getByTestId("save-state")).toHaveText("Saved", { timeout: 20_000 });
  expect((await db()<{ n: number }[]>`select count(*)::int as n from board_items where board_id = ${boardId} and kind = 'note'`)[0]!.n).toBe(mine);
});

test("smart search by description and by picture; For this board", async ({ browser }) => {
  const { page, slug, wsId } = await newBrand(browser, "boards-search");
  const boardId = await createBoard(page, wsId, "Reco board");
  const ids = await uploadFiles(page, wsId, images(0, 8), { kind: "past_work" });
  await processed(wsId, 8);
  await page.request.patch("/api/assets", { data: { workspace_id: wsId, asset_ids: ids.slice(0, 4), add_tags: ["lighthouse"], add_to_board: boardId } });

  // Describe what you want: results say why they matched, and the reading is labelled as basic.
  await page.goto(`/w/${slug}/library`);
  await page.getByLabel("Search library").fill("lighthouse on the coast");
  await page.getByTestId("smart-search-go").click();
  await expect(page.getByTestId("smart-banner")).toContainText("4 results");
  await expect(page.getByTestId("smart-source")).toHaveAttribute("data-source", "local");
  await expect(page.getByTestId("search-why").first()).toContainText("tagged lighthouse");
  await page.getByTestId("smart-clear").click();
  await expect(page.getByTestId("asset-card")).toHaveCount(8);

  // Search with a picture: the same picture comes first, and nothing new is saved.
  await page.getByTestId("smart-search-file").setInputFiles(images(5, 6)[0]!);
  await expect(page.getByTestId("smart-banner")).toContainText("compared and not saved");
  await expect(page.getByTestId("search-why").first()).toContainText("% visual match");
  await expect(page.getByTestId("asset-card").first().locator("img").first()).toBeVisible();
  expect((await db()<{ n: number }[]>`select count(*)::int as n from assets where workspace_id = ${wsId}`)[0]!.n).toBe(8);
  const top = (await (await page.request.post("/api/assets/search", { multipart: { workspace_id: wsId, image: { name: "q.jpg", mimeType: "image/jpeg", buffer: (await import("node:fs")).readFileSync(images(5, 6)[0]!) } } })).json()) as { items: { id: string }[] };
  expect(top.items[0]!.id).toBe(ids[5]);

  // For this board: library images that are not on it; dismissing one keeps it away; adding one places it.
  await openBoard(page, slug, boardId, 4);
  await page.getByTestId("for-board-toggle").click();
  await expect(page.getByTestId("for-board-item")).toHaveCount(4);
  await page.getByTestId("for-board-item").first().hover();
  await page.getByTestId("for-board-dismiss").first().click();
  await expect(page.getByTestId("for-board-item")).toHaveCount(3);
  await page.getByTestId("for-board-add").first().click();
  await expect.poll(() => shapeCount(page, "atelier-image")).toBe(5);
  await expect(page.getByTestId("for-board-item")).toHaveCount(2);
  await expect.poll(async () => (await db()<{ n: number }[]>`select count(*)::int as n from board_items where board_id = ${boardId} and kind = 'image' and shape_id is not null`)[0]!.n, { timeout: 20_000 }).toBe(5);
  await page.reload();
  await page.waitForFunction(() => Boolean((window as unknown as Partial<W>).__atelierEditor));
  await expect(page.getByTestId("for-board-item")).toHaveCount(2);
  expect((await db()<{ n: number }[]>`select count(*)::int as n from board_dismissals where board_id = ${boardId}`)[0]!.n).toBe(1);

  // Create from board: one clear action that opens Create with the board passed along.
  await expect(page.getByTestId("create-from-board")).toHaveAttribute("href", `/w/${slug}/studio?board=${boardId}`);
});
