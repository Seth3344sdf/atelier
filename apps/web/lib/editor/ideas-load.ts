import "server-only";
import { asUser } from "../db";
import { activeTaste } from "../taste/repo";
import { resolveTrack } from "../taste/tracks";
import { buildIdeas, type Idea } from "./ideas";

/** One-tap ideas for a workspace and taste profile: from the profile's motifs, subjects and light, and the last prompts used. */
export async function loadIdeas(userId: string, workspaceId: string, trackId?: string | null): Promise<{ ideas: Idea[]; from_taste: boolean }> {
  const track = await resolveTrack(workspaceId, trackId, userId).catch(() => null);
  const taste = track ? await activeTaste(workspaceId, null, track.id) : null;
  const { prompts, products } = await asUser(userId, async (tx) => {
    const rows = await tx<{ prompt: string }[]>`
      select prompt from generations where workspace_id = ${workspaceId} and kind = 'generate' and status = 'done' and coalesce(prompt, '') <> '' and params->'editor' is null
      order by created_at desc limit 12`;
    const [n] = await tx<{ n: number }[]>`select count(*)::int as n from assets where workspace_id = ${workspaceId} and status = 'active' and is_product_photo`;
    return { prompts: [...new Set(rows.map((r) => r.prompt.split("\n")[0]!.trim()))], products: n?.n ?? 0 };
  });
  const g = taste?.grammar as { motifs?: { motif: string; use_when?: string }[]; lighting_rules?: string[]; mood?: string[] } | null | undefined;
  const ideas = buildIdeas({
    motifs: g?.motifs ?? [],
    subjects: (taste?.subjects ?? []).map((s) => s.term),
    mood: g?.mood?.length ? g.mood : (taste?.mood ?? []).map((m) => m.term),
    lighting: (g?.lighting_rules ?? taste?.lighting.rules ?? []).filter((r) => r.length <= 60),
    recentPrompts: prompts,
    products,
  });
  return { ideas, from_taste: ideas.some((i) => i.basis === "taste") };
}
