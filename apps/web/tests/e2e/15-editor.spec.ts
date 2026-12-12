/**
 * The AI image editor (T6), with the local image provider and the local interpreter (no cost):
 * creating without a long prompt, the conversation and versions kept with an image, before/after,
 * the direct tools, protected layers, "Make it more me", treatments, and the job guarantees.
 */
import { expect, test, type Page } from "@playwright/test";
import path from "node:path";
import { FIXTURES, images } from "./fixtures";
import { db } from "./db";
import { closeContexts, newBrand, uploadFiles, type Brand } from "./helpers";

test.afterAll(closeContexts);
test.describe.configure({ mode: "serial" });

let brand: Brand;
let uploads: string[];
let product: string;
let firstDraft: string;
let keptVersionAsset: string;

const credits = async (page: Page, wsId: string) => ((await (await page.request.get(`/api/workspaces/${wsId}/credits`)).json()) as { credits: number }).credits;
const label = (page: Page) => page.getByTestId("version-label");
const acceptSignals = async (assetId: string) => (await db()<{ n: number }[]>`select count(*)::int as n from taste_signals where asset_id = ${assetId} and kind = 'edit_accept'`)[0]!.n;
async function openImage(page: Page, slug: string, assetId: string, extra = "") {
  await page.goto(`/w/${slug}/studio?image=${assetId}${extra}`);
  await expect(page.getByTestId("canvas-image")).toBeVisible();
}
async function pick(page: Page, n: number, from = 0) {
  const items = page.getByTestId("picker-item");
  await expect(items.first()).toBeVisible();
  for (let i = from; i < from + n; i++) await items.nth(i).click();
  await page.getByTestId("picker-done").click();
}

test("setup: a workspace with images, a product, a logo and brand colours", async ({ browser }) => {
  brand = await newBrand(browser, "editor");
  const { page, wsId } = brand;
  await db()`select adjust_credits(${wsId}::uuid, 50, 'e2e editor', null, null)`;
  uploads = await uploadFiles(page, wsId, images(0, 8));
  [product] = await uploadFiles(page, wsId, images(8, 9), { kind: "product" });
  const [logo] = await uploadFiles(page, wsId, [path.join(FIXTURES, "logo.png")], { kind: "logo" });
  const res = await page.request.patch("/api/brand-kit", { data: { workspace_id: wsId, logo_asset_id: logo, colors: [{ hex: "#1b2a4a", name: "Navy", role: "primary" }, { hex: "#c9a15d", name: "Gold", role: "accent" }], fonts: [{ family: "Fraunces", role: "heading", source: "google" }] } });
  expect(res.status()).toBe(200);
});

test("create: one-tap ideas, an empty prompt with references, roles in the prompt, ranked drafts (D2, D10, D18, D12, D21)", async () => {
  const { page, slug, wsId } = brand;
  await page.goto(`/w/${slug}/studio`);
  await expect(page.getByTestId("studio")).toHaveAttribute("data-theme", "dark");
  const ideas = page.getByTestId("idea");
  await expect(ideas.first()).toBeVisible();
  expect(await ideas.count()).toBeGreaterThanOrEqual(4);
  expect(await ideas.count()).toBeLessThanOrEqual(6);
  // Without a prompt and without references there is nothing to go on, and the button says so.
  await expect(page.getByTestId("generate-note")).toContainText("Describe the image");

  await page.getByTestId("pick-refs").click();
  await pick(page, 2);
  await expect(page.getByTestId("ref-item")).toHaveCount(2);
  await page.getByTestId("ref-role").nth(0).selectOption("light");
  await page.getByTestId("ref-strength").nth(0).fill("90");
  await page.getByTestId("ref-role").nth(1).selectOption("composition");
  await page.getByTestId("creativity-slider").fill("90");
  await expect(page.getByTestId("creativity-note")).toContainText("starting point");
  await expect(page.getByTestId("generate-note")).toContainText("The most this costs is 4 credits");

  await page.getByTestId("advanced-toggle").click();
  await expect(page.getByTestId("final-prompt")).toContainText(/Reference roles: attached image 1 supplies the lighting.*follow it closely.*attached image 2 supplies the composition/);
  await expect(page.getByTestId("route-reason")).toContainText("it can follow your");

  const before = await credits(page, wsId);
  await page.getByTestId("generate").click();
  const grid = page.locator("[data-testid=generation-grid][data-status=done]").first();
  await expect(grid).toBeVisible({ timeout: 90_000 });
  expect(await credits(page, wsId)).toBe(before - 4);

  const [g] = await db()<{ id: string; prompt: string; params: { mode: string; creativity: number; reference_roles: { role: string; strength: number }[] }; output_asset_ids: string[]; scores: { asset_id: string; score: number }[] }[]>`
    select id, prompt, params, output_asset_ids, scores from generations where workspace_id = ${wsId} order by created_at desc limit 1`;
  expect(g!.prompt).toBe("");
  expect(g!.params).toMatchObject({ mode: "references", creativity: 90 });
  expect(g!.params.reference_roles.map((r) => [r.role, r.strength])).toEqual([["light", 90], ["composition", 60]]);

  // Drafts are shown best first, with the rank and the "closest" mark, and the reason on hover.
  const best = [...g!.scores].sort((a, b) => b.score - a.score)[0]!;
  const mark = grid.getByTestId("closest-mark");
  await expect(mark).toHaveCount(1);
  await expect(mark).toHaveAttribute("title", /Measured against your taste|Review:/);
  if (g!.scores.length > 1) await expect(grid.getByTestId("rank-mark").first()).toHaveAttribute("data-rank", "2");
  await expect(grid.getByTestId("gen-output").first().getByTestId("closest-mark")).toBeVisible();
  firstDraft = best.asset_id;
});

