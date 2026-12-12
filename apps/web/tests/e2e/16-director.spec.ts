/**
 * AI creative director (T7): a brief to three scored directions, more and further, photoshoot
 * brief and strategy documents, a campaign concept, review as a set, the check before export,
 * rejection risk with its low-data state and recorded outcome, patterns, rejection reasons,
 * designer against client, and the context panel. Local providers only: nothing here costs money.
 */
import { mkdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import JSZip from "jszip";
import sharp from "sharp";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { images } from "./fixtures";
import { closeContexts, newBrand, newContext, signIn, uniqueEmail, uploadFiles, type Brand } from "./helpers";
import { db } from "./db";

const SHOTS = process.env.T7_SHOTS ?? "";
async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.waitForFunction(() => Array.from(document.images).every((i) => i.complete), null, { timeout: 15_000 }).catch(() => undefined);
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
}

async function addRule(req: APIRequestContext, wsId: string, dimension: string, text: string, trackId?: string) {
  const res = await req.patch("/api/taste", { data: { workspace_id: wsId, track_id: trackId, rule: { op: "add", dimension, text } } });
  expect([res.status(), res.status() >= 400 ? await res.text() : ""]).toEqual([200, ""]);
}

const BRIEF = "Launch the autumn candle range, six images for Instagram";
let brand: Brand;
let userId: string;
let campaignId: string;
let clientTrack: string;
const errors: string[] = [];

test.describe.configure({ mode: "serial" });

test.beforeAll(async ({ browser }) => {
  brand = await newBrand(browser, "director");
  brand.page.on("pageerror", (e) => errors.push(e.message));
  brand.page.on("console", (m) => {
    if (m.type() === "error" && !/Failed to load resource|favicon/.test(m.text())) errors.push(m.text());
  });
  userId = (await db()<{ id: string }[]>`select id from auth.users where email = ${brand.email}`)[0]!.id;
  await db()`select adjust_credits(${brand.wsId}::uuid, 60, 'e2e director', null, null)`;
  await uploadFiles(brand.page, brand.wsId, images(0, 16), { kind: "past_work" });
  await expect.poll(async () => ((await (await brand.page.request.get(`/api/taste?workspace_id=${brand.wsId}`)).json()) as { active: { version: number } | null }).active?.version ?? 0, { timeout: 180_000, intervals: [2000] }).toBeGreaterThanOrEqual(1);
  // Rules with a clear opposite, so the local directions have something to step away from.
  await addRule(brand.page.request, brand.wsId, "lighting", "Soft window light from the side");
  await addRule(brand.page.request, brand.wsId, "composition", "Centred subject with quiet space around it");
  await addRule(brand.page.request, brand.wsId, "color", "Warm amber and cream tones");
  await addRule(brand.page.request, brand.wsId, "texture", "Matte linen and unglazed ceramic");
});

test.afterAll(async () => {
  await closeContexts();
});

