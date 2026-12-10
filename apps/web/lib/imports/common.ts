import "server-only";
import { z } from "zod";
import { uuid } from "@atelier/shared";
import { ingestImage, IngestError } from "../assets";
import type { AssetOrigin } from "@atelier/shared";

/** "inspiration" = someone else's work (private, never trainable); the rest are the brand's own. */
export const importKindSchema = z.enum(["inspiration", "past_work", "product", "logo"]).default("inspiration");
export type ImportKind = z.infer<typeof importKindSchema>;

export const importTargetSchema = z.object({
  workspace_id: uuid,
  board_id: uuid.nullish(),
  kind: importKindSchema,
  allow_ai_training: z.boolean().default(false),
});

export interface ImportItemResult {
  name: string;
  id?: string;
  duplicate?: boolean;
  error?: string;
}

export async function ingestOwnFile(opts: {
  workspaceId: string;
  userId: string;
  boardId?: string | null;
  kind: ImportKind;
  allowTraining: boolean;
  origin: AssetOrigin;
  name: string;
  buffer: Buffer;
  sourceUrl?: string;
  sourcePageUrl?: string;
  title?: string;
  tags?: string[];
}): Promise<ImportItemResult> {
  const owned = opts.kind !== "inspiration";
  try {
    const r = await ingestImage({
      workspaceId: opts.workspaceId,
      userId: opts.userId,
      buffer: opts.buffer,
      origin: opts.origin,
      license: owned ? "owned" : "third_party_saved",
      sourceUrl: opts.sourceUrl ?? null,
      sourcePageUrl: opts.sourcePageUrl ?? null,
      sourceTitle: opts.title ?? opts.name,
      tags: opts.tags,
      isBrandOwned: owned,
      isPastWork: opts.kind === "past_work",
      isProductPhoto: opts.kind === "product",
      isLogo: opts.kind === "logo",
      allowAiTraining: owned && opts.allowTraining,
      boardId: opts.boardId ?? null,
      context: { filename: opts.name },
    });
    return { name: opts.name, ...r };
  } catch (err) {
    if (err instanceof IngestError) return { name: opts.name, error: err.message };
    throw err;
  }
}