test("editor: an instruction makes a version, the thread is kept, before/after, keep teaches, discard does not (D3, D15, D14, D17, D13)", async () => {
  const { page, wsId } = brand;
  await page.locator("[data-testid=generation-grid][data-status=done]").first().getByTestId("gen-output").first().getByRole("button", { name: "Open image" }).click();
  await expect(page.getByTestId("canvas-image")).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`image=${firstDraft}`));
  await expect(label(page)).toContainText("Original");
  await expect(page.getByTestId("thread-empty")).toBeVisible();
  // The other drafts of the same generation stay one click away.
  await expect(page.getByTestId("draft-strip").locator("li").first()).toBeVisible();

  const before = await credits(page, wsId);
  await page.getByTestId("instruction").fill("make the light warmer");
  await page.getByTestId("send-instruction").click();
  await expect(label(page)).toContainText("Light: warmer", { timeout: 90_000 });
  expect(await credits(page, wsId)).toBe(before - 1);
  await expect(page.getByTestId("version-thumb")).toHaveCount(2);
  await expect(page.getByTestId("msg-user")).toHaveText("make the light warmer");
  // The local interpreter answered, and the thread says so rather than passing it off as Claude.
  await expect(page.getByTestId("msg-source")).toHaveText("Basic reading");

  // Before/after: the slider is on straight away; holding the button (or C) shows the other version whole.
  await expect(page.getByTestId("compare-slider")).toBeVisible();
  await expect(page.getByTestId("compare-image")).toHaveAttribute("style", /inset/);
  await page.getByTestId("compare-slider").fill("20");
  await expect(page.getByTestId("compare-image")).toHaveAttribute("style", /80%/);
  await page.getByTestId("compare-toggle").click();
  await expect(page.getByTestId("compare-image")).toHaveCount(0);
  await page.keyboard.down("c");
  await expect(page.getByTestId("compare-image")).toBeVisible();
  await page.keyboard.up("c");
  await expect(page.getByTestId("compare-image")).toHaveCount(0);

  // Keep records edit_accept once.
  const edited = new URL(page.url()).searchParams.get("image")!;
  expect(edited).not.toBe(firstDraft);
  expect(await acceptSignals(edited)).toBe(0);
  await page.getByTestId("keep-version").click();
  await expect(page.getByTestId("keep-bar")).toHaveCount(0);
  expect(await acceptSignals(edited)).toBe(1);
  keptVersionAsset = edited;

  // Back to the original and a different change: a branch. The original is still there, untouched.
  await page.getByTestId("version-thumb").first().click();
  await expect(label(page)).toContainText("Original");
  await page.getByTestId("tool-btn-grade").click();
  await page.getByTestId("grade-strength").fill("60");
  await expect(page.getByTestId("grade-preview")).toBeVisible();
  const creditsBeforeGrade = await credits(page, wsId);
  await page.getByTestId("grade-save").click();
  await expect(label(page)).toContainText("Grade 60%", { timeout: 30_000 });
  expect(await credits(page, wsId)).toBe(creditsBeforeGrade); // local, free
  const rows = await db()<{ label: string; parent: string | null; asset_id: string }[]>`
    select v.label, p.label as parent, v.asset_id from image_versions v left join image_versions p on p.id = v.parent_id where v.root_asset_id = ${firstDraft} order by v.created_at`;
  expect(rows.map((r) => [r.label, r.parent])).toEqual([["Original", null], ["Light: warmer", "Original"], ["Grade 60%", "Original"]]);

  // Discard: the version leaves the strip and nothing is learned.
  const graded = rows[2]!.asset_id;
  const signalsBefore = (await db()<{ n: number }[]>`select count(*)::int as n from taste_signals where workspace_id = ${wsId} and kind = 'edit_accept'`)[0]!.n;
  await page.getByTestId("discard-version").click();
  await expect(page.getByTestId("version-thumb")).toHaveCount(2);
  await expect(label(page)).toContainText("Original");
  expect((await db()<{ n: number }[]>`select count(*)::int as n from taste_signals where workspace_id = ${wsId} and kind = 'edit_accept'`)[0]!.n).toBe(signalsBefore);
  expect(await acceptSignals(graded)).toBe(0);
  const [orig] = await db()<{ status: string }[]>`select status from assets where id = ${firstDraft}`;
  expect(orig!.status).toBe("active");
});

