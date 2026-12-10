import Link from "next/link";
import { Bookmark, LayoutGrid, Sparkles, Wand2, Download, ShieldCheck } from "lucide-react";

const steps = [
  { icon: Bookmark, title: "Save", text: "One click saves an image from any site, with its source link. Upload past work, import your own ZIP exports, Drive, Dropbox or Are.na, or pick CC0 stock." },
  { icon: Sparkles, title: "Learn", text: "Atelier studies your palette, light, composition and mood and writes a versioned Brand Taste Profile — private to your workspace." },
  { icon: LayoutGrid, title: "Arrange", text: "Lay references out on an infinite board with frames, notes and colour swatches. Edit together in real time." },
  { icon: Wand2, title: "Generate", text: "Generate, vary, edit, inpaint, expand, remove backgrounds and upscale — on-brand, right on the board, scored for brand match." },
  { icon: Download, title: "Export", text: "One click exports every platform size, smart-cropped around the subject, with your logo and type if you want them." },
  { icon: ShieldCheck, title: "Stay clean", text: "No scraping, ever. Saved web images stay private and are never used for training. Only images you mark “we own this” can be." },
];

export default function Home() {
  return (
    <main>
      <section className="mx-auto max-w-6xl px-6 pb-16 pt-20">
        <p className="text-sm uppercase tracking-[0.2em] text-accent">The creative workspace for brands</p>
        <h1 className="mt-4 max-w-3xl font-serif text-5xl leading-tight md:text-6xl">Your taste, learned. Your visuals, on-brand, in every size.</h1>
        <p className="mt-6 max-w-2xl text-lg text-muted-foreground">
          Atelier combines a private inspiration library, a creative board and AI generation that actually follows your brand — then exports ready-to-post files for every platform.
        </p>
        <div className="mt-8 flex gap-3">
          <Link href="/login" className="rounded-md bg-primary px-5 py-3 text-primary-foreground">Start free</Link>
          <Link href="/pricing" className="rounded-md border bg-white px-5 py-3">See pricing</Link>
        </div>
      </section>
      <section className="mx-auto grid max-w-6xl gap-4 px-6 md:grid-cols-3">
        {steps.map((s) => (
          <div key={s.title} className="rounded-lg border bg-white p-6">
            <s.icon className="size-5 text-accent" />
            <h2 className="mt-3 font-serif text-xl">{s.title}</h2>
            <p className="mt-2 text-sm text-muted-foreground">{s.text}</p>
          </div>
        ))}
      </section>
    </main>
  );
}
