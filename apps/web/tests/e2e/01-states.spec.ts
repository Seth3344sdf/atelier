import { expect, test } from "@playwright/test";
import { closeContexts, newBrand } from "./helpers";

test.afterEach(closeContexts);

test("a new workspace shows empty states everywhere, and bad URLs show not-found / error states", async ({ browser }) => {
  const { page, slug } = await newBrand(browser, "states");
  await expect(page.getByTestId("onboarding-next")).toBeVisible();
  await page.getByRole("link", { name: "Skip setup" }).click();
  await page.waitForURL(new RegExp(`/w/${slug}$`));
  // Home: the composer is ready, and the brand card says nothing has been learned yet.
  await expect(page.getByTestId("composer")).toBeVisible();
  await expect(page.getByTestId("brand-card")).toContainText("hasn’t learned your look yet");
  await expect(page.getByText("Nothing yet. Describe an image above")).toBeVisible();

  await page.goto(`/w/${slug}/library`);
  await expect(page.getByRole("heading", { name: "Your library is empty" })).toBeVisible();
  const pages: [string, string][] = [
    ["boards", "No boards yet"],
    ["campaigns", "No campaigns yet"],
    ["exports", "No exports yet"],
    ["studio", "Nothing generated yet"],
    ["taste", "No taste profile yet"],
  ];
  for (const [path, title] of pages) {
    await page.goto(`/w/${slug}/${path}`);
    await expect(page.getByRole("heading", { name: title })).toBeVisible();
  }

  await page.goto("/this-page-does-not-exist");
  await expect(page.getByText("That page doesn’t exist or you don’t have access.")).toBeVisible();

  await page.goto(`/w/${slug}/boards/00000000-0000-4000-8000-000000000000`);
  const alert = page.getByRole("alert").filter({ hasText: "Something went wrong" });
  await expect(alert).toContainText("Something went wrong");
  await expect(alert.getByRole("button", { name: "Try again" })).toBeVisible();

  // Another workspace's URL is not reachable.
  await page.goto("/w/not-my-workspace/library");
  await expect(page.getByText("That page doesn’t exist or you don’t have access.")).toBeVisible();
});