test("tools: select and remove in one step, text as real type, Why? says when it has nothing to compare (D4, D6, D24, D22)", async () => {
  const { page, slug, wsId } = brand;
  await openImage(page, slug, uploads[2]!);

  // Box select, then Remove: one step.
  await page.getByTestId("tool-btn-select").click();
  await expect(page.getByTestId("remove-selection")).toBeDisabled();
  await expect(page.getByTestId("selection-hint")).toBeVisible();
  const box = (await page.getByTestId("canvas-image").boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.1, box.y + box.height * 0.1);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.4, box.y + box.height * 0.35, { steps: 6 });
  await page.mouse.up();
  await expect(page.getByTestId("select-box")).toBeVisible();
  await page.getByTestId("remove-selection").click();
  await expect(label(page)).toContainText("Remove selection", { timeout: 90_000 });
  const [inpaint] = await db()<{ kind: string; params: { has_mask: boolean; editor: { ops: { type: string; selected: boolean }[] } } }[]>`
    select kind, params from generations where workspace_id = ${wsId} order by created_at desc limit 1`;
  expect(inpaint!.kind).toBe("inpaint");
  expect(inpaint!.params.has_mask).toBe(true);
  expect(inpaint!.params.editor.ops).toEqual([{ type: "remove", selected: true }]);

  // The brush and the colour pick also make a selection.
  await page.getByTestId("tool-btn-select").click();
  await page.getByTestId("select-tool").getByRole("radio", { name: "Pick area" }).click();
  const b2 = (await page.getByTestId("canvas-image").boundingBox())!;
  await page.mouse.click(b2.x + b2.width * 0.5, b2.y + b2.height * 0.9);
  await expect(page.getByTestId("selection-hint")).toHaveCount(0);
  await page.getByTestId("select-tool").getByRole("radio", { name: "Brush" }).click();
  await expect(page.getByTestId("selection-hint")).toBeVisible();
  await page.mouse.move(b2.x + b2.width * 0.6, b2.y + b2.height * 0.6);
  await page.mouse.down();
  await page.mouse.move(b2.x + b2.width * 0.7, b2.y + b2.height * 0.7, { steps: 6 });
  await page.mouse.up();
  await expect(page.getByTestId("selection-hint")).toHaveCount(0);
  await page.getByTestId("tool-btn-select").click();

  // Text layer: edited, set in the brand font, saved as a version for free.
  const before = await credits(page, wsId);
  await page.getByTestId("tool-btn-text").click();
  await page.getByTestId("text-add").click();
  await page.getByTestId("text-input").fill("Open late");
  await expect(page.getByTestId("text-font")).toHaveValue("Fraunces");
  await expect(page.getByTestId("text-layer")).toHaveText("Open late");
  await page.getByTestId("text-layer").focus();
  await page.keyboard.press("ArrowDown");
  await page.getByTestId("text-save").click();
  await expect(label(page)).toContainText("Text", { timeout: 30_000 });
  expect(await credits(page, wsId)).toBe(before);
  const [tv] = await db()<{ ops: { type: string; layers: { text: string; font: string; y: number }[] }[] }[]>`
    select ops from image_versions where workspace_id = ${wsId} and label = 'Text' order by created_at desc limit 1`;
  expect(tv!.ops[0]!.layers[0]).toMatchObject({ text: "Open late", font: "Fraunces" });
  expect(tv!.ops[0]!.layers[0]!.y).toBeCloseTo(0.15, 2);

  // Why?: no taste profile has been built in this workspace, and the panel says exactly that.
  await page.getByTestId("tool-btn-why").click();
  await expect(page.getByTestId("why-panel")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("why-panel")).toContainText("Basic check");
  await expect(page.getByTestId("why-nothing")).toBeVisible();
  await expect(page.getByTestId("why-fix")).toHaveCount(0);
});

