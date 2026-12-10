import "server-only";
import { serviceDb, asUser } from "./db";
import { workspaceSeedMeter, starterGenerationId } from "./concierge";
import { getBrandKit } from "./brand-kit";
import { activeTaste } from "./taste/repo";

export const ONBOARDING_STEPS = [
  { n: 1, key: "basics", title: "Your brand" },
  { n: 2, key: "inspiration", title: "Inspiration" },
  { n: 3, key: "past_work", title: "Past work" },
  { n: 4, key: "product", title: "Product & logo" },
  { n: 5, key: "kit", title: "Colours & fonts" },
  { n: 6, key: "never", title: "Never do this" },
  { n: 7, key: "build", title: "Build taste" },
] as const;

/** Colours suggested for the brand kit: weighted palette of logo, past work and product shots. */
export async function suggestedColors(workspaceId: string, limit = 6): Promise<string[]> {
  const rows = await serviceDb()<{ hex: string; w: number }[]>`
    select p->>'hex' as hex, sum((p->>'proportion')::float * case when is_logo then 3 when is_past_work then 2 else 1 end) as w
    from assets, jsonb_array_elements(coalesce(palette, '[]'::jsonb)) p
    where workspace_id = ${workspaceId} and status = 'active' and (is_logo or is_past_work or is_product_photo)
    group by 1 order by 2 desc limit 40`;
  // Greedy de-duplication: skip colours too close to one already chosen.
  const chosen: string[] = [];
  const rgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) as [number, number, number];
  for (const r of rows) {
    const [a, b, c] = rgb(r.hex);
    if (chosen.every((h) => { const [x, y, z] = rgb(h); return Math.hypot(a - x, b - y, c - z) > 48; })) chosen.push(r.hex);
    if (chosen.length >= limit) break;
  }
  return chosen;
}

export async function onboardingStatus(userId: string, workspaceId: string) {
  const [ws] = await asUser(userId, (tx) => tx<{ id: string; slug: string; name: string; onboarding_step: number; onboarding_completed_at: Date | null; founding_member: boolean; credits_balance: number }[]>`
    select id, slug, name, onboarding_step, onboarding_completed_at, founding_member, credits_balance from workspaces where id = ${workspaceId}`);
  const sql = serviceDb();
  const [jobs] = await sql<{ pending: number; total: number }[]>`
    select count(*) filter (where status in ('queued','running'))::int as pending, count(*)::int as total
    from jobs where workspace_id = ${workspaceId} and type in ('embedAsset','analyzeAsset') and created_at > now() - interval '1 day'`;
  const [building] = await sql<{ n: number }[]>`
    select count(*)::int as n from jobs where workspace_id = ${workspaceId} and type = 'rebuildTaste' and status in ('queued','running')`;
  const taste = await activeTaste(workspaceId);
  const [{ kit, logo_url, never_examples }, meter, suggested, starter] = await Promise.all([
    getBrandKit(userId, workspaceId),
    workspaceSeedMeter(workspaceId),
    suggestedColors(workspaceId),
    starterGenerationId(workspaceId),
  ]);
  return {
    workspace: ws ?? null,
    steps: ONBOARDING_STEPS,
    kit,
    logo_url,
    never_examples,
    seed: meter,
    suggested_colors: suggested,
    processing: { pending: jobs?.pending ?? 0, total: jobs?.total ?? 0 },
    taste_building: (building?.n ?? 0) > 0,
    taste: taste
      ? { id: taste.id, version: taste.version, palette: taste.palette, mood: taste.mood.slice(0, 6), style_brief: taste.style_brief, created_at: taste.created_at }
      : null,
    starter_generation_id: starter,
  };
}
