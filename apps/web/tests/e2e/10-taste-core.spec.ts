/**
 * Taste core (T1): the Brand page for a taste profile, rule editing and locks that survive a
 * rebuild, separate profiles, region marking, signals and prediction accuracy, board exclusion,
 * reset and delete. Local providers only: nothing here costs money.
 */
import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { images } from "./fixtures";
import { closeContexts, newBrand, newContext, signIn, uniqueEmail, uploadFiles, type Brand } from "./helpers";
import { db } from "./db";

const SHOTS = process.env.T1_SHOTS ?? "";
async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
}

interface Overview {
  track: { id: string; name: string; locks: { rules: { text: string }[]; colors: string[] } };
  active: { version: number; palette: { hex: string }[]; dimensions: Record<string, { rules: string[] }> } | null;
  history: { version: number; change_note: string | null }[];
  signals: Record<string, number>;
  accuracy: { resolved: number; correct: number; pending: number; sentence: string };
  tracks: { id: string; name: string; kind: string }[];
}
async function overview(page: Page, wsId: string, trackId?: string): Promise<Overview> {
  const res = await page.request.get(`/api/taste?workspace_id=${wsId}${trackId ? `&track_id=${trackId}` : ""}`);
  expect(res.status()).toBe(200);
  return (await res.json()) as Overview;
}

let brand: Brand;
let personalId: string;
const errors: string[] = [];

test.describe.configure({ mode: "serial" });

test.beforeAll(async ({ browser }) => {
  brand = await newBrand(browser, "taste-core");
  brand.page.on("pageerror", (e) => errors.push(e.message));
  brand.page.on("console", (m) => {
    if (m.type() === "error" && !/Failed to load resource|favicon/.test(m.text())) errors.push(m.text());
  });
  await db()`select adjust_credits(${brand.wsId}::uuid, 40, 'e2e taste core', null, null)`;
  await uploadFiles(brand.page, brand.wsId, images(0, 16), { kind: "past_work" });
  // The first profile builds itself once 15 images are analysed.
  await expect.poll(async () => (await overview(brand.page, brand.wsId)).active?.version ?? 0, { timeout: 180_000, intervals: [2000] }).toBeGreaterThanOrEqual(1);
});

test.afterAll(async () => {
  await closeContexts();
});

test("brand page: six dimensions with examples, how learning is weighted, honest accuracy", async () => {
  const { page, slug } = brand;
  await page.goto(`/w/${slug}/taste`);
  await expect(page.getByTestId("taste-palette")).toBeVisible();
  for (const d of ["color", "lighting", "composition", "typography", "texture", "emotion"]) await expect(page.getByTestId(`dimension-${d}`)).toBeVisible();
  await expect(page.getByTestId("dimensions-source")).toContainText("Basic version"); // the local fallback says so
  await expect(page.getByTestId("dimension-color").getByTestId("rule").first()).toBeVisible();
  const examples = page.getByTestId("dimension-color").getByTestId("dimension-examples").locator("img");
  expect(await examples.count()).toBeGreaterThanOrEqual(2);
  expect(await examples.count()).toBeLessThanOrEqual(3);
  // Honest numbers: no percentage before there are picks.
  await expect(page.getByTestId("accuracy-sentence")).toHaveText("Not enough picks yet (0).");
  await expect(page.getByTestId("accuracy-figure")).toHaveCount(0);
  const explainer = page.getByTestId("learning-explainer");
  await expect(explainer).toContainText("Favourite");
  await expect(explainer).toContainText("+5.0");
  await expect(explainer).toContainText("−4.0");
  await expect(explainer).toContainText("+3.0");
  await expect(explainer).toContainText("cannot outweigh");
  await expect(page.getByTestId("track-tab")).toHaveCount(1);
  await shot(page, "01-brand-page");
});