test("protect: product and logo are locked, put back after an edit and verified before export (D16, F4, F5, D8)", async () => {
  const { page, slug, wsId } = brand;
  await openImage(page, slug, product);
  await page.getByTestId("tool-btn-protect").click();
  await page.getByTestId("protect-product").click();
  await expect(page.getByTestId("product-locked")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("layer-product")).toBeVisible();

  // The logo comes from the original file and shows up at once as a locked version.
  await page.getByTestId("protect-logo").click();
  await expect(label(page)).toContainText("Logo added", { timeout: 60_000 });
  await expect(page.getByTestId("lock-badge")).toBeVisible();
  await expect(page.getByTestId("layer-logo")).toBeVisible();

  // A lighting preset is an ordinary edit: 1 credit, and the locked pixels come back exactly.
  const before = await credits(page, wsId);
  await page.getByTestId("tool-btn-light").click();
  await page.getByTestId("light-golden_hour").click();
  await expect(label(page)).toContainText("Light: golden hour", { timeout: 90_000 });
  expect(await credits(page, wsId)).toBe(before - 1);
  await expect(page.getByTestId("lock-badge")).toBeVisible();
  const [v] = await db()<{ protection: { verified: boolean; changed: number; layers: { kind: string; pixels: number }[] } }[]>`
    select protection from image_versions where workspace_id = ${wsId} and root_asset_id = ${product} and label = 'Light: golden hour'`;
  expect(v!.protection).toMatchObject({ verified: true, changed: 0 });
  expect(v!.protection.layers.map((l) => l.kind).sort()).toEqual(["logo", "product"]);
  expect(v!.protection.layers.every((l) => l.pixels > 0)).toBe(true);

  await page.getByTestId("tool-btn-protect").click();
  await page.getByTestId("protect-verify").click();
  await expect(page.getByTestId("protect-report")).toContainText(/Verified: [\d,.\s]+ protected pixels are identical/);

  // Export verifies first, then opens the export dialog; exporting an edit keeps it.
  const current = new URL(page.url()).searchParams.get("image")!;
  await page.getByTestId("editor-export").click();
  await expect(page.getByTestId("start-export")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("export-warning")).toHaveCount(0);
  expect(await acceptSignals(current)).toBe(1);
  await page.keyboard.press("Escape");

  // An upscale changes the size: that version is honestly marked as not protected, and export warns.
  await page.getByTestId("tool-btn-more").click();
  await page.getByTestId("more-upscale").click();
  await expect(label(page)).toContainText("Upscale 2×", { timeout: 90_000 });
  await expect(page.getByTestId("lock-warning")).toBeVisible();
  await page.getByTestId("editor-export").click();
  await expect(page.getByTestId("export-warning")).toContainText("do not match");
});

