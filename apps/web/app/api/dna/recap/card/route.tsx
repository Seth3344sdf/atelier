import { route, badRequest, notFound } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { rateLimit } from "@/lib/rate-limit";
import { isCardFormat, renderCard } from "@/lib/dna/cards";
import { recapFor } from "@/lib/dna/recap";
import { recapCardContent, recapCards } from "@/lib/dna/recap-cards";
import { parsePeriod } from "@/lib/dna/recap-logic";
import { latestSessionFor } from "@/lib/dna/sessions";

export const runtime = "nodejs";

/**
 * A recap card as PNG, for members of the workspace. `period` is YYYY-MM or YYYY, `card` the card id.
 * The card shows counts, and colours and pictures taken only from the workspace's own, generated
 * and CC0 images: saved third-party images and hotlinked stock are left out.
 */
export const GET = route(async (req) => {
  const user = await apiUser();
  const p = new URL(req.url).searchParams;
  const workspaceId = p.get("workspace_id");
  if (!workspaceId) throw badRequest("workspace_id required");
  const { ws } = await assertWorkspace(user, workspaceId, "viewer");
  await rateLimit("export", user.id);
  const period = parsePeriod(p.get("period"));
  const format = p.get("format") ?? "story";
  if (!period) throw badRequest("period must be YYYY-MM or YYYY, not in the future");
  if (!isCardFormat(format)) throw badRequest("Unknown card format");
  const recap = await recapFor(user.id, workspaceId, period);
  if (!recap.enough) throw badRequest("Not enough activity in this period for a card");
  const taste = period.kind === "year" ? await latestSessionFor(null, user.id) : null;
  const cards = recapCards(recap, ws.name, taste?.result?.name ?? null);
  const card = cards.find((c) => c.id === (p.get("card") ?? cards[0]!.id));
  if (!card) throw notFound("No such card");
  const res = await renderCard(format, await recapCardContent(recap, card));
  res.headers.set("Cache-Control", "private, no-store");
  if (p.get("download")) res.headers.set("Content-Disposition", `attachment; filename="atelier-${period.key}-${card.id}.png"`);
  return res;
});
