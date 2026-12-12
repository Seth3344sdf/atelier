import "server-only";
import { RecapView } from "@/components/dna/recap-view";
import { requireWorkspace } from "../workspace";
import { recapFor } from "./recap";
import { recapCards } from "./recap-cards";
import { monthKey, parsePeriod } from "./recap-logic";
import { latestSessionFor } from "./sessions";

/** The recap page for a month (`kind` "month") or a year ("year"). An invalid or future period falls back to the current one. */
export async function recapPage(slug: string, kind: "month" | "year", value: string | undefined) {
  const { user, ws } = await requireWorkspace(slug);
  const now = new Date();
  const current = kind === "month" ? monthKey(now) : String(now.getUTCFullYear());
  const asked = parsePeriod(value, now);
  const period = (asked && asked.kind === kind ? asked : null) ?? parsePeriod(current, now)!;
  const recap = await recapFor(user.id, ws.id, period);
  const taste = kind === "year" ? await latestSessionFor(null, user.id) : null;
  const base = `/w/${ws.slug}/dna`;
  const link = (d: Date) => (kind === "month" ? { href: `${base}/recap?month=${monthKey(d)}`, label: new Intl.DateTimeFormat("en-GB", { month: "long", timeZone: "UTC" }).format(d) } : { href: `${base}/wrapped?year=${d.getUTCFullYear()}`, label: String(d.getUTCFullYear()) });
  const before = kind === "month" ? new Date(Date.UTC(period.from.getUTCFullYear(), period.from.getUTCMonth() - 1, 1)) : new Date(Date.UTC(period.from.getUTCFullYear() - 1, 0, 1));
  const after = period.to;
  return (
    <RecapView
      recap={recap}
      cards={recap.enough ? recapCards(recap, ws.name, taste?.result?.name ?? null) : []}
      workspace={{ id: ws.id, slug: ws.slug, name: ws.name }}
      prev={before.getUTCFullYear() >= 2024 ? link(before) : null}
      next={after <= now ? link(after) : null}
      other={kind === "month" ? { href: `${base}/wrapped?year=${period.from.getUTCFullYear()}`, label: `Wrapped ${period.from.getUTCFullYear()}` } : { href: `${base}/recap?month=${monthKey(now)}`, label: "This month" }}
    />
  );
}