test("a brief becomes three scored directions with reasons; more, further, and a printable photoshoot brief", async () => {
  const { page, slug } = brand;
  await page.goto(`/w/${slug}/director`);
  await expect(page.getByText("No briefs yet")).toBeVisible();
  await shot(page, "01-empty");

  // Too short a brief says so and sends nothing.
  await page.getByTestId("brief-input").fill("abc");
  await page.getByTestId("brief-submit").click();
  await expect(page.getByText("Write a sentence or two about the job")).toBeVisible();

  await page.getByTestId("brief-input").fill(BRIEF);
  await page.getByTestId("brief-submit").click();
  await expect(page.getByTestId("brief-result")).toBeVisible({ timeout: 120_000 });
  await expect(page).toHaveURL(/brief=[0-9a-f-]{36}/);
  const cards = page.getByTestId("direction");
  await expect(cards).toHaveCount(3);
  expect(await cards.evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.kind))).toEqual(["aligned", "variation", "experimental"]);
  // Local provider: every direction is labelled as the basic version, never as an AI result.
  expect(await cards.evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.source))).toEqual(["local", "local", "local"]);
  await expect(page.getByTestId("local-note")).toContainText("basic directions");
  await expect(page.getByTestId("source-claude")).toHaveCount(0);

  // E2: one recommendation, and a score per direction, highest for the aligned one.
  await expect(page.getByTestId("recommended-mark")).toHaveCount(1);
  await expect(cards.first()).toHaveAttribute("data-recommended", "true");
  const scores = (await cards.getByTestId("fit-score").allInnerTexts()).map((t) => parseInt(t, 10));
  expect(scores).toHaveLength(3);
  expect(scores[0]!).toBeGreaterThan(scores[1]!);
  expect(scores[1]!).toBeGreaterThan(scores[2]!);
  // E3: reasons name real rules, the basis gives the counts, and the recommendation says what would change it.
  await expect(cards.first().locator("[data-testid=fit-reason][data-kind=follows]").first()).toContainText("Keeps your");
  await expect(cards.nth(2).locator("[data-testid=fit-reason][data-kind=departs]").first()).toContainText("Steps away from your");
  await expect(cards.first().getByTestId("fit-basis")).toContainText(/Based on \d+ rules \(\d+ kept, 0 stepped away from\), 0 approvals and 0 rejections/);
  await expect(cards.first().getByTestId("would-change")).toContainText("Past approvals and rejections are not counted yet (0 of 6)");
  // E13 and E11: recommendations in four groups tied to a rule, shots with settings labelled as starting points.
  await expect(cards.first().getByTestId("direction-detail")).toBeVisible();
  await expect(cards.first().getByTestId("rec-group")).toHaveCount(4);
  await expect(cards.first().locator("[data-testid=rec-group][data-group=lighting] [data-testid=rec-basis]").first()).toContainText("From your rule");
  await expect(cards.first().getByTestId("shot")).toHaveCount(3);
  await expect(cards.first().getByTestId("shot-settings").first()).toContainText("Lens");
  await expect(cards.first().getByTestId("settings-note")).toContainText("starting points");
  await shot(page, "02-directions");

  // E10: three more, different from these; then push one further.
  await page.getByTestId("more-directions").click();
  await expect(cards).toHaveCount(6, { timeout: 120_000 });
  const names = await cards.getByTestId("direction-name").allInnerTexts();
  expect(new Set(names).size).toBe(6);
  await expect(page.getByTestId("recommended-mark")).toHaveCount(1);
  await cards.nth(1).getByTestId("push-direction").click();
  await expect(cards).toHaveCount(7, { timeout: 120_000 });
  await expect(cards.nth(6).getByTestId("direction-name")).toContainText("further");
  await expect(cards.nth(6)).toContainText("Pushed further");

  // The brief is saved: it is listed, and a reload shows the same seven.
  await page.reload();
  await expect(cards).toHaveCount(7);
  await expect(page.getByTestId("brief-row")).toHaveCount(1);
  await expect(page.getByTestId("brief-row")).toContainText("7 directions");

  // E12: a printable photoshoot brief.
  await cards.first().getByTestId("make-shoot-brief").click();
  await expect(page).toHaveURL(/director\/documents\/[0-9a-f-]{36}/, { timeout: 60_000 });
  const doc = page.getByTestId("director-document");
  await expect(doc).toHaveAttribute("data-kind", "shoot_brief");
  await expect(doc).toHaveAttribute("data-source", "local");
  await expect(page.getByTestId("doc-shot")).toHaveCount(3);
  await expect(page.getByTestId("doc-deliverables")).toContainText("1080×1350");
  await expect(page.getByTestId("doc-references")).toBeVisible();
  await expect(page.getByTestId("print-document")).toBeVisible();
  // Printing shows the document only: the shell is hidden.
  await page.emulateMedia({ media: "print" });
  await expect(page.getByTestId("document-title")).toBeVisible();
  await expect(page.getByTestId("print-document")).toBeHidden();
  await expect(page.getByRole("link", { name: "Library" }).first()).toBeHidden();
  await page.emulateMedia({ media: "screen" });
  await shot(page, "03-shoot-brief");
});

