import { NextResponse } from "next/server";
import { z } from "zod";
import { route, parseForm, badRequest } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { rateLimit } from "@/lib/rate-limit";
import { searchByDescription, searchByImage } from "@/lib/board/discover";

export const runtime = "nodejs";
export const maxDuration = 60;

const json = z.object({ workspace_id: z.string().uuid(), q: z.string().trim().min(2).max(300), limit: z.number().int().min(1).max(80).optional() });

/**
 * Smart search of the private library.
 *  - JSON { workspace_id, q }: search by description; each result says why it matched.
 *  - multipart { workspace_id, image }: search by picture. The picture is compared in memory and never saved.
 */
export const POST = route(async (req) => {
  const user = await apiUser();
  await rateLimit("default", user.id);
  if ((req.headers.get("content-type") ?? "").includes("multipart/form-data")) {
    const form = await parseForm(req);
    const workspaceId = z.string().uuid().parse(form.get("workspace_id"));
    await assertWorkspace(user, workspaceId, "viewer");
    const file = form.get("image");
    if (!(file instanceof File)) throw badRequest("Attach an image to search with");
    return NextResponse.json({ mode: "image", ...(await searchByImage(user.id, workspaceId, Buffer.from(await file.arrayBuffer()))) });
  }
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    throw badRequest("Body must be JSON or multipart/form-data");
  }
  const b = json.parse(body);
  await assertWorkspace(user, b.workspace_id, "viewer");
  return NextResponse.json({ mode: "text", ...(await searchByDescription(user.id, b.workspace_id, b.q, b.limit)) });
});