test("rules: add, edit, lock; a rebuild keeps the locked rule and colour word for word; restore", async () => {
  const { page, slug, wsId } = brand;
  await page.goto(`/w/${slug}/taste`);
  const lighting = page.getByTestId("dimension-lighting");
  await page.getByTestId("add-rule-lighting").click();
  await lighting.getByTestId("rule-input").fill("Always one candle, never daylight");
  await lighting.getByTestId("rule-save").click();
  const mine = lighting.getByTestId("rule").filter({ hasText: "Always one candle, never daylight" });
  await expect(mine).toBeVisible();
  await expect(page.getByTestId("taste-history")).toContainText("Added a lighting rule");

  // Edit it: a new version again.
  await mine.getByTestId("edit-rule").click();
  await lighting.getByTestId("rule-input").fill("Always one candle, never any daylight");
  await lighting.getByTestId("rule-save").click();
  const edited = lighting.getByTestId("rule").filter({ hasText: "Always one candle, never any daylight" });
  await expect(edited).toBeVisible();
  await expect(page.getByTestId("taste-history")).toContainText("Edited a lighting rule");

  // Lock the rule and the first palette colour.
  await edited.getByTestId("lock-rule").click();
  await expect(edited).toHaveAttribute("data-locked", "true");
  await expect(edited.getByTestId("edit-rule")).toBeDisabled();
  await expect(edited.getByTestId("remove-rule")).toBeDisabled();
  const colour = page.getByTestId("palette-color").first();
  await colour.getByTestId("lock-color").click();
  await expect(colour).toHaveAttribute("data-locked", "true");
  await expect(page.getByTestId("locked-item")).toHaveCount(2);
  const before = await overview(page, wsId);
  const lockedHex = before.track.locks.colors[0]!;
  expect(before.track.locks.rules[0]!.text).toBe("Always one candle, never any daylight");
  // The API refuses to change a locked rule too.
  const at = before.active!.dimensions.lighting!.rules.indexOf("Always one candle, never any daylight");
  const refused = await page.request.patch("/api/taste", { data: { workspace_id: wsId, rule: { op: "remove", dimension: "lighting", index: at } } });
  expect(refused.status()).toBe(400);
  await shot(page, "02-locked-rule");

  // The library changes (different pictures arrive), then a rebuild.
  await uploadFiles(page, wsId, images(16, 24), { kind: "past_work" });
  await page.getByTestId("rebuild-taste").click();
  await expect.poll(async () => (await overview(page, wsId)).active!.version, { timeout: 180_000, intervals: [2000] }).toBeGreaterThan(before.active!.version);
  const after = await overview(page, wsId);
  expect(after.active!.dimensions.lighting!.rules).toContain("Always one candle, never any daylight");
  expect(after.active!.palette.map((p) => p.hex)).toContain(lockedHex);
  expect(after.history[0]!.change_note).toMatch(/^Learned from \d+ images/);
  await page.reload();
  await expect(page.getByTestId("dimension-lighting").getByTestId("rule").filter({ hasText: "Always one candle, never any daylight" })).toHaveAttribute("data-locked", "true");

  // Unlock from the list, then remove the rule.
  await page.getByTestId("locked-item").filter({ hasText: "candle" }).getByRole("button", { name: "Unlock" }).click();
  await expect(page.getByTestId("locked-item")).toHaveCount(1);
  await page.getByTestId("dimension-lighting").getByTestId("rule").filter({ hasText: "candle" }).getByTestId("remove-rule").click();
  await expect(page.getByTestId("dimension-lighting").getByTestId("rule").filter({ hasText: "candle" })).toHaveCount(0);

  // Version history: restore the first version as a new one.
  const versions = (await overview(page, wsId)).history.length;
  await page.getByTestId("restore-version").last().click();
  await expect(page.getByTestId("taste-history")).toContainText("Restored version 1");
  expect((await overview(page, wsId)).history).toHaveLength(versions + 1);
});

