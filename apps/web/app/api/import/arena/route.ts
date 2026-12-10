import { NextResponse } from "next/server";
import { z } from "zod";
import { uuid } from "@atelier/shared";
import { route, parseBody, badRequest } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { rateLimit } from "@/lib/rate-limit";
import { arenaAuthorizeUrl, arenaChannelImages, arenaOwnChannels, arenaToken } from "@/lib/imports/arena";
import { fetchImage, RemoteFetchError } from "@/lib/fetch-remote";
import { ingestOwnFile, type ImportItemResult } from "@/lib/imports/common";
import { audit } from "@/lib/audit";

export const runtime = "nodejs";
export const maxDuration = 300;

/** GET ?workspace=slug → redirect to Are.na OAuth consent. */
export const GET = route(async (req) => {
  await apiUser();
  const slug = new URL(req.url).searchParams.get("workspace");
  if (!slug || !/^[a-z0-9-]{2,64}$/.test(slug)) throw badRequest("workspace slug required");
  return NextResponse.redirect(await arenaAuthorizeUrl(slug));
});

const bodySchema = z.object({ workspace_id: uuid, board_id: uuid.nullish(), channel_slug: z.string().regex(/^[a-z0-9-]{1,200}$/i) });

/** Import image blocks from one of the user's own channels. */
export const POST = route(async (req) => {
  const user = await apiUser();
  const body = await parseBody(req, bodySchema);
  await assertWorkspace(user, body.workspace_id, "editor");
  await rateLimit("import", user.id);
  const token = await arenaToken();
  const { me } = await arenaOwnChannels(token);
  const blocks = await arenaChannelImages(token, body.channel_slug, me.id);
  const results: ImportItemResult[] = [];
  for (const b of blocks) {
    if (!b.imageUrl) continue;
    try {
      const { buffer } = await fetchImage(b.imageUrl);
      results.push(
        await ingestOwnFile({
          workspaceId: body.workspace_id,
          userId: user.id,
          boardId: body.board_id,
          kind: "inspiration",
          allowTraining: false,
          origin: "arena",
          name: b.title ?? `block-${b.id}`,
          buffer,
          sourceUrl: b.imageUrl,
          sourcePageUrl: b.sourceUrl ?? b.blockUrl,
          title: b.title ?? undefined,
        }),
      );
    } catch (e) {
      if (e instanceof RemoteFetchError) results.push({ name: b.title ?? String(b.id), error: e.message });
      else throw e;
    }
  }
  await audit({ workspaceId: body.workspace_id, actorId: user.id, action: "assets.import_arena", meta: { channel: body.channel_slug, count: results.filter((r) => r.id).length } });
  return NextResponse.json({ results });
});
