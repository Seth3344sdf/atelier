"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input, Label, Textarea } from "@/components/ui/primitives";
import { useWorkspace } from "@/components/shell/workspace-context";
import { apiFetch, cn } from "@/lib/utils";
import { MAKE_KINDS, MAKE_SPECS, NOTE_MAX, type MakeKind } from "@/lib/dna/make-kinds";
import type { PaletteColour, TypePairing } from "@/lib/dna/profile";

interface Output { id: string; url: string; thumb_url: string; width: number | null; height: number | null }
interface Generation { id: string; status: "queued" | "running" | "done" | "failed"; error: string | null; outputs: Output[] }
interface Part { id: string; role: string; label: string; outputs: number; width: number; height: number }
interface Run { kind: MakeKind; parts: Part[]; credits: number; profile: "personal" | "brand"; provider: string }

const fontFace = (p: TypePairing) =>
  [p.headline, p.body].map((f) => `@font-face{font-family:"DNA ${f.family}";src:url("/quiz/fonts/${f.file}") format("woff2");font-weight:${f.weight};font-display:swap}`).join("");

/** One screen: choose what to make, add an optional note, get four drafts. */
export function MakeView({ canEdit, personal, costs, localProvider, taste }: {
  canEdit: boolean; personal: boolean; costs: Record<MakeKind, number>; localProvider: boolean;
  taste: { name: string; palette: PaletteColour[]; pairing: TypePairing | null } | null;
}) {
  const ws = useWorkspace();
  const [kind, setKind] = useState<MakeKind>("home");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [run, setRun] = useState<Run | null>(null);
  const [gens, setGens] = useState<Record<string, Generation>>({});
  const [masthead, setMasthead] = useState("ATELIER");
  const [spent, setSpent] = useState(0);
  const timer = useRef<number | null>(null);

  const credits = ws.credits - spent;
  const cost = costs[kind];

  useEffect(() => {
    if (!run) return;
    let stop = false;
    const tick = async () => {
      let pending = false;
      for (const p of run.parts) {
        try {
          const g = await apiFetch<Generation>(`/api/generations/${p.id}`);
          if (stop) return;
          setGens((s) => ({ ...s, [p.id]: g }));
          if (g.status === "queued" || g.status === "running") pending = true;
        } catch {
          pending = true; // a dropped poll is retried on the next tick
        }
      }
      if (pending && !stop) timer.current = window.setTimeout(() => void tick(), 2000);
    };
    void tick();
    return () => { stop = true; if (timer.current) window.clearTimeout(timer.current); };
  }, [run]);

  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      const out = await apiFetch<{ generations: Part[]; credits: number; profile: "personal" | "brand"; provider: string }>("/api/dna/make", {
        method: "POST", body: JSON.stringify({ workspace_id: ws.id, kind, note: note.trim() || null }),
      });
      setGens({});
      setRun({ kind, parts: out.generations, credits: out.credits, profile: out.profile, provider: out.provider });
      setSpent((s) => s + out.credits);
    } catch (e) {
      setError(e instanceof Error ? (e.message === "Not enough credits" ? `Not enough credits: this needs ${cost} and the workspace has ${credits}.` : e.message) : "Could not start");
    } finally {
      setBusy(false);
    }
  };

  const failed = run?.parts.map((p) => gens[p.id]).find((g) => g?.status === "failed");
  const working = run ? run.parts.some((p) => !gens[p.id] || gens[p.id]!.status === "queued" || gens[p.id]!.status === "running") : false;

  return (
    <div className="mx-auto max-w-5xl px-6 py-10 md:px-10 md:py-14" data-testid="dna-make">
      {taste?.pairing && <style href={`dna-type-${taste.pairing.id}`} precedence="default">{fontFace(taste.pairing)}</style>}
      <p className="eyebrow text-muted-foreground"><Link href={`/w/${ws.slug}/dna`} className="hover:text-ink">Taste DNA</Link> <span className="mx-2 text-border">/</span> Make</p>
      <h1 className="mt-5 font-serif text-[48px] leading-[1] md:text-[68px]">Make something from your taste</h1>
      <p className="mt-4 max-w-2xl text-[15px] leading-relaxed text-muted-foreground" data-testid="make-profile-note">
        {personal
          ? <>Drafts follow your personal taste profile{taste ? <> (<span className="text-ink">{taste.name}</span>)</> : null}, not the brand&apos;s.</>
          : <>You have no personal taste profile yet, so drafts will follow this workspace&apos;s brand profile. <Link href="/quiz" className="text-ink underline decoration-ink/30 underline-offset-4">Take the 60-second quiz</Link> to make them yours.</>}
      </p>

      <div role="radiogroup" aria-label="What to make" className="mt-9 grid grid-cols-2 gap-3 md:grid-cols-4 md:gap-4">
        {MAKE_KINDS.map((k) => {
          const on = k === kind;
          return (
            <button key={k} type="button" role="radio" aria-checked={on} onClick={() => setKind(k)} data-testid={`make-kind-${k}`}
              className={cn("group text-left outline-none", !on && "opacity-60 hover:opacity-100")}>
              <img src={MAKE_SPECS[k].image} alt="" className={cn("aspect-[4/5] w-full rounded-sm object-cover group-focus-visible:ring-2 group-focus-visible:ring-ink", on && "ring-2 ring-ink")} />
              <span className="mt-3 block font-serif text-[22px] leading-tight">{MAKE_SPECS[k].label}</span>
              <span className="mt-1 block text-[13px] leading-snug text-muted-foreground">{MAKE_SPECS[k].blurb}</span>
            </button>
          );
        })}
      </div>

      <div className="mt-9 grid gap-5 md:grid-cols-[1fr_auto] md:items-end">
        <div className="grid gap-1.5">
          <Label htmlFor="make-note">Anything to add? <span className="font-normal text-muted-foreground">(optional)</span></Label>
          <Textarea id="make-note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={NOTE_MAX} rows={2} placeholder="e.g. by the sea, lots of timber" data-testid="make-note" />
        </div>
        <div>
          <Button size="lg" variant="accent" onClick={() => void start()} loading={busy} disabled={!canEdit || working} data-testid="make-start">Make 4 drafts</Button>
        </div>
      </div>
      <p className="mt-3 text-[13px] text-muted-foreground" data-testid="make-cost">
        4 drafts cost {cost} credit{cost === 1 ? "" : "s"}. This workspace has {credits}.{!canEdit ? " Viewers cannot generate." : ""}{localProvider ? " This server has no image model connected: drafts will be local placeholders, not AI images." : ""}
      </p>
      {error && <p className="mt-3 text-sm text-danger" role="alert" data-testid="make-error">{error}</p>}

      {run && (
        <section className="mt-14 border-t border-border pt-10" aria-live="polite" data-testid="make-results">
          <div className="flex flex-wrap items-baseline justify-between gap-3">
            <h2 className="font-serif text-[36px] leading-none">{MAKE_SPECS[run.kind].label}</h2>
            <p className="text-[13px] text-muted-foreground">
              {working ? "Making your drafts. This usually takes under a minute." : failed ? "" : `Drafts, following your ${run.profile === "personal" ? "personal" : "brand"} profile. ${run.credits} credits used.`}
              {run.provider === "local" && <span className="ml-2 eyebrow text-warning" data-testid="make-local">Local preview, not AI output</span>}
            </p>
          </div>
          {failed && (
            <div className="mt-6" role="alert" data-testid="make-failed">
              <p className="text-[15px] text-danger">The drafts could not be made{failed.error ? `: ${failed.error}` : ""}. Credits for failed drafts are returned.</p>
              <Button className="mt-3" variant="outline" onClick={() => void start()}>Try again</Button>
            </div>
          )}

          {run.kind === "identity" && (
            <p className="mt-6 max-w-2xl border-l border-border pl-4 text-[14px] leading-relaxed text-muted-foreground" data-testid="make-starting-point">
              A starting point, not a finished identity. The marks are sketches of a direction: a designer should redraw the one you like, and you should check it is free to use.
            </p>
          )}

          {run.parts.map((p) => {
            const g = gens[p.id];
            const outputs = g?.outputs ?? [];
            const slots = Array.from({ length: p.outputs }, (_, i) => outputs[i] ?? null);
            return (
              <div key={p.id} className="mt-8">
                {run.parts.length > 1 && <h3 className="eyebrow mb-3 text-muted-foreground">{p.label}</h3>}
                <ul className={cn("grid gap-3 md:gap-4", p.outputs > 2 && p.height > p.width ? "grid-cols-2 md:grid-cols-4" : "grid-cols-2")}>
                  {slots.map((o, i) => (
                    <li key={o?.id ?? i} className="relative overflow-hidden rounded-sm bg-surface" style={{ aspectRatio: `${p.width} / ${p.height}` }} data-testid={o ? "make-output" : "make-pending"}>
                      {o ? (
                        <>
                          <img src={o.url} alt={`${p.label} draft ${i + 1}`} className="absolute inset-0 h-full w-full object-cover" />
                          {run.kind === "cover" && masthead.trim() && (
                            <span className="pointer-events-none absolute inset-x-0 top-0 bg-gradient-to-b from-black/55 to-transparent px-2 pb-10 pt-3 text-center font-serif uppercase leading-none text-paper" style={{ fontSize: `clamp(18px, ${Math.max(2.2, 9 - masthead.trim().length * 0.35)}vw, 64px)` }} data-testid="make-masthead">{masthead.trim()}</span>
                          )}
                        </>
                      ) : g?.status === "failed" || (g?.status === "done" && !o) ? (
                        <span className="absolute inset-0 flex items-center justify-center p-3 text-center text-[12px] text-muted-foreground">Not made</span>
                      ) : (
                        <span className="absolute inset-0 animate-pulse bg-muted" aria-label="Draft in progress" />
                      )}
                    </li>
                  ))}
                </ul>
                {run.kind === "cover" && outputs.length > 0 && (
                  <ul className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-[13px]">
                    {outputs.map((o, i) => (
                      <li key={o.id}><a className="text-ink underline decoration-ink/30 underline-offset-4" href={`/api/dna/make/cover?asset=${o.id}&title=${encodeURIComponent(masthead.trim() || "ATELIER")}&download=1`} data-testid="make-cover-download">Download cover {i + 1} with masthead</a></li>
                    ))}
                  </ul>
                )}
              </div>
            );
          })}

          {run.kind === "cover" && (
            <div className="mt-6 grid max-w-sm gap-1.5">
              <Label htmlFor="masthead">Masthead</Label>
              <Input id="masthead" value={masthead} onChange={(e) => setMasthead(e.target.value.slice(0, 24))} maxLength={24} data-testid="make-masthead-input" />
              <p className="text-[12px] text-muted-foreground">Set as real type over the picture. The image model does not draw the letters.</p>
            </div>
          )}

          {run.kind === "identity" && (
            <div className="mt-10 grid gap-10 md:grid-cols-2" data-testid="make-identity-sheet">
              <div>
                <h3 className="eyebrow text-muted-foreground">Palette</h3>
                {taste?.palette.length ? (
                  <ul className="mt-3 grid grid-cols-6 overflow-hidden rounded-sm">
                    {taste.palette.map((c) => <li key={c.hex} className="h-20" style={{ background: c.hex }} title={`${c.role} ${c.hex}`}><span className="sr-only">{c.role} {c.hex}</span></li>)}
                  </ul>
                ) : <p className="mt-3 text-sm text-muted-foreground">Take the quiz to get a palette of your own.</p>}
                {taste?.palette.length ? <p className="mt-2 font-mono text-[12px] text-muted-foreground">{taste.palette.map((c) => c.hex.toUpperCase()).join("  ")}</p> : null}
              </div>
              <div>
                <h3 className="eyebrow text-muted-foreground">Type</h3>
                {taste?.pairing ? (
                  <>
                    <p className="mt-3 text-[40px] leading-none" style={{ fontFamily: `"DNA ${taste.pairing.headline.family}", serif`, fontWeight: taste.pairing.headline.weight }}>{taste.name}</p>
                    <p className="mt-3 text-[14px] text-muted-foreground" style={{ fontFamily: `"DNA ${taste.pairing.body.family}", sans-serif` }}>{taste.pairing.headline.family} for headlines, {taste.pairing.body.family} for text. Both open-licence.</p>
                  </>
                ) : <p className="mt-3 text-sm text-muted-foreground">Take the quiz to get a type pairing.</p>}
              </div>
            </div>
          )}

          {!working && !failed && (
            <p className="mt-8 text-[13px] text-muted-foreground">The drafts are in your <Link href={`/w/${ws.slug}/library`} className="text-ink underline decoration-ink/30 underline-offset-4">library</Link>. Rate them in <Link href={`/w/${ws.slug}/studio`} className="text-ink underline decoration-ink/30 underline-offset-4">Create</Link> to teach your profile, or make final versions there.</p>
          )}
        </section>
      )}
    </div>
  );
}