test("a direction becomes a campaign with copy lines and a storyboard, and gets a strategy", async () => {
  const { page, slug, wsId } = brand;
  await page.goto(`/w/${slug}/director`);
  await page.getByTestId("brief-row").click();
  const first = page.getByTestId("direction").first();
  await expect(first).toBeVisible();

  // No campaign yet: the strategy dialog says so instead of offering an empty list.
  await first.getByTestId("make-strategy").click();
  await expect(page.getByTestId("strategy-no-campaigns")).toBeVisible();
  await page.keyboard.press("Escape");

  // E17: the cost is stated before anything is created; none chosen means no credits.
  const balance = async () => (await db()<{ balance: number }[]>`select credits_balance as balance from workspaces where id = ${wsId}`)[0]!.balance;
  const before = await balance();
  await first.getByTestId("make-concept").click();
  await expect(page.getByTestId("concept-cost")).toContainText("Creating the campaign costs nothing");
  await page.getByTestId("concept-heroes").selectOption("2");
  await expect(page.getByTestId("concept-cost")).toContainText("This will use 2 credits");
  await expect(page.getByTestId("concept-submit")).toContainText("2 credits");
  await page.getByTestId("concept-heroes").selectOption("0");
  await page.getByTestId("concept-name").fill("Autumn candles");
  await page.getByTestId("concept-channels").getByLabel("Pinterest").check();
  await page.getByTestId("concept-submit").click();
  await expect(page).toHaveURL(/campaigns\/[0-9a-f-]{36}/, { timeout: 60_000 });
  campaignId = page.url().split("/campaigns/")[1]!.slice(0, 36);
  expect(await balance()).toBe(before);
  await expect(page.getByTestId("concept-panel")).toBeVisible();
  expect(await page.getByTestId("copy-line").count()).toBeGreaterThanOrEqual(1);
  expect(await page.getByTestId("storyboard-frame").count()).toBeGreaterThanOrEqual(3);
  // The size list is the chosen channels' (Instagram and Pinterest).
  await expect(page.getByTestId("campaign-export")).toContainText("Pinterest");
  await shot(page, "04-campaign-concept");

  // E14: a strategy attached to that campaign, linked from the campaign page.
  await page.goto(`/w/${slug}/director`);
  await page.getByTestId("brief-row").click();
  await page.getByTestId("direction").first().getByTestId("make-strategy").click();
  await page.getByTestId("strategy-submit").click();
  await expect(page).toHaveURL(/director\/documents\/[0-9a-f-]{36}/, { timeout: 60_000 });
  await expect(page.getByTestId("director-document")).toHaveAttribute("data-kind", "strategy");
  await expect(page.getByTestId("document-campaign")).toHaveText("Autumn candles");
  expect(await page.getByTestId("doc-pillar").count()).toBeGreaterThanOrEqual(2);
  // The basic version does not invent an audience.
  await expect(page.getByTestId("doc-audience")).toContainText("Not stated in the brief");
  await expect(page.getByTestId("doc-formats")).toContainText("Instagram");
  await expect(page.getByTestId("doc-success")).toContainText("proposals");
  await shot(page, "05-strategy");
  await page.getByTestId("document-campaign").click();
  await expect(page.getByTestId("campaign-strategy-link")).toBeVisible();
});

