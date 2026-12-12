/**
 * Taste advanced (T8): predicting the pick and the preference model, why an image fits and
 * attribute corrections, recommendations, the evolution timeline and version comparison,
 * comparing and blending profiles, conflicts, signal weights and excluded interactions,
 * translations, and the "your taste is moving" notice. Local providers only: nothing here costs money.
 */
import { mkdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { images } from "./fixtures";
import { closeContexts, newBrand, newContext, signIn, uniqueEmail, uploadFiles, type Brand } from "./helpers";
import { db } from "./db";

const SHOTS = process.env.T8_SHOTS ?? "";
async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.waitForFunction(() => Array.from(document.images).every((i) => i.complete), null, { timeout: 15_000 }).catch(() => undefined);
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
}

interface Overview { track: { id: string }; active: { id: string; version: number; dimensions: Record<string, { rules: string[] }> } | null; history: { version: number }[] }
async function overview(page: Page, wsId: string, trackId?: string): Promise<Overview> {
  const res = await page.request.get(`/api/taste?workspace_id=${wsId}${trackId ? `&track_id=${trackId}` : ""}`);
  expect(res.status()).toBe(200);
  return (await res.json()) as Overview;
}
async function addRule(req: APIRequestContext, wsId: string, dimension: string, text: string, trackId?: string) {
  const res = await req.patch("/api/taste", { data: { workspace_id: wsId, track_id: trackId, rule: { op: "add", dimension, text } } });
  expect([res.status(), await res.text()]).toEqual([200, expect.any(String)]);
}

/** Four drafts through the normal pipeline (local image provider). Returns the generation and its outputs, lightest first. */
async function drafts(req: APIRequestContext, wsId: string, prompt: string): Promise<{ id: string; outs: string[]; byLightness: string[] }> {
  const res = await req.post("/api/generate", { data: { workspace_id: wsId, mode: "generate", prompt, size_preset: "ig_post", num_outputs: 4, quality: "draft" } });
  expect([res.status(), res.status() >= 400 ? await res.text() : ""]).toEqual([expect.any(Number), ""]);
  const { id: generation_id } = (await res.json()) as { id: string };
  await expect.poll(async () => (await db()<{ status: string }[]>`select status from generations where id = ${generation_id}`)[0]?.status, { timeout: 120_000, intervals: [1000] }).toBe("done");
  const [g] = await db()<{ output_asset_ids: string[] }[]>`select output_asset_ids from generations where id = ${generation_id}`;
  const rows = await db()<{ id: string; palette: { hex: string; proportion: number }[] }[]>`select id, palette from assets where id = any(${g!.output_asset_ids}::uuid[])`;
  const light = (p: { hex: string; proportion: number }[]) => p.reduce((n, s) => n + s.proportion * (parseInt(s.hex.slice(1, 3), 16) + parseInt(s.hex.slice(3, 5), 16) + parseInt(s.hex.slice(5, 7), 16)), 0);
  const byLightness = [...rows].sort((a, b) => light(b.palette ?? []) - light(a.palette ?? [])).map((r) => r.id);
  return { id: generation_id, outs: g!.output_asset_ids, byLightness };
}
async function rate(req: APIRequestContext, wsId: string, assetId: string, rating: "approved" | "favorite" | "rejected" = "approved") {
  const res = await req.post("/api/taste/feedback", { data: { workspace_id: wsId, asset_id: assetId, rating } });
  expect(res.status()).toBe(200);
  return (await res.json()) as { prediction: { correct: boolean } | null };
}

let brand: Brand;
let mate: Page;
let clientId: string;
const errors: string[] = [];

test.describe.configure({ mode: "serial" });

test.beforeAll(async ({ browser }) => {
  brand = await newBrand(browser, "taste-adv");
  brand.page.on("pageerror", (e) => errors.push(e.message));
  brand.page.on("console", (m) => {
    if (m.type() === "error" && !/Failed to load resource|favicon/.test(m.text())) errors.push(m.text());
  });
  await db()`select adjust_credits(${brand.wsId}::uuid, 200, 'e2e taste advanced', null, null)`;
  await uploadFiles(brand.page, brand.wsId, images(0, 16), { kind: "past_work" });
  await expect.poll(async () => (await overview(brand.page, brand.wsId)).active?.version ?? 0, { timeout: 180_000, intervals: [2000] }).toBeGreaterThanOrEqual(1);
  // A second editor in the same workspace.
  const email = uniqueEmail("taste-adv-mate");
  mate = await (await newContext(browser)).newPage();
  await signIn(mate, email);
  await mate.waitForURL(/\/onboarding/);
  const [u] = await db()<{ id: string }[]>`select id from auth.users where email = ${email}`;
  await db()`insert into workspace_members (workspace_id, user_id, role) values (${brand.wsId}, ${u!.id}, 'editor')`;
});

