import "server-only";
/** The story cards of a recap: one for a month, six for a year (Wrapped). Shared by the page and the PNG route. */
import { loadAssetBytes } from "../assets";
import type { CardContent } from "./cards";
import type { Recap } from "./recap";
import { monthLabel, totalEvents } from "./recap-logic";

export interface RecapCard {
  id: string;
  eyebrow: string;
  title: string;
  line: string;
  /** Whether the card carries pictures (only ever owned, generated or CC0 ones). */
  pictures: boolean;
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function recapCards(r: Recap, workspaceName: string, tasteName?: string | null): RecapCard[] {
  const c = r.counts;
  const eyebrow = `${workspaceName} · ${r.period.label}`;
  const kept = c.saved + c.uploaded;
  if (r.period.kind === "month") {
    return [{ id: "month", eyebrow, title: `${plural(kept, "image")} kept, ${c.made} made`, line: `${c.approved + c.favourites} approved · ${c.rejected} rejected · ${plural(c.exported, "export")}`, pictures: true }];
  }
  const cards: RecapCard[] = [
    { id: "numbers", eyebrow, title: `${plural(totalEvents(c), "decision")}`, line: `${kept} kept · ${c.made} made · ${c.approved + c.favourites} approved · ${c.rejected} rejected`, pictures: false },
    { id: "colours", eyebrow, title: "Your colours", line: r.card.colours.slice(0, 3).map((x) => x.name).join(" · ") || "Not enough of your own images to measure", pictures: false },
    { id: "made", eyebrow, title: `${plural(c.made, "image")} made`, line: `${plural(c.exported, "export")} sent out`, pictures: true },
  ];
  if (r.busiest) cards.push({ id: "busiest", eyebrow, title: monthLabel(r.busiest).split(" ")[0]!, line: `Your busiest month: ${plural(r.months.find((m) => m.key === r.busiest)?.n ?? 0, "image")}`, pictures: false });
  if (r.topTags.length) cards.push({ id: "subjects", eyebrow, title: cap(r.topTags.slice(0, 2).map((t) => t.tag).join(" & ")), line: `What you kept coming back to: ${r.topTags.slice(0, 5).map((t) => t.tag).join(", ")}`, pictures: false });
  cards.push({ id: "taste", eyebrow, title: tasteName ?? "How the profile moved", line: tasteName ? "Your taste, by name" : r.shift.summary.slice(0, 90), pictures: false });
  return cards.slice(0, 6);
}

/** The content of one card, with its pictures loaded. Pictures and colours come only from `recap.card`. */
export async function recapCardContent(r: Recap, card: RecapCard): Promise<CardContent> {
  const images: Buffer[] = [];
  if (card.pictures) {
    for (const a of r.card.assets.slice(0, 3)) {
      try { images.push((await loadAssetBytes(a)).buffer); } catch { /* a missing file leaves a gap, not an error */ }
    }
  }
  return { eyebrow: card.eyebrow, title: card.title, line: card.line, palette: r.card.colours.map((c) => c.hex), images, footer: r.period.kind === "year" ? "Wrapped" : "Monthly recap" };
}
