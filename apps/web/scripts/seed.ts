/**
 * Seed data — hand-picked CC0 photographs from Openverse only.
 *
 *   pnpm db:seed             showcase "Atelier Templates" workspace + 6 template boards
 *   pnpm db:seed --demo      also a demo account (demo@atelier.local) with a library and a board
 *   pnpm db:seed --reset     rebuild the template boards
 *
 * Every board is a curated list of Openverse image ids (chosen by eye for quality and for
 * not showing third-party brands). Each image goes through the same path as a user's
 * Openverse save: the licence is read from Openverse's record for that image, the file is
 * fetched with the SSRF-safe fetcher, and it is ingested with origin, source URLs, licence
 * and attribution stored. Users' stock search also allows the Public Domain Mark; the seed
 * is stricter and keeps CC0 only. Nothing else is fetched.
 *
 * SEED_OPENVERSE_CACHE=<dir> reads the records from Openverse responses saved earlier as JSON
 * (any file in <dir> holding `{ results: [...] }` or a single record) instead of asking the
 * API, which rate-limits anonymous clients. The licence check is the same either way. If
 * <dir>/img/<openverse id>.jpg exists (downloaded earlier from that record's `url`), its bytes
 * are used instead of fetching again; source_url still records where they came from.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

if (existsSync(".env.local")) process.loadEnvFile(".env.local");

const args = new Set(process.argv.slice(2));
const TEMPLATES_EMAIL = process.env.SEED_TEMPLATES_EMAIL ?? "templates@atelier.local";
const DEMO_EMAIL = process.env.SEED_DEMO_EMAIL ?? "demo@atelier.local";

interface TemplateDef {
  name: string;
  category: "moodboard" | "launch" | "seasonal" | "social" | "product" | "lookbook";
  description: string;
  note: string;
  ids: string[];
}

// Openverse image ids. Every one is CC0 1.0 and hosted by StockSnap.
const INTERIORS = [
  "21433076-7ebb-4243-9340-96c8650b5b2b", // Wood Table — Lukas
  "68023f35-57ad-4915-aad8-ac9b5f91fc39", // Tables Chairs — Leeroy
  "31a53dcd-1bc2-4900-b74b-a119f76dfc85", // Interior Table — Breather
  "5c2dbd0d-1487-4b29-97d8-700fcc4672b1", // Table Chairs — Nirzar Pangarkar
  "6fcc933b-3caf-4512-9363-d0efa476c72a", // Table Chairs — AJ Montpetit
  "9df57f5b-99fd-4111-9366-40129c8540c0", // Kitchen Table — Patryk Dziejma
  "ba60ce91-031c-4528-987e-78e01316e9bc", // Candle Decoration — Christian Mackie
  "f3b6f645-ae16-43be-b7ec-94d76ae89bc2", // Candle Table — Christian Mackie
];
const LAUNCH = [
  "eeddfed2-237f-4f06-8828-c8dd928fe339", // Water Bottle — Steve Johnson
  "8c005787-a574-4abc-9a43-7a221b6ed532", // Beer Bottle — Krzysztof Puszczyński
  "f2b5db21-88a6-45ac-b2ef-16380a4c5d67", // Bottle Beverage — Markus Spiske
  "5f1d14bb-1144-463e-ba71-1f257a0a8f23", // Perfume Bottle — Jessica Weiller
  "70c288eb-b86e-4b46-adbc-3a081c9d06b0", // Milk Bottle — Foodie Girl
  "6eb3685b-133d-4533-9730-555098911039", // Bottle Perfume — Ahmed Aqtai
  "2e0de908-0431-40a1-b0fb-d0fa616f4ade", // Candle Jar — Burst
  "a59d4aaa-9f4b-455d-8923-cc3f4e7316b3", // Burning Candle — Burst
];
const CANDLELIT = [
  "ed8c70d6-99d8-4bca-917e-901d5758b1c8", // Candles Flames — Freestocks.org
  "4afdc99f-ffd0-416c-ae2a-b27e1b7c37c3", // Candles Light — Nicola Fioravanti
  "e77205b9-8393-42bb-a441-44d2494b2131", // Dark Candle — George Becker
  "173b27a6-7c5a-4948-b3d7-3280fd457ff0", // Blackandwhite Candle — George Becker
  "990eecc7-477e-402f-82a2-74acb922e16a", // Candles Flames — Freestocks.org
  "4fe5d8e9-059c-40f0-a5e3-c9c417ac7ca8", // Candle Room — Matt Bango
  "60ff7b10-867d-4e63-bbbe-b5cba9d9e1ac", // Candles Light — Freestocks.org
  "812d4faf-add1-4d76-be42-b94ad9fb67d0", // Candle Cloth — Matthew Henry
];
const COASTAL = [
  "7cf52187-55e2-4a78-9394-a1133e1f4c11", // Beach Shore — Ian Schneider
  "efe93454-a8f4-4da6-b0a1-d722f47ee4e0", // Beach Sand — Alexandre Perotto
  "984a24e2-1aa5-4e01-96c7-0d3c2eae926e", // Beach Sand — Ben Warren
  "856866f9-cdaa-430a-a7de-386b396b61ce", // Seashell Beach — Adrianna Calvo
  "32c37336-7ef8-4c21-ab26-c387cffef77c", // Beach Summer — Flo Dahm
  "804b27a4-e571-4b7d-a1df-6c00e8e56792", // Beach Sand — Alice Donovan Rouse
  "44543b6a-edd0-4e80-aa0a-b2a7f5c94b31", // Beach Sand — Joe Cooke
  "8c161bea-6109-4130-9086-eea48ca639c2", // Beach Sand — Aaron Burden
  "1f2b4ee0-e9cc-4ceb-9bf7-03fbdb49ed81", // Beach Sand — Sven Scheuermeier
];
const BAKERY = [
  "575253be-c1ae-465f-912d-d13b04a84f92", // Bread Baguette — Krzysztof Puszczyński
  "62ea296a-5e95-4724-afcb-28f02bff37ee", // Bread Food — fireskystudios.com
  "ecb0d919-f940-4bc0-9d41-09c04bb564b7", // Bread Sandwich — Krzysztof Puszczyński
  "089f2f2b-4a68-4de3-bc9f-e0f879432348", // Sandwich Bread — Brooke Cagle
  "8a5e52b1-d400-47eb-a255-501f577251ab", // Baking Bread — Igor Trepeshchenok
  "0d08a9d5-855e-4cdd-bc7c-4bc6bc08b371", // Bread Grains — Pawel Kadysz
  "56fb36b8-9ea8-43be-9dda-73f822dee05e", // Bread Basket — JESHOOTS.com
  "95ed036f-e3e8-463d-b24f-65d7f9bedd1c", // Wholewheat Bread — Markus Spiske
  "27b616de-7421-432f-8a69-37635b29ca30", // Bread Pastry — Tohm Brigitte
];
const CAFE = [
  "64a085e8-2bae-4426-ba48-4c4f7889ef32", // Wood Table — Mikesh Kaos
  "ad9b465c-90d5-46e7-a51e-aba8da3c79e8", // Restaurant Table — Leeroy
  "20d52086-f106-424a-9f54-2ac7a9ad5c8c", // Wood Table — Jordan Sanchez
  "654a61ed-9b67-485b-87b1-7ab63d99bb33", // Blackandwhite Tables — Adam Przewoski
  "cac789ba-69ca-4fef-b6f9-bd84ab9bf927", // Restaurant Table — Jonas Nilsson Lee
  "a40981c3-f646-411b-8954-fb5ad8afec83", // Bread Bakery — Drew Coffman
  "f4623299-b666-422b-a92c-ef764db8a5e7", // Bread Pastry — Roman Kraft
  "87f1bf3d-43a0-4192-bff0-e117e0a61a98", // Bar Bottles — Timur Saglambilek
];
const DEMO = [
  "8a5e52b1-d400-47eb-a255-501f577251ab", // Baking Bread — Igor Trepeshchenok
  "575253be-c1ae-465f-912d-d13b04a84f92", // Bread Baguette — Krzysztof Puszczyński
  "27b616de-7421-432f-8a69-37635b29ca30", // Bread Pastry — Tohm Brigitte
  "089f2f2b-4a68-4de3-bc9f-e0f879432348", // Sandwich Bread — Brooke Cagle
  "62ea296a-5e95-4724-afcb-28f02bff37ee", // Bread Food — fireskystudios.com
  "ecb0d919-f940-4bc0-9d41-09c04bb564b7", // Bread Sandwich — Krzysztof Puszczyński
  "0d08a9d5-855e-4cdd-bc7c-4bc6bc08b371", // Bread Grains — Pawel Kadysz
  "56fb36b8-9ea8-43be-9dda-73f822dee05e", // Bread Basket — JESHOOTS.com
  "95ed036f-e3e8-463d-b24f-65d7f9bedd1c", // Wholewheat Bread — Markus Spiske
  "f3b6f645-ae16-43be-b7ec-94d76ae89bc2", // Candle Table — Christian Mackie
  "ba60ce91-031c-4528-987e-78e01316e9bc", // Candle Decoration — Christian Mackie
  "2e0de908-0431-40a1-b0fb-d0fa616f4ade", // Candle Jar — Burst
  "4fe5d8e9-059c-40f0-a5e3-c9c417ac7ca8", // Candle Room — Matt Bango
  "a59d4aaa-9f4b-455d-8923-cc3f4e7316b3", // Burning Candle — Burst
  "812d4faf-add1-4d76-be42-b94ad9fb67d0", // Candle Cloth — Matthew Henry
  "64a085e8-2bae-4426-ba48-4c4f7889ef32", // Wood Table — Mikesh Kaos
  "9df57f5b-99fd-4111-9366-40129c8540c0", // Kitchen Table — Patryk Dziejma
  "21433076-7ebb-4243-9340-96c8650b5b2b", // Wood Table — Lukas
  "5c2dbd0d-1487-4b29-97d8-700fcc4672b1", // Table Chairs — Nirzar Pangarkar
  "68023f35-57ad-4915-aad8-ac9b5f91fc39", // Tables Chairs — Leeroy
  "654a61ed-9b67-485b-87b1-7ab63d99bb33", // Blackandwhite Tables — Adam Przewoski
  "856866f9-cdaa-430a-a7de-386b396b61ce", // Seashell Beach — Adrianna Calvo
  "804b27a4-e571-4b7d-a1df-6c00e8e56792", // Beach Sand — Alice Donovan Rouse
  "8c161bea-6109-4130-9086-eea48ca639c2", // Beach Sand — Aaron Burden
];

const TEMPLATES: TemplateDef[] = [
  { name: "Warm minimal interiors", category: "moodboard", ids: INTERIORS,
    description: "Soft daylight, pale wood and white walls — a calm base for home and lifestyle brands.",
    note: "Mood: quiet, tactile, sunlit. Keep backgrounds plain; let one warm accent lead." },
  { name: "Studio product launch", category: "launch", ids: LAUNCH,
    description: "Single objects, clean surfaces and plenty of air for launch week.",
    note: "One hero object per frame, generous negative space for copy." },
  { name: "Candlelit evenings", category: "seasonal", ids: CANDLELIT,
    description: "Low light, warm flame and deep shadow for the winter season.",
    note: "Palette: amber / smoke / near-black. Keep highlights small and warm." },
  { name: "Coastal summer", category: "social", ids: COASTAL,
    description: "Bright, airy beach scenes sized for social.",
    note: "Leave the top third clear for a headline on 4:5 and 9:16 crops." },
  { name: "Artisan bakery", category: "product", ids: BAKERY,
    description: "Crust, crumb, linen and wood for food and hospitality brands.",
    note: "Shoot close with side light; linen and wood as the only props." },
  { name: "Café afternoons", category: "lookbook", ids: CAFE,
    description: "Tables, windows and long shadows: a backdrop for people and product.",
    note: "Frame through the room; let the light from the window set the mood." },
];

/** Openverse records saved earlier, by id (offline mode). */
function loadCache(dir: string): Map<string, unknown> {
  const out = new Map<string, unknown>();
  for (const f of readdirSync(dir).filter((n) => n.endsWith(".json"))) {
    const data = JSON.parse(readFileSync(join(dir, f), "utf8")) as { id?: string; results?: { id: string }[] };
    for (const r of data.results ?? (data.id ? [data as { id: string }] : [])) out.set(r.id, r);
  }
  return out;
}

