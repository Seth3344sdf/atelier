import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { photo, type PhotoSlug } from "@/lib/marketing-photos";

// Colours and words as Atelier would read them from the references in step one.
const LEARNED_PALETTE = ["#3e2b1c", "#84562b", "#bb9562", "#d9ceb7", "#a1abaa", "#eeebe4"];
const LEARNED_MOOD = ["Warm", "Tactile", "Soft daylight", "Unhurried"];

const PRINCIPLES = [
  { title: "Private by default", text: "Every workspace is sealed off from every other. There is no public feed." },
  { title: "No scraping, ever", text: "Images come in one at a time, by you: a click in the extension, an upload, your own exports, or CC0 stock." },
  { title: "Your look stays yours", text: "Your taste profile is built from your workspace only. Saved web images are never used for training." },
];

function Photo({ slug, className }: { slug: PhotoSlug; className?: string }) {
  const p = photo(slug);
  return <img src={p.src} alt={p.title} className={className} loading="lazy" />;
}

export default function Landing() {
  return (
    <main>
      {/* Hero */}
      <section className="mx-auto grid max-w-6xl items-center gap-14 px-6 pb-24 pt-12 md:grid-cols-[1fr_1.05fr] md:pt-20">
        <div>
          <p className="eyebrow text-muted-foreground">The creative workspace for brands</p>
          <h1 className="mt-6 font-serif text-[52px] leading-[0.98] md:text-[76px]">
            Your taste, learned. Your visuals, <em className="italic">on brand.</em>
          </h1>
          <p className="mt-7 max-w-md text-[17px] leading-relaxed text-muted-foreground">
            Save the images you love. Atelier learns your palette, light and mood, then makes posts and ads that look like you, in every size each platform needs.
          </p>
          <div className="mt-9 flex flex-wrap items-center gap-6">
            <Link href="/login" className={buttonVariants({ size: "lg" })}>Start free</Link>
            <Link href="/pricing" className="flex items-center gap-1.5 text-[15px] text-ink underline decoration-ink/25 underline-offset-[6px] hover:decoration-ink">
              See pricing <ArrowRight className="size-4" />
            </Link>
          </div>
        </div>
        <div className="grid grid-cols-[1.4fr_1fr] gap-3">
          <img src={photo("loaf").src} alt={photo("loaf").title} className="aspect-[4/5] h-full w-full rounded-md object-cover" />
          <div className="grid gap-3">
            <Photo slug="candle-jar" className="aspect-[4/5] w-full rounded-md object-cover object-bottom" />
            <Photo slug="shell" className="aspect-square w-full rounded-md object-cover" />
          </div>
        </div>
      </section>

      {/* How it works */}
      <section className="border-t border-border bg-white py-24">
        <div className="mx-auto max-w-6xl px-6">
          <p className="eyebrow text-muted-foreground">How it works</p>
          <h2 className="mt-4 max-w-2xl font-serif text-[44px] leading-[1.05]">From a folder of references to a week of posts.</h2>
          <div className="mt-14 grid gap-12 md:grid-cols-3 md:gap-8">
            <Step n="01" title="Collect what moves you" text="Save single images from the web with their source link, upload your past work and product shots, or pick CC0 stock.">
              <div className="grid h-full grid-cols-2 gap-2">
                <Photo slug="baguette" className="h-full w-full rounded-sm object-cover" />
                <Photo slug="coffee" className="h-full w-full rounded-sm object-cover" />
                <Photo slug="votive" className="h-full w-full rounded-sm object-cover" />
                <Photo slug="rye" className="h-full w-full rounded-sm object-cover" />
              </div>
            </Step>
            <Step n="02" title="Atelier learns your look" text="Palette, light, composition and mood, written into a profile you can read and edit. It belongs to your workspace alone.">
              <div className="flex h-full flex-col justify-between rounded-sm border border-border bg-background p-5">
                <div>
                  <p className="eyebrow text-muted-foreground">Palette</p>
                  <div className="mt-3 flex h-9 overflow-hidden rounded-sm">
                    {LEARNED_PALETTE.map((c) => <span key={c} className="flex-1" style={{ background: c }} />)}
                  </div>
                </div>
                <div>
                  <p className="eyebrow text-muted-foreground">Mood</p>
                  <p className="mt-2 font-serif text-[26px] italic leading-tight">{LEARNED_MOOD.join(", ")}</p>
                </div>
                <dl className="grid gap-2 border-t border-border pt-4 text-[13px]">
                  <div className="flex justify-between gap-4"><dt className="text-muted-foreground">Light</dt><dd>Side light, morning</dd></div>
                  <div className="flex justify-between gap-4"><dt className="text-muted-foreground">Framing</dt><dd>Close, room to breathe</dd></div>
                  <div className="flex justify-between gap-4"><dt className="text-muted-foreground">Surfaces</dt><dd>Linen, wood, clay</dd></div>
                </dl>
              </div>
            </Step>
            <Step n="03" title="Create in every size" text="Describe a post and get it on brand, then export every platform size, cropped around the subject.">
              <div className="grid h-full grid-cols-[1.3fr_1fr] content-center items-end gap-3 rounded-sm bg-background p-5">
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

      {/* Principles */}
      <section className="mx-auto grid max-w-6xl items-center gap-14 px-6 py-24 md:grid-cols-2">
        <Photo slug="sunlit-chairs" className="aspect-[4/3] w-full rounded-md object-cover" />
        <div>
          <p className="eyebrow text-muted-foreground">Built to be trusted</p>
          <h2 className="mt-4 font-serif text-[44px] leading-[1.05]">Your references, handled with care.</h2>
          <dl className="mt-10 divide-y divide-border border-y border-border">
            {PRINCIPLES.map((p) => (
              <div key={p.title} className="grid gap-1 py-5 sm:grid-cols-[180px_1fr] sm:gap-6">
                <dt className="font-medium">{p.title}</dt>
                <dd className="text-[15px] leading-relaxed text-muted-foreground">{p.text}</dd>
              </div>
            ))}
          </dl>
        </div>
      </section>

      {/* Close */}
      <section className="mx-auto max-w-6xl px-6">
        <div className="relative overflow-hidden rounded-md">
          <Photo slug="dune-path" className="h-[440px] w-full object-cover" />
          <div className="absolute inset-0 bg-gradient-to-t from-black/55 via-black/10 to-transparent" />
          <div className="absolute inset-x-0 bottom-0 flex flex-wrap items-end justify-between gap-6 p-8 text-white md:p-12">
            <h2 className="max-w-xl font-serif text-[44px] leading-[1.02] md:text-[56px]">Bring your references. Leave with a campaign.</h2>
            <Link href="/login" className={cn(buttonVariants({ size: "lg" }), "bg-white text-ink hover:bg-white/90")}>Start free</Link>
          </div>
        </div>
      </section>
    </main>
  );
}

function Crop({ label, ratio, className }: { label: string; ratio: string; className: string }) {
  return (
    <figure>
      <Photo slug="pastry" className={cn("w-full rounded-sm object-cover", className)} />
      <figcaption className="mt-1.5 text-[11px] text-muted-foreground"><span className="text-ink">{label}</span> {ratio}</figcaption>
    </figure>
  );
}

function Step({ n, title, text, children }: { n: string; title: string; text: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="aspect-[4/5]">{children}</div>
      <p className="mt-6 text-xs tabular-nums text-muted-foreground">{n}</p>
      <h3 className="mt-1 font-serif text-[28px] leading-tight">{title}</h3>
      <p className="mt-2 text-[15px] leading-relaxed text-muted-foreground">{text}</p>
    </div>
  );
}
