import { expect, test } from "@playwright/test";
import { IMAGE_HOST } from "./fixtures";
import { db } from "./db";
import { ADMIN_EMAIL, closeContexts, newBrand, newContext, signIn, uniqueEmail } from "./helpers";

test.afterEach(closeContexts);

test("DMCA: public notice → admin removes the saved image → the saver gets a strike and an email", async ({ browser }) => {
  const saver = await newBrand(browser, "saver");
  const { token } = (await (await saver.page.request.post("/api/extension/auth", { data: { label: "e2e" } })).json()) as { token: string };
  const imageUrl = `${IMAGE_HOST}/img_70.jpg`;
  const saved = await saver.page.request.post("/api/extension/save", {
    headers: { Authorization: `Bearer ${token}` },
    data: { workspace_id: saver.wsId, image_url: imageUrl, page_url: "https://pirate.example/gallery" },
  });
  expect(saved.status()).toBe(201);
  const { id: assetId } = (await saved.json()) as { id: string };

  // A rights holder files a notice on the public page (no account).
  const complainant = uniqueEmail("rights");
  const pub = await (await newContext(browser)).newPage();
  await pub.goto("/copyright");
  await pub.fill("#name", "Rights Holder");
  await pub.fill("#email", complainant);
  await pub.fill("#work", "My photograph “Blue hour” (2025)");
  await pub.fill("#url", imageUrl);
  await pub.check("input[name=good_faith]");
  await pub.check("input[name=accuracy]");
  await pub.fill("#signature", "Rights Holder");
  await pub.click("button[type=submit]");
  await expect(pub.getByRole("status")).toBeVisible();

  // Non-admins can't use admin APIs.
  expect((await saver.page.request.get("/api/admin/overview")).status()).toBe(403);
  expect((await saver.page.request.get("/api/admin/takedowns")).status()).toBe(403);

  const admin = await (await newContext(browser)).newPage();
  await signIn(admin, ADMIN_EMAIL);
  await admin.goto("/admin/takedowns");
  const notice = admin.getByTestId("notice").filter({ hasText: complainant });
  await expect(notice.getByTestId("candidates")).toBeVisible();
  admin.once("dialog", (d) => void d.accept());
  const done = admin.waitForResponse((r) => r.url().includes("/api/admin/takedowns/") && r.request().method() === "POST");
  await notice.getByTestId("remove-assets").click();
  expect((await done).status()).toBe(200);

  const [asset] = await db()<{ status: string; removed_reason: string }[]>`select status, removed_reason from assets where id = ${assetId}`;
  expect(asset!.status).toBe("removed");
  const [strikes] = await db()<{ n: number }[]>`
    select count(*)::int as n from user_strikes s join profiles p on p.id = s.user_id where p.email = ${saver.email}`;
  expect(strikes!.n).toBe(1);
  const mails = await db()<{ subject: string }[]>`select subject from email_outbox where to_email = ${saver.email}`;
  expect(mails.length).toBeGreaterThanOrEqual(1);
  const receipts = await db()<{ n: number }[]>`select count(*)::int as n from email_outbox where to_email = ${complainant}`;
  expect(receipts[0]!.n).toBeGreaterThanOrEqual(1);

  // The image is gone from the saver's library and can't be saved again.
  await saver.page.goto(`/w/${saver.slug}/library`);
  await expect(saver.page.getByRole("heading", { name: "Your library is empty" })).toBeVisible();
  const again = await saver.page.request.post("/api/extension/save", {
    headers: { Authorization: `Bearer ${token}` },
    data: { workspace_id: saver.wsId, image_url: imageUrl, page_url: "https://pirate.example/gallery" },
  });
  expect(again.status()).toBe(422);
});
