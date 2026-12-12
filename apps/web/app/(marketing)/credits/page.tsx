import { MATERIALS, PLATES, plate } from "@/lib/plates";
import { DOMAIN_LABEL } from "@/lib/dna/axes";
import { TYPE_PAIRINGS } from "@/lib/dna/profile";
import { QUIZ_IMAGES } from "@/lib/dna/quiz-set";

const QUIZ_FONTS = [...new Set(TYPE_PAIRINGS.flatMap((p) => [p.headline.family, p.body.family]))].sort();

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

      <section className="mt-24" aria-labelledby="quiz-credits" data-testid="credits-quiz">
        <p className="eyebrow text-muted-foreground">The taste quiz</p>
        <h2 id="quiz-credits" className="mt-4 font-serif text-[44px] leading-[1.02]">{QUIZ_IMAGES.length} pictures, all free to use</h2>
        <p className="mt-4 max-w-2xl text-[15px] leading-relaxed text-muted-foreground">
          The quiz, the Taste DNA pages and their share cards use only these images. Each was chosen by hand from Wikimedia Commons and is in the public domain or released under CC0; the licence is checked again whenever the set is rebuilt. They are shown unaltered apart from resizing and cropping to fit. NASA, the museums and the makers named here do not endorse Atelier.
        </p>
        <ul className="mt-10 grid gap-x-8 sm:grid-cols-2">
          {QUIZ_IMAGES.map((i) => (
            <li key={i.id} className="flex gap-4 border-t border-border py-3">
              <img src={i.small} alt="" loading="lazy" width={56} height={56} className="size-14 shrink-0 rounded-sm object-cover" />
              <div className="min-w-0 text-[13px] leading-snug">
                <p className="text-ink">{i.title}</p>
                <p className="text-muted-foreground">{i.creator}, {i.year} · {DOMAIN_LABEL[i.domain]}</p>
                <p className="text-muted-foreground">{i.license} · <a href={i.page} rel="noopener noreferrer" target="_blank" className="underline decoration-ink/30 underline-offset-4 hover:text-ink">Wikimedia Commons</a></p>
              </div>
            </li>
          ))}
        </ul>
        <h3 className="mt-14 text-[17px] font-medium">Fonts</h3>
        <p className="mt-2 max-w-2xl text-[15px] leading-relaxed text-muted-foreground">
          The type pairings on Taste DNA pages are set in open-licence fonts (SIL Open Font License 1.1), served from Atelier: {QUIZ_FONTS.join(", ")}.
        </p>
      </section>
    </main>
  );
}
