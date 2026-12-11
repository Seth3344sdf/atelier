/**
 * Seed data — CC0 Openverse images only.
 *
 *   pnpm db:seed             showcase "Atelier Templates" workspace + 6 template boards
 *   pnpm db:seed --demo      also a demo account (demo@atelier.local) with a library and a board
 *   pnpm db:seed --reset     rebuild the template boards
 *
 * Every image goes through the same path as a user's Openverse save: the licence-filtered
 * search, the licence re-read server-side per image, the SSRF-safe fetcher, and ingest with
 * origin, source URLs, licence and attribution stored. Users' stock search also allows the
 * Public Domain Mark; the seed is stricter and keeps CC0 only. Nothing else is fetched.
 */
import { existsSync } from "node:fs";

if (existsSync(".env.local")) process.loadEnvFile(".env.local");

const args = new Set(process.argv.slice(2));
const TEMPLATES_EMAIL = process.env.SEED_TEMPLATES_EMAIL ?? "templates@atelier.local";
const DEMO_EMAIL = process.env.SEED_DEMO_EMAIL ?? "demo@atelier.local";

interface TemplateDef {
  name: string;
  category: "moodboard" | "launch" | "seasonal" | "social" | "product" | "lookbook";
  description: string;
  note: string;
  queries: string[];
  count: number;
}

const TEMPLATES: TemplateDef[] = [
  { name: "Warm minimal interiors", category: "moodboard", count: 9, queries: ["ceramic vase", "linen texture", "terracotta"],
    description: "Soft daylight, clay and linen — a calm base for home and lifestyle brands.",
    note: "Mood: quiet, tactile, sunlit. Keep backgrounds plain; let one warm accent lead." },
  { name: "Studio product launch", category: "launch", count: 8, queries: ["still life bottle", "glass bottle", "studio still life"],
    description: "Clean still lifes with strong single-object framing for launch week.",
    note: "One hero object per frame, generous negative space for copy." },
  { name: "Autumn harvest", category: "seasonal", count: 9, queries: ["autumn leaves", "pumpkin", "harvest"],
    description: "Rust, ochre and deep greens for an autumn drop.",
    note: "Palette: rust / ochre / moss. Low sun, long shadows." },
  { name: "Coastal summer", category: "social", count: 9, queries: ["beach", "ocean waves", "seashell"],
    description: "Bright, airy beach scenes sized for social.",
    note: "Leave the top third clear for a headline on 4:5 and 9:16 crops." },
  { name: "Botanical skincare", category: "product", count: 8, queries: ["botanical illustration", "leaf macro", "fern"],
    description: "Leaf textures and botanical plates for natural beauty brands.",
    note: "Pair macro textures with one clean product shot per layout." },
  { name: "City lookbook", category: "lookbook", count: 8, queries: ["street architecture", "concrete staircase", "city street"],
    description: "Concrete, light and geometry as a backdrop for apparel.",
    note: "Shoot against architecture; strong verticals, cool neutrals." },
];

const DEMO_QUERIES = ["ceramics", "coffee", "linen", "botanical"];

async function main() {
  const { env } = await import("@/lib/env");
  const { serviceDb } = await import("@/lib/db");
  const { openverseSearch, openverseDetail, openverseAttribution } = await import("@/lib/stock");
  const { fetchImage } = await import("@/lib/fetch-remote");
  const { ingestImage } = await import("@/lib/assets");
  const { fitBox, masonryLayout } = await import("@/lib/board-layout");
  const { waitForIdle } = await import("@/lib/jobs");
  const sql = serviceDb();
  const used = new Set<string>();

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

  /** Save up to `count` CC0 images for the queries. Returns asset ids and per-image problems. */
  async function collect(workspaceId: string, userId: string, queries: string[], count: number) {
    const ids: string[] = [];
    const skipped: string[] = [];
    for (const q of queries) {
      if (ids.length >= count) break;
      const { results } = await openverseSearch(q, 1, false);
      for (const r of results) {
        if (ids.length >= count) break;
        if (used.has(r.id) || (r.width ?? 1000) < 600 || (r.height ?? 1000) < 600) continue;
        used.add(r.id);
        try {
          const img = await openverseDetail(r.id, false); // licence re-read; throws unless CC0 / PDM
          if (img.license !== "cc0") throw new Error(`licence ${img.license}: the seed takes CC0 only`);
          const { buffer } = await fetchImage(img.url);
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
          skipped.push(`${r.id}: ${e instanceof Error ? e.message : String(e)}`);
        }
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
    const { ids, skipped } = await collect(templatesWs, ownerId, t.queries, t.count);
    if (ids.length < 3) {
      console.warn(`  ! ${t.name}: only ${ids.length} CC0 images found, board not created`);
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
      const { ids, skipped } = await collect(demoWs, demoId, DEMO_QUERIES, 24);
      if (ids.length) {
        await createBoard({ workspaceId: demoWs, userId: demoId, name: "Inspiration", description: "CC0 references to start from.",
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
    console.error("Openverse is unreachable from this machine. Seeding needs https://api.openverse.org (or OPENVERSE_API_URL).");
  } else {
    console.error(e);
  }
  process.exit(1);
});
