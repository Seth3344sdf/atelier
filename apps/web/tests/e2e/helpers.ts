import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { db } from "./db";

export const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? "admin@atelier.test";

export function uniqueEmail(tag: string): string {
  return `e2e-${tag}-${Date.now()}-${Math.floor(Math.random() * 1e4)}@e2e.test`;
}

/** Sign in through the magic-link form; the dev server shows the link when no email provider is set. */
export async function signIn(page: Page, email: string): Promise<void> {
  await page.goto("/login");
  await page.fill("input[type=email]", email);
  await page.click("button[type=submit]");
  const href = await page.getByTestId("dev-magic-link").getAttribute("href");
  expect(href).toBeTruthy();
  await page.goto(href!);
}

const open: BrowserContext[] = [];

/** A tracked browser context; close them with closeContexts() after each test. */
export async function newContext(browser: Browser): Promise<BrowserContext> {
  const ctx = await browser.newContext({ acceptDownloads: true });
  open.push(ctx);
  return ctx;
}

export async function closeContexts(): Promise<void> {
  for (const ctx of open.splice(0)) await ctx.close().catch(() => undefined);
}

export interface Brand {
  email: string;
  slug: string;
  wsId: string;
  page: Page;
}

/** A brand-new user in a fresh browser context; lands on onboarding for their new workspace. */
export async function newBrand(browser: Browser, tag: string): Promise<Brand> {
  const page = await (await newContext(browser)).newPage();
  const email = uniqueEmail(tag);
  await signIn(page, email);
  await page.waitForURL(/\/onboarding/);
  const slug = new URL(page.url()).searchParams.get("ws")!;
  const [w] = await db()<{ id: string }[]>`select id from workspaces where slug = ${slug}`;
  return { email, slug, wsId: w!.id, page };
}

/** Upload files through the same endpoint the upload dialog uses. */
export async function uploadFiles(page: Page, wsId: string, files: string[], opts: { kind?: string; boardId?: string } = {}): Promise<string[]> {
  const fd = new FormData();
  fd.set("workspace_id", wsId);
  fd.set("kind", opts.kind ?? "inspiration");
  if (opts.boardId) fd.set("board_id", opts.boardId);
  for (const f of files) {
    fd.append("files", new File([readFileSync(f)], path.basename(f), { type: f.endsWith(".png") ? "image/png" : "image/jpeg" }));
  }
  const res = await page.request.post("/api/upload", { multipart: fd });
  expect(res.status()).toBe(200);
  const body = (await res.json()) as { results: { id?: string; error?: string }[] };
  const ids = body.results.map((r) => r.id).filter((id): id is string => Boolean(id));
  expect(ids).toHaveLength(files.length);
  return ids;
}