test("on a campaign: review as a set, rejection risk with its low-data state and outcome, and a headline on exact-size exports", async () => {
  const { page, slug, wsId } = brand;
  // Six options through the normal pipeline (local image provider), all picked as favourites.
  const gen = await page.request.post(`/api/campaigns/${campaignId}`, { data: { action: "generate", count: 6 } });
  expect([200, 202]).toContain(gen.status());
  await expect.poll(async () => (await db()<{ status: string }[]>`select status from generations where campaign_id = ${campaignId}`)[0]?.status, { timeout: 180_000, intervals: [1500] }).toBe("done");
  const [g] = await db()<{ output_asset_ids: string[] }[]>`select output_asset_ids from generations where campaign_id = ${campaignId}`;
  const outs = g!.output_asset_ids;

  await page.goto(`/w/${slug}/campaigns/${campaignId}`);
  // Fewer than four favourites: the review explains what it needs for the risk check, and reviews all options as the set.
  await expect(page.getByTestId("risk-run")).toBeDisabled();
  const fav = await page.request.post(`/api/campaigns/${campaignId}`, { data: { action: "favorites", asset_ids: outs } });
  expect(fav.status()).toBe(200);
  await page.reload();

  // E4
  await page.getByTestId("set-review-run").click();
  const review = page.getByTestId("set-review-result");
  await expect(review).toBeVisible({ timeout: 60_000 });
  await expect(review).toHaveAttribute("data-source", "local");
  await expect(review.getByTestId("source-local")).toBeVisible();
  await expect(review).toContainText("6 images · judged on");
  await expect(page.getByTestId("set-review-summary")).toContainText(/All 6 images sit together|of 6 images? breaks? the set/);
  // It is saved: a reload shows it without running again.
  await page.reload();
  await expect(page.getByTestId("set-review-result")).toBeVisible();

  // E6: nothing on record yet, so it says so with the counts instead of guessing.
  await page.getByTestId("risk-run").click();
  await expect(page.getByTestId("risk-low-data")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("risk-low-data")).toContainText("Not enough history");
  await expect(page.getByTestId("risk-low-data")).toContainText("needs 8 with 3");
  await expect(page.getByTestId("risk-flag")).toHaveCount(0);
  const stored = await db()<{ risk: string | null }[]>`select risk from director_predictions where campaign_id = ${campaignId}`;
  expect(stored).toHaveLength(6);
  expect(stored.every((s) => s.risk === null)).toBe(true);

  // With a record of decisions (ten on the library images, four of them rejections) flags appear, each with its counts.
  const library = await db()<{ id: string }[]>`select id from assets where workspace_id = ${wsId} and generation_id is null and status = 'active' order by created_at limit 10`;
  for (const [i, a] of library.entries()) {
    await db()`insert into creative_decisions (workspace_id, asset_id, decision, reason, actor_kind, actor_user_id, actor_name)
      values (${wsId}, ${a.id}, ${i < 4 ? "rejected" : "approved"}, ${i < 4 ? (i < 2 ? "Too dark for us" : "Far too dark, cannot see it") : null}, 'team', ${userId}, 'E2E')`;
  }
  await page.getByTestId("risk-run").click();
  await expect(page.getByTestId("risk-flag")).toHaveCount(6, { timeout: 60_000 });
  await expect(page.getByTestId("risk-flag").first()).toContainText(/\d of the \d most similar past images were rejected \(4 rejections in 10 decisions overall\)/);
  await page.getByTestId("risk-inspect").first().click();
  await expect(page.getByTestId("risk-evidence")).toContainText("10 (6 approved, 4 rejected)");
  await expect(page.getByTestId("risk-outcome").first()).toHaveText("No decision recorded yet");
  // What then happened is recorded against the prediction.
  await db()`insert into creative_decisions (workspace_id, asset_id, campaign_id, decision, reason, actor_kind, actor_user_id, actor_name)
    values (${wsId}, ${outs[0]!}, ${campaignId}, 'rejected', 'Too dark again', 'team', ${userId}, 'E2E')`;
  await page.reload();
  await expect(page.locator("[data-testid=risk-outcome]", { hasText: "Then rejected" })).toHaveCount(1);
  await expect(page.getByTestId("risk-record")).toBeVisible();
  const [resolved] = await db()<{ outcome: string }[]>`select outcome from director_predictions where campaign_id = ${campaignId} and asset_id = ${outs[0]!} order by created_at desc limit 1`;
  expect(resolved!.outcome).toBe("rejected");
  await shot(page, "06-campaign-review-risk");

  // E17 + export guarantees: a copy line set as the headline; every file at its exact size, named with the Atelier id.
  await page.getByTestId("copy-line").first().check();
  await expect(page.getByTestId("copy-line-note")).toContainText("will set this line over every file");
  await page.request.post(`/api/campaigns/${campaignId}`, { data: { action: "favorites", asset_ids: outs.slice(0, 2) } });
  await page.reload();
  await page.getByTestId("copy-line").first().check();
  await page.getByTestId("campaign-export-btn").click();
  await expect(page.getByTestId("export-done")).toBeVisible({ timeout: 120_000 });
  const [ex] = await db()<{ options: { overlay: { text?: string } | null }; files: { subject_visible: boolean }[] }[]>`select options, files from exports where campaign_id = ${campaignId} order by created_at desc limit 1`;
  expect((ex!.options.overlay?.text ?? "").length).toBeGreaterThan(2);
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("download-export").click()]);
  const zip = await JSZip.loadAsync(await readFile((await download.path())!));
  const files = Object.values(zip.files).filter((f) => !f.dir);
  expect(files).toHaveLength(8); // 2 images × (Instagram's three sizes + the Pinterest pin)
  for (const f of files) {
    const m = f.name.match(/_(\d+)x(\d+)\.(jpg|png|webp)$/);
    expect(m, f.name).not.toBeNull();
    const meta = await sharp(await f.async("nodebuffer")).metadata();
    expect([meta.width, meta.height], f.name).toEqual([Number(m![1]), Number(m![2])]);
    expect(f.name, "carries the Atelier creative id").toMatch(/_atl-[0-9a-f]{8}_/);
  }
});

