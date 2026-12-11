import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";
import { Eclipse } from "@/components/ui/retro";

const steps = [
  { title: "Save", text: "One click saves an image from any site, with its source link. Upload past work, import your own ZIP exports, Drive, Dropbox or Are.na, or pick CC0 stock." },
  { title: "Learn", text: "Atelier studies your palette, light, composition and mood and writes a versioned Brand Taste Profile — private to your workspace." },
  { title: "Arrange", text: "Lay references out on an infinite board with frames, notes and colour swatches. Edit together in real time." },
  { title: "Generate", text: "Generate, vary, edit, inpaint, expand, remove backgrounds and upscale — on-brand, right on the board, scored for brand match." },
  { title: "Export", text: "One click exports every platform size, smart-cropped around the subject, with your logo and type if you want them." },
  { title: "Stay clean", text: "No scraping, ever. Saved web images stay private and are never used for training. Only images you mark “we own this” can be." },
];

export default function Home() {
  return (
    <main>
      <section className="mx-auto grid max-w-6xl items-center gap-10 px-6 pb-20 pt-16 md:grid-cols-[1.15fr_1fr] md:pt-24">
        <div>
          <p className="label-wide text-muted-foreground">The creative workspace for brands</p>
          <h1 className="mt-6 font-serif text-[44px] leading-[1.04] md:text-[64px]">
            Your taste, learned.
            <br />
            Your visuals, <span className="whitespace-nowrap text-accent">on-brand.</span>
          </h1>
          <p className="mt-7 max-w-xl text-lg leading-relaxed text-muted-foreground">
            A private inspiration library, a creative board and AI generation that follows your brand — then ready-to-post files in every size, for every platform.
          </p>
          <div className="mt-9 flex flex-wrap items-center gap-3">
            <Link href="/login" className={buttonVariants({ size: "lg" })}>Start free</Link>
            <Link href="/pricing" className={buttonVariants({ variant: "outline", size: "lg" })}>See pricing</Link>
          </div>
        </div>
        <Eclipse className="mx-auto max-w-[460px]" />
      </section>

      <section className="mx-auto max-w-6xl px-6">
        <div className="grid gap-x-10 gap-y-12 border-t border-border pt-12 md:grid-cols-3">
          {steps.map((s, i) => (
            <div key={s.title}>
              <p className="font-mono text-xs text-accent">{String(i + 1).padStart(2, "0")}</p>
              <h2 className="mt-3 font-serif text-xl">{s.title}</h2>
              <p className="mt-2 text-[15px] leading-relaxed text-muted-foreground">{s.text}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="mx-auto mt-28 max-w-6xl px-6 text-center">
        <h2 className="mx-auto max-w-2xl text-balance font-serif text-4xl leading-tight">Bring your references.<br />Leave with a campaign.</h2>
        <Link href="/login" className={buttonVariants({ size: "lg", className: "mt-8" })}>Start free</Link>
        <p className="mt-5 text-sm text-muted-foreground">Private by default · No scraping · CC0 stock only</p>
      </section>
    </main>
  );
}
