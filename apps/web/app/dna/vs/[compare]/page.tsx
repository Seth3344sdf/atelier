import type { Metadata } from "next";
import Link from "next/link";
import { RateLimitError } from "@/lib/rate-limit";
import { comparisonByToken, type ComparisonView } from "@/lib/dna/social";
import { dnaRateLimit } from "@/lib/dna/sessions";
import { AXIS_INFO } from "@/lib/dna/axes";
import { DnaShell, Unavailable } from "@/components/dna/shell";
import { buttonVariants } from "@/components/ui/button";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Taste comparison", robots: { index: false, follow: false, nocache: true } };

function Side({ label, person }: { label: string; person: ComparisonView["guest"] }) {
  return (
    <div>
      <p className="eyebrow text-muted-foreground">{label}</p>
      <h2 className="mt-3 font-serif text-[40px] leading-[0.98] md:text-[56px]">{person.name}</h2>
      <div className="mt-5 flex h-8 overflow-hidden rounded-sm">
        {person.result.palette.map((c) => <span key={c.hex} className="flex-1" style={{ background: c.hex }} title={c.hex} />)}
      </div>
      <div className="mt-3 grid grid-cols-3 gap-2">
        {person.images.map((i) => <img key={i.id} src={i.small} alt={i.alt} className="aspect-[4/5] w-full rounded-sm object-cover" />)}
      </div>
    </div>
  );
}

export default async function ComparePage({ params }: { params: Promise<{ compare: string }> }) {
  try {
    await dnaRateLimit("view");
  } catch (e) {
    if (e instanceof RateLimitError) return <DnaShell><Unavailable title="Too many requests" text="Wait a minute and reload." /></DnaShell>;
    throw e;
  }
  const view = await comparisonByToken((await params).compare);
  if (!view) {
    return <DnaShell><Unavailable title="This comparison is not available" text="One of the two results has been made private, switched off or deleted." action={{ href: "/quiz", label: "Take the quiz" }} /></DnaShell>;
  }
  const c = view.compatibility;
  const nothing = c.agree.length === 0 && c.differ.length === 0;
  return (
    <DnaShell cta={{ href: "/quiz", label: "Take the quiz" }}>
      <main className="mx-auto max-w-6xl px-5 pb-8 pt-8 md:px-8 md:pt-14" data-testid="dna-compare">
        <p className="eyebrow text-muted-foreground">Taste DNA <span className="mx-2 text-border">/</span> Comparison</p>
        <div className="mt-6 grid gap-8 md:grid-cols-[auto_1fr] md:items-end md:gap-14">
          <p className="font-serif text-[120px] leading-[0.8] md:text-[200px]" data-testid="dna-compare-percent">{c.percent}<span className="text-[0.4em] text-muted-foreground">%</span></p>
          <div className="max-w-xl pb-2">
            <h1 className="font-serif text-[32px] leading-[1.05] md:text-[44px]">{nothing ? "Too little to go on" : c.percent >= 75 ? "You see alike" : c.percent >= 50 ? "Common ground, with edges" : "Two different eyes"}</h1>
            <p className="mt-3 text-[16px] leading-relaxed text-muted-foreground" data-testid="dna-compare-summary">{c.summary}</p>
          </div>
        </div>

        <div className="mt-14 grid gap-12 border-t border-border pt-10 md:grid-cols-2 md:gap-16">
          <Side label="Took the quiz from the link" person={view.guest} />
          <Side label="Sent the link" person={view.host} />
        </div>

        <section className="mt-16 grid gap-10 md:grid-cols-2 md:gap-16" aria-label="Where you agree and differ">
          <div>
            <h2 className="eyebrow text-muted-foreground">Where you agree</h2>
            {c.agree.length ? (
              <ul className="mt-4 divide-y divide-border border-y border-border">
                {c.agree.map((a) => <li key={a.axis} className="flex justify-between gap-6 py-3 text-[15px]"><span className="text-muted-foreground">{AXIS_INFO[a.axis].name}</span><span>Both {a.label.toLowerCase()}</span></li>)}
              </ul>
            ) : <p className="mt-4 text-[15px] text-muted-foreground">Nothing you both leaned the same way on.</p>}
          </div>
          <div>
            <h2 className="eyebrow text-muted-foreground">Where you differ</h2>
            {c.differ.length ? (
              <ul className="mt-4 divide-y divide-border border-y border-border">
                {c.differ.map((d) => <li key={d.axis} className="flex justify-between gap-6 py-3 text-[15px]"><span className="text-muted-foreground">{AXIS_INFO[d.axis].name}</span><span>{d.a} <span className="text-muted-foreground">against</span> {d.b}</span></li>)}
              </ul>
            ) : <p className="mt-4 text-[15px] text-muted-foreground">No axis where you leaned opposite ways.</p>}
          </div>
        </section>

        {view.telling && (
          <section className="mt-16" aria-labelledby="telling">
            <h2 id="telling" className="font-serif text-[36px] leading-none md:text-[48px]">{view.telling.kind === "differ" ? "The pair that shows it" : "Where you meet"}</h2>
            <p className="mt-3 max-w-lg text-[15px] leading-relaxed text-muted-foreground">
              {view.telling.kind === "differ"
                ? `On ${view.telling.axisName.toLowerCase()}, one of you kept the picture on the left and the other the one on the right.`
                : `On ${view.telling.axisName.toLowerCase()}, each of you kept one of these.`}
            </p>
            <div className="mt-6 grid grid-cols-2 gap-3 md:gap-5" data-testid="dna-compare-pair">
              {[{ img: view.telling.guest, who: view.guest.name, label: view.telling.guestLabel }, { img: view.telling.host, who: view.host.name, label: view.telling.hostLabel }].map((p) => (
                <figure key={p.img.id + p.who}>
                  <img src={p.img.src} alt={p.img.alt} className="aspect-[4/5] w-full rounded-sm object-cover" />
                  <figcaption className="mt-2 text-[13px] text-muted-foreground"><span className="text-ink">{p.who}</span> · {p.label}<br />{p.img.title}. {p.img.creator}.</figcaption>
                </figure>
              ))}
            </div>
          </section>
        )}

        <p className="mt-14 max-w-xl text-[12px] leading-relaxed text-muted-foreground">
          The percentage compares the two profiles axis by axis, counting most the axes either of you leans on. Each profile comes from about fourteen comparisons, so treat it as a conversation starter. Either person can remove this page by making their result private.
        </p>
        <div className="mt-8 flex flex-wrap gap-4">
          <Link href={`/dna/${view.guest.token}`} className={buttonVariants({ variant: "outline" })}>{view.guest.name}</Link>
          <Link href={`/dna/${view.host.token}`} className={buttonVariants({ variant: "outline" })}>{view.host.name}</Link>
        </div>
      </main>
    </DnaShell>
  );
}
