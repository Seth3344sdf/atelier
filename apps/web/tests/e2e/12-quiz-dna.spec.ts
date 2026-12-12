/**
 * Quiz and Taste DNA (T3): the anonymous 60-second quiz, the result page and its share cards,
 * claiming on sign-up, comparing and the guessing game, privacy controls, "Make something from
 * your taste", the recap and taste codes. Local providers only: nothing here costs money.
 */
import { mkdirSync } from "node:fs";
import sharp from "sharp";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { closeContexts, newBrand, newContext, signIn, uniqueEmail } from "./helpers";
import { db } from "./db";

const SHOTS = process.env.T3_SHOTS ?? "";
async function shot(page: Page, name: string, fullPage = true) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage });
}

type Pick = "left" | "right" | "neither" | "skip";
const tokenOf = (page: Page) => new URL(page.url()).pathname.split("/").pop()!;

/** Take the quiz from the opening screen to the result page. */
async function takeQuiz(page: Page, picks: (i: number) => Pick, opts: { path?: string; keyboardAt?: number } = {}): Promise<string> {
  await page.goto(opts.path ?? "/quiz");
  await page.getByTestId("quiz-start").click();
  for (let i = 0; i < 14; i++) {
    await expect(page.getByTestId("quiz-progress")).toHaveText(`${i + 1} of 14`);
    const p = picks(i);
    if (opts.keyboardAt === i && (p === "left" || p === "right")) await page.keyboard.press(p === "left" ? "ArrowLeft" : "ArrowRight");
    else await page.getByTestId(`quiz-${p}`).click();
  }
  await page.waitForURL(/\/dna\/[A-Za-z0-9_-]{22,}/);
  await expect(page.getByTestId("dna-result")).toBeVisible();
  return tokenOf(page);
}

async function anonymous(browser: Browser, viewport?: { width: number; height: number }): Promise<Page> {
  const ctx = await newContext(browser);
  const page = await ctx.newPage();
  if (viewport) await page.setViewportSize(viewport);
  return page;
}

test.describe.configure({ mode: "serial" });
test.afterAll(closeContexts);

let owner: Page;
let token: string;
const errors: string[] = [];
const email = uniqueEmail("dna");

