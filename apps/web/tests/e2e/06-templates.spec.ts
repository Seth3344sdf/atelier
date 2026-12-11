import { expect, test } from "@playwright/test";
import { images, IMAGE_HOST } from "./fixtures";
import { db } from "./db";
import { closeContexts, newBrand, uploadFiles } from "./helpers";

test.afterEach(closeContexts);

test("template gallery: a showcase board is copied as licensed references, never the saved web image", async ({ browser }) => {
  const owner = await newBrand(browser, "showcase");
  const name = `Launch kit ${Date.now() % 100000}`;
  const created = await owner.page.request.post("/api/boards", { data: { workspace_id: owner.wsId, name, is_moodboard: true } });
  expect(created.status()).toBe(201);
  const { id: boardId } = (await created.json()) as { id: string };
  await uploadFiles(owner.page, owner.wsId, images(60, 62), { kind: "past_work", boardId });
  // A saved web image on the same board must never travel with the template.
  const { token } = (await (await owner.page.request.post("/api/extension/auth", { data: {} })).json()) as { token: string };
  const saved = await owner.page.request.post("/api/extension/save", {
    headers: { Authorization: `Bearer ${token}` },
    data: { workspace_id: owner.wsId, board_id: boardId, image_url: `${IMAGE_HOST}/img_62.jpg`, page_url: "https://someone.example/p" },
  });
  expect(saved.status()).toBe(201);

  // Opt in to the showcase and mark the board as a template, in the UI.
  await owner.page.goto(`/w/${owner.slug}/settings?tab=general`);
  const showcase = owner.page.getByTestId("showcase-toggle");
  const optIn = owner.page.waitForResponse((r) => r.url().endsWith(`/api/workspaces/${owner.wsId}`) && r.request().method() === "PATCH");
  await showcase.check();
  expect((await optIn).status()).toBe(200);
  await owner.page.goto(`/w/${owner.slug}/boards/${boardId}`);
  const flag = owner.page.waitForResponse((r) => r.url().endsWith(`/api/boards/${boardId}`) && r.request().method() === "PATCH");
  await owner.page.getByTestId("board-template-toggle").check();
  expect((await flag).status()).toBe(200);

  const user = await newBrand(browser, "templateuser");
  await user.page.goto(`/w/${user.slug}/boards`);
  const card = user.page.getByTestId("template-card").filter({ hasText: name });
  await expect(card).toContainText("2 images");
  await card.locator("button").first().click();
  await expect(user.page.getByTestId("template-preview")).toBeVisible();
  await user.page.getByTestId("use-template-preview").click();
  await user.page.waitForURL(/boards\/[0-9a-f-]{36}/);
  const copyId = user.page.url().split("/").pop()!;
  await expect(user.page.getByTestId("board-image")).toHaveCount(2, { timeout: 60_000 });

  const copied = await db()<{ origin: string; license: string; allow_ai_training: boolean; attribution_text: string | null }[]>`
    select a.origin, a.license, a.allow_ai_training, a.attribution_text from board_items bi join assets a on a.id = bi.asset_id
    where bi.board_id = ${copyId}`;
  expect(copied).toHaveLength(2);
  for (const a of copied) {
    expect(a.origin).toBe("template");
    expect(a.license).toBe("third_party_saved");
    expect(a.allow_ai_training).toBe(false);
    expect(a.attribution_text).toContain(name);
  }
});
