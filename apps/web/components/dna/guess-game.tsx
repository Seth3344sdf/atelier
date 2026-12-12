"use client";

import Link from "next/link";
import { useState } from "react";
import { Button, buttonVariants } from "@/components/ui/button";
import { apiFetch, cn } from "@/lib/utils";
import type { PublicImage } from "@/lib/dna/quiz-set";

type Side = "left" | "right";
interface Pair { idx: number; left: PublicImage; right: PublicImage }
interface Outcome { score: number; total: number; reveals: { idx: number; guess: Side; actual: Side; correct: boolean }[] }

/** "Guess my picks": the friend sees each pair and guesses which picture the owner kept. */
export function GuessGame({ challenge, name, pairs }: { challenge: string; name: string; pairs: Pair[] }) {
  const [guesses, setGuesses] = useState<Record<number, Side>>({});
  const [at, setAt] = useState(0);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (all: Record<number, Side>) => {
    setBusy(true);
    setError(null);
    try {
      setOutcome(await apiFetch<Outcome>(`/api/dna/guess/${challenge}`, { method: "POST", body: JSON.stringify({ guesses: pairs.map((p) => ({ idx: p.idx, guess: all[p.idx] })) }) }));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  };

  const guess = (side: Side) => {
    const pair = pairs[at]!;
    const next = { ...guesses, [pair.idx]: side };
    setGuesses(next);
    if (at + 1 < pairs.length) setAt(at + 1);
    else void submit(next);
  };

  if (outcome) {
    return (
      <main className="mx-auto max-w-6xl px-5 pt-8 md:px-8 md:pt-14" data-testid="guess-result">
        <p className="eyebrow text-muted-foreground">Guess their picks</p>
        <h1 className="mt-5 font-serif text-[64px] leading-[0.95] md:text-[112px]" data-testid="guess-score">{outcome.score} of {outcome.total}</h1>
        <p className="mt-5 max-w-lg text-[17px] leading-relaxed text-muted-foreground">
          That is how many of the choices behind <span className="text-ink">{name}</span> you called. A coin toss would average {Math.round(outcome.total / 2)}.
        </p>
        <ul className="mt-12 grid gap-x-6 gap-y-10 sm:grid-cols-2">
          {outcome.reveals.map((r, n) => {
            const pair = pairs.find((p) => p.idx === r.idx)!;
            return (
              <li key={r.idx} data-testid="guess-reveal">
                <p className="eyebrow text-muted-foreground">Pair {n + 1} · <span className={r.correct ? "text-success" : "text-danger"}>{r.correct ? "You got it" : "Not this time"}</span></p>
                <div className="mt-3 grid grid-cols-2 gap-2">
                  {(["left", "right"] as const).map((side) => (
                    <figure key={side} className={cn("relative", r.actual !== side && "opacity-40")}>
                      <img src={pair[side].small} alt={pair[side].alt} className={cn("aspect-square w-full rounded-sm object-cover", r.actual === side && "ring-2 ring-ink")} />
                      <figcaption className="mt-1.5 text-[12px] text-muted-foreground">
                        {r.actual === side ? <span className="text-ink">They kept this</span> : "Passed over"}{r.guess === side ? " · your guess" : ""}
                      </figcaption>
                    </figure>
                  ))}
                </div>
              </li>
            );
          })}
        </ul>
        <div className="mt-14 border-t border-border pt-10">
          <h2 className="font-serif text-[36px] leading-tight md:text-[48px]">Now find your own</h2>
          <p className="mt-2 max-w-md text-[15px] text-muted-foreground">Fourteen comparisons, about a minute, no account.</p>
          <Link href="/quiz" className={cn(buttonVariants({ variant: "accent", size: "lg" }), "mt-6")}>Take the quiz</Link>
        </div>
      </main>
    );
  }

  const pair = pairs[at]!;
  return (
    <main className="mx-auto flex max-w-6xl flex-col px-3 pt-4 md:px-8 md:pt-8" data-testid="guess-game">
      <p className="eyebrow text-center text-muted-foreground" data-testid="guess-progress"><span className="text-ink">{at + 1}</span> of {pairs.length}</p>
      <h1 className="mt-3 text-center font-serif text-[28px] leading-tight md:text-[40px]">Which one did they keep?</h1>
      <p className="mx-auto mt-2 max-w-md text-center text-[14px] text-muted-foreground">Their taste came out as <span className="text-ink">{name}</span>. They saw this pair and kept one.</p>
      {busy ? (
        <p className="py-24 text-center text-muted-foreground" role="status">Checking your guesses</p>
      ) : error ? (
        <div className="py-20 text-center" role="alert">
          <p className="text-[15px] text-danger">{error}</p>
          <Button className="mt-4" onClick={() => void submit(guesses)}>Try again</Button>
        </div>
      ) : (
        <div className="mt-6 grid grid-cols-1 gap-2 sm:grid-cols-2 md:gap-5" key={pair.idx}>
          {(["left", "right"] as const).map((side) => (
            <button key={side} type="button" onClick={() => guess(side)} data-testid={`guess-${side}`} aria-label={`They kept this one: ${pair[side].alt}`}
              className="relative aspect-[4/3] overflow-hidden rounded-sm bg-surface outline-none ring-ink/50 hover:ring-1 focus-visible:ring-2 focus-visible:ring-ink sm:aspect-square">
              <img src={pair[side].small} alt={pair[side].alt} className="absolute inset-0 h-full w-full object-cover" />
            </button>
          ))}
        </div>
      )}
    </main>
  );
}