test("the quiz works before registration and ends on a Taste DNA page", async ({ browser }) => {
  owner = await anonymous(browser);
  owner.on("pageerror", (e) => errors.push(e.message));
  // Playwright hides the text caret with an inline style while it takes a screenshot; when that lands before hydration React
  // reports an attribute mismatch that the app did not cause.
  owner.on("console", (m) => { if (m.type() === "error" && !/favicon|Failed to load resource|caret-color/.test(m.text())) errors.push(m.text()); });

  // The landing page offers the quiz, and the quiz needs no account.
  await owner.goto("/");
  await owner.getByTestId("landing-quiz-cta").click();
  await owner.waitForURL(/\/quiz/);
  await expect(owner.getByRole("heading", { name: /What do you keep choosing/ })).toBeVisible();
  await expect(owner.getByText("No account needed.")).toBeVisible();
  await shot(owner, "01-quiz-intro", false);

  await owner.getByTestId("quiz-start").click();
  await expect(owner.getByTestId("quiz-progress")).toHaveText("1 of 14");
  await expect(owner.getByTestId("quiz-timer")).toHaveText(/^0:0\d$/);
  await expect(owner.getByTestId("quiz-left").locator("img")).toHaveAttribute("src", /\/quiz\/q-\d{3}-s\.jpg/);
  await shot(owner, "02-quiz-pair", false);
  const first = [await owner.getByTestId("quiz-left").locator("img").getAttribute("src"), await owner.getByTestId("quiz-right").locator("img").getAttribute("src")];

  // Mouse, keyboard, "neither" and "skip" all move on; the timer never blocks.
  const seen = new Set<string>(first as string[]);
  const plan: Pick[] = ["left", "right", "neither", "left", "skip", "right", "left", "left", "right", "left", "right", "left", "left", "right"];
  for (let i = 0; i < 14; i++) {
    await expect(owner.getByTestId("quiz-progress")).toHaveText(`${i + 1} of 14`);
    for (const side of ["left", "right"] as const) {
      const src = (await owner.getByTestId(`quiz-${side}`).locator("img").getAttribute("src"))!;
      if (i > 0) { expect(seen.has(src), `image repeated: ${src}`).toBe(false); seen.add(src); }
    }
    const p = plan[i]!;
    if (i === 3) await owner.keyboard.press("ArrowLeft");
    else if (i === 5) await owner.keyboard.press("2");
    else await owner.getByTestId(`quiz-${p}`).click();
  }
  expect(seen.size).toBe(28);
  await owner.waitForURL(/\/dna\//);
  token = tokenOf(owner);
  expect(token.length).toBeGreaterThanOrEqual(22);

  // Stored without an account, with the model's guess recorded before each answer.
  const [s] = await db()<{ user_id: string | null; status: string; result_source: string }[]>`select user_id, status, result_source from quiz_sessions where token = ${token}`;
  expect(s).toMatchObject({ user_id: null, status: "complete", result_source: "local" });
  const answers = await db()<{ choice: string; predicted: string; holdout: boolean }[]>`
    select a.choice, a.predicted, a.holdout from quiz_answers a join quiz_sessions q on q.id = a.session_id where q.token = ${token} order by idx`;
  expect(answers.map((a) => a.choice)).toEqual(plan);
  expect(answers.filter((a) => a.holdout)).toHaveLength(4);
  expect(answers.every((a) => a.predicted === "left" || a.predicted === "right")).toBe(true);
});

test("the result page shows a name, description, palette, bars, type pairing and moodboard", async () => {
  await expect(owner.getByTestId("dna-name")).toHaveText(/^\S+( \S+){1,2}$/);
  const words = (await owner.getByTestId("dna-description").innerText()).trim().split(/\s+/).length;
  expect(words).toBeGreaterThanOrEqual(60);
  expect(words).toBeLessThanOrEqual(90);
  // A local write-up is labelled as one, never passed off as AI.
  await expect(owner.getByTestId("dna-source")).toContainText("not written by AI");

  const swatches = owner.getByTestId("dna-swatch");
  expect(await swatches.count()).toBeGreaterThanOrEqual(5);
  expect(await swatches.count()).toBeLessThanOrEqual(6);
  await owner.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await swatches.first().click();
  expect(await owner.evaluate(() => navigator.clipboard.readText())).toMatch(/^#[0-9A-F]{6}$/);

  await expect(owner.locator("[data-testid^=dna-bar-]")).toHaveCount(7);
  await expect(owner.getByTestId("dna-bar-warmth")).toContainText(/lean|Too few|Only \d of your pairs/);
  await expect(owner.getByTestId("dna-accuracy")).toContainText(/correctly predicted \d of your last \d check choices?|Not enough data/);
  await expect(owner.getByTestId("dna-type")).toContainText("Headlines");
  await expect(owner.getByTestId("dna-type")).toContainText("open-licence");
  const board = owner.getByTestId("dna-moodboard").locator("img");
  expect(await board.count()).toBeGreaterThanOrEqual(5);
  expect(await board.count()).toBeLessThanOrEqual(8); // plus the cover picture: 6 to 9 in all
  for (const img of await board.all()) await expect(img).toHaveAttribute("src", /^\/quiz\/q-\d{3}\.jpg$/);
  await expect(owner.getByTestId("dna-share")).toBeEnabled();
  await expect(owner.getByTestId("dna-download")).toHaveAttribute("href", /card\/story\?download=1/);
  await expect(owner.getByTestId("dna-create")).toBeVisible();
  await shot(owner, "03-result");

  // Link-only: not indexed.
  const html = await (await owner.request.get(`/dna/${token}`)).text();
  expect(html).toMatch(/<meta name="robots" content="noindex/);
  expect(html).toMatch(/property="og:image" content="[^"]+\/card\/link"/);
});

test("share cards render as PNG in story, portrait, square and link sizes", async () => {
  for (const [format, w, h] of [["story", 1080, 1920], ["portrait", 1080, 1350], ["square", 1080, 1080], ["link", 1200, 630]] as const) {
    const res = await owner.request.get(`/api/dna/${token}/card/${format}`);
    expect(res.status(), format).toBe(200);
    expect(res.headers()["content-type"]).toBe("image/png");
    expect(res.headers()["x-robots-tag"]).toBe("noindex");
    const meta = await sharp(await res.body()).metadata();
    expect([meta.width, meta.height]).toEqual([w, h]);
  }
  expect((await owner.request.get(`/api/dna/${token}/card/poster`)).status()).toBe(404);
  const download = await owner.request.get(`/api/dna/${token}/card/square?download=1`);
  expect(download.headers()["content-disposition"]).toContain("taste-dna-square.png");
  await expect(owner.getByTestId("dna-cards").locator("li")).toHaveCount(4);
});

test("works on a phone: the pair fits the screen and the result page has no sideways scroll", async ({ browser }) => {
  const phone = await anonymous(browser, { width: 390, height: 844 });
  await phone.goto("/quiz");
  await phone.getByTestId("quiz-start").click();
  await expect(phone.getByTestId("quiz-left")).toBeVisible();
  for (const id of ["quiz-left", "quiz-right", "quiz-neither", "quiz-skip"]) {
    const box = (await phone.getByTestId(id).boundingBox())!;
    expect(box.x, id).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width, id).toBeLessThanOrEqual(390);
    expect(box.y + box.height, id).toBeLessThanOrEqual(844);
  }
  await shot(phone, "04-phone-pair", false);
  await phone.goto(`/dna/${token}`);
  await expect(phone.getByTestId("dna-name")).toBeVisible();
  expect(await phone.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await shot(phone, "05-phone-result");
  // A visitor sees the result but none of the owner's controls.
  await expect(phone.getByTestId("dna-owner")).toHaveCount(0);
  await expect(phone.getByTestId("dna-compare-cta")).toBeVisible();
});

test("signing up afterwards claims the result and seeds a personal taste profile", async () => {
  await owner.goto(`/dna/${token}`);
  await expect(owner.getByTestId("dna-signup")).toHaveAttribute("href", `/login?next=${encodeURIComponent(`/dna/${token}?claim=1`)}`);
  await owner.getByTestId("dna-signup").click();
  await owner.fill("input[type=email]", email);
  await owner.click("button[type=submit]");
  await owner.goto((await owner.getByTestId("dev-magic-link").getAttribute("href"))!);
  await owner.waitForURL(new RegExp(`/dna/${token}`));
  await expect(owner.getByTestId("dna-claimed")).toBeVisible();

  const [s] = await db()<{ user_id: string; workspace_id: string; track_id: string; id: string }[]>`select id, user_id, workspace_id, track_id from quiz_sessions where token = ${token}`;
  expect(s!.user_id).toBeTruthy();
  const [track] = await db()<{ kind: string; owner_user_id: string }[]>`select kind, owner_user_id from taste_tracks where id = ${s!.track_id}`;
  expect(track).toMatchObject({ kind: "personal", owner_user_id: s!.user_id });
  const [version] = await db()<{ source: string; change_note: string }[]>`select source, change_note from taste_profiles where track_id = ${s!.track_id} and track_active`;
  expect(version!.source).toBe("seed");
  expect(version!.change_note).toContain("taste quiz");
  // 14 answers: 4 held out, 1 skipped; "neither" rejects both. Signals come from the learning pairs only.
  const signals = await db()<{ kind: string; n: number }[]>`select kind, count(*)::int as n from taste_signals where track_id = ${s!.track_id} and source = 'quiz' group by kind`;
  const held = await db()<{ choice: string }[]>`select choice from quiz_answers where session_id = ${s!.id} and holdout`;
  const learned = await db()<{ choice: string }[]>`select choice from quiz_answers where session_id = ${s!.id} and not holdout`;
  const picks = learned.filter((a) => a.choice === "left" || a.choice === "right").length;
  const neither = learned.filter((a) => a.choice === "neither").length;
  expect(signals.find((x) => x.kind === "quiz_pick")?.n ?? 0).toBe(picks);
  expect(signals.find((x) => x.kind === "quiz_reject")?.n ?? 0).toBe(picks + neither * 2);
  const [preds] = await db()<{ n: number }[]>`select count(*)::int as n from taste_predictions where track_id = ${s!.track_id} and context = 'quiz_pair' and chosen_id is not null`;
  expect(preds!.n).toBe(held.filter((a) => a.choice === "left" || a.choice === "right").length);
  // Brand taste is untouched.
  const [brandVersions] = await db()<{ n: number }[]>`select count(*)::int as n from taste_profiles p join taste_tracks t on t.id = p.track_id where t.workspace_id = ${s!.workspace_id} and t.is_default`;
  expect(brandVersions!.n).toBe(0);
});

test("the moodboard opens as a board of credited public-domain images", async () => {
  await owner.getByTestId("dna-open-board").click();
  const href = (await owner.getByTestId("dna-board-link").getAttribute("href", { timeout: 120_000 }))!;
  const boardId = href.split("/").pop()!;
  const rows = await db()<{ origin: string; license: string; source_page_url: string; attribution_text: string; allow_ai_training: boolean }[]>`
    select a.origin, a.license, a.source_page_url, a.attribution_text, a.allow_ai_training from board_items i join assets a on a.id = i.asset_id where i.board_id = ${boardId}`;
  expect(rows.length).toBeGreaterThanOrEqual(6);
  for (const r of rows) {
    expect(r).toMatchObject({ origin: "template", license: "cc0", allow_ai_training: false });
    expect(r.source_page_url).toContain("commons.wikimedia.org");
    expect(r.attribution_text).toMatch(/Wikimedia Commons/);
  }
});

test("compare with a friend: both get a comparison with a percentage and an explanation", async ({ browser }) => {
  const link = await owner.getByTestId("dna-compare-link").inputValue();
  expect(link).toContain(`/quiz?vs=${token}`);
  const friend = await anonymous(browser);
  // The friend picks the opposite way.
  await friend.goto(`/quiz?vs=${token}`);
  await expect(friend.getByRole("heading", { name: /Two eyes/ })).toBeVisible();
  const friendToken = await takeQuiz(friend, (i) => (["right", "left", "right", "right", "left", "left", "right", "right", "left", "right", "left", "right", "right", "left"] as const)[i]!, { path: `/quiz?vs=${token}` });
  expect(friendToken).not.toBe(token);
  const [f] = await db()<{ compare_token: string }[]>`select compare_token from quiz_sessions where token = ${friendToken}`;
  expect(f!.compare_token).toBeTruthy();

  await owner.reload();
  await owner.getByTestId("dna-comparisons").getByRole("link", { name: "See the comparison" }).click();
  await owner.waitForURL(new RegExp(`/dna/vs/${f!.compare_token}`));
  await expect(owner.getByTestId("dna-compare-percent")).toHaveText(/^\d{1,3}%$/);
  // The explanation is one of three sentence forms; the shortest real one ("You both lean warm.") is under 20 characters.
  await expect(owner.getByTestId("dna-compare-summary")).toHaveText(/You both lean \w|You part ways on \w|Neither of you leaned/);
  await expect(owner.getByText("Where you agree")).toBeVisible();
  await expect(owner.getByText("Where you differ")).toBeVisible();
  await shot(owner, "06-compare");
  // The friend can open the same page.
  await friend.goto(`/dna/vs/${f!.compare_token}`);
  await expect(friend.getByTestId("dna-compare")).toBeVisible();
  // A dead comparison link says so on the quiz screen instead of failing silently.
  await friend.goto("/quiz?vs=AAAAAAAAAAAAAAAAAAAAAAAAAAAA");
  await expect(friend.getByText("That comparison link is no longer available")).toBeVisible();
});

test("guess my picks: a friend guesses, gets a score and the reveals; the owner sees the round", async ({ browser }) => {
  await owner.goto(`/dna/${token}`);
  await owner.getByTestId("dna-challenge-on").click();
  const link = await owner.getByTestId("dna-challenge-link").inputValue();
  const friend = await anonymous(browser);
  await friend.goto(link);
  const total = Number(((await friend.getByTestId("guess-progress").textContent()) ?? "").split(" of ")[1]);
  expect(total).toBeGreaterThanOrEqual(8);
  for (let i = 0; i < total; i++) {
    await expect(friend.getByTestId("guess-progress")).toHaveText(`${i + 1} of ${total}`);
    await friend.getByTestId(i % 2 ? "guess-left" : "guess-right").click();
  }
  await expect(friend.getByTestId("guess-score")).toHaveText(new RegExp(`^\\d+ of ${total}$`));
  await expect(friend.getByTestId("guess-reveal")).toHaveCount(total);
  await shot(friend, "07-guess-result");
  await owner.reload();
  await expect(owner.getByTestId("dna-guess-rounds")).toContainText(`of ${total}`);
  // Switching the game off kills the link.
  await owner.getByTestId("dna-challenge-off").click();
  await expect(owner.getByTestId("dna-challenge-on")).toBeVisible();
  await friend.goto(link);
  await expect(friend.getByTestId("dna-unavailable")).toBeVisible();
});

test("privacy controls: private, switched off, back on", async ({ browser }) => {
  const visitor = await anonymous(browser);
  await visitor.goto(`/dna/${token}`);
  await expect(visitor.getByTestId("dna-result")).toBeVisible();

  await owner.getByTestId("dna-visibility-private").click();
  await expect(owner.getByTestId("dna-visibility-note")).toContainText("Private");
  await expect(owner.getByTestId("dna-share")).toBeDisabled();
  await visitor.reload();
  await expect(visitor.getByTestId("dna-unavailable")).toBeVisible();
  expect((await visitor.request.get(`/api/dna/${token}/card/link`)).status()).toBe(404);
  expect((await owner.request.get(`/api/dna/${token}/card/link`)).status()).toBe(200); // the owner still can

  await owner.getByTestId("dna-visibility-off").click();
  await expect(owner.getByTestId("dna-visibility-note")).toContainText("Switched off");
  expect((await owner.request.get(`/api/dna/${token}/card/link`)).status()).toBe(404);
  await visitor.goto(`/share/${token}`); // the alias obeys the same rule
  await expect(visitor.getByTestId("dna-unavailable")).toBeVisible();

  await owner.getByTestId("dna-visibility-link").click();
  await expect(owner.getByTestId("dna-visibility-note")).toHaveCount(0);
  await visitor.goto(`/share/${token}`);
  await expect(visitor.getByTestId("dna-result")).toBeVisible();
  // A visitor cannot change or delete someone else's result.
  expect((await visitor.request.patch(`/api/dna/${token}`, { data: { visibility: "off" } })).status()).toBe(403);
  expect((await visitor.request.delete(`/api/dna/${token}`)).status()).toBe(403);
  expect((await visitor.request.post(`/api/dna/${token}/challenge`, { data: { on: true } })).status()).toBe(403);
  // /taste-results brings the owner back to their newest result.
  await owner.goto("/taste-results");
  await owner.waitForURL(new RegExp(`/dna/${token}`));
});

test("make something from your taste: four drafts with the personal profile, a real masthead on covers", async () => {
  const [s] = await db()<{ workspace_id: string; track_id: string }[]>`select workspace_id, track_id from quiz_sessions where token = ${token}`;
  const [ws] = await db()<{ slug: string; credits_balance: number }[]>`select slug, credits_balance from workspaces where id = ${s!.workspace_id}`;
  await owner.goto(`/w/${ws!.slug}/dna`);
  await expect(owner.getByTestId("dna-hub-name")).toBeVisible();
  await shot(owner, "08-hub");
  await owner.getByTestId("dna-hub-make").click();
  await owner.waitForURL(/\/dna\/make/);
  await expect(owner.getByTestId("make-profile-note")).toContainText("personal taste profile");
  await expect(owner.locator("[data-testid^=make-kind-]")).toHaveCount(4);
  await owner.getByTestId("make-kind-cover").click();
  await owner.getByTestId("make-note").fill("a quiet winter issue");
  await expect(owner.getByTestId("make-cost")).toContainText(`4 drafts cost 2 credits. This workspace has ${ws!.credits_balance}.`);
  await expect(owner.getByTestId("make-cost")).toContainText("local placeholders, not AI images");
  await owner.getByTestId("make-start").click();
  await expect(owner.getByTestId("make-output")).toHaveCount(4, { timeout: 180_000 });
  await expect(owner.getByTestId("make-local")).toBeVisible();
  await expect(owner.getByTestId("make-cost")).toContainText(`has ${ws!.credits_balance - 2}.`);

  const [g] = await db()<{ prompt: string; num_outputs: number; credits_used: number; params: { taste_track_id: string; quality: string }; taste_profile_id: string; output_asset_ids: string[] }[]>`
    select prompt, num_outputs, credits_used, params, taste_profile_id, output_asset_ids from generations where workspace_id = ${s!.workspace_id} order by created_at desc limit 1`;
  expect(g).toMatchObject({ num_outputs: 4, credits_used: 2 });
  expect(g!.params).toMatchObject({ taste_track_id: s!.track_id, quality: "draft" });
  expect(g!.prompt).toContain("a quiet winter issue");
  expect(g!.prompt).toContain("No text, letters, logos or watermarks");

  // The masthead is type laid over the picture, and the download composes it on the server.
  await owner.getByTestId("make-masthead-input").fill("NORTH");
  await expect(owner.getByTestId("make-masthead").first()).toHaveText("NORTH");
  await shot(owner, "09-make-cover");
  const href = (await owner.getByTestId("make-cover-download").first().getAttribute("href"))!;
  expect(href).toContain("title=NORTH");
  const png = await owner.request.get(href);
  expect(png.status()).toBe(200);
  expect(png.headers()["content-type"]).toBe("image/png");
  expect(png.headers()["content-disposition"]).toContain("cover-north.png");
  const meta = await sharp(await png.body()).metadata();
  expect([meta.width, meta.height]).toEqual([1080, 1350]);
  // Only generated images can become covers, and only for members.
  const [other] = await db()<{ id: string }[]>`select id from assets where workspace_id = ${s!.workspace_id} and license = 'cc0' limit 1`;
  expect((await owner.request.get(`/api/dna/make/cover?asset=${other!.id}&title=X`)).status()).toBe(400);

  // The brand identity choice is a labelled starting point, made of two parts.
  await owner.getByTestId("make-kind-identity").click();
  await owner.getByTestId("make-start").click();
  await expect(owner.getByTestId("make-starting-point")).toContainText("A starting point, not a finished identity");
  await expect(owner.getByTestId("make-output")).toHaveCount(4, { timeout: 180_000 });
  await expect(owner.getByTestId("make-identity-sheet")).toContainText("Palette");
  await expect(owner.getByTestId("make-identity-sheet")).toContainText("for headlines");
  await shot(owner, "10-make-identity");
});

test("monthly recap and Wrapped use the workspace's own data, with an honest empty state", async () => {
  const [s] = await db()<{ workspace_id: string }[]>`select workspace_id from quiz_sessions where token = ${token}`;
  const [ws] = await db()<{ slug: string }[]>`select slug from workspaces where id = ${s!.workspace_id}`;
  const now = new Date();
  const month = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
  await owner.goto(`/w/${ws!.slug}/dna/recap?month=${month}`);
  await expect(owner.getByTestId("recap-figures")).toBeVisible();
  await expect(owner.getByTestId("recap-figures")).toContainText("made");
  expect(await owner.getByTestId("recap-colours").locator("li").count()).toBeGreaterThanOrEqual(3);
  await expect(owner.getByTestId("recap-card-note")).toContainText("your own, generated and public-domain images only");
  await expect(owner.getByTestId("recap-cards").locator("li")).toHaveCount(1);
  const card = await owner.request.get(`/api/dna/recap/card?workspace_id=${s!.workspace_id}&period=${month}&format=story`);
  expect(card.status()).toBe(200);
  expect((await sharp(await card.body()).metadata()).height).toBe(1920);
  await shot(owner, "11-recap");

  // A month with nothing in it says so and offers no card.
  await owner.goto(`/w/${ws!.slug}/dna/recap?month=2025-01`);
  await expect(owner.getByTestId("recap-empty")).toContainText("Not enough yet for a recap");
  expect((await owner.request.get(`/api/dna/recap/card?workspace_id=${s!.workspace_id}&period=2025-01`)).status()).toBe(400);

  await owner.goto(`/w/${ws!.slug}/dna/wrapped?year=${now.getUTCFullYear()}`);
  await expect(owner.getByTestId("recap-title")).toHaveText(String(now.getUTCFullYear()));
  const cards = await owner.getByTestId("recap-cards").locator("li").count();
  expect(cards).toBeGreaterThanOrEqual(5);
  expect(cards).toBeLessThanOrEqual(6);
  await shot(owner, "12-wrapped");
});

test("taste codes: created with consent, applied by another workspace as rules only, revoked with the copy removed", async ({ browser }) => {
  const [s] = await db()<{ workspace_id: string; track_id: string }[]>`select workspace_id, track_id from quiz_sessions where token = ${token}`;
  const [ws] = await db()<{ slug: string }[]>`select slug from workspaces where id = ${s!.workspace_id}`;
  await owner.goto(`/w/${ws!.slug}/dna`);
  await owner.getByTestId("code-track").selectOption(s!.track_id);
  await owner.getByTestId("code-label").fill("Ada");
  await expect(owner.getByTestId("code-create")).toBeDisabled(); // no consent, no code
  await owner.getByTestId("code-consent").check();
  await owner.getByTestId("code-create").click();
  const code = await owner.getByTestId("code-value").innerText();
  expect(code).toMatch(/^ATL-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  await expect(owner.getByTestId("code-row")).toHaveCount(1);
  await shot(owner, "13-codes");

  const other = await newBrand(browser, "dna-redeem");
  await other.page.goto(`/w/${other.slug}/dna`);
  await expect(other.page.getByTestId("dna-hub-empty")).toBeVisible();
  await other.page.getByTestId("code-redeem-input").fill("ATL-AAAA-BBBB-CCCC");
  await other.page.getByTestId("code-redeem").click();
  await expect(other.page.getByText(/That code is not valid/)).toBeVisible();
  await other.page.getByTestId("code-redeem-input").fill(code);
  await other.page.getByTestId("code-redeem").click();
  await expect(other.page.getByTestId("code-redeemed")).toContainText("From Ada");
  const [copy] = await db()<{ id: string; kind: string }[]>`select id, kind from taste_tracks where workspace_id = ${other.wsId} and name = 'From Ada'`;
  expect(copy!.kind).toBe("professional");
  const [v] = await db()<{ reference_asset_ids: string[]; has_centroid: boolean; has_grammar: boolean; style_brief: string }[]>`
    select reference_asset_ids, centroid_embedding is not null as has_centroid, grammar is not null as has_grammar, style_brief from taste_profiles where track_id = ${copy!.id}`;
  expect(v).toMatchObject({ reference_asset_ids: [], has_centroid: false, has_grammar: false });
  expect(v!.style_brief.length).toBeGreaterThan(50);
  const [assets] = await db()<{ n: number }[]>`select count(*)::int as n from assets where workspace_id = ${other.wsId}`;
  expect(assets!.n).toBe(0);

  await owner.reload();
  await expect(owner.getByTestId("code-row")).toContainText("1 copy made");
  await owner.getByTestId("code-revoke").click();
  await expect(owner.getByTestId("code-remove-copies")).toBeChecked();
  await owner.getByTestId("code-revoke-confirm").click();
  await expect(owner.getByTestId("code-row")).toContainText("Revoked");
  expect(await db()`select id from taste_tracks where id = ${copy!.id}`).toHaveLength(0);
});

test("onboarding offers the quiz, and a quiz taken while signed in is claimed as it finishes", async ({ browser }) => {
  const brand = await newBrand(browser, "dna-onboard");
  await expect(brand.page.getByTestId("onboarding-quiz-offer")).toBeVisible();
  await brand.page.getByTestId("onboarding-quiz-offer").getByRole("link").click();
  await brand.page.waitForURL(/\/quiz\?from=onboarding/);
  const t = await takeQuiz(brand.page, (i) => (i % 3 === 0 ? "right" : "left"), { path: "/quiz?from=onboarding", keyboardAt: 2 });
  await expect(brand.page.getByTestId("dna-claimed")).toBeVisible();
  await expect(brand.page.getByTestId("dna-continue-onboarding")).toHaveAttribute("href", "/onboarding");
  const [s] = await db()<{ workspace_id: string; track_id: string | null }[]>`select workspace_id, track_id from quiz_sessions where token = ${t}`;
  expect(s!.workspace_id).toBe(brand.wsId);
  expect(s!.track_id).toBeTruthy();
  // Deleting the result removes its page.
  await brand.page.getByTestId("dna-delete").click();
  await brand.page.getByTestId("dna-delete-confirm").click();
  await brand.page.waitForURL(/\/quiz$/);
  expect(await db()`select id from quiz_sessions where token = ${t}`).toHaveLength(0);
  const gone = await brand.page.request.get(`/dna/${t}`);
  expect(await gone.text()).toContain("This result is not available");
});

test("credits list every quiz image with its licence, and nothing errored in the browser", async ({ browser }) => {
  const page = await anonymous(browser);
  await page.goto("/credits");
  const items = page.getByTestId("credits-quiz").locator("li");
  expect(await items.count()).toBeGreaterThanOrEqual(60);
  await expect(items.first()).toContainText(/Public domain|CC0/);
  await expect(items.first().getByRole("link", { name: "Wikimedia Commons" })).toHaveAttribute("href", /commons\.wikimedia\.org/);
  await signIn(page, email); // the account from the claim test still signs in
  expect(errors).toEqual([]);
});