test("profiles: a personal profile, generating with it, ratings and a marked part teach it, accuracy resolves", async () => {
  const { page, slug, wsId } = brand;
  await page.goto(`/w/${slug}/taste`);
  await page.getByTestId("new-track").click();
  await page.getByTestId("track-kind-personal").check();
  await page.getByTestId("track-name").fill("Mine");
  await page.getByTestId("track-seed").selectOption({ label: "A copy of Brand" });
  await page.getByTestId("create-track").click();
  await expect(page.getByTestId("track-tab")).toHaveCount(2);
  await expect(page).toHaveURL(/track=/);
  personalId = new URL(page.url()).searchParams.get("track")!;
  await expect(page.getByTestId("track-tab").filter({ hasText: "Mine" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("taste-history")).toContainText("Started as a copy of Brand");
  await shot(page, "03-personal-profile");

  // Generate four drafts on Create with the personal profile. The Taste picker is mounted on
  // Create and Studio by the integrator, so the field it sends is added to the request here.
  await page.route("**/api/generate", async (route) => {
    const body = route.request().postDataJSON() as Record<string, unknown>;
    await route.continue({ postData: JSON.stringify({ ...body, taste_track_id: personalId }) });
  });
  await page.goto(`/w/${slug}`);
  await page.getByTestId("home-prompt").fill("our bottle on linen");
  await page.getByTestId("home-generate").click();
  const grid = page.getByTestId("home-results").locator("[data-testid=generation-grid][data-status=done]");
  await expect(grid).toBeVisible({ timeout: 120_000 });
  await page.unroute("**/api/generate");
  const [gen] = await db()<{ id: string; track_id: string; taste_track_id: string }[]>`
    select g.id, p.track_id, g.params->>'taste_track_id' as taste_track_id from generations g join taste_profiles p on p.id = g.taste_profile_id
    where g.workspace_id = ${wsId} order by g.created_at desc limit 1`;
  expect(gen).toMatchObject({ track_id: personalId, taste_track_id: personalId });
  expect((await overview(page, wsId, personalId)).accuracy.pending).toBe(1); // a prediction is waiting for the pick

  // Rate in the browser: favourite the first draft, reject the second.
  const outputs = grid.getByTestId("gen-output");
  await expect(outputs).toHaveCount(4);
  await expect(grid.getByTestId("predicted-pick")).toHaveCount(1); // Atelier's guess is marked on one draft until someone picks
  await outputs.nth(0).hover();
  await outputs.nth(0).getByTestId("rate-favorite").click();
  await expect(outputs.nth(0).getByTestId("rate-favorite")).toHaveAttribute("aria-pressed", "true");
  await expect(grid.getByTestId("predicted-pick")).toHaveCount(0);
  await outputs.nth(1).hover();
  await outputs.nth(1).getByTestId("rate-rejected").click();
  await expect(outputs.nth(1).getByTestId("rate-rejected")).toHaveAttribute("aria-pressed", "true");

  // Mark a part of the third draft: drag a box, like it for its light and colour.
  await outputs.nth(2).hover();
  await outputs.nth(2).getByTestId("rate-region").click();
  const frame = page.getByTestId("region-frame");
  await expect(frame.locator("img")).toBeVisible();
  await page.getByTestId("mark-region").click();
  const box = (await frame.boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.7, { steps: 6 });
  await page.mouse.up();
  await expect(page.getByTestId("region-draft")).toBeVisible();
  await page.getByTestId("region-like").click();
  await page.getByTestId("aspect-light").check();
  await page.getByTestId("aspect-colour").check();
  await shot(page, "04-mark-region");
  await page.getByTestId("save-region").click();
  await expect(page.getByTestId("region-box")).toHaveCount(1);
  await expect(page.getByTestId("region-list")).toContainText("Liked: light, colour");
  // The keyboard path: place a box in the middle, nudge it, dislike it, then remove it again.
  await page.getByTestId("mark-region").click();
  await page.getByTestId("region-center").click();
  await page.getByTestId("region-draft").focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Shift+ArrowDown");
  await page.getByTestId("region-dislike").click();
  await page.getByTestId("save-region").click();
  await expect(page.getByTestId("region-box")).toHaveCount(2);
  await page.getByTestId("remove-region").last().click();
  await expect(page.getByTestId("region-box")).toHaveCount(1);
  await page.keyboard.press("Escape");

  // Everything landed in the ledger of the personal profile, not the brand's.
  const mine = await overview(page, wsId, personalId);
  expect(mine.signals).toMatchObject({ favourite: 1, reject: 1, region_like: 1 });
  expect(mine.signals.region_dislike ?? 0).toBe(0);
  const brandSignals = (await overview(page, wsId)).signals;
  expect(brandSignals.favourite ?? 0).toBe(0);
  expect(brandSignals.upload).toBe(24); // every upload is a passive signal on the brand profile
  const [region] = await db()<{ region: { x: number; y: number; w: number; h: number }; aspects: string[] }[]>`
    select region, aspects from taste_signals where track_id = ${personalId} and kind = 'region_like'`;
  expect(region!.aspects).toEqual(["light", "colour"]);
  expect(region!.region.x).toBeGreaterThan(0.15);
  expect(region!.region.x).toBeLessThan(0.25);
  expect(region!.region.w).toBeGreaterThan(0.35);
  expect(region!.region.w).toBeLessThan(0.45);
  // The first positive pick resolved the prediction; one resolved pick is still "not enough".
  expect(mine.accuracy).toMatchObject({ resolved: 1, pending: 0 });
  expect(mine.accuracy.sentence).toBe("Not enough picks yet (1)");

  // The personal profile rebuilds from its own signals and shows them.
  await page.goto(`/w/${slug}/taste?track=${personalId}`);
  await page.getByTestId("rebuild-taste").click();
  await expect(page.getByTestId("taste-history")).toContainText(/Learned from \d+ image/, { timeout: 60_000 });
  await expect(page.getByTestId("dimension-lighting")).toContainText("1 liked detail");
  await expect(page.getByTestId("feedback-counts")).toContainText("1");
  await shot(page, "05-personal-after-learning");
});

test("profiles: another member cannot see or use a personal profile", async ({ browser }) => {
  const { wsId } = brand;
  const email = uniqueEmail("taste-mate");
  const other = await (await newContext(browser)).newPage();
  await signIn(other, email);
  await other.waitForURL(/\/onboarding/);
  const [u] = await db()<{ id: string }[]>`select id from auth.users where email = ${email}`;
  await db()`insert into workspace_members (workspace_id, user_id, role) values (${wsId}, ${u!.id}, 'editor')`;
  const tracks = (await (await other.request.get(`/api/taste/tracks?workspace_id=${wsId}`)).json()) as { tracks: { name: string }[] };
  expect(tracks.tracks.map((t) => t.name)).toEqual(["Brand"]);
  expect((await other.request.get(`/api/taste?workspace_id=${wsId}&track_id=${personalId}`)).status()).toBe(404);
  const gen = await other.request.post("/api/generate", { data: { workspace_id: wsId, mode: "generate", prompt: "our bottle on linen", size_preset: "ig_post", num_outputs: 1, quality: "draft", taste_track_id: personalId } });
  expect([gen.status(), await gen.text()]).toEqual([404, expect.stringContaining("Taste profile not found")]);
  expect((await other.request.patch(`/api/taste/tracks/${personalId}`, { data: { workspace_id: wsId, name: "Taken" } })).status()).toBe(404);
  expect((await other.request.post(`/api/taste/tracks/${personalId}`, { data: { workspace_id: wsId, action: "delete", confirm: "Mine" } })).status()).toBe(404);
  await other.goto(`/w/${brand.slug}/taste?track=${personalId}`);
  await expect(other.getByRole("alert")).toBeVisible();
  await expect(other.getByText("Back to the brand profile")).toBeVisible();
});

test("library: mark a part of a saved image in the asset dialog", async () => {
  const { page, slug } = brand;
  await page.goto(`/w/${slug}/library`);
  await page.getByTestId("asset-card").last().getByRole("button").first().click();
  const marker = page.getByTestId("region-marker");
  await expect(marker.locator("img")).toBeVisible();
  await page.getByTestId("mark-region").click();
  await page.getByTestId("region-center").click();
  await page.getByTestId("aspect-composition").check();
  await page.getByTestId("save-region").click();
  await expect(page.getByTestId("region-box")).toHaveCount(1);
  await expect(page.getByTestId("region-list")).toContainText("Liked: composition");
  await shot(page, "06-library-region");
  // It is still there when the dialog is opened again.
  await page.keyboard.press("Escape");
  await page.getByTestId("asset-card").last().getByRole("button").first().click();
  await expect(page.getByTestId("region-box")).toHaveCount(1);
});

test("boards: exclude a board from taste learning", async () => {
  const { page, slug, wsId } = brand;
  const res = await page.request.post("/api/boards", { data: { workspace_id: wsId, name: "Client references", is_moodboard: true } });
  expect(res.ok()).toBe(true);
  await page.goto(`/w/${slug}/boards`);
  const card = page.getByTestId("board-card").filter({ hasText: "Client references" });
  await expect(card).toContainText("Feeds taste learning");
  await card.getByTestId("board-taste-switch").click();
  await expect(card.getByTestId("board-excluded")).toHaveText("Excluded from taste");
  await expect(card.getByTestId("board-taste-switch")).toHaveAttribute("aria-checked", "false");
  await shot(page, "07-board-excluded");
  await page.goto(`/w/${slug}/taste`);
  await expect(page.getByTestId("excluded-boards")).toContainText("Client references");
  await page.goto(`/w/${slug}/boards`);
  await page.getByTestId("board-card").filter({ hasText: "Client references" }).getByTestId("board-taste-switch").click();
  await expect(page.getByTestId("board-card").filter({ hasText: "Client references" })).toContainText("Feeds taste learning");
});

test("reset and delete need the name typed, and are audited", async () => {
  const { page, slug, wsId } = brand;
  await page.goto(`/w/${slug}/taste?track=${personalId}`);
  await page.getByTestId("manage-track").click();
  // Rename first.
  await page.getByTestId("rename-track-input").fill("Mine at home");
  await page.getByTestId("rename-track").click();
  await expect(page.getByTestId("track-tab").filter({ hasText: "Mine at home" })).toBeVisible();
  // Reset: the button stays disabled until the name matches.
  await page.getByTestId("reset-track").click();
  await page.getByTestId("confirm-name").fill("Mine");
  await expect(page.getByTestId("confirm-danger-button")).toBeDisabled();
  await page.getByTestId("confirm-name").fill("Mine at home");
  await shot(page, "08-reset-confirm");
  await page.getByTestId("confirm-danger-button").click();
  await expect(page.getByTestId("track-empty")).toBeVisible();
  const cleared = await overview(page, wsId, personalId);
  expect(cleared.active).toBeNull();
  expect(cleared.signals).toEqual({});
  expect(cleared.accuracy.resolved).toBe(0);
  // The ratings behind those signals are gone as well; the images are not.
  const [left] = await db()<{ feedback: number; assets: number }[]>`
    select (select count(*)::int from taste_feedback where workspace_id = ${wsId}) as feedback,
      (select count(*)::int from assets where workspace_id = ${wsId} and status = 'active') as assets`;
  expect(left!.feedback).toBe(0);
  expect(left!.assets).toBeGreaterThanOrEqual(28);
  // The server checks the typed name too.
  const wrong = await page.request.post(`/api/taste/tracks/${personalId}`, { data: { workspace_id: wsId, action: "delete", confirm: "nope" } });
  expect(wrong.status()).toBe(400);
  // The only brand profile cannot be deleted.
  const brandTrack = (await overview(page, wsId)).track;
  const last = await page.request.post(`/api/taste/tracks/${brandTrack.id}`, { data: { workspace_id: wsId, action: "delete", confirm: brandTrack.name } });
  expect(last.status()).toBe(400);
  await page.goto(`/w/${slug}/taste`);
  await page.getByTestId("manage-track").click();
  await expect(page.getByTestId("delete-track")).toBeDisabled();
  await page.keyboard.press("Escape");

  // Delete the personal profile.
  await page.goto(`/w/${slug}/taste?track=${personalId}`);
  await page.getByTestId("manage-track").click();
  await page.getByTestId("delete-track").click();
  await page.getByTestId("confirm-name").fill("mine at home"); // case does not matter
  await page.getByTestId("confirm-danger-button").click();
  await expect(page.getByTestId("track-tab")).toHaveCount(1);
  await expect(page).not.toHaveURL(/track=/);
  await expect(page.getByTestId("taste-palette")).toBeVisible(); // back on the brand profile, untouched
  const actions = await db()<{ action: string }[]>`
    select action from audit_logs where workspace_id = ${wsId} and action like 'taste.%' order by created_at`;
  const names = actions.map((a) => a.action);
  for (const a of ["taste.edit_rule", "taste.lock", "taste.unlock", "taste.rebuild", "taste.restore", "taste.track_create", "taste.track_rename", "taste.track_reset", "taste.track_delete", "taste.board_exclude", "taste.board_include"]) {
    expect(names).toContain(a);
  }
});

test("no errors in the browser console", () => {
  expect(errors).toEqual([]);
});
