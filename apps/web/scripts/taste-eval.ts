/**
 * Taste eval: does the learned profile actually capture a brand's look?
 *
 *   pnpm --filter @atelier/web exec tsx --conditions=react-server scripts/taste-eval.ts <workspace-slug> [--holdout 0.25] [--negatives 12] [--dry-run]
 *
 * 1. Hold out a share of the brand's own images (never shown to Claude while it learns).
 * 2. Learn the visual grammar from the rest (the same synthesis the product runs).
 * 3. A blind judge (the product's critic, given only the written grammar, no brand images)
 *    scores the held-out images and the same number of images from other workspaces.
 * 4. Report how well the scores separate the two: ROC AUC (0.5 = chance, 1.0 = perfect),
 *    accuracy at the brand-match threshold, mean scores, and what the run cost.
 * The heuristic profile (pixel statistics + template brief) is judged the same way as a baseline.
 *
 * Costs real Claude credit (roughly $0.30–$0.80 for a 40-image brand). --dry-run prints the plan and
 * an estimate without calling the API.
 */
import { existsSync } from "node:fs";

if (existsSync(".env.local")) process.loadEnvFile(".env.local");

const args = process.argv.slice(2);
const slug = args.find((a) => !a.startsWith("--"));
const flag = (name: string, fallback: number) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? Number(args[i + 1]) : fallback;
};
const DRY = args.includes("--dry-run");
const HOLDOUT = flag("holdout", 0.25);
const NEGATIVES = flag("negatives", 0);

/** Deterministic shuffle so a rerun evaluates the same split. */
function shuffle<T extends { id: string }>(xs: T[]): T[] {
  const h = (s: string) => [...s].reduce((a, c) => (Math.imul(a, 31) + c.charCodeAt(0)) | 0, 7);
  return [...xs].sort((a, b) => h(a.id) - h(b.id));
}

/** ROC AUC by the Mann–Whitney statistic: the chance a random brand image outscores a random other image. */
export function auc(pos: number[], neg: number[]): number {
  if (!pos.length || !neg.length) return NaN;
  let wins = 0;
  for (const p of pos) for (const n of neg) wins += p > n ? 1 : p === n ? 0.5 : 0;
  return wins / (pos.length * neg.length);
}