test("the export dialog suggests at most three fixes and never blocks the export", async () => {
  const { page, slug } = brand;
  await page.goto(`/w/${slug}/library`);
  const card = page.getByTestId("asset-card").first();
  await card.hover();
  await card.getByRole("button", { name: "Select" }).click();
  await page.getByTestId("bulk-export").click();
  await expect(page.getByTestId("export-check")).toBeVisible();
  await page.locator("#ex-fit").selectOption("crop");
  await page.fill("#ex-text", "An autumn headline that is far too long to fit across the smaller sizes we chose");
  const tips = page.getByTestId("export-suggestion");
  await expect(page.locator("[data-testid=export-suggestion][data-kind=legibility]").first()).toContainText("The headline is too long", { timeout: 30_000 });
  expect(await tips.count()).toBeLessThanOrEqual(3);
  await expect(page.getByTestId("export-check")).toContainText("The export runs either way");
  await expect(page.getByTestId("start-export")).toBeEnabled();
  // A fix is one click and changes the setting it names.
  const fix = page.getByTestId("export-fix").first();
  const label = await fix.innerText();
  await fix.click();
  if (/Smart fit/.test(label)) await expect(page.locator("#ex-fit")).toHaveValue("smart");
  else await expect(page.getByLabel("Text position")).toHaveValue(/top|center|bottom/);
  // Shortening the headline clears the legibility warning.
  await page.fill("#ex-text", "Autumn");
  await expect(page.locator("[data-testid=export-suggestion][data-kind=legibility]", { hasText: "too long" })).toHaveCount(0, { timeout: 30_000 });
  await shot(page, "07-export-check");
  await page.keyboard.press("Escape");
});

