import Link from "next/link";
import { CARD_FORMATS, type CardFormat } from "@/lib/dna/card-formats";
import type { ResultView as View } from "@/lib/dna/view";
import type { PersonalityBar, TypePairing } from "@/lib/dna/profile";
import type { PublicImage } from "@/lib/dna/quiz-set";
import { cn } from "@/lib/utils";
import { HeroActions, OwnerPanel, PaletteBand } from "./result-actions";

type Ok = Extract<View, { state: "ok" }>;

const fontFace = (p: TypePairing) =>
  [p.headline, p.body]
    .map((f) => `@font-face{font-family:"DNA ${f.family}";src:url("/quiz/fonts/${f.file}") format("woff2");font-weight:${f.weight};font-display:swap}`)
    .join("");

function Caption({ image, className }: { image: PublicImage; className?: string }) {
  return <figcaption className={cn("mt-2 text-[12px] leading-snug text-muted-foreground", className)}>{image.title}. {image.creator}, {image.year}.</figcaption>;
}

/** The Taste DNA page: a name, a standfirst, pictures, a palette, seven bars and a type pairing. */
export function ResultView({ view, autoClaim, fromOnboarding, appUrl }: { view: Ok; autoClaim: boolean; fromOnboarding: boolean; appUrl: string }) {
  const { result, images, pairing } = view;
  // The cover picture: the first upright one, so it can stand beside the name.
  const hero = images.find((i) => i.height > i.width * 1.1) ?? images[0];
  const rest = images.filter((i) => i !== hero);
  const date = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric" }).format(new Date(view.completedAt));
  const url = `${appUrl}/dna/${view.token}`;
  return (
    <main data-testid="dna-result">
      <style href={`dna-type-${pairing.id}`} precedence="default">{fontFace(pairing)}</style>

      {view.owner && view.visibility !== "link" && (
        <p className="mx-auto max-w-6xl px-5 md:px-8" role="status" data-testid="dna-visibility-note">
          <span className="eyebrow text-warning">{view.visibility === "off" ? "Switched off: only you can open this page" : "Private: only you can open this page"}</span>
        </p>
      )}

      {/* Cover */}
      <section className="mx-auto grid max-w-6xl gap-10 px-5 pb-16 pt-8 md:grid-cols-[1.1fr_1fr] md:items-end md:gap-16 md:px-8 md:pb-24 md:pt-14">
        <div>
          <p className="eyebrow text-muted-foreground">Taste DNA <span className="mx-2 text-border">/</span> {date}</p>
          <h1 className="mt-6 font-serif text-[64px] leading-[0.94] tracking-[-0.01em] md:text-[112px]" data-testid="dna-name">{result.name}</h1>
          <p className="mt-8 max-w-xl text-[18px] leading-[1.6] text-ink/90 md:text-[20px]" data-testid="dna-description">{result.description}</p>
          <HeroActions
            token={view.token}
            url={url}
            name={result.name}
            owner={view.owner}
            signedIn={view.signedIn}
            claimed={view.claimed}
            workspaceSlug={view.workspaceSlug}
            shareable={view.visibility === "link"}
          />
        </div>
        {hero && (
          <figure>
            <img src={hero.src} alt={hero.alt} width={hero.width} height={hero.height} className="max-h-[78vh] w-full rounded-sm object-cover" />
            <Caption image={hero} />
          </figure>
        )}
      </section>

      {/* Palette */}
      <section aria-labelledby="dna-palette">
        <div className="mx-auto max-w-6xl px-5 md:px-8">
          <h2 id="dna-palette" className="eyebrow text-muted-foreground">Your palette</h2>
        </div>
        <PaletteBand palette={result.palette} />
        <p className="mx-auto mt-3 max-w-6xl px-5 text-[12px] text-muted-foreground md:px-8">Measured from the pictures you picked. Select a colour to copy its hex.</p>
      </section>

      {/* Moodboard */}
      <section className="mx-auto max-w-6xl px-5 pt-20 md:px-8 md:pt-28" aria-labelledby="dna-board">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <h2 id="dna-board" className="font-serif text-[40px] leading-none md:text-[56px]">The board</h2>
          <p className="max-w-sm text-[13px] leading-relaxed text-muted-foreground">The pictures in the quiz set closest to what you chose. All public domain. <Link href="/credits" className="underline decoration-ink/30 underline-offset-4 hover:text-ink">Credits</Link></p>
        </div>
        <div className="mt-8 columns-2 gap-3 md:columns-3 md:gap-5" data-testid="dna-moodboard">
          {rest.map((img) => (
            <figure key={img.id} className="mb-4 break-inside-avoid md:mb-6">
              <img src={img.src} alt={img.alt} width={img.width} height={img.height} loading="lazy" className="w-full rounded-sm" />
              <Caption image={img} />
            </figure>
          ))}
        </div>
      </section>

      {/* Bars */}
      <section className="mx-auto max-w-6xl px-5 pt-20 md:px-8 md:pt-28" aria-labelledby="dna-bars">
        <div className="grid gap-10 md:grid-cols-[1fr_1.6fr] md:gap-16">
          <div>
            <h2 id="dna-bars" className="font-serif text-[40px] leading-none md:text-[56px]">How you chose</h2>
            <p className="mt-5 max-w-sm text-[15px] leading-relaxed text-muted-foreground">
              Seven ways pictures differ, and which way you went on each. These describe your choices in {result.answered} comparison{result.answered === 1 ? "" : "s"}, not you.
            </p>
            <Accuracy correct={result.accuracy.correct} total={result.accuracy.total} />
          </div>
          <ul className="divide-y divide-border border-y border-border" data-testid="dna-bars">
            {result.bars.map((b) => <Bar key={b.axis} bar={b} />)}
          </ul>
        </div>
      </section>

      {/* Type */}
      <section className="mx-auto max-w-6xl px-5 pt-20 md:px-8 md:pt-28" aria-labelledby="dna-type" data-testid="dna-type">
        <h2 id="dna-type" className="eyebrow text-muted-foreground">Set in type</h2>
        <div className="mt-6 grid gap-10 md:grid-cols-[1.6fr_1fr] md:gap-16">
          <div className="min-w-0">
            <p className="text-[clamp(36px,12vw,56px)] leading-[1.0] [overflow-wrap:anywhere] md:text-[92px]" style={{ fontFamily: `"DNA ${pairing.headline.family}", serif`, fontWeight: pairing.headline.weight }}>{result.name}</p>
            <p className="mt-6 max-w-xl text-[17px] leading-[1.65] text-ink/90" style={{ fontFamily: `"DNA ${pairing.body.family}", sans-serif`, fontWeight: pairing.body.weight }}>{result.description}</p>
          </div>
          <dl className="self-end text-[15px] leading-relaxed">
            <div className="flex justify-between gap-6 border-t border-border py-3"><dt className="text-muted-foreground">Headlines</dt><dd>{pairing.headline.family}</dd></div>
            <div className="flex justify-between gap-6 border-t border-border py-3"><dt className="text-muted-foreground">Text</dt><dd>{pairing.body.family}</dd></div>
            <div className="border-y border-border py-3 text-muted-foreground">Chosen because {pairing.why}. Both are open-licence fonts.</div>
          </dl>
        </div>
      </section>

      {/* Cards */}
      {view.visibility !== "off" && (
        <section className="mx-auto max-w-6xl px-5 pt-20 md:px-8 md:pt-28" aria-labelledby="dna-cards">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <h2 id="dna-cards" className="font-serif text-[40px] leading-none md:text-[56px]">Take it with you</h2>
            <p className="max-w-sm text-[13px] leading-relaxed text-muted-foreground">Four sizes, ready to post. The cards show your name for this taste, its palette and quiz pictures only.</p>
          </div>
          <ul className="mt-8 grid grid-cols-2 items-end gap-4 md:grid-cols-4 md:gap-6" data-testid="dna-cards">
            {(Object.keys(CARD_FORMATS) as CardFormat[]).map((f) => (
              <li key={f}>
                <img src={`/api/dna/${view.token}/card/${f}`} alt={`${CARD_FORMATS[f].label} card for ${result.name}`} width={CARD_FORMATS[f].width} height={CARD_FORMATS[f].height} loading="lazy" className="w-full rounded-sm bg-surface ring-1 ring-ink/10" />
                <div className="mt-3 flex items-baseline justify-between gap-3">
                  <p className="text-sm">{CARD_FORMATS[f].label}</p>
                  <a href={`/api/dna/${view.token}/card/${f}?download=1`} download={`taste-dna-${f}.png`} className="text-[13px] text-ink underline decoration-ink/30 underline-offset-4 hover:decoration-ink" data-testid={`dna-download-${f}`}>Download</a>
                </div>
                <p className="text-[12px] text-muted-foreground">{CARD_FORMATS[f].note}</p>
              </li>
            ))}
          </ul>
        </section>
      )}

      {view.owner ? (
        <OwnerPanel
          token={view.token}
          url={url}
          appUrl={appUrl}
          visibility={view.visibility}
          signedIn={view.signedIn}
          claimed={view.claimed}
          workspaceSlug={view.workspaceSlug}
          challengeToken={view.challengeToken}
          comparisons={view.comparisons.map((c) => ({ token: c.compare_token, name: c.name }))}
          guessRounds={view.guessRounds.map((g) => ({ score: g.score, total: g.total }))}
          autoClaim={autoClaim}
          fromOnboarding={fromOnboarding}
        />
      ) : (
        <section className="mx-auto max-w-6xl px-5 pt-20 md:px-8 md:pt-28">
          <div className="border-t border-border pt-12">
            <h2 className="max-w-2xl font-serif text-[40px] leading-[1.02] md:text-[64px]">What do you keep choosing?</h2>
            <p className="mt-4 max-w-md text-[16px] leading-relaxed text-muted-foreground">Fourteen comparisons, about a minute, no account. Take it against this result to see where your tastes meet.</p>
            <div className="mt-8 flex flex-wrap items-center gap-5">
              <Link href={`/quiz?vs=${view.token}`} className="inline-flex h-11 items-center rounded-md bg-holo px-5 text-[15px] font-medium text-[#0a0a0c]" data-testid="dna-compare-cta">Compare your taste</Link>
              <Link href="/quiz" className="text-[15px] text-ink underline decoration-ink/30 underline-offset-[6px] hover:decoration-ink">Just take the quiz</Link>
            </div>
          </div>
        </section>
      )}

      <p className="mx-auto mt-16 max-w-6xl px-5 text-[12px] leading-relaxed text-muted-foreground md:px-8" data-testid="dna-source">
        {result.source === "claude"
          ? "The name and description were written by Claude from your choices. The palette, bars and board are measured."
          : "Basic write-up: the name and description were composed by fixed rules from your choices, not written by AI. The palette, bars and board are measured."}
      </p>
    </main>
  );
}

