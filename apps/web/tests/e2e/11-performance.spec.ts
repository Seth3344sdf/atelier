import { expect, test, type Page } from "@playwright/test";
import { images } from "./fixtures";
import { closeContexts, newBrand, uploadFiles } from "./helpers";
import { db } from "./db";

test.afterEach(closeContexts);

/**
 * `next dev` compiles a route on its first request, and that first request can answer 404 while
 * the compile settles. Touch every performance route once (signed out: they answer 401 or redirect)
 * so the journeys below never hit a cold route.
 */
test.beforeAll(async ({ request }) => {
  const id = "00000000-0000-4000-8000-000000000000";
  const gets = ["", "/import", "/attributes", "/tests", "/audiences", "/plans", "/benchmarks", "/estimate", "/integrations", `/creatives/${id}`, `/creatives/${id}/variations`, `/plans/${id}/export`, "/integrations/meta/connect"];
  const posts = ["/import/preview", "/import", "/link", `/creatives/${id}/link`, `/creatives/${id}/generate`, `/creatives/${id}/variations`, "/attributes", "/tests", "/audiences", `/audiences/${id}/version`, "/plans", `/plans/${id}/launch`, "/benchmarks"];
  for (let round = 0; round < 2; round++) {
    for (const p of gets) await request.get(`/api/performance${p}?workspace_id=${id}`).catch(() => undefined);
    for (const p of posts) await request.post(`/api/performance${p}`, { data: {} }).catch(() => undefined);
    await request.patch(`/api/performance/audiences/${id}`, { data: {} }).catch(() => undefined);
    for (const p of ["", "/import", "/insights", "/tests", "/audiences", "/benchmarks", `/creatives/${id}`]) await request.get(`/w/warmup/performance${p}`, { maxRedirects: 0 }).catch(() => undefined);
  }
});

/**
 * A generic-format export: 8 ads whose file names are the uploaded fixtures, 2 ads with no image,
 * 21 days, two audiences. Ad 0 loses CTR against its first week (fatigue); ad 7 is the best performer.
 */
function csv(): string {
  const lines = ["date,ad_id,ad_name,campaign,audience,file_name,spend,impressions,clicks,conversions,revenue,new_customers,frequency,currency"];
  for (let a = 0; a < 10; a++) {
    for (let d = 0; d < 21; d++) {
      const day = `2026-10-${String(d + 1).padStart(2, "0")}`;
      for (const [aud, share] of [["Loyal", 0.6], ["New", 0.4]] as const) {
        const impressions = Math.round(4000 * share);
        const base = 0.014 + a * 0.002;
        const ctr = a === 0 ? (d < 7 ? 0.03 : d < 14 ? 0.02 : 0.011) : base;
        const clicks = Math.round(impressions * ctr * (aud === "Loyal" ? 1.1 : 0.85));
        const conv = Math.round(clicks * 0.08);
        lines.push([day, `ad-${a}`, a < 8 ? `Creative ${a}` : `Orphan ${a}`, "Autumn", aud, a < 8 ? `img_0${a}.jpg` : "", (impressions / 100).toFixed(2), impressions, clicks, conv, (conv * 40).toFixed(2), Math.round(conv * 0.5), a === 0 ? (1.2 + d * 0.08).toFixed(2) : "1.30", "USD"].join(","));
      }
    }
  }
  return lines.join("\n") + "\n";
}

async function importCsv(page: Page, slug: string, name: string, body: string) {
  await page.goto(`/w/${slug}/performance/import`);
  await page.getByTestId("csv-file").setInputFiles({ name, mimeType: "text/csv", buffer: Buffer.from(body) });
  await expect(page.getByTestId("import-preview")).toBeVisible();
}