async function main() {
  const { env } = await import("@/lib/env");
  const { serviceDb } = await import("@/lib/db");
  const { openverseDetail, openverseAttribution, parseOpenverseImage, checkOpenverseLicense } = await import("@/lib/stock");
  const { fetchImage } = await import("@/lib/fetch-remote");
  const { ingestImage } = await import("@/lib/assets");
  const { fitBox, masonryLayout } = await import("@/lib/board-layout");
  const { waitForIdle } = await import("@/lib/jobs");
  const sql = serviceDb();
  const cacheDir = process.env.SEED_OPENVERSE_CACHE;
  const cache = cacheDir ? loadCache(cacheDir) : null;
  if (cache) console.log(`Reading Openverse records from ${cacheDir} (${cache.size} records)`);

  /** Openverse's record for one image, licence-checked: CC0 / PDM pass, anything else throws. */
  async function record(id: string) {
    if (!cache) return openverseDetail(id, false);
    const raw = cache.get(id);
    if (!raw) throw new Error("not in the saved Openverse records");
    return checkOpenverseLicense(parseOpenverseImage(raw), false);
  }

  async function ensureUser(email: string): Promise<string> {
    const [p] = await sql<{ id: string }[]>`select id from profiles where lower(email) = ${email.toLowerCase()}`;
    if (p) return p.id;
    if (env().authMode === "supabase") {
      const { supabaseAdmin } = await import("@/lib/supabase/server");
      const { data, error } = await supabaseAdmin().auth.admin.createUser({ email, email_confirm: true });
      if (error || !data.user) throw new Error(`could not create ${email}: ${error?.message ?? "unknown error"}`);
      return data.user.id;
    }
    const [u] = await sql<{ id: string }[]>`insert into auth.users (email) values (${email}) returning id`;
    return u!.id;
  }

  async function ownWorkspace(userId: string, name: string, slug: string, opts: { showcase: boolean }): Promise<string> {
    const [w] = await sql<{ id: string }[]>`select id from workspaces where owner_id = ${userId} order by created_at limit 1`;
    if (!w) throw new Error("workspace bootstrap did not run for the seed user");
    const [taken] = await sql<{ n: number }[]>`select count(*)::int as n from workspaces where slug = ${slug} and id <> ${w.id}`;
    // Seed workspaces are internal: Pro limits so six template boards fit, onboarding marked done.
    await sql`update workspaces set name = ${name}, slug = ${taken!.n === 0 ? slug : sql`slug`}, plan = 'pro',
      opt_in_showcase = ${opts.showcase}, onboarding_completed_at = coalesce(onboarding_completed_at, now()), onboarding_step = 7
      where id = ${w.id}`;
    await sql`update brand_kits set brand_name = ${name} where workspace_id = ${w.id}`;
    return w.id;
  }

  /** Save the listed CC0 images into the workspace. Returns asset ids and per-image problems. */
  async function collect(workspaceId: string, userId: string, openverseIds: string[]) {
    const ids: string[] = [];
    const skipped: string[] = [];
    for (const id of openverseIds) {
      try {
        const img = await record(id);
        if (img.license !== "cc0") throw new Error(`licence ${img.license}: the seed takes CC0 only`);
        const saved = cacheDir ? join(cacheDir, "img", `${id}.jpg`) : null;
        const buffer = saved && existsSync(saved) ? readFileSync(saved) : (await fetchImage(img.url)).buffer;
        const res = await ingestImage({
          workspaceId, userId, asService: true, buffer,
          origin: "stock_openverse", license: img.atelierLicense,
          sourceUrl: img.url, sourcePageUrl: img.foreign_landing_url ?? null, sourceTitle: img.title ?? null,
          attributionText: openverseAttribution(img),
          tags: (img.tags ?? []).map((t) => t.name.toLowerCase()).slice(0, 10),
          context: { alt: img.title ?? undefined },
        });
        ids.push(res.id);
      } catch (e) {
        skipped.push(`${id}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return { ids, skipped };
  }

  async function createBoard(o: { workspaceId: string; userId: string; name: string; description: string; note: string; assetIds: string[]; template?: TemplateDef["category"] }) {
    const dims = await sql<{ id: string; width: number | null; height: number | null }[]>`
      select id, width, height from assets where id = any(${o.assetIds}::uuid[])`;
    const byId = new Map(dims.map((d) => [d.id, d]));
    const items = o.assetIds.map((id) => ({ id, ...fitBox(byId.get(id)?.width ?? null, byId.get(id)?.height ?? null) }));
    const placed = masonryLayout(items, { originX: 0, originY: 0, columns: 3, colWidth: 280 });
    return sql.begin(async (tx) => {
      const [b] = await tx<{ id: string }[]>`
        insert into boards (workspace_id, name, description, is_moodboard, is_template, template_category, cover_asset_id, created_by)
        values (${o.workspaceId}, ${o.name}, ${o.description}, true, ${Boolean(o.template)}, ${o.template ?? null}, ${o.assetIds[0] ?? null}, ${o.userId})
        returning id`;
      for (const [z, p] of placed.entries()) {
        await tx`insert into board_items (board_id, kind, asset_id, x, y, w, h, z) values (${b!.id}, 'image', ${p.id}, ${p.x}, ${p.y}, ${p.w}, ${p.h}, ${z})`;
      }
      await tx`insert into board_items (board_id, kind, note, x, y, w, h, z) values (${b!.id}, 'note', ${o.note}, ${3 * 296 + 40}, 0, 240, 160, ${placed.length})`;
      return b!.id;
    });
  }

  // --- Templates -------------------------------------------------------------
  const ownerId = await ensureUser(TEMPLATES_EMAIL);
  const templatesWs = await ownWorkspace(ownerId, "Atelier Templates", "atelier-templates", { showcase: true });
  console.log(`Templates workspace: /w/atelier-templates (owner ${TEMPLATES_EMAIL})`);
  for (const t of TEMPLATES) {
    const [existing] = await sql<{ id: string }[]>`select id from boards where workspace_id = ${templatesWs} and name = ${t.name}`;
    if (existing && !args.has("--reset")) {
      console.log(`  = ${t.name} (exists; --reset to rebuild)`);
      continue;
    }
    if (existing) await sql`delete from boards where id = ${existing.id}`;
    const { ids, skipped } = await collect(templatesWs, ownerId, t.ids);
    if (ids.length < 3) {
      console.warn(`  ! ${t.name}: only ${ids.length} CC0 images saved, board not created`);
      for (const sk of skipped.slice(0, 3)) console.warn(`      skipped ${sk}`);
      continue;
    }
    await createBoard({ workspaceId: templatesWs, userId: ownerId, name: t.name, description: t.description, note: t.note, assetIds: ids, template: t.category });
    console.log(`  + ${t.name} [${t.category}]: ${ids.length} images${skipped.length ? `, ${skipped.length} skipped` : ""}`);
    for (const s of skipped.slice(0, 3)) console.log(`      skipped ${s}`);
  }

  const workspaces = [templatesWs];

  // --- Demo account ----------------------------------------------------------
  if (args.has("--demo")) {
    const demoId = await ensureUser(DEMO_EMAIL);
    const demoWs = await ownWorkspace(demoId, "Demo Studio", "demo-studio", { showcase: false });
    workspaces.push(demoWs);
    const [has] = await sql<{ n: number }[]>`select count(*)::int as n from boards where workspace_id = ${demoWs} and name = 'Inspiration'`;
    if (has!.n > 0) {
      console.log(`Demo workspace: /w/demo-studio (exists)`);
    } else {
      const { ids, skipped } = await collect(demoWs, demoId, DEMO);
      if (ids.length) {
        await createBoard({ workspaceId: demoWs, userId: demoId, name: "Inspiration", description: "Bread, linen, candlelight and morning sun.",
          note: "Drag more from the library, then use “Make campaign”.", assetIds: ids });
      }
      console.log(`Demo workspace: /w/demo-studio (${DEMO_EMAIL}) — ${ids.length} CC0 images${skipped.length ? `, ${skipped.length} skipped` : ""}`);
    }
  }

  // Analysis, embeddings and taste builds run as jobs; finish them before exiting.
  for (const w of workspaces) await waitForIdle(w, 10 * 60_000);
  const [lic] = await sql<{ bad: number }[]>`
    select count(*)::int as bad from assets where workspace_id = any(${workspaces}::uuid[])
      and (license <> 'cc0' or origin <> 'stock_openverse' or attribution_text not like '%CC0%' or source_url is null)`;
  if (lic!.bad > 0) throw new Error(`${lic!.bad} seeded assets are not CC0 — this should be impossible`);
  console.log("Seed complete. Every seeded image is CC0, with source and attribution stored.");
  await sql.end();
}

main().catch((e: unknown) => {
  const status = typeof e === "object" && e && "code" in e ? (e as { code: unknown }).code : null;
  if (status === "openverse_unreachable") {
    console.error("Openverse is unreachable from this machine. Seeding needs https://api.openverse.org (or OPENVERSE_API_URL), or SEED_OPENVERSE_CACHE.");
  } else {
    console.error(e);
  }
  process.exit(1);
});
