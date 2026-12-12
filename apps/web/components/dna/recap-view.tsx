import Link from "next/link";
import type { Recap } from "@/lib/dna/recap";
import type { RecapCard } from "@/lib/dna/recap-cards";
import { MIN_RECAP_EVENTS, monthLabel, totalEvents } from "@/lib/dna/recap-logic";

/** A month or a year of a workspace's taste, from its own data. Server component. */
export function RecapView({ recap, cards, workspace, prev, next, other }: {
  recap: Recap;
  cards: RecapCard[];
  workspace: { id: string; slug: string; name: string };
  prev: { href: string; label: string } | null;
  next: { href: string; label: string } | null;
  other: { href: string; label: string };
}) {
  const c = recap.counts;
  const year = recap.period.kind === "year";
  const cardUrl = (id: string, format: string, download = false) => `/api/dna/recap/card?workspace_id=${workspace.id}&period=${recap.period.key}&card=${id}&format=${format}${download ? "&download=1" : ""}`;
  const figures = [
    { n: c.saved + c.uploaded, label: "kept", detail: `${c.saved} saved, ${c.uploaded} uploaded` },
    { n: c.made, label: "made", detail: "generated or edited here" },
    { n: c.approved + c.favourites, label: "approved", detail: `${c.favourites} of them favourites` },
    { n: c.rejected, label: "rejected", detail: "with a reason where you gave one" },
  ];
  return (
    <div className="mx-auto max-w-5xl px-6 py-10 md:px-10 md:py-14" data-testid="dna-recap">
      <p className="eyebrow text-muted-foreground"><Link href={`/w/${workspace.slug}/dna`} className="hover:text-ink">Taste DNA</Link> <span className="mx-2 text-border">/</span> {year ? "Wrapped" : "Monthly recap"}</p>
      <div className="mt-5 flex flex-wrap items-end justify-between gap-4">
        <h1 className="font-serif text-[56px] leading-[0.96] md:text-[88px]" data-testid="recap-title">{recap.period.label}</h1>
        <nav className="flex items-center gap-5 pb-2 text-[14px]" aria-label="Other periods">
          {prev && <Link href={prev.href} className="text-ink underline decoration-ink/30 underline-offset-4" data-testid="recap-prev">{prev.label}</Link>}
          {next && <Link href={next.href} className="text-ink underline decoration-ink/30 underline-offset-4">{next.label}</Link>}
          <Link href={other.href} className="text-muted-foreground underline decoration-ink/20 underline-offset-4 hover:text-ink">{other.label}</Link>
        </nav>
      </div>
      <p className="mt-3 text-[15px] text-muted-foreground">{workspace.name}. From this workspace&apos;s own activity only.</p>

      {!recap.enough ? (
        <section className="mt-12 border-t border-border pt-10" data-testid="recap-empty">
          <h2 className="font-serif text-[36px] leading-tight">Not enough yet for a recap</h2>
          <p className="mt-3 max-w-xl text-[15px] leading-relaxed text-muted-foreground">
            {totalEvents(c) === 0 ? "Nothing was saved, rated or made in this period." : `Only ${totalEvents(c)} thing${totalEvents(c) === 1 ? "" : "s"} happened in this period.`} A recap needs at least {MIN_RECAP_EVENTS} saves, ratings, generations or exports, or its numbers would say more than they know.
          </p>
          <Link href={`/w/${workspace.slug}/library`} className="mt-5 inline-block text-[15px] text-ink underline decoration-ink/30 underline-offset-[6px]">Open the library</Link>
        </section>
      ) : (
        <>
          <dl className="mt-12 grid grid-cols-2 gap-y-8 border-y border-border py-8 md:grid-cols-4" data-testid="recap-figures">
            {figures.map((f) => (
              <div key={f.label}>
                <dd className="font-serif text-[64px] leading-none">{f.n}</dd>
                <dt className="mt-2 text-[15px]">{f.label}</dt>
                <p className="text-[12px] text-muted-foreground">{f.detail}</p>
              </div>
            ))}
          </dl>
          {c.exported > 0 && <p className="mt-3 text-[13px] text-muted-foreground">{c.exported} export{c.exported === 1 ? "" : "s"} sent out.</p>}

          <section className="mt-14" aria-labelledby="recap-colours">
            <h2 id="recap-colours" className="eyebrow text-muted-foreground">Top colours</h2>
            {recap.colours.length ? (
              <>
                <ul className="mt-4 grid grid-cols-3 md:grid-cols-6" data-testid="recap-colours">
                  {recap.colours.map((col) => (
                    <li key={col.hex}>
                      <span className="block h-24 md:h-32" style={{ background: col.hex }} />
                      <span className="mt-2 block font-mono text-[12px]">{col.hex.toUpperCase()}</span>
                      <span className="block text-[12px] capitalize text-muted-foreground">{col.name}</span>
                    </li>
                  ))}
                </ul>
                <p className="mt-3 text-[12px] text-muted-foreground">Measured across every image added in this period.</p>
              </>
            ) : <p className="mt-4 text-sm text-muted-foreground">No measured palettes in this period yet.</p>}
          </section>

          <section className="mt-14 grid gap-10 md:grid-cols-2" aria-label="Profile and subjects">
            <div>
              <h2 className="eyebrow text-muted-foreground">How the brand profile moved</h2>
              <p className="mt-4 text-[17px] leading-relaxed" data-testid="recap-shift">{recap.shift.summary}</p>
              <p className="mt-2 text-[13px] text-muted-foreground">{recap.shift.versions} new version{recap.shift.versions === 1 ? "" : "s"} of the profile in this period.</p>
              {recap.shift.coloursAdded.length > 0 && (
                <div className="mt-4 flex items-center gap-2 text-[13px] text-muted-foreground">New in the palette {recap.shift.coloursAdded.map((h) => <span key={h} className="size-5 rounded-full ring-1 ring-ink/15" style={{ background: h }} title={h} />)}</div>
              )}
            </div>
            <div>
              <h2 className="eyebrow text-muted-foreground">What you kept coming back to</h2>
              {recap.topTags.length ? (
                <ul className="mt-4 divide-y divide-border border-y border-border text-[15px]">
                  {recap.topTags.slice(0, 6).map((t) => <li key={t.tag} className="flex justify-between py-2"><span className="capitalize">{t.tag}</span><span className="text-muted-foreground">{t.n} images</span></li>)}
                </ul>
              ) : <p className="mt-4 text-sm text-muted-foreground">Not enough tagged images to name a subject.</p>}
              {year && recap.busiest && <p className="mt-4 text-[14px] text-muted-foreground">Busiest month: <span className="text-ink">{monthLabel(recap.busiest)}</span>.</p>}
            </div>
          </section>

          <section className="mt-16 border-t border-border pt-10" aria-labelledby="recap-cards">
            <h2 id="recap-cards" className="font-serif text-[36px] leading-none">{year ? "Six cards for the year" : "A card to share"}</h2>
            <p className="mt-3 max-w-2xl text-[14px] leading-relaxed text-muted-foreground" data-testid="recap-card-note">
              Cards show counts, and colours and pictures from your own, generated and public-domain images only.
              {recap.card.excluded > 0 ? ` ${recap.card.excluded} saved web or stock image${recap.card.excluded === 1 ? " was" : "s were"} left out: they stay inside the workspace.` : ""}
            </p>
            <ul className="mt-8 grid grid-cols-2 gap-4 md:grid-cols-3 md:gap-6" data-testid="recap-cards">
              {cards.map((card) => (
                <li key={card.id}>
                  <img src={cardUrl(card.id, "story")} alt={`${card.title}. ${card.line}`} width={1080} height={1920} loading="lazy" className="w-full rounded-sm bg-surface ring-1 ring-ink/10" />
                  <p className="mt-2 flex flex-wrap gap-x-4 text-[13px]">
                    <a href={cardUrl(card.id, "story", true)} className="text-ink underline decoration-ink/30 underline-offset-4" data-testid="recap-download">Story</a>
                    <a href={cardUrl(card.id, "portrait", true)} className="text-ink underline decoration-ink/30 underline-offset-4">Portrait</a>
                    <a href={cardUrl(card.id, "square", true)} className="text-ink underline decoration-ink/30 underline-offset-4">Square</a>
                  </p>
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
    </div>
  );
}
