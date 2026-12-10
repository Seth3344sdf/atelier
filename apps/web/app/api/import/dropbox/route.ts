import { NextResponse } from "next/server";
import { z } from "zod";
import { route, parseBody } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { rateLimit } from "@/lib/rate-limit";
import { fetchImage, RemoteFetchError } from "@/lib/fetch-remote";
import { importTargetSchema, ingestOwnFile, type ImportItemResult } from "@/lib/imports/common";
import { audit } from "@/lib/audit";

export const runtime = "nodejs";
export const maxDuration = 300;

/** The Chooser's "direct" links are temporary and always on this host. */
const DROPBOX_HOSTS = new Set(["dl.dropboxusercontent.com"]);

const bodySchema = importTargetSchema.extend({
  files: z
    .array(
      z.object({
        link: z.string().url().refine((u) => DROPBOX_HOSTS.has(new URL(u).hostname) && u.startsWith("https://"), "Only Dropbox Chooser direct links are accepted"),
        name: z.string().max(300),
      }),
    )
    .min(1)
    .max(100),
});

/** Files the user picked with the Dropbox Chooser (linkType: "direct"). */
export const POST = route(async (req) => {
  const user = await apiUser();
  const body = await parseBody(req, bodySchema);
  await assertWorkspace(user, body.workspace_id, "editor");
  await rateLimit("import", user.id);
  const results: ImportItemResult[] = [];
  for (const f of body.files) {
    try {
      const { buffer } = await fetchImage(f.link);
      results.push(
        await ingestOwnFile({
          workspaceId: body.workspace_id,
          userId: user.id,
          boardId: body.board_id,
          kind: body.kind,
          allowTraining: body.allow_ai_training,
          origin: "dropbox",
          name: f.name,
          buffer,
        }),
      );
    } catch (e) {
      if (e instanceof RemoteFetchError) results.push({ name: f.name, error: e.message });
      else throw e;
    }
  }
  await audit({ workspaceId: body.workspace_id, actorId: user.id, action: "assets.import_dropbox", meta: { count: results.filter((r) => r.id).length } });
  return NextResponse.json({ results });
});