test("patterns, rejection reasons and a rule added from them; what is moving says when it cannot tell", async () => {
  const { page, slug, wsId } = brand;
  await page.goto(`/w/${slug}/director/insights`);
  // E15: honest either way, with the count.
  await expect(page.getByTestId("patterns-headline")).toContainText(/of your last \d+|No strong repetition in your last \d+|Not enough yet/);
  // E7: the four "too dark" reasons (and the one on the campaign image) group under Light with a rule to add.
  await expect(page.getByTestId("rejections-headline")).toContainText("5 rejections, 5 with a reason");
  const light = page.getByTestId("rejection-group").first();
  await expect(light).toContainText("Light");
  await expect(light).toContainText("5 of 5");
  await expect(light.getByTestId("suggested-rule")).toContainText("Never leave the subject dark or underlit");
  await expect(page.getByTestId("rejections").getByTestId("source-local")).toBeVisible();
  await light.getByTestId("add-rule").click();
  await expect(light.getByTestId("rule-added")).toBeVisible({ timeout: 30_000 });
  const taste = (await (await page.request.get(`/api/taste?workspace_id=${wsId}`)).json()) as { active: { dimensions: { lighting: { rules: string[] } } } };
  expect(taste.active.dimensions.lighting.rules).toContain("Never leave the subject dark or underlit");
  // E16: every save is recent in a new workspace, so there is no "before" to compare with, and it says so.
  await expect(page.getByTestId("trends-headline")).toHaveText("Not enough saves to see a movement yet.");
  await expect(page.getByTestId("trends-note")).toContainText("needs 8 and 8");
  await expect(page.getByTestId("trends-scope")).toContainText("makes no claim about trends outside your own library");
  await shot(page, "08-insights");
});

