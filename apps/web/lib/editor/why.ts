import "server-only";
/**
 * "Why?" for one image (D22): what in it strains the taste profile, the defects found in it, and
 * one edit that would fix it. Built on `explainFit` (Claude looks at the image when configured,
 * the local explanation otherwise; `source` says which) and on the review stored with the
 * generation. Nothing here is invented: every point names the rule, colour or defect it rests on.
 */
import { asUser } from "../db";
import { notFound } from "../http";
import { explainFit } from "../taste/advanced";
import { defectLabel } from "./defects";

export interface WhyPoint {
  kind: "rule" | "colour" | "defect" | "review";
  text: string;
  rule?: string;
  fix: string;
}

export interface WhyPanel {
  score: number | null;
  source: "claude" | "local";
  /** Fewer than two real reasons were found: say so rather than pad. */
  thin: boolean;
  fits: string[];
  breaks: WhyPoint[];
  /** One instruction that addresses every point; null when there is nothing to fix. */
  fix_instruction: string | null;
  basis: { rules: number; colours: number; pairs: number };
}

export function buildFix(points: WhyPoint[]): string | null {
  if (points.length === 0) return null;
  const parts = [...new Set(points.map((p) => p.fix.replace(/[.\s]+$/, "")))].slice(0, 4);
  return `${parts.join(". ")}. Keep the subject, the composition and everything else as they are.`.slice(0, 1000);
}

export async function whyPanel(userId: string, input: { workspaceId: string; assetId: string; trackId?: string | null; claude?: boolean }): Promise<WhyPanel> {
  const found = await asUser(userId, async (tx) => {
    const [a] = await tx<{ id: string; generation_id: string | null }[]>`select id, generation_id from assets where id = ${input.assetId} and workspace_id = ${input.workspaceId} and status = 'active'`;
    if (!a) return null;
    const [g] = a.generation_id
      ? await tx<{ scores: { asset_id: string; critic?: { note: string; defects: string[] }; local_defects?: string[] }[] | null }[]>`select scores from generations where id = ${a.generation_id}`
      : [];
    return { score: g?.scores?.find((s) => s.asset_id === a.id) ?? null };
  });
  if (!found) throw notFound("Image not found");
  const fit = await explainFit(input.assetId, { workspaceId: input.workspaceId, trackId: input.trackId, userId }, { claude: input.claude ?? true });
  const breaks: WhyPoint[] = [];
  if (fit.caution && fit.score !== null) {
    const c = fit.caution;
    breaks.push({
      kind: c.kind === "colour" ? "colour" : "rule",
      text: c.text,
      rule: c.rule,
      fix: c.rule ? `Change the image so it follows this rule: “${c.rule}”` : c.hex ? `Shift the colours toward the brand palette, especially ${c.hex}` : "Bring the colours and the light closer to the brand's usual look",
    });
  }
  const defects = [...new Set([...(found.score?.critic?.defects ?? []), ...(found.score?.local_defects ?? [])])];
  for (const d of defects) {
    breaks.push({ kind: "defect", text: `${defectLabel(d)} was detected in this image.`, fix: d === "letterbox" ? "Fill the whole frame: remove the plain bars at the edges by extending the scene" : d === "blank" ? "Render the scene again: the image is blank" : `Remove the ${defectLabel(d).toLowerCase()}` });
  }
  if (found.score?.critic?.note && defects.length === 0 && breaks.length === 0 && fit.score !== null && fit.score < 0.6) {
    breaks.push({ kind: "review", text: found.score.critic.note, fix: found.score.critic.note });
  }
  return { score: fit.score, source: fit.source, thin: fit.thin, fits: fit.reasons.map((r) => r.text), breaks, fix_instruction: buildFix(breaks), basis: fit.basis };
}
