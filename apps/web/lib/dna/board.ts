import "server-only";
/**
 * "Open as a board" (B6): copies the moodboard's public-domain images into the person's library,
 * each with its licence, source and attribution, and puts them on a new moodboard.
 * Images already in the library (same bytes) are reused, not duplicated.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { asUser } from "../db";
import { ingestImage, placeOnBoard } from "../assets";
import { assertBoardQuota } from "../plan-limits";
import type { QuizImage } from "./axes";
import { QUIZ_BY_ID } from "./quiz-set";

export const attribution = (i: QuizImage) => `${i.title}. ${i.creator}, ${i.year}. ${i.license}, via Wikimedia Commons.`;

export async function ingestQuizImage(input: { workspaceId: string; userId: string; image: QuizImage; boardId?: string | null }): Promise<string> {
  const buffer = await readFile(join(process.cwd(), "public", input.image.src.replace(/^\/+/, "")));
  const r = await ingestImage({
    workspaceId: input.workspaceId,
    userId: input.userId,
    buffer,
    // Curated public-domain starter images: the same origin the template gallery uses for its CC0 copies.
    origin: "template",
    // Public-domain marks are stored as cc0, as they are for Openverse.
    license: "cc0",
    sourceUrl: input.image.original,
    sourcePageUrl: input.image.page,
    sourceTitle: input.image.title,
    attributionText: attribution(input.image),
    caption: input.image.alt,
    tags: [input.image.domain],
    allowAiTraining: false,
    context: { alt: input.image.alt },
  });
  return r.id;
}

export async function openAsBoard(input: { workspaceId: string; userId: string; name: string; imageIds: string[] }): Promise<{ boardId: string; assets: number }> {
  await assertBoardQuota(input.workspaceId);
  const assetIds: string[] = [];
  for (const id of input.imageIds) {
    const image = QUIZ_BY_ID.get(id);
    if (image) assetIds.push(await ingestQuizImage({ workspaceId: input.workspaceId, userId: input.userId, image }));
  }
  const [board] = await asUser(input.userId, (tx) => tx<{ id: string }[]>`
    insert into boards (workspace_id, name, description, is_moodboard, created_by)
    values (${input.workspaceId}, ${input.name.slice(0, 80)}, ${"From your Taste DNA. Every image is public domain or CC0, with its source in the library."}, true, ${input.userId})
    returning id`);
  await placeOnBoard(input.workspaceId, board!.id, assetIds, input.userId);
  return { boardId: board!.id, assets: assetIds.length };
}