async function main() {
  if (!slug) throw new Error("usage: taste-eval.ts <workspace-slug> [--holdout 0.25] [--negatives N] [--dry-run]");
  const { serviceDb, parseVector } = await import("@/lib/db");
  const { env } = await import("@/lib/env");
  const { llmProvider, heuristicBrief } = await import("@/lib/providers/llm");
  const { pickExamples, loadClaudeImages, grammarText } = await import("@/lib/taste/harness");
  const { aggregateTaste } = await import("@/lib/taste/aggregate");
  const sql = serviceDb();
  const llm = llmProvider();
  if (!DRY && (llm.name !== "anthropic" || !llm.synthesizeTaste || !llm.critiqueOutputs)) {
    throw new Error("The eval needs the Claude provider: set ANTHROPIC_API_KEY (or run with --dry-run).");
  }

  const [ws] = await sql<{ id: string; name: string }[]>`select id, name from workspaces where slug = ${slug}`;
  if (!ws) throw new Error(`no workspace ${slug}`);
  const [kitRow] = await sql<{ brand_name: string | null; industry: string | null; colors: { hex: string }[]; fonts: { family: string }[]; do_list: string[]; dont_list: string[] }[]>`
    select brand_name, industry, colors, fonts, do_list, dont_list from brand_kits where workspace_id = ${ws.id}`;
  const kit = { brand_name: kitRow?.brand_name ?? ws.name, industry: kitRow?.industry ?? null, colors: kitRow?.colors ?? [], fonts: kitRow?.fonts ?? [], do_list: kitRow?.do_list ?? [], dont_list: kitRow?.dont_list ?? [] };

  const rows = await sql<{ id: string; origin: string; is_brand_owned: boolean; is_past_work: boolean; is_product_photo: boolean; caption: string | null; sha256: string; palette: { hex: string; proportion: number }[] | null; embedding: string | null; analysis: never }[]>`
    select id, origin, is_brand_owned, is_past_work, is_product_photo, coalesce(caption, analysis->>'caption') as caption, sha256, palette,
      embedding::text as embedding, analysis
    from assets where workspace_id = ${ws.id} and status = 'active' and not is_logo and origin not in ('generated', 'edited') and analysis is not null`;
  const all = shuffle(rows);
  const nHold = Math.max(2, Math.round(all.length * HOLDOUT));
  const holdout = all.slice(0, nHold);
  const train = all.slice(nHold);
  if (train.length < 3) throw new Error(`only ${rows.length} usable images; the eval needs at least 5`);
  const shas = new Set(rows.map((r) => r.sha256));
  const others = shuffle(await sql<{ id: string; sha256: string }[]>`
    select id, sha256 from assets where workspace_id <> ${ws.id} and status = 'active' and not is_logo and origin not in ('generated', 'edited') limit 400`)
    .filter((o) => !shas.has(o.sha256))
    .slice(0, NEGATIVES || holdout.length);

  const imgTokens = 560; // a 640px JPEG
  const est = {
    synthesis: { in: train.length * imgTokens + 2500, out: 6000 },
    judge: { in: Math.ceil((holdout.length + others.length) / 8) * 2 * (8 * imgTokens + 1500), out: Math.ceil((holdout.length + others.length) / 8) * 2 * 3000 },
  };
  const usd = ((est.synthesis.in + est.judge.in) * 4 + (est.synthesis.out + est.judge.out) * 20) / 1e6;
  console.log(`Workspace ${ws.name} (${slug}): ${rows.length} images → learn from ${train.length}, hold out ${holdout.length}; ${others.length} images from other workspaces.`);
  console.log(`Model ${env().ANTHROPIC_MODEL}. Estimated cost for learned + baseline: about $${usd.toFixed(2)}.`);
  if (DRY) {
    await sql.end();
    return;
  }

  const started = new Date();
  // Learn from the training split only.
  const { positives } = pickExamples(train.map((r) => ({ ...r, rating: null, reason: null })), new Set(), []);
  const trainImgs = await loadClaudeImages(positives.map((p) => p.row.id));
  const agg = aggregateTaste(train.map((r) => ({ id: r.id, weightClass: r.is_brand_owned || r.is_past_work || r.is_product_photo ? "brand" as const : "inspiration" as const, palette: r.palette, embedding: parseVector(r.embedding), analysis: r.analysis })), kit);
  const grammar = await llm.synthesizeTaste!({
    brandName: kit.brand_name ?? "", industry: kit.industry ?? "",
    kit: { colors: kit.colors.map((c) => c.hex), fonts: kit.fonts.map((f) => f.family), doList: kit.do_list, dontList: kit.dont_list },
    stats: { palette: agg.palette, mood: agg.mood.map((m) => m.term).slice(0, 8), lighting: agg.lighting.map((m) => m.term).slice(0, 4), composition: agg.composition.map((m) => m.term).slice(0, 4) },
    positives: positives.flatMap((p) => { const image = trainImgs.get(p.row.id); return image ? [{ role: p.role, caption: p.row.caption, image }] : []; }),
    negatives: [],
  }, ws.id);
  const heuristic = heuristicBrief({
    brandName: kit.brand_name ?? "", industry: kit.industry ?? "", palette: agg.palette, mood: agg.mood.map((m) => m.term),
    subjects: agg.subjects.map((m) => m.term), styleKeywords: agg.styleKeywords.map((m) => m.term), lighting: agg.lighting.map((m) => m.term),
    composition: agg.composition.map((m) => m.term), doList: kit.do_list, dontList: kit.dont_list, rejectedPatterns: [], fonts: [],
  });

  // Judge held-out brand images against other brands' images, blind, in mixed batches of 8.
  const items = shuffle([...holdout.map((r) => ({ id: r.id, brand: true })), ...others.map((r) => ({ id: r.id, brand: false }))]);
  const images = await loadClaudeImages(items.map((i) => i.id));
  async function judge(brandText: string, negative: string) {
    const scores = new Map<string, number>();
    for (let i = 0; i < items.length; i += 8) {
      const batch = items.slice(i, i + 8).filter((x) => images.has(x.id));
      const c = await llm.critiqueOutputs!({
        userPrompt: "(evaluation: no request; judge only whether each image belongs to this brand's visual world)",
        prompt: "(none)", brand: brandText, negativeBrief: negative, references: [], outputs: batch.map((b) => images.get(b.id)!),
      }, ws!.id);
      batch.forEach((b, j) => scores.set(b.id, c.outputs[j]!.score));
    }
    const pos = items.filter((x) => x.brand && scores.has(x.id)).map((x) => scores.get(x.id)!);
    const neg = items.filter((x) => !x.brand && scores.has(x.id)).map((x) => scores.get(x.id)!);
    const t = env().BRAND_MATCH_THRESHOLD * 100;
    const correct = pos.filter((s) => s >= t).length + neg.filter((s) => s < t).length;
    const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);
    return { auc: auc(pos, neg), accuracy: correct / Math.max(1, pos.length + neg.length), brandMean: mean(pos), otherMean: mean(neg), n: pos.length + neg.length };
  }
  const learned = await judge(grammarText({ style_brief: grammar.style_brief, grammar, palette: agg.palette }), grammar.negative_brief);
  const baseline = await judge(grammarText({ style_brief: heuristic.style_brief, grammar: null, palette: agg.palette }), heuristic.negative_brief);
  const [cost] = await sql<{ usd: number }[]>`select coalesce(sum(cost_usd), 0)::float as usd from ai_cost_logs where workspace_id = ${ws.id} and provider = 'anthropic' and created_at >= ${started}`;

  const row = (name: string, r: typeof learned) =>
    `| ${name} | ${r.auc.toFixed(2)} | ${(r.accuracy * 100).toFixed(0)}% | ${r.brandMean.toFixed(0)} | ${r.otherMean.toFixed(0)} | ${r.n} |`;
  console.log("\n| Profile | AUC | Accuracy | Mean score, brand | Mean score, other | Images judged |\n|---|---|---|---|---|---|");
  console.log(row("Claude grammar (v2)", learned));
  console.log(row("Heuristic brief (v1)", baseline));
  console.log(`\nEssence learned: ${grammar.essence}`);
  console.log(`Claude cost for this run: $${(cost?.usd ?? 0).toFixed(2)}`);
  await sql.end();
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
