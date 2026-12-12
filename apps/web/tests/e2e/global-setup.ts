import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { chromium, type FullConfig } from "@playwright/test";
import postgres from "postgres";
import { ensureFixtures, FIXTURES, IMAGE_HOST_PORT } from "./fixtures";
import { databaseUrl } from "./db";

/**
 * - generates fixture images,
 * - serves them on 127.0.0.1:4011 so extension saves have a real image URL to fetch
 *   (the dev server allows it through REMOTE_FETCH_ALLOW_HOSTS=127.0.0.1),
 * - against `next dev`, visits every page and API the specs use once, so on-demand
 *   compilation doesn't count against the timed acceptance checks,
 * - clears the DMCA form's per-IP rate-limit bucket so repeated local runs aren't blocked.
 */
export default async function globalSetup(config: FullConfig) {
  await ensureFixtures();
  const server = createServer(async (req, res) => {
    const name = path.basename(new URL(req.url ?? "/", "http://x").pathname);
    try {
      const buf = await readFile(path.join(FIXTURES, name));
      res.writeHead(200, { "content-type": name.endsWith(".png") ? "image/png" : "image/jpeg" });
      res.end(buf);
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise<void>((resolve) => server.listen(IMAGE_HOST_PORT, "127.0.0.1", resolve));

  const baseURL = config.projects[0]!.use.baseURL!;
  if (!process.env.E2E_BASE_URL || process.env.E2E_WARMUP === "1") await warmUp(baseURL);

  const sql = postgres(databaseUrl(), { max: 1 });
  await sql`delete from rate_limits where key like 'dmca:%'`;
  await sql.end();

  return async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
}

async function warmUp(baseURL: string) {
  const t0 = Date.now();
  const browser = await chromium.launch();
  const page = await browser.newPage({ baseURL });
  page.setDefaultTimeout(240_000);
  page.setDefaultNavigationTimeout(240_000);
  await page.goto("/login");
  await page.fill("input[type=email]", `e2e-warmup-${Date.now()}@e2e.test`);
  await page.click("button[type=submit]");
  await page.goto((await page.getByTestId("dev-magic-link").getAttribute("href"))!);
  await page.waitForURL(/\/onboarding/);
  await page.getByTestId("onboarding-next").waitFor();
  const slug = new URL(page.url()).searchParams.get("ws")!;
  const settle = () => page.waitForLoadState("networkidle").catch(() => undefined);
  for (const p of ["library", "boards", "studio", "campaigns", "exports", "taste", "settings?tab=general", "performance", "performance/import"]) {
    await page.goto(`/w/${slug}/${p}`);
    await settle();
  }
  const board = await page.request.post("/api/boards", { data: { workspace_id: await workspaceId(slug), name: "Warm-up" } });
  const { id } = (await board.json()) as { id: string };
  await page.goto(`/w/${slug}/boards/${id}`);
  await page.getByTestId("board-canvas").waitFor();
  await page.goto("/copyright");
  await page.goto("/admin");
  for (const [method, url] of [
    ["POST", "/api/upload"], ["POST", "/api/extension/auth"], ["POST", "/api/extension/save"], ["GET", "/api/admin/overview"],
    ["GET", "/api/admin/takedowns"], ["POST", "/api/admin/takedowns/00000000-0000-4000-8000-000000000000"], ["GET", "/api/templates"],
    ["GET", "/api/templates/00000000-0000-4000-8000-000000000000"], ["PATCH", "/api/boards/00000000-0000-4000-8000-000000000000"],
    ["PATCH", "/api/workspaces/00000000-0000-4000-8000-000000000000"], ["GET", "/api/generations"], ["POST", "/api/generate"],
    ["POST", "/api/export"], ["GET", "/api/exports/00000000-0000-4000-8000-000000000000"], ["POST", "/api/dmca"],
  ] as const) {
    await page.request.fetch(url, { method, data: method === "GET" ? undefined : {} }).catch(() => undefined);
  }
  await browser.close();
  console.log(`[e2e] dev server warmed up in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
}

async function workspaceId(slug: string): Promise<string> {
  const sql = postgres(databaseUrl(), { max: 1 });
  const [w] = await sql<{ id: string }[]>`select id from workspaces where slug = ${slug}`;
  await sql.end();
  return w!.id;
}