function Accuracy({ correct, total }: { correct: number; total: number }) {
  return (
    <p className="mt-6 max-w-sm border-l border-border pl-4 text-[14px] leading-relaxed text-muted-foreground" data-testid="dna-accuracy">
      {total === 0
        ? "Not enough data to say how well Atelier predicts you yet: the check pairs were skipped."
        : <><span className="text-ink">Atelier correctly predicted {correct} of your last {total} check choice{total === 1 ? "" : "s"}.</span> {total} of the pairs were held back: your answers to them taught the model nothing and only tested it. {total < 10 ? "That is a small sample, so read it as a first sign." : ""}</>}
    </p>
  );
}

function Bar({ bar }: { bar: PersonalityBar }) {
  const lowOn = bar.step < 2, highOn = bar.step > 2;
  return (
    <li className="py-5" data-testid={`dna-bar-${bar.axis}`}>
      <div className="flex items-baseline justify-between gap-4">
        <p className={cn("text-[15px]", lowOn ? "text-ink" : "text-muted-foreground")}>{bar.low}</p>
        <p className="eyebrow text-muted-foreground">{bar.name}</p>
        <p className={cn("text-[15px]", highOn ? "text-ink" : "text-muted-foreground")}>{bar.high}</p>
      </div>
      <div className="relative mt-3 h-3" role="img" aria-label={`${bar.name}: ${bar.reading}`}>
        <span className="absolute inset-x-0 top-1/2 h-px bg-border" />
        <span className="absolute left-1/2 top-1/2 h-2 w-px -translate-y-1/2 bg-border" />
        <span className="absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-ink" style={{ left: `${6 + bar.step * 22}%` }} />
      </div>
      <p className="mt-3 text-[13px] leading-relaxed text-muted-foreground">{bar.reading}</p>
    </li>
  );
}