test("make it more me: one button, 1 credit, before and after, the final choice teaches; change background (D1, D5)", async () => {
  const { page, slug, wsId } = brand;
  const before = await credits(page, wsId);
  // The one-button entry used from other pages: the cost is on the button, the restyle starts on arrival.
  await openImage(page, slug, uploads[3]!, "&do=more-me");
  await expect(label(page)).toContainText("More me", { timeout: 90_000 });
  expect(await credits(page, wsId)).toBe(before - 1);
  expect(page.url()).not.toContain("do=");
  await expect(page.getByTestId("compare-slider")).toBeVisible();
  await expect(page.getByTestId("keep-bar")).toBeVisible();

  const [g] = await db()<{ num_outputs: number; credits_used: number; output_asset_ids: string[]; scores: { score: number }[] }[]>`
    select num_outputs, credits_used, output_asset_ids, scores from generations where workspace_id = ${wsId} and params->'editor'->>'pipeline' = 'restyle' order by created_at desc limit 1`;
  expect(g!.credits_used).toBe(1);
  expect(g!.num_outputs).toBe(2); // candidates rendered; one credit charged
  const s = g!.scores.map((x) => x.score);
  expect([...s].sort((a, b) => b - a)).toEqual(s); // ranked, best first
  expect(new URL(page.url()).searchParams.get("image")).toBe(g!.output_asset_ids[0]);

  // A reload does not start (or charge) it again.
  await page.reload();
  await expect(page.getByTestId("canvas-image")).toBeVisible();
  await page.waitForTimeout(1500);
  expect(await credits(page, wsId)).toBe(before - 1);

  const chosen = g!.output_asset_ids[0]!;
  expect(await acceptSignals(chosen)).toBe(0);
  await page.getByTestId("keep-version").click();
  await expect(page.getByTestId("keep-bar")).toHaveCount(0);
  expect(await acceptSignals(chosen)).toBe(1);
  for (const other of g!.output_asset_ids.slice(1)) expect(await acceptSignals(other)).toBe(0);

  // Change background on another image: cut out, new background, composite, at the same size.
  await openImage(page, slug, uploads[4]!);
  await page.getByTestId("tool-btn-background").click();
  await page.getByTestId("background-text").fill("a dark marble counter");
  await page.getByTestId("background-run").click();
  await expect(label(page)).toContainText("New background", { timeout: 90_000 });
  const [src] = await db()<{ width: number; height: number }[]>`select width, height from assets where id = ${uploads[4]!}`;
  await expect(label(page)).toContainText(`${src!.width}×${src!.height}`);
});

test("treatments: save a look and apply it to a selection, with progress per image (D19)", async () => {
  const { page, slug, wsId } = brand;
  await openImage(page, slug, keptVersionAsset);
  await page.getByTestId("tool-btn-grade").click();
  await page.getByTestId("grade-strength").fill("40");
  await page.getByTestId("grade-save").click();
  await expect(label(page)).toContainText("Grade 40%", { timeout: 30_000 });
  await page.getByTestId("tool-btn-more").click();
  await page.getByTestId("more-treatments").click();
  await expect(page.getByTestId("treatments-empty")).toBeVisible();
  await page.getByTestId("treatment-name").fill("Warm and graded");
  await page.getByTestId("treatment-save").click();
  const t = page.getByTestId("treatment").first();
  await expect(t).toContainText("Warm and graded");
  await expect(t).toContainText("Light: warmer → Grade 40%");
  await expect(t.getByTestId("treatment-apply")).toContainText("1 credit each");

  const before = await credits(page, wsId);
  await t.getByTestId("treatment-apply").click();
  // The two oldest uploads have not been edited yet.
  const items = page.getByTestId("picker-item");
  await expect(items.first()).toBeVisible();
  const targets = [uploads[6]!, uploads[7]!];
  const thumbs = await db()<{ id: string; thumb_path: string }[]>`select id, thumb_path from assets where id = any(${targets}::uuid[])`;
  for (const th of thumbs) await page.locator(`[data-testid=picker-item]:has(img[src*="${path.basename(th.thumb_path)}"])`).click();
  await page.getByTestId("picker-done").click();
  await expect(page.getByTestId("treatment-progress")).toContainText("Finished: 2 of 2 done", { timeout: 180_000 });
  await expect(page.locator("[data-testid=treatment-row][data-status=done]")).toHaveCount(2);
  expect(await credits(page, wsId)).toBe(before - 2);
  const made = await db()<{ root_asset_id: string; label: string }[]>`
    select root_asset_id, label from image_versions where workspace_id = ${wsId} and root_asset_id = any(${targets}::uuid[]) and asset_id <> root_asset_id`;
  expect(made.map((m) => m.root_asset_id).sort()).toEqual([...targets].sort());
  expect(made.every((m) => m.label === "Light: warmer +1")).toBe(true);
});