test.afterAll(async () => {
  await closeContexts();
});

test("predictions: the guess is stored before the pick, the record is honest, and two people get different rankings", async () => {
  const { page, slug, wsId } = brand;
  // Nothing yet: empty states say so.
  await page.goto(`/w/${slug}/taste/predictions`);
  await expect(page.getByTestId("heldout-sentence")).toHaveText("Not enough picks yet (0).");
  await expect(page.getByTestId("model-not-enough")).toContainText("needs 6 comparisons and has 0");
  await expect(page.getByText("No predictions yet")).toBeVisible();
  await shot(page, "01-predictions-empty");

  // A set of drafts nobody has picked from: the page shows Atelier's guess, waiting.
  const first = await drafts(page.request, wsId, "our bottle on linen");
  await page.reload();
  const row = page.getByTestId("prediction-row").first();
  await expect(row).toHaveAttribute("data-correct", "pending");
  await expect(row.getByTestId("predicted-mark")).toHaveCount(1);
  await expect(row.getByTestId("prediction-outcome")).toContainText("Waiting for a pick");
  await expect(row.getByTestId("prediction-outcome")).toContainText("no pick history yet");
  const [stored] = await db()<{ predicted_id: string; holdout: boolean; model_version: string; profile_version: number; confidence: number; baseline_id: string; created_at: Date }[]>`
    select predicted_id, holdout, model_version, profile_version, confidence, baseline_id, created_at from taste_predictions where workspace_id = ${wsId} and context = 'draft_pick' and subject_id = ${first.id}`;
  expect(stored).toMatchObject({ holdout: true, model_version: "brand-match-0", profile_version: 1 });
  expect(stored!.confidence).toBeCloseTo(0.25, 2);
  // The hook other screens use returns the same stored prediction, never a new one.
  const again = (await (await page.request.post("/api/taste/predict", { data: { workspace_id: wsId, generation_id: first.id } })).json()) as { prediction: { predicted_id: string; created_at: string } };
  expect(again.prediction.predicted_id).toBe(stored!.predicted_id);
  expect(new Date(again.prediction.created_at).getTime()).toBe(new Date(stored!.created_at).getTime());

  // The owner always picks the lightest draft; the teammate always the darkest.
  const picked = await rate(page.request, wsId, first.byLightness[0]!);
  expect(picked.prediction).toEqual({ correct: stored!.predicted_id === first.byLightness[0] });
  for (let i = 0; i < 3; i++) await rate(page.request, wsId, (await drafts(page.request, wsId, `still life ${i}`)).byLightness[0]!);
  for (let i = 0; i < 4; i++) await rate(mate.request, wsId, (await drafts(mate.request, wsId, `night scene ${i}`)).byLightness[3]!);

  // Now there is a model, fitted per person; its version is on the next prediction.
  const next = await drafts(page.request, wsId, "a new bottle");
  const p = (await (await page.request.post("/api/taste/predict", { data: { workspace_id: wsId, generation_id: next.id } })).json()) as { prediction: { model_version: string; decided_by: string; confidence: number; baseline_id: string } };
  expect(p.prediction.model_version).toMatch(/^pairwise-logit-1 v\d+$/);
  expect(p.prediction.decided_by).toBe("model");
  expect(p.prediction.confidence).toBeGreaterThan(0.25);

  // Two people, the same set of drafts, different rankings.
  type Model = { model: { learned: { label: string; weight: number }[]; train_pairs: number } | null; ranking: { id: string }[] | null; accuracy: { resolved: number; baseline: { resolved: number } | null } };
  const mine = (await (await page.request.get(`/api/taste/model?workspace_id=${wsId}&scope=me&rank=${next.id}`)).json()) as Model;
  const theirs = (await (await mate.request.get(`/api/taste/model?workspace_id=${wsId}&scope=me&rank=${next.id}`)).json()) as Model;
  expect(mine.model!.train_pairs).toBeGreaterThanOrEqual(6);
  expect(theirs.model!.train_pairs).toBeGreaterThanOrEqual(6);
  expect(mine.ranking!.map((r) => r.id).sort()).toEqual([...next.outs].sort());
  expect(mine.ranking!.map((r) => r.id)).not.toEqual(theirs.ranking!.map((r) => r.id));
  expect(mine.ranking![0]!.id).not.toBe(theirs.ranking![0]!.id);
  expect(mine.accuracy.resolved).toBe(8); // one per set of drafts, not two

  await page.reload();
  await expect(page.getByTestId("model-learned").locator("li").first()).toContainText(/Leans (toward|away from)/);
  await expect(page.getByTestId("model-evidence")).toContainText("pairwise-logit-1");
  await expect(page.getByTestId("model-evidence")).toContainText("held back");
  await expect(page.getByTestId("heldout-sentence")).toHaveText("Not enough picks yet (8)."); // below ten: no percentage
  await expect(page.getByTestId("prediction-row").first().getByTestId("prediction-outcome")).toContainText("sure");
  await expect(page.locator("[data-testid=prediction-row][data-correct=true], [data-testid=prediction-row][data-correct=false]").first().getByTestId("chosen-mark")).toBeVisible();
  const myLearned = await page.getByTestId("model-learned").innerText();
  await mate.goto(`/w/${slug}/taste/predictions`);
  await expect(mate.getByTestId("model-learned").locator("li").first()).toBeVisible();
  expect(await mate.getByTestId("model-learned").innerText()).not.toBe(myLearned);
  await page.getByTestId("model-scope").getByRole("radio", { name: "Everyone's" }).click();
  await expect(page.getByTestId("model-evidence")).toContainText("sets of drafts");

  // Two more picks take the record to ten: now there is a percentage, with its interval and the baseline.
  await rate(page.request, wsId, next.byLightness[0]!);
  await rate(page.request, wsId, (await drafts(page.request, wsId, "one more")).byLightness[0]!);
  await page.reload();
  await expect(page.getByTestId("heldout-sentence")).toHaveText(/^Predicted your pick \d+ of 10 times \(\d+%, plus or minus \d+\)\.$/);
  await expect(page.getByTestId("heldout-detail")).toContainText(/Brand match alone was right \d+ of \d+ times/);
  await expect(page.getByTestId("heldout-trend")).toContainText("Shown after 20 picks");
  await shot(page, "02-predictions");
});

