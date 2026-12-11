import { MATERIALS, PLATES, plate } from "@/lib/plates";

export const metadata = { title: "Sources and credits" };

export default function CreditsPage() {
  return (
    <main className="mx-auto max-w-5xl px-6 py-16">
      <p className="eyebrow text-muted-foreground">Sources and credits</p>
      <h1 className="text-chrome mt-4 font-serif text-[56px] leading-[1.02]">Old pictures, new finishes</h1>
      <p className="mt-4 max-w-2xl text-[15px] leading-relaxed text-muted-foreground">
        Every plate on Atelier’s public pages starts as a public-domain or CC0 image on Wikimedia Commons: botanical prints, NASA photographs and medieval panel paintings. The holographic foil, liquid chrome and gold leaf are rendered from each picture’s own tones in code. Nothing here was scraped, and nothing is AI-generated. NASA does not endorse Atelier.
      </p>
      <ul className="mt-12 grid gap-x-6 gap-y-10 sm:grid-cols-2 md:grid-cols-3">
        {PLATES.map(({ name }) => {
          const p = plate(name);
          return (
            <li key={name}>
              <img src={p.src} alt={p.alt} loading="lazy" className="aspect-[4/5] w-full rounded-sm object-cover" />
              <p className="eyebrow mt-3 text-muted-foreground">{MATERIALS[p.material].label}</p>
              <p className="mt-1 text-sm font-medium">{p.source.title}</p>
              <p className="text-sm text-muted-foreground">{p.source.creator}, {p.source.year} · {p.source.license}</p>
              <a href={p.source.page} rel="noopener noreferrer" target="_blank" className="mt-1 inline-block text-sm underline decoration-ink/30 underline-offset-4 hover:decoration-ink">Original on Wikimedia Commons</a>
            </li>
          );
        })}
      </ul>
    </main>
  );
}
