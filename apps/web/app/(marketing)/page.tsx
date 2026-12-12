import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { MATERIALS, plate, type PlateName } from "@/lib/plates";

// What Atelier would read from the references in step one.
const LEARNED_PALETTE = ["#08080a", "#7c8799", "#e4e9f0", "#b9a3ff", "#8dffd8", "#e6bf66"];
const LEARNED_MOOD = ["Iridescent", "Gilded", "Orbital"];

const PRINCIPLES = [
  { title: "Private by default", text: "Every workspace is sealed off from every other. There is no public feed." },
  { title: "No scraping, ever", text: "Images come in one at a time, by you: a click in the extension, an upload, your own exports, or public-domain stock." },
  { title: "Your look stays yours", text: "Your taste profile is built from your workspace only. Saved web images are never used for training." },
];

function Plate({ name, className, raw = false }: { name: PlateName; className?: string; raw?: boolean }) {
  const p = plate(name);
  return <img src={raw && p.rawSrc ? p.rawSrc : p.src} alt={raw ? `${p.source.title}, ${p.source.creator}` : p.alt} className={className} loading="lazy" />;
}

/** One of the three pairings: a plate with its mission-style caption. */
function Pairing({ n, name }: { n: string; name: PlateName }) {
  const p = plate(name);
  const m = MATERIALS[p.material];
  return (
    <figure>
      <Plate name={name} className="aspect-[4/5] w-full rounded-md object-cover ring-1 ring-ink/10" />
      <figcaption className="mt-4">
        <p className="eyebrow text-ink"><span className="text-muted-foreground">{n}</span> {m.pair} × {m.label}</p>
        <p className="mt-1.5 text-[13px] text-muted-foreground">{p.source.title}. {p.source.creator}, {p.source.year}.</p>
      </figcaption>
    </figure>
  );
}

