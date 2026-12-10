import { NextResponse } from "next/server";
import { extensionSaveSchema } from "@atelier/shared";
import { route, parseBody, badRequest } from "@/lib/http";
import { extensionUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { rateLimit } from "@/lib/rate-limit";
import { fetchImage, RemoteFetchError } from "@/lib/fetch-remote";
import { ingestImage, IngestError } from "@/lib/assets";
import { preflight, withExtensionCors } from "@/lib/extension";
import { env } from "@/lib/env";
import { audit } from "@/lib/audit";

export const runtime = "nodejs";
export const maxDuration = 60;

export const OPTIONS = (req: Request) => preflight(req);

/**
 * One user-initiated save of one image (hover button / context menu / popup),
 * or a cropped screenshot of a selection. The server downloads the image
 * itself (SSRF-safe, 20MB, MIME allowlist), dedupes by sha256, and stores it
 * privately as `third_party_saved`. There is deliberately no batch variant.
 */
export const POST = route(async (req) => {
  const user = await extensionUser(req, "save");
  await rateLimit("extensionSave", user.id);
  const body = await parseBody(req, extensionSaveSchema);
  const { ws } = await assertWorkspace(user, body.workspace_id, "editor");

  let buffer: Buffer;
  let sourceUrl: string | null = null;
  try {
    if (body.image_url) {
      if (body.image_url.startsWith("data:")) throw badRequest("Inline data images can't be saved; use “Save screenshot of selection”");
      const r = await fetchImage(body.image_url, { referer: body.page_url });
      buffer = r.buffer;
      sourceUrl = r.finalUrl;
    } else {
      const b64 = body.screenshot_data_url!.slice(body.screenshot_data_url!.indexOf(",") + 1);
      buffer = Buffer.from(b64, "base64");
    }
    const r = await ingestImage({
      workspaceId: ws.id,
      userId: user.id,
      buffer,
      origin: "extension",
      license: "third_party_saved",
      sourceUrl,
      sourcePageUrl: body.page_url,
      sourceTitle: body.page_title || null,
      allowAiTraining: false,
      boardId: body.board_id ?? null,
      context: { alt: body.alt_text || undefined },
    });
    await audit({ workspaceId: ws.id, actorId: user.id, action: "assets.extension_save", meta: { assetId: r.id, duplicate: r.duplicate, screenshot: !body.image_url } });
    return withExtensionCors(
      NextResponse.json({ id: r.id, duplicate: r.duplicate, library_url: `${env().APP_URL}/w/${ws.slug}/library?asset=${r.id}` }, { status: r.duplicate ? 200 : 201 }),
      req,
    );
  } catch (e) {
    if (e instanceof RemoteFetchError || e instanceof IngestError) {
      const limit = e instanceof IngestError && e.code === "plan_limit";
      return withExtensionCors(NextResponse.json({ error: limit ? "plan_limit" : "save_failed", message: e.message }, { status: limit ? 402 : 422 }), req);
    }
    throw e;
  }
});