test("designer against client: side by side, the points to settle, and the same points on a brief; the panel knows its context", async () => {
  const { page, slug, wsId } = brand;
  // One profile: the page explains what is needed.
  await page.goto(`/w/${slug}/director/compare`);
  await expect(page.getByText("One profile so far")).toBeVisible();

  // A client profile starts as a copy of the brand's, then gets the client's own rules.
  const tracks = (await (await page.request.get(`/api/taste/tracks?workspace_id=${wsId}`)).json()) as { tracks: { id: string; is_default: boolean }[] };
  const created = await page.request.post("/api/taste/tracks", { data: { workspace_id: wsId, kind: "client", name: "Acme client", seed_from_track_id: tracks.tracks.find((t) => t.is_default)!.id } });
  expect(created.status()).toBe(201);
  clientTrack = ((await created.json()) as { track: { id: string } }).track.id;
  await addRule(page.request, wsId, "lighting", "Hard direct flash, crisp shadows", clientTrack);
  await addRule(page.request, wsId, "color", "Cool blue and grey tones", clientTrack);

  await page.reload();
  await expect(page.getByTestId("dc-result")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("dc-client")).toHaveValue(clientTrack);
  await expect(page.getByTestId("dc-dimension")).toHaveCount(6);
  await expect(page.getByTestId("dc-basis")).toContainText("no images are compared");
  const points = page.getByTestId("dc-point");
  expect(await points.count()).toBeGreaterThanOrEqual(2);
  await expect(page.getByTestId("dc-points")).toContainText("Agree the hardness of light before production");
  await expect(page.getByTestId("dc-points")).toContainText("Agree the colour temperature before production");
  await expect(page.locator("[data-testid=dc-dimension][data-dimension=lighting]")).toContainText(/\d contradictions?/);
  await shot(page, "09-compare");

  // The panel on the campaign knows the campaign, the profile and the client, and starts from the campaign's brief.
  await page.goto(`/w/${slug}/campaigns/${campaignId}`);
  await page.getByTestId("director-open").click();
  await expect(page.getByTestId("context-place")).toHaveAttribute("data-kind", "campaign");
  await expect(page.getByTestId("context-place")).toContainText("Autumn candles");
  await expect(page.getByTestId("context-profile")).toContainText(/\d+ rules/);
  await expect(page.getByTestId("context-clients")).toHaveText("Acme client");
  await expect(page.getByTestId("panel-brief")).toHaveValue(/autumn candle/i);
  await page.getByTestId("panel-client").selectOption(clientTrack);
  await page.getByTestId("panel-submit").click();
  await expect(page.getByTestId("panel-result")).toBeVisible({ timeout: 120_000 });
  await expect(page.getByTestId("panel-direction")).toHaveCount(3);
  await expect(page.locator("[data-testid=panel-direction][data-recommended=true]")).toHaveCount(1);
  await shot(page, "10-panel");
  // E9: the full view of that brief lists the points to settle with the client, and which directions take which side.
  await page.getByTestId("panel-open-full").click();
  await expect(page.getByTestId("brief-disagreements")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("brief-disagreements")).toContainText("Settle these with Acme client first");
  await expect(page.getByTestId("disagreement").first()).toContainText("before production");
  await expect(page.getByTestId("brief-disagreements")).toContainText(/takes (Brand|Acme client)'s side/);
  const [b] = await db()<{ context: { campaign_id?: string }; client_track_id: string }[]>`select context, client_track_id from director_briefs where workspace_id = ${wsId} order by created_at desc limit 1`;
  expect(b!.context.campaign_id).toBe(campaignId);
  expect(b!.client_track_id).toBe(clientTrack);
  await shot(page, "11-brief-with-client");
});

test("permissions: a viewer reads but cannot ask; an outsider gets nothing; narrow screens do not scroll sideways", async ({ browser }) => {
  const { page, slug, wsId } = brand;
  const email = uniqueEmail("director-viewer");
  const viewer = await (await newContext(browser)).newPage();
  await signIn(viewer, email);
  await viewer.waitForURL(/\/onboarding/);
  const [u] = await db()<{ id: string }[]>`select id from auth.users where email = ${email}`;
  const briefs = () => viewer.request.get(`/api/director/briefs?workspace_id=${wsId}`);
  // Not a member yet: the workspace does not exist for them.
  expect((await briefs()).status()).toBe(404);
  const [brief] = await db()<{ id: string }[]>`select id from director_briefs where workspace_id = ${wsId} limit 1`;
  expect((await viewer.request.get(`/api/director/briefs/${brief!.id}`)).status()).toBe(404);
  const [doc] = await db()<{ id: string }[]>`select id from director_documents where workspace_id = ${wsId} and kind = 'shoot_brief' limit 1`;
  expect((await viewer.request.get(`/api/director/documents/${doc!.id}`)).status()).toBe(404);

  await db()`insert into workspace_members (workspace_id, user_id, role) values (${wsId}, ${u!.id}, 'viewer')`;
  expect((await briefs()).status()).toBe(200);
  expect((await viewer.request.post("/api/director/briefs", { data: { workspace_id: wsId, brief: "A viewer should not be able to ask" } })).status()).toBe(403);
  expect((await viewer.request.post(`/api/director/briefs/${brief!.id}`, { data: { action: "more" } })).status()).toBe(403);
  expect((await viewer.request.post("/api/director/risk", { data: { workspace_id: wsId, campaign_id: campaignId } })).status()).toBe(403);
  await viewer.goto(`/w/${slug}/director?brief=${brief!.id}`);
  await expect(viewer.getByTestId("director-readonly")).toBeVisible();
  await expect(viewer.getByTestId("direction").first()).toBeVisible();
  await expect(viewer.getByTestId("push-direction")).toHaveCount(0);
  await expect(viewer.getByTestId("more-directions")).toHaveCount(0);

  for (const width of [768, 1024, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`/w/${slug}/director?brief=${brief!.id}`);
    await expect(page.getByTestId("direction").first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), `no sideways scroll at ${width}`).toBe(true);
    await shot(page, `12-director-${width}`);
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  expect(errors, "no console errors on the director's pages").toEqual([]);
});