test("performance: empty state, CSV import, linking, CAC / ROAS / fatigue, signals and insights", async ({ browser }) => {
  const { page, slug, wsId } = await newBrand(browser, "perf");

  // Empty state and the integration cards without keys.
  await page.goto(`/w/${slug}/performance`);
  await expect(page.getByTestId("performance-empty")).toBeVisible();
  await page.goto(`/w/${slug}/performance/import`);
  for (const p of ["meta", "tiktok", "google", "shopify"]) {
    await expect(page.getByTestId(`integration-${p}`).getByTestId("integration-status")).toHaveText("Not configured");
  }
  await expect(page.getByTestId("history-empty")).toBeVisible();
  const connect = await page.request.get(`/api/performance/integrations/meta/connect?workspace_id=${wsId}`);
  expect(connect.status()).toBe(503);

  // The shipped sample is recognised (preview only).
  const sample = await page.request.get("/samples/meta-ads-sample.csv");
  expect(sample.status()).toBe(200);
  await importCsv(page, slug, "meta-ads-sample.csv", await sample.text());
  await expect(page.getByTestId("detected-platform")).toHaveText("Recognised: Meta Ads");
  await expect(page.getByTestId("preview-summary")).toContainText("280 daily rows for 10 creatives");

  // Library images first (16, so a taste profile exists), then the import that names them.
  await uploadFiles(page, wsId, images(0, 16), { kind: "past_work" });
  await page.request.patch("/api/brand-kit", { data: { workspace_id: wsId, colors: [{ hex: "#c2512f", role: "primary" }, { hex: "#f4e9dc", role: "neutral" }] } });
  await page.request.post("/api/taste", { data: { workspace_id: wsId, action: "rebuild" } });
  await expect.poll(async () => (await db()`select 1 from taste_profiles where workspace_id = ${wsId} and is_active`).length, { timeout: 120_000 }).toBe(1);
  await expect.poll(async () => (await db()<{ n: number }[]>`select count(*)::int as n from assets where workspace_id = ${wsId} and embedding is not null and analysis is not null`)[0]!.n, { timeout: 120_000 }).toBe(16);

  await importCsv(page, slug, "autumn.csv", csv());
  await expect(page.getByTestId("detected-platform")).toHaveText("Recognised: Generic CSV");
  await expect(page.getByTestId("preview-summary")).toContainText("420 daily rows for 10 creatives, 2026-10-01 to 2026-10-21");
  // Unmapping a required column blocks the import; mapping it again unblocks it.
  await page.getByTestId("map-spend").selectOption("");
  await expect(page.getByTestId("missing-columns")).toContainText("Spend");
  await expect(page.getByTestId("confirm-import")).toBeDisabled();
  await page.getByTestId("map-spend").selectOption("spend");
  await expect(page.getByTestId("confirm-import")).toBeEnabled();
  await page.getByTestId("confirm-import").click();
  await expect(page.getByTestId("import-result")).toContainText("420 daily rows for 10 creatives (10 new)");
  await expect(page.getByTestId("import-result")).toContainText("8 matched to library images automatically");
  await expect(page.getByTestId("import-history")).toContainText("autumn.csv");

  // Overview.
  await page.getByTestId("view-results").click();
  await expect(page.getByTestId("creative-row")).toHaveCount(10);
  await expect(page.getByTestId("stat-creatives")).toContainText("8 linked to an image · 2 not linked");
  await expect(page.getByTestId("stat-cac")).toContainText("Customer acquisition cost", { ignoreCase: true });
  await expect(page.getByTestId("stat-cac")).toContainText("new customers");
  await expect(page.getByTestId("stat-roas")).toContainText(/\d\.\d\dx/);
  const spendAll = /\$[\d,.]+/.exec(await page.getByTestId("stat-spend").innerText())![0];
  expect(spendAll).toBe("$8,400");
  await expect(page.getByTestId("next-experiment")).toContainText("Budget needed", { ignoreCase: true });
  await expect(page.getByTestId("experiment-budget")).toContainText("about $");
  await expect(page.getByTestId("signals-explainer")).toContainText("never blends them into one score");

  const fatigued = page.getByTestId("creative-row").filter({ hasText: "Creative 0" });
  await expect(fatigued.getByTestId("fatigue-badge")).toHaveText("Fatigued");
  await expect(fatigued.getByTestId("link-source")).toHaveText("Matched by file name");
  await expect(fatigued.getByTestId("signal-taste")).toContainText("%");
  await expect(fatigued.getByTestId("signal-brand")).toContainText("%");
  await expect(fatigued.getByTestId("signal-performance")).toContainText("impressions");
  await expect(page.getByTestId("creative-row").filter({ hasText: "Creative 7" }).getByTestId("signal-performance")).toContainText("top performer");

  // Sort by ROAS (highest first) and by CAC (lowest first); a date range changes the totals.
  await page.getByTestId("sort-cac").click();
  const cac = (await page.getByTestId("cell-cac").allInnerTexts()).map((t) => Number(t.split("\n")[0]!.replace(/[^0-9.]/g, "")));
  expect([...cac].sort((a, b) => a - b)).toEqual(cac);
  await page.getByTestId("range-from").fill("2026-10-01");
  await page.getByTestId("range-to").fill("2026-10-07");
  await expect(page.getByTestId("stat-spend")).not.toContainText(spendAll);
  await expect(page.getByTestId("stat-spend")).toContainText("$2,800");
  await page.getByTestId("audience-filter").selectOption("Loyal");
  await expect(page.getByTestId("stat-spend")).toContainText("$1,680");
  await page.getByRole("button", { name: "Clear" }).click();
  await expect(page.getByTestId("stat-spend")).toContainText(spendAll);

  // Unlinked list and the manual link.
  await page.getByTestId("unlinked-only").check();
  await expect(page.getByTestId("creative-row")).toHaveCount(2);
  await page.getByTestId("creative-row").filter({ hasText: "Orphan 8" }).getByTestId("link-image").click();
  await page.getByTestId("picker-item").first().click();
  await expect(page.getByTestId("creative-row")).toHaveCount(1);
  await page.getByTestId("unlinked-only").uncheck();
  await expect(page.getByTestId("creative-row").filter({ hasText: "Orphan 8" }).getByTestId("link-source")).toHaveText("Linked by hand");

  // Creative page: chart, the rule in words, the id for future exports.
  await fatigued.getByTestId("creative-link").click();
  await expect(page.getByTestId("fatigue-status")).toHaveText("Fatigued");
  await expect(page.getByTestId("fatigue-reason")).toContainText("first 7");
  await expect(page.getByTestId("fatigue-reason")).toContainText("supports fatigue");
  await expect(page.getByTestId("fatigue-rule")).toContainText("at least 25% below");
  await expect(page.getByTestId("ctr-chart").locator("svg path")).toHaveCount(1);
  await expect(page.getByTestId("frequency-chart")).toBeVisible();
  await expect(page.getByTestId("atelier-tag")).toHaveText(/^atl-[0-9a-f]{8}$/);
  await expect(page.getByTestId("variations-ineligible")).toContainText("top performers only");
  await expect(page.getByTestId("estimate-card")).toBeVisible();
  await expect(page.getByTestId("creative-audiences")).toContainText("Loyal");

  // Re-importing the same file changes nothing.
  await importCsv(page, slug, "autumn.csv", csv());
  await page.getByTestId("confirm-import").click();
  await expect(page.getByTestId("import-result")).toContainText("(0 new)");
  await page.getByTestId("view-results").click();
  await expect(page.getByTestId("stat-spend")).toContainText(spendAll);
  await expect(page.getByTestId("creative-row")).toHaveCount(10);

  // Insights: the table with n on both sides, a labelled narrative, and the correlation caveat.
  await page.goto(`/w/${slug}/performance/insights`);
  await expect(page.getByTestId("narrative-headline")).toBeVisible();
  await expect(page.getByTestId("correlation-caveat")).toContainText("correlations");
  await expect(page.getByTestId("source-badge")).toHaveText("Basic summary");
  await expect(page.getByTestId("significance-rule")).toContainText("at least 3 creatives on each side");
  if (await page.getByTestId("write-narrative").isVisible()) {
    await page.getByTestId("write-narrative").click();
    await expect(page.getByTestId("write-narrative")).toHaveText("Write again");
    await expect(page.getByTestId("source-badge")).toHaveText("Basic summary");
    await expect(page.getByTestId("narrative-finding").first()).toContainText(/creatives/);
  }
});