export default function Landing() {
  return (
    <main>
      {/* Hero */}
      <section className="mx-auto max-w-6xl px-6 pb-24 pt-14 md:pt-20">
        <p className="eyebrow text-muted-foreground">The creative workspace for brands</p>
        <h1 className="text-chrome mt-6 max-w-4xl font-serif text-[56px] leading-[0.98] md:text-[92px]">
          Your taste, learned.<br /> Your visuals, <em className="text-holo whitespace-nowrap italic">on brand.</em>
        </h1>
        <div className="mt-8 flex flex-wrap items-end justify-between gap-8">
          <p className="max-w-lg text-[17px] leading-relaxed text-muted-foreground">
            Save the images you love. Atelier learns your palette, light and finish, then makes posts and ads that look like you, in every size each platform needs.
          </p>
          <div className="flex flex-wrap items-center gap-6">
            <Link href="/login" className={buttonVariants({ variant: "accent", size: "lg" })}>Start free</Link>
            <Link href="/quiz" data-testid="landing-quiz-cta" className="flex items-center gap-1.5 text-[15px] text-ink underline decoration-ink/30 underline-offset-[6px] hover:decoration-ink">
              Find your taste in 60 seconds <ArrowRight className="size-4" />
            </Link>
          </div>
        </div>
        <div className="mt-16 grid gap-x-5 gap-y-10 sm:grid-cols-3">
          <Pairing n="01" name="holo-canna" />
          <Pairing n="02" name="chrome-earth" />
          <Pairing n="03" name="gold-angel" />
        </div>
        <p className="mt-8 text-[13px] text-muted-foreground">
          Old pictures, new finishes: every plate here is a public-domain image, refinished in code. <Link href="/credits" className="text-ink underline decoration-ink/30 underline-offset-4 hover:decoration-ink">Sources and credits</Link>
        </p>
      </section>

      {/* How it works */}
      <section className="border-t border-border py-24">
        <div className="mx-auto max-w-6xl px-6">
          <p className="eyebrow text-muted-foreground">How it works</p>
          <h2 className="mt-4 max-w-2xl font-serif text-[48px] leading-[1.04]">From a folder of references to a finished look.</h2>
          <div className="mt-14 grid gap-12 md:grid-cols-3 md:gap-8">
            <Step n="01" title="Collect what moves you" text="Save single images from the web with their source link, upload your past work and product shots, or pick public-domain stock.">
              <div className="grid h-full grid-cols-2 gap-2">
                <Plate raw name="holo-canna" className="h-full w-full rounded-sm object-cover" />
                <Plate raw name="chrome-earth" className="h-full w-full rounded-sm object-cover" />
                <Plate raw name="gold-angel" className="h-full w-full rounded-sm object-cover" />
                <Plate raw name="holo-rose" className="h-full w-full rounded-sm object-cover" />
              </div>
            </Step>
            <Step n="02" title="Atelier learns your look" text="Palette, light, composition and mood, written into a profile you can read and edit. It belongs to your workspace alone.">
              <div className="flex h-full flex-col justify-between rounded-sm border border-border bg-white p-5">
                <div>
                  <p className="eyebrow text-muted-foreground">Palette</p>
                  <div className="mt-3 flex h-9 overflow-hidden rounded-sm ring-1 ring-ink/10">
                    {LEARNED_PALETTE.map((c) => <span key={c} className="flex-1" style={{ background: c }} />)}
                  </div>
                </div>
                <div>
                  <p className="eyebrow text-muted-foreground">Mood</p>
                  <p className="text-gold mt-2 inline-block font-serif text-[30px] italic leading-tight">{LEARNED_MOOD.join(", ")}</p>
                </div>
                <dl className="grid gap-2 border-t border-border pt-4 text-[13px]">
                  <div className="flex justify-between gap-4"><dt className="text-muted-foreground">Finish</dt><dd>Foil, chrome, leaf</dd></div>
                  <div className="flex justify-between gap-4"><dt className="text-muted-foreground">Ground</dt><dd>Black, lit from the front</dd></div>
                  <div className="flex justify-between gap-4"><dt className="text-muted-foreground">Subjects</dt><dd>Flora, planets, saints</dd></div>
                </dl>
              </div>
            </Step>
            <Step n="03" title="Create in every size" text="Describe a post and get it in your look, then export every platform size, cropped around the subject.">
              <div className="grid h-full grid-cols-[1.3fr_1fr] content-center items-end gap-3 rounded-sm border border-border bg-white p-5">
                <Crop label="Story" ratio="9:16" className="aspect-[9/16]" />
                <div className="grid gap-3">
                  <Crop label="Post" ratio="4:5" className="aspect-[4/5]" />
                  <Crop label="Square" ratio="1:1" className="aspect-square" />
                </div>
              </div>
            </Step>
          </div>
        </div>
      </section>

      {/* More plates */}
      <section className="mx-auto max-w-6xl px-6 pb-24">
        <div className="rule-gold" />
        <div className="mt-10 grid grid-cols-2 gap-4 md:grid-cols-4">
          {(["holo-crown", "chrome-earthrise", "gold-wilton", "holo-oleander"] as const).map((n) => (
            <figure key={n}>
              <Plate name={n} className="aspect-[4/5] w-full rounded-md object-cover ring-1 ring-ink/10" />
              <figcaption className="eyebrow mt-3 text-muted-foreground">{MATERIALS[plate(n).material].label}</figcaption>
            </figure>
          ))}
        </div>
      </section>

      {/* Principles */}
      <section className="border-t border-border">
        <div className="mx-auto grid max-w-6xl items-center gap-14 px-6 py-24 md:grid-cols-2">
          <Plate name="chrome-saturn" className="aspect-[4/3] w-full rounded-md object-cover ring-1 ring-ink/10" />
          <div>
            <p className="eyebrow text-muted-foreground">Built to be trusted</p>
            <h2 className="mt-4 font-serif text-[48px] leading-[1.04]">Your references, handled with care.</h2>
            <dl className="mt-10 divide-y divide-border border-y border-border">
              {PRINCIPLES.map((p) => (
                <div key={p.title} className="grid gap-1 py-5 sm:grid-cols-[180px_1fr] sm:gap-6">
                  <dt className="font-medium">{p.title}</dt>
                  <dd className="text-[15px] leading-relaxed text-muted-foreground">{p.text}</dd>
                </div>
              ))}
            </dl>
          </div>
        </div>
      </section>

      {/* Close */}
      <section className="mx-auto max-w-6xl px-6 pt-8 text-center">
        <div className="rule-gold" />
        <h2 className="text-chrome mx-auto mt-20 max-w-3xl font-serif text-[52px] leading-[1.02] md:text-[72px]">Bring your references. Leave with a campaign.</h2>
        <Link href="/login" className={cn(buttonVariants({ variant: "accent", size: "lg" }), "mt-10")}>Start free</Link>
      </section>
    </main>
  );
}

function Crop({ label, ratio, className }: { label: string; ratio: string; className: string }) {
  return (
    <figure>
      <Plate name="gold-wilton" className={cn("w-full rounded-sm object-cover", className)} />
      <figcaption className="mt-1.5 text-[11px] text-muted-foreground"><span className="text-ink">{label}</span> {ratio}</figcaption>
    </figure>
  );
}

function Step({ n, title, text, children }: { n: string; title: string; text: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="aspect-[4/5]">{children}</div>
      <p className="eyebrow mt-6 text-muted-foreground">{n}</p>
      <h3 className="mt-1 font-serif text-[30px] leading-tight">{title}</h3>
      <p className="mt-2 text-[15px] leading-relaxed text-muted-foreground">{text}</p>
    </div>
  );
}