test("jobs: the same key never charges twice, cancelling refunds, the cost shown is the most charged", async () => {
  const { page, wsId } = brand;
  const start = await credits(page, wsId);
  const body = { workspace_id: wsId, mode: "generate", prompt: "a loaf of bread on linen", num_outputs: 2, size_preset: "ig_square" };
  const key = `e2e-${Date.now()}`;
  const [a, b] = await Promise.all([
    page.request.post("/api/generate", { data: body, headers: { "Idempotency-Key": key } }),
    page.request.post("/api/generate", { data: body, headers: { "Idempotency-Key": key } }),
  ]);
  const [ja, jb] = [(await a.json()) as { id: string; credits: number; repeated: boolean }, (await b.json()) as { id: string; repeated: boolean }];
  expect(ja.id).toBe(jb.id);
  expect([ja.repeated, jb.repeated].filter(Boolean)).toHaveLength(1);
  expect(await credits(page, wsId)).toBe(start - 2);
  await expect.poll(async () => ((await (await page.request.get(`/api/generations/${ja.id}`)).json()) as { status: string }).status, { timeout: 90_000 }).toBe("done");
  const again = (await (await page.request.post("/api/generate", { data: body, headers: { "Idempotency-Key": key } })).json()) as { id: string; repeated: boolean };
  expect(again).toMatchObject({ id: ja.id, repeated: true });
  expect(await credits(page, wsId)).toBe(start - 2);

  // The preview states the model, why, and the most the request can cost.
  const preview = (await (await page.request.post("/api/generate/preview", { data: body })).json()) as { credits: number; max_credits: number; route: { reason: string; options: unknown[] } };
  expect(preview.max_credits).toBe(preview.credits);
  expect(preview.route.reason.length).toBeGreaterThan(10);

  // Cancel a job that has not run: the reservation comes back once, and the generation reads as cancelled.
  const [user] = await db()<{ id: string }[]>`select owner_id as id from workspaces where id = ${wsId}`;
  const [g] = await db()<{ id: string }[]>`
    insert into generations (workspace_id, user_id, kind, prompt, final_prompt, model, width, height, num_outputs, credits_used, params)
    values (${wsId}, ${user!.id}, 'generate', 'held', 'held', 'local-generate', 512, 512, 3, 3, '{"mode":"generate","quality":"final"}'::jsonb) returning id`;
  await db()`select adjust_credits(${wsId}::uuid, -3, 'reserve:generate', ${g!.id}::uuid, null)`;
  expect(await credits(page, wsId)).toBe(start - 5);
  expect(((await (await page.request.post(`/api/generations/${g!.id}/cancel`)).json()) as { cancelled: boolean }).cancelled).toBe(true);
  expect(((await (await page.request.post(`/api/generations/${g!.id}/cancel`)).json()) as { cancelled: boolean }).cancelled).toBe(false);
  expect(await credits(page, wsId)).toBe(start - 2);
  expect((await (await page.request.get(`/api/generations/${g!.id}`)).json()) as { status: string; error: string }).toMatchObject({ status: "failed", error: "Cancelled", credits_used: 0 });
});

test("create from board: the board's images arrive as references (?board=)", async () => {
  const { page, slug, wsId } = brand;
  const res = await page.request.post("/api/boards", { data: { workspace_id: wsId, name: "Launch mood" } });
  expect(res.status()).toBe(201);
  const { id: boardId } = (await res.json()) as { id: string };
  await uploadFiles(page, wsId, images(20, 23), { boardId });
  await page.goto(`/w/${slug}/studio?board=${boardId}`);
  await expect(page.getByTestId("from-board")).toContainText("Launch mood");
  await expect(page.getByTestId("ref-item")).toHaveCount(3);
  // References are enough: the prompt can stay empty.
  await expect(page.getByTestId("generate-note")).toContainText("The most this costs");
});