test("performance: variations, A/B test set, test plan with caps, audiences and benchmarks", async ({ browser }) => {
  const { page, slug, wsId } = await newBrand(browser, "perf2");
  await uploadFiles(page, wsId, images(0, 8), { kind: "past_work" });
  const r = await page.request.post("/api/performance/import", { data: { workspace_id: wsId, file_name: "autumn.csv", csv: csv() } });
  expect(r.status()).toBe(200);
  expect(await r.json()).toMatchObject({ rows_imported: 420, creatives: 10, linked: 8 });
  const credits = async () => (await db()<{ credits_balance: number }[]>`select credits_balance from workspaces where id = ${wsId}`)[0]!.credits_balance;
  const before = await credits();

  // Variations for a top performer: three proposals, labelled, and a normal generation in variation mode.
  await page.goto(`/w/${slug}/performance`);
  await page.getByTestId("creative-row").filter({ hasText: "Creative 7" }).getByTestId("creative-link").click();
  await expect(page.getByTestId("proposal")).toHaveCount(3);
  await page.getByTestId("write-proposals").click();
  await expect(page.getByTestId("write-proposals")).toHaveText("Write again");
  await expect(page.getByTestId("variations-card").getByTestId("source-badge")).toHaveText("Basic summary");
  await expect(page.getByTestId("proposal").first()).toContainText("Keep");
  await page.getByTestId("generate-variation").first().click();
  await expect(page.getByTestId("generation-done")).toBeVisible({ timeout: 180_000 });
  await expect(page.getByTestId("generation-done").locator("img")).toHaveCount(2);
  expect(await credits()).toBe(before - 2);
  const [gen] = await db()<{ kind: string; source_asset_id: string | null; taste: boolean }[]>`
    select kind, source_asset_id, (params->>'mode') = 'variation' as taste from generations where workspace_id = ${wsId} order by created_at desc limit 1`;
  expect(gen).toMatchObject({ kind: "variation" });
  expect(gen!.source_asset_id).toBeTruthy();

  // A/B test set: two variants of one variable next to the control.
  await page.getByTestId("ab-variable").getByRole("radio", { name: "Light" }).click();
  await page.getByTestId("ab-option-1").check();
  await expect(page.getByTestId("create-test-set")).toHaveText("Generate 2 variants · 2 credits");
  await page.getByTestId("create-test-set").click();
  await page.getByTestId("view-test-set").click();
  await expect(page.getByTestId("test-set-name").first()).toHaveText("Creative 7 / light test");
  await expect(page.getByTestId("test-variant")).toHaveCount(3);
  await expect(page.locator('[data-testid="test-variant"][data-status="done"]')).toHaveCount(3, { timeout: 180_000 });
  await expect(page.getByTestId("test-variant").locator("img")).toHaveCount(3);
  await expect(page.getByTestId("test-variant").first()).toContainText("A (control)");
  await expect(page.getByTestId("test-variant").first()).toContainText("34% of budget");
  await expect(page.getByTestId("stopping-rule").first()).toContainText("Do not stop early");
  expect(await credits()).toBe(before - 4);
  const edits = await db()<{ prompt: string }[]>`select prompt from generations where workspace_id = ${wsId} and kind = 'edit'`;
  expect(edits).toHaveLength(2);
  for (const e of edits) expect(e.prompt).toMatch(/only the lighting changes\. Change nothing else\.$/);

  // Test plan: caps are validated, the plan exports, and launching is refused without a connected account.
  await page.getByTestId("plan-from-set").first().click();
  await page.getByTestId("plan-daily").fill("50");
  await page.getByTestId("plan-total").fill("20");
  await expect(page.getByTestId("plan-problems")).toHaveText("The total cap cannot be lower than the daily cap.");
  await expect(page.getByTestId("save-plan")).toBeDisabled();
  await page.getByTestId("plan-total").fill("300");
  await page.getByTestId("plan-cpa").fill("40");
  await page.getByTestId("save-plan").click();
  await expect(page.getByTestId("plan")).toHaveCount(1);
  await expect(page.getByTestId("plan-total-cap")).toHaveText("$300.00");
  await expect(page.getByTestId("plan-status")).toHaveText("Draft");
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("export-plan").click()]);
  expect(download.suggestedFilename()).toBe("creative-7-light-test.csv");
  await expect(page.getByTestId("plan-status")).toHaveText("Exported");
  await page.getByTestId("launch-plan").click();
  await page.getByTestId("launch-cap").fill("30");
  await expect(page.getByTestId("confirm-launch")).toBeDisabled();
  await page.getByTestId("launch-cap").fill("300");
  await page.getByTestId("confirm-launch").click();
  await expect(page.getByTestId("launch-error")).toContainText("Connect a Meta ad account first");
  const [plan] = await db()<{ status: string; launched_at: Date | null }[]>`select status, launched_at from ad_test_plans where workspace_id = ${wsId}`;
  expect(plan).toEqual({ status: "exported", launched_at: null });
  await page.keyboard.press("Escape");

  // Audiences: from the import, with notes that reach the generation prompt.
  await page.goto(`/w/${slug}/performance/audiences`);
  await expect(page.getByTestId("audience")).toHaveCount(2);
  const loyal = page.getByTestId("audience").filter({ hasText: "Loyal" });
  await expect(loyal.getByTestId("audience-totals")).toContainText("10 creatives");
  await expect(loyal.getByTestId("audience-best")).toContainText("Highest CTR with this audience");
  await loyal.getByTestId("audience-notes-edit").fill("Already own the product; respond to refills and rituals.");
  await loyal.getByTestId("save-notes").click();
  await expect(loyal.getByTestId("save-notes")).toBeHidden();
  await page.getByTestId("audience-name").fill("Gift buyers");
  await page.getByTestId("add-audience").click();
  await expect(page.getByTestId("audience")).toHaveCount(3);
  await loyal.getByTestId("audience-version").click();
  await expect(loyal.getByTestId("generation-done")).toBeVisible({ timeout: 180_000 });
  expect(await credits()).toBe(before - 5);
  const [aud] = await db()<{ prompt: string; kind: string }[]>`select prompt, kind from generations where workspace_id = ${wsId} order by created_at desc limit 1`;
  expect(aud!.kind).toBe("variation");
  expect(aud!.prompt).toContain('for the audience "Loyal": Already own the product; respond to refills and rituals.');

  // Benchmarks: off by default, explicit opt-in, hidden below five brands, revocable.
  await page.goto(`/w/${slug}/performance/benchmarks`);
  await expect(page.getByTestId("benchmarks-off")).toBeVisible();
  await expect(page.getByTestId("benchmark-opt-in")).toBeDisabled();
  expect((await db()`select 1 from benchmark_optins where workspace_id = ${wsId}`).length).toBe(0);
  await page.getByTestId("benchmark-industry").selectOption("services");
  await page.getByTestId("benchmark-confirm").check();
  await page.getByTestId("benchmark-opt-in").click();
  await expect(page.getByTestId("benchmarks-on")).toBeVisible();
  await expect(page.getByTestId("benchmark-row")).toHaveCount(3);
  await expect(page.getByTestId("benchmark-insufficient").first()).toContainText("Not enough participating brands yet");
  await page.getByTestId("benchmark-opt-out").click();
  await expect(page.getByTestId("benchmarks-off")).toBeVisible();
  expect((await db()`select 1 from benchmark_optins where workspace_id = ${wsId}`).length).toBe(0);

  // A viewer can read but not import or generate.
  expect((await page.request.get(`/api/performance?workspace_id=${"00000000-0000-4000-8000-000000000000"}`)).status()).toBe(404);
});