test("why this fits, attribute corrections, and recommendations that learn", async () => {
  const { page, slug, wsId } = brand;
  await page.goto(`/w/${slug}/taste/predictions`);
  const list = page.getByTestId("recommendation-list");
  await expect(list.getByTestId("recommendation").first()).toBeVisible();
  const count = await list.getByTestId("recommendation").count();
  expect(count).toBeGreaterThan(3);
  await expect(list.getByTestId("recommendation-why").first()).not.toBeEmpty();
  await expect(list.getByTestId("recommendation-components").first()).toContainText(/taste \d+% · picks \d+% · new \d+%/);
  // Being shown was recorded as a passive view, which is worth nothing by itself.
  await expect.poll(async () => (await db()<{ n: number }[]>`select count(*)::int as n from taste_signals where workspace_id = ${wsId} and kind = 'view'`)[0]!.n).toBeGreaterThan(3);

  const firstId = (await list.getByTestId("recommendation").first().getAttribute("data-asset"))!;
  await list.getByTestId("recommendation").first().getByTestId("why-fits-open").click();
  const panel = page.getByTestId("why-fits");
  await expect(panel.getByTestId("fit-source")).toContainText("Basic comparison");
  await expect(panel.getByTestId("fit-reason").first()).toBeVisible();
  await expect(panel.getByTestId("fit-reason").filter({ hasText: /colour #[0-9A-F]{6}|rule “/ }).first()).toBeVisible(); // tied to a named colour or rule
  await expect(panel.getByTestId("fit-caution")).toBeVisible();
  await expect(panel.getByTestId("fit-score")).toContainText(/Match with Brand: \d+%/);
  await shot(page, "03-why-fits");
  // Asking Claude when it is not configured stays honest.
  await panel.getByTestId("fit-ask-claude").click();
  await expect(page.getByText("Claude is not available right now")).toBeVisible();
  await expect(panel.getByTestId("fit-source")).toContainText("Basic comparison");

  // What Atelier read, with confidence and source; correct one.
  const lighting = panel.locator("[data-testid=attribute][data-key=lighting]");
  await expect(lighting.getByTestId("attribute-meta")).toContainText("a guess (40%)");
  await expect(lighting.getByTestId("attribute-meta")).toContainText("local analyser");
  await expect(panel.locator("[data-testid=attribute][data-key=warmth]").getByTestId("attribute-meta")).toContainText("measured (90%)");
  await lighting.getByTestId("attribute-edit").click();
  await lighting.getByTestId("attribute-input").fill("hard direct flash from the left");
  await lighting.getByTestId("attribute-save").click();
  await expect(lighting.getByTestId("attribute-value")).toHaveText("hard direct flash from the left");
  await expect(lighting).toHaveAttribute("data-source", "correction");
  await expect(lighting.getByTestId("attribute-meta")).toContainText("corrected by a person (100%)");
  const [attr] = await db()<{ source: string; original_value: string; confidence: number }[]>`select source, original_value, confidence from taste_attributes where asset_id = ${firstId} and key = 'lighting'`;
  expect(attr).toMatchObject({ source: "correction", confidence: 1 });
  expect(attr!.original_value.length).toBeGreaterThan(2);
  await page.keyboard.press("Escape");

  // "Not for me" is an explicit dislike: the image leaves the list.
  await list.locator(`[data-asset="${firstId}"]`).getByTestId("recommendation-dislike").click();
  await expect(list.locator(`[data-asset="${firstId}"]`)).toHaveCount(0);
  const [sig] = await db()<{ kind: string }[]>`select kind from taste_signals where asset_id = ${firstId} and kind = 'dislike'`;
  expect(sig).toBeTruthy();
});

test("evolution: what changed in words, two versions side by side, restore", async () => {
  const { page, slug, wsId } = brand;
  // Each rating in the first test rebuilt the brand profile, so the history is already several versions long.
  const before = (await overview(page, wsId)).history.length;
  await addRule(page.request, wsId, "lighting", "Soft window light from one side");
  await page.goto(`/w/${slug}/taste/evolution`);
  const entries = page.getByTestId("timeline-entry");
  await expect(entries).toHaveCount(before + 1);
  await expect(entries.first()).toContainText(`Version ${before + 1}`);
  await expect(entries.first()).toContainText("Edited by hand");
  await expect(entries.first().getByTestId("timeline-summary")).toContainText("lighting (1 added)");
  await expect(entries.last().getByTestId("timeline-summary")).toContainText("The first version:");
  await expect(entries.last()).toContainText("Learned from images and feedback");
  await expect(entries.first().getByTestId("palette-strip")).toBeVisible();
  await expect(entries.first().getByTestId("timeline-evaluation")).toContainText(/held-out comparison/); // evaluated on picks never used for fitting
  await entries.first().getByTestId("timeline-compare-check").check();
  await expect(page.getByTestId("timeline-hint")).toContainText("Choose one more");
  await entries.nth(1).getByTestId("timeline-compare-check").check();
  const cmp = page.getByTestId("version-compare");
  await expect(cmp.getByTestId("version-compare-summary")).toContainText("lighting (1 added)");
  await expect(cmp.locator("[data-changed=true]")).toHaveText(/Soft window light from one side/);
  await shot(page, "04-evolution");
  await entries.nth(1).getByTestId("timeline-restore").click();
  await expect(entries).toHaveCount(before + 2);
  await expect(entries.first()).toContainText("An older version was restored");
  await expect(entries.first().getByTestId("timeline-summary")).toContainText("lighting (1 removed)");
  const [v] = await db()<{ parent_id: string | null; change_reason: string }[]>`select parent_id, change_reason from taste_profiles where workspace_id = ${wsId} order by version desc limit 1`;
  expect(v!.change_reason).toBe("restore");
  expect(v!.parent_id).toBeTruthy();
});

test("compare two profiles and blend them into a new one", async () => {
  const { page, slug, wsId } = brand;
  await page.goto(`/w/${slug}/taste/compare`);
  await expect(page.getByText("One profile so far")).toBeVisible();
  // A client profile that starts as a copy of the brand and then disagrees about light.
  await addRule(page.request, wsId, "lighting", "Soft window light from one side");
  const made = await page.request.post("/api/taste/tracks", { data: { workspace_id: wsId, kind: "client", name: "Client", seed_from_track_id: (await overview(page, wsId)).track.id } });
  clientId = ((await made.json()) as { track: { id: string } }).track.id;
  const seeded = (await overview(page, wsId, clientId)).active!.dimensions.lighting!.rules;
  await page.request.patch("/api/taste", { data: { workspace_id: wsId, track_id: clientId, rule: { op: "remove", dimension: "lighting", index: seeded.indexOf("Soft window light from one side") } } });
  await addRule(page.request, wsId, "lighting", "Hard direct flash on every product", clientId);
  await addRule(page.request, wsId, "texture", "Glossy chrome surfaces", clientId);
  await addRule(page.request, wsId, "texture", "Matte paper and linen surfaces");

  await page.reload();
  await expect(page.getByTestId("compare-percent")).toHaveText(/^\d+%$/);
  expect(Number((await page.getByTestId("compare-percent").innerText()).replace("%", ""))).toBeLessThan(100);
  await expect(page.getByTestId("compare-basis")).toContainText(/Based on \d+ rules and \d+ colours in Brand/);
  const lighting = page.locator("[data-testid=compare-dimension][data-dimension=lighting]");
  await expect(lighting.getByTestId("compare-disagreement")).toContainText("Soft window light from one side");
  await expect(lighting.getByTestId("compare-disagreement")).toContainText("Hard direct flash on every product");
  await expect(page.locator("[data-testid=compare-dimension][data-dimension=texture]").getByTestId("compare-disagreement")).toBeVisible();
  await expect(page.getByTestId("compare-agreement").first()).toBeVisible(); // the copied rules still agree
  await shot(page, "05-compare");
  await page.getByTestId("compare-b").selectOption({ index: 0 });
  await expect(page.getByTestId("compare-same")).toBeVisible();
  // The teammate cannot compare against a profile they cannot see.
  const mine = await page.request.post("/api/taste/tracks", { data: { workspace_id: wsId, kind: "personal", name: "Only mine" } });
  const mineId = ((await mine.json()) as { track: { id: string } }).track.id;
  expect((await mate.request.get(`/api/taste/compare?workspace_id=${wsId}&a=${clientId}&b=${mineId}`)).status()).toBe(404);

  // Blend 70 / 30: the brand wins the conflict, and the result is an ordinary profile.
  const form = page.getByTestId("blend-form");
  await expect(form.getByTestId("blend-source")).toHaveCount(2);
  await form.getByTestId("blend-weight").first().fill("70");
  await form.getByTestId("blend-weight").nth(1).fill("30");
  await expect(form.getByTestId("blend-share").first()).toHaveText("70%");
  await expect(form.getByTestId("blend-create")).toBeDisabled(); // needs a name
  await form.getByTestId("blend-name").fill("Studio and client");
  await form.getByTestId("blend-create").click();
  const result = page.getByTestId("blend-result");
  await expect(result).toContainText("Studio and client is ready");
  await expect(result).toContainText("Brand (70%) and Client (30%)");
  await expect(result.getByTestId("blend-conflicts")).toContainText("Kept “Soft window light from one side” from Brand");
  await expect(result.getByTestId("blend-conflicts")).toContainText("Hard direct flash on every product");
  await shot(page, "06-blend");
  await result.getByTestId("blend-open").click();
  await expect(page.getByTestId("track-tab").filter({ hasText: "Studio and client" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("blend-card")).toContainText("Blended from Brand (70%) and Client (30%)");
  await page.getByTestId("blend-card").locator("summary").click();
  await expect(page.getByTestId("blend-provenance")).toContainText("from Brand and Client"); // a shared rule names both sources
  await expect(page.getByTestId("dimension-lighting")).toContainText("Soft window light from one side");
  await expect(page.getByTestId("dimension-lighting")).not.toContainText("Hard direct flash");
  await expect(page.getByTestId("taste-history")).toContainText("Blended from Brand (70%), Client (30%)");
  // Editable like any other profile.
  const blendId = new URL(page.url()).searchParams.get("track")!;
  await addRule(page.request, wsId, "emotion", "Leave room to breathe", blendId);
  expect((await overview(page, wsId, blendId)).active!.version).toBe(2);
});

test("conflicts: found with their evidence, settled with one click", async () => {
  const { page, slug, wsId } = brand;
  await addRule(page.request, wsId, "lighting", "Hard direct flash for drama");
  await page.goto(`/w/${slug}/taste`);
  await expect(page.getByTestId("conflicts-notice")).toContainText("One preference contradicts another");
  await expect(page.getByTestId("taste-nav-count-learning")).toHaveText("1");
  await page.getByTestId("conflicts-notice").getByRole("link").click();
  await expect(page).toHaveURL(/\/taste\/learning/);
  const conflict = page.getByTestId("conflict");
  await expect(conflict).toHaveCount(1);
  await expect(conflict).toHaveAttribute("data-kind", "rule_vs_rule");
  await expect(conflict.getByTestId("conflict-evidence")).toContainText("Soft window light from one side");
  await expect(conflict.getByTestId("conflict-evidence")).toContainText("Hard direct flash for drama");
  await shot(page, "07-conflict");
  // A resolution the server did not offer is refused.
  expect((await page.request.post("/api/taste/conflicts", { data: { workspace_id: wsId, conflict_id: "rr-nope", resolution: "keep_first" } })).status()).toBe(400);
  await conflict.getByTestId("conflict-resolve-keep_first").click();
  await expect(page.getByTestId("conflicts-empty")).toContainText("No conflicts found");
  const after = await overview(page, wsId);
  expect(after.active!.dimensions.lighting!.rules).toContain("Soft window light from one side");
  expect(after.active!.dimensions.lighting!.rules).not.toContain("Hard direct flash for drama");
  await page.goto(`/w/${slug}/taste/evolution`);
  await expect(page.getByTestId("timeline-entry").first()).toContainText("A conflict was settled");
});

test("learning: weights within bounds, single interactions kept out, the taste translated", async () => {
  const { page, slug, wsId } = brand;
  await page.goto(`/w/${slug}/taste/learning`);
  const row = (kind: string) => page.locator(`[data-testid=weight-row][data-kind=${kind}]`);
  await expect(row("favourite").getByTestId("weight-input")).toHaveValue("5");
  await expect(row("reject").getByTestId("weight-input")).toHaveValue("-4");
  await expect(row("skip").getByTestId("weight-input")).toHaveValue("-0.1");
  await expect(page.getByTestId("weights-save")).toBeDisabled();
  await row("skip").getByTestId("weight-input").fill("-9");
  await row("favourite").getByTestId("weight-input").fill("7");
  await page.getByTestId("experimentation").fill("0.6");
  await expect(page.getByTestId("experimentation-value")).toHaveText("60%");
  await page.getByTestId("weights-save").click();
  // A passive skip cannot be configured into a strong dislike.
  await expect(row("skip").getByTestId("weight-input")).toHaveValue("-0.5");
  await expect(row("favourite").getByTestId("weight-input")).toHaveValue("7");
  await shot(page, "08-learning");
  await page.reload();
  await expect(row("favourite").getByTestId("weight-input")).toHaveValue("7");
  await expect(page.getByTestId("experimentation-value")).toHaveText("60%");
  await page.goto(`/w/${slug}/taste`);
  await expect(page.getByTestId("learning-explainer")).toContainText("+7.0");
  await page.getByTestId("weights-link").click();
  await page.getByTestId("weights-reset").click();
  await expect(row("favourite").getByTestId("weight-input")).toHaveValue("5");
  await expect(row("skip").getByTestId("weight-input")).toHaveValue("-0.1");

  // Keep one interaction out of learning, then let it back in.
  const first = page.getByTestId("interaction").first();
  await expect(first).toHaveAttribute("data-excluded", "false");
  await expect(page.getByTestId("interactions-count")).toContainText("0 kept out of learning");
  await first.getByTestId("interaction-toggle").click();
  await expect(page.getByTestId("interaction").first()).toHaveAttribute("data-excluded", "true");
  await expect(page.getByTestId("interactions-count")).toContainText("1 kept out of learning");
  expect((await db()<{ n: number }[]>`select count(*)::int as n from taste_signals where workspace_id = ${wsId} and excluded and excluded_by is not null`)[0]!.n).toBe(1);
  await page.getByTestId("interaction").first().getByTestId("interaction-toggle").click();
  await expect(page.getByTestId("interactions-count")).toContainText("0 kept out of learning");

  // Translate, and a prompt that is clearly about fashion picks it up.
  await expect(page.getByTestId("translations-empty")).toHaveText("Not translated yet.");
  await page.getByTestId("translate-run").click();
  await expect(page.getByTestId("translation")).toHaveCount(4);
  await expect(page.getByTestId("translations-source")).toContainText("Basic version");
  await expect(page.locator("[data-testid=translation][data-category=photography]")).toContainText(/Light: \w.*Surface: matte paper and linen surfaces/);
  await shot(page, "09-translations");
  const coat = await drafts(page.request, wsId, "a wool coat on a hanger, lookbook");
  const bottle = await drafts(page.request, wsId, "our bottle on a shelf");
  const prompts = await db()<{ id: string; final_prompt: string }[]>`select id, final_prompt from generations where id = any(${[coat.id, bottle.id]}::uuid[])`;
  expect(prompts.find((p) => p.id === coat.id)!.final_prompt).toContain("For fashion:");
  expect(prompts.find((p) => p.id === bottle.id)!.final_prompt).not.toContain("For fashion:");
});

test("changing taste: a calm notice with Update, Keep and Not now", async () => {
  const { page, slug, wsId } = brand;
  await page.goto(`/w/${slug}/taste`);
  await expect(page.getByTestId("taste-palette")).toBeVisible();
  await expect(page.getByTestId("drift-banner")).toHaveCount(0);
  // Nine new saves in bright cold blues (one short of the ten that would rebuild the profile by themselves).
  const dir = path.join(os.tmpdir(), `t8-cool-${Date.now()}`);
  mkdirSync(dir, { recursive: true });
  const files: string[] = [];
  for (let i = 0; i < 9; i++) {
    const f = path.join(dir, `cool_${i}.jpg`);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="640"><rect width="100%" height="100%" fill="#1e90ff"/><rect x="${40 + i * 12}" y="${80 + i * 9}" width="${300 - i * 6}" height="${380 - i * 8}" fill="#00c8e6"/><circle cx="${480 - i * 7}" cy="${140 + i * 11}" r="${60 + i * 3}" fill="#bfefff"/><text x="20" y="620" font-size="14" fill="#bfefff">${i}</text></svg>`;
    await sharp(Buffer.from(svg)).jpeg({ quality: 88 }).toFile(f);
    files.push(f);
  }
  const ids = await uploadFiles(page, wsId, files);
  await expect.poll(async () => (await db()<{ n: number }[]>`select count(*)::int as n from assets where id = any(${ids}::uuid[]) and palette is not null and analysis is not null`)[0]!.n, { timeout: 120_000, intervals: [1500] }).toBe(9);
  const before = (await overview(page, wsId)).active!.version;
  await page.reload();
  const banner = page.getByTestId("drift-banner");
  await expect(banner).toBeVisible();
  await expect(banner.getByTestId("drift-headline")).toContainText(/^Your taste seems to be moving toward .*(cooler colours|stronger colour|lighter tones)/);
  await banner.getByTestId("drift-details-toggle").click();
  await expect(banner.getByTestId("drift-details")).toContainText("not in the palette");
  await shot(page, "10-drift");
  // Not now: gone for a week.
  await banner.getByTestId("drift-snooze").click();
  await expect(banner).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId("taste-palette")).toBeVisible();
  await expect(banner).toHaveCount(0);
  // Keep: gone for this drift (the week is skipped here by clearing the decision).
  await db()`update taste_tracks set settings = settings - 'drift' where workspace_id = ${wsId} and is_default`;
  await page.reload();
  await banner.getByTestId("drift-keep").click();
  await expect(banner).toHaveCount(0);
  const [kept] = await db()<{ decision: string }[]>`select settings->'drift'->>'decision' as decision from taste_tracks where workspace_id = ${wsId} and is_default`;
  expect(kept!.decision).toBe("keep");
  expect((await overview(page, wsId)).active!.version).toBe(before); // nothing was rebuilt
  // Update: a new version, recorded as a drift update.
  await db()`update taste_tracks set settings = settings - 'drift' where workspace_id = ${wsId} and is_default`;
  await page.reload();
  await banner.getByTestId("drift-update").click();
  await expect(banner).toHaveCount(0, { timeout: 120_000 });
  await expect.poll(async () => (await overview(page, wsId)).active!.version, { timeout: 60_000 }).toBe(before + 1);
  await page.goto(`/w/${slug}/taste/evolution`);
  await expect(page.getByTestId("timeline-entry").first()).toContainText("Updated after Atelier noticed your taste moving");
  await expect(page.getByTestId("timeline-entry").first().getByTestId("timeline-summary")).toContainText("Palette:");
});

test("pages hold from tablet width up, a viewer can read but not change, and the console stayed clean", async ({ browser }) => {
  const { page, slug, wsId } = brand;
  // The app shell keeps its 240px sidebar at every width (it has no phone layout yet), so the
  // content column is checked from 768px up; at 390px only "the document does not scroll sideways" holds.
  for (const width of [390, 768, 1024]) {
    await page.setViewportSize({ width, height: 900 });
    for (const [name, url] of [["profile", ""], ["evolution", "/evolution"], ["compare", "/compare"], ["predictions", "/predictions"], ["learning", "/learning"]] as const) {
      await page.goto(`/w/${slug}/taste${url}`);
      await expect(page.getByTestId("taste-nav")).toBeVisible();
      await expect(page.locator("[aria-busy=true]")).toHaveCount(0);
      await page.waitForLoadState("networkidle");
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow, `${name} scrolls sideways at ${width}px`).toBeLessThanOrEqual(1);
      if (width >= 768) {
        // Nothing in the content column is wider than the column: headings, tables, grids and controls all fit.
        const spill = await page.evaluate(() => {
          const main = document.querySelector("main") ?? document.body;
          const limit = main.getBoundingClientRect().right + 1;
          return Array.from(main.querySelectorAll("h1, h2, table, ul, ol, section, select, input, button")).filter((el) => {
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.right > limit;
          }).map((el) => `${el.tagName.toLowerCase()}[${el.getAttribute("data-testid") ?? el.getAttribute("aria-label") ?? (el.textContent ?? "").trim().slice(0, 30)}]`);
        });
        expect(spill, `${name} has content wider than its column at ${width}px`).toEqual([]);
      }
      await shot(page, `11-${width}-${name}`);
    }
  }
  await page.setViewportSize({ width: 1440, height: 1000 });

  // A viewer sees everything and has no controls that change learning.
  const email = uniqueEmail("taste-adv-viewer");
  const viewer = await (await newContext(browser)).newPage();
  await signIn(viewer, email);
  await viewer.waitForURL(/\/onboarding/);
  const [u] = await db()<{ id: string }[]>`select id from auth.users where email = ${email}`;
  await db()`insert into workspace_members (workspace_id, user_id, role) values (${wsId}, ${u!.id}, 'viewer')`;
  await viewer.goto(`/w/${slug}/taste/learning`);
  await expect(viewer.getByTestId("weights-table")).toBeVisible();
  await expect(viewer.getByTestId("weights-save")).toHaveCount(0);
  await expect(viewer.getByTestId("interaction").first()).toBeVisible();
  await expect(viewer.getByTestId("interaction-toggle")).toHaveCount(0);
  await expect(viewer.getByTestId("translate-run")).toHaveCount(0);
  expect((await viewer.request.patch("/api/taste/settings", { data: { workspace_id: wsId, weights: { favourite: 9 } } })).status()).toBe(403);
  expect((await viewer.request.post("/api/taste/drift", { data: { workspace_id: wsId, action: "keep" } })).status()).toBe(403);
  const [sig] = await db()<{ id: string }[]>`select id from taste_signals where workspace_id = ${wsId} limit 1`;
  expect((await viewer.request.patch("/api/taste/signals", { data: { workspace_id: wsId, signal_id: sig!.id, excluded: true } })).status()).toBe(403);

  // An unknown profile is an error state, not a blank page.
  await page.goto(`/w/${slug}/taste/evolution?track=00000000-0000-4000-8000-000000000000`);
  await expect(page.getByRole("alert").filter({ hasText: "Taste profile not found" })).toBeVisible();
  expect(errors).toEqual([]);
});
