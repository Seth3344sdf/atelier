import { route, notFound } from "@/lib/http";
import { getSessionUser } from "@/lib/auth/session";
import { isCardFormat, leanLine, renderCard } from "@/lib/dna/cards";
import { QUIZ_BY_ID } from "@/lib/dna/quiz-set";
import { canView, dnaRateLimit, readOwner, sessionByToken } from "@/lib/dna/sessions";

export const runtime = "nodejs";
type Ctx = { params: Promise<{ token: string; format: string }> };

/**
 * A share card as PNG. Shows the name, the leans, the palette and pictures from the public-domain
 * quiz set: nothing from anyone's library. `?download=1` sends it as a file.
 */
export const GET = route<Ctx>(async (req, { params }) => {
  await dnaRateLimit("card");
  const { token, format } = await params;
  const name = format.replace(/\.png$/, "");
  if (!isCardFormat(name)) throw notFound();
  const session = await sessionByToken(token);
  if (!session || session.status !== "complete" || !session.result) throw notFound();
  if (session.visibility === "off" || !canView(session, await readOwner(), await getSessionUser().catch(() => null))) throw notFound();
  const r = session.result;
  const res = await renderCard(name, {
    eyebrow: "Taste DNA",
    title: r.name,
    line: leanLine(r.scores),
    palette: r.palette.map((p) => p.hex),
    images: r.moodboard.flatMap((id) => QUIZ_BY_ID.get(id)?.src ?? []),
  });
  if (new URL(req.url).searchParams.get("download")) {
    res.headers.set("Content-Disposition", `attachment; filename="taste-dna-${name}.png"`);
  }
  return res;
});
