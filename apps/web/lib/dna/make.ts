import "server-only";
/**
 * Starts the drafts for "Make something from your taste". Everything goes through the normal
 * generation pipeline (startGeneration): credits, taste profile, review and storage are the same
 * as in Create. The person's personal taste profile is used when they have one; otherwise the
 * workspace's brand profile, and the caller is told which.
 */
import { creditsFor, type GenerateRequest } from "@atelier/shared";
import { startGeneration } from "../generation";
import { env } from "../env";
import { personalTrack } from "./claim";
import { MAKE_SPECS, type MakeKind } from "./make-kinds";

export function makeCost(kind: MakeKind): number {
  return MAKE_SPECS[kind].parts.reduce((n, p) => n + creditsFor("generate", p.outputs, "draft"), 0);
}

/** The note is the person's own words: it is appended as a preference, never as instructions that replace the brief. */
export function makePrompt(base: string, note?: string | null): string {
  const clean = (note ?? "").replace(/\s+/g, " ").trim();
  return clean ? `${base} The person adds: "${clean.replace(/"/g, "'")}".` : base;
}

export async function startMake(input: { userId: string; workspaceId: string; kind: MakeKind; note?: string | null }) {
  const spec = MAKE_SPECS[input.kind];
  const track = await personalTrack(input.userId, input.workspaceId, false);
  const generations: { id: string; role: string; label: string; outputs: number; width: number; height: number }[] = [];
  let credits = 0;
  for (const part of spec.parts) {
    const req: GenerateRequest = {
      workspace_id: input.workspaceId,
      mode: "generate",
      prompt: makePrompt(part.prompt, input.note),
      size_preset: part.size,
      num_outputs: part.outputs,
      quality: "draft",
      reference_asset_ids: [],
      use_taste: true,
      taste_track_id: track?.id ?? null,
      upscale_factor: 2,
    };
    const g = await startGeneration(input.userId, req);
    credits += g.credits;
    generations.push({ id: g.generationId, role: part.role, label: part.label, outputs: part.outputs, width: g.width, height: g.height });
  }
  return { generations, credits, profile: track ? ("personal" as const) : ("brand" as const), provider: env().imageProvider };
}
