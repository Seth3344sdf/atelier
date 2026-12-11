"use client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ArrowRight, ArrowUpRight, Wand2 } from "lucide-react";
import { creditsFor, type SeedMeter, type TastePaletteEntry } from "@atelier/shared";
import { Button, buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/primitives";
import { FormatPicker, Segmented, Toggle } from "@/components/ui/choice";
import { CoverMosaic } from "@/components/ui/cover-mosaic";
import { toast } from "@/components/ui/toast";
import { apiFetch, cn } from "@/lib/utils";
import { canEdit, useWorkspace } from "@/components/shell/workspace-context";
import { GenerationGrid, type Generation } from "@/components/studio/generation-grid";

interface TasteOverview {
  active: { version: number; palette: TastePaletteEntry[]; mood: { term: string; weight: number }[]; source_asset_count: number } | null;
  seed: SeedMeter;
}

const IDEAS = [
  "Our product on a sunlit beach, golden hour",
  "Flat lay with natural props, top-down",
  "Minimal hero shot with space for a headline",
];

function greeting() {
  const h = new Date().getHours();
  return h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
}

export function Home() {
  const ws = useWorkspace();
  const qc = useQueryClient();
  const editor = canEdit(ws);
  const [hello, setHello] = useState("Welcome back");
  const [prompt, setPrompt] = useState("");
  const [preset, setPreset] = useState("ig_post");
  const [n, setN] = useState(4);
  const [useTaste, setUseTaste] = useState(true);
  const [busy, setBusy] = useState(false);
  const [current, setCurrent] = useState<string | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => setHello(greeting()), []);

  const taste = useQuery({ queryKey: ["taste", ws.id], queryFn: () => apiFetch<TasteOverview>(`/api/taste?workspace_id=${ws.id}`) });
  const cost = creditsFor("generate", n, "final");

  async function generate() {
    if (prompt.trim().length < 3) {
      box.current?.focus();
      return toast.error("Describe what you want to make");
    }
    setBusy(true);
    try {
      const r = await apiFetch<{ id: string }>("/api/generate", {
        method: "POST",
        body: JSON.stringify({ workspace_id: ws.id, mode: "generate", prompt, size_preset: preset, num_outputs: n, quality: "final", use_taste: useTaste, reference_asset_ids: [], source_asset_id: null, upscale_factor: 2 }),
      });
      setCurrent(r.id);
      void qc.invalidateQueries({ queryKey: ["credits", ws.id] });
      void qc.invalidateQueries({ queryKey: ["generations", ws.id] });
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  }

  const palette = taste.data?.active?.palette ?? [];

  return (
    <div className="mx-auto max-w-6xl px-8 py-10">
      <p className="label-wide text-muted-foreground">{hello} · {ws.name}</p>
      <h1 className="mt-3 font-serif text-[40px] leading-[1.1]">What are we making today?</h1>

      {/* The one dark object on the page: the composer. */}
      <section className="mt-7 rounded-2xl bg-ink p-5 text-primary-foreground shadow-float" data-testid="composer">
        <label htmlFor="home-prompt" className="sr-only">Describe the image</label>
        <textarea id="home-prompt" ref={box} value={prompt} onChange={(e) => setPrompt(e.target.value)} maxLength={2000} rows={3}
          onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void generate(); }}
          placeholder="Describe the image. Your brand's palette, light and mood are added for you."
          className="w-full resize-none bg-transparent text-lg leading-relaxed text-white outline-none placeholder:text-white/55" data-testid="home-prompt" />
        {!prompt && (
          <div className="mt-1 flex flex-wrap gap-1.5">
            {IDEAS.map((i) => (
              <button key={i} type="button" onClick={() => setPrompt(i)} className="rounded-full bg-white/8 px-3 py-1 text-xs text-white/75 transition-colors hover:bg-white/15 hover:text-white">{i}</button>
            ))}
          </div>
        )}
        <div className="mt-4 grid gap-3 border-t border-white/10 pt-4">
          <FormatPicker value={preset} onChange={setPreset} tone="dark" />
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-white/60">Images</span>
            <Segmented label="Images" value={n} onChange={setN} tone="dark" options={[1, 4, 8].map((v) => ({ value: v, label: v }))} />
            <Toggle checked={useTaste} onChange={setUseTaste} tone="dark" testId="home-taste">
              Brand style
              {palette.length > 0 && (
                <span className="flex -space-x-1" aria-hidden>
                  {palette.slice(0, 5).map((p) => <span key={p.hex} className="size-3 rounded-full ring-1 ring-ink" style={{ background: p.hex }} />)}
                </span>
              )}
            </Toggle>
            <Button variant="accent" size="lg" className="ml-auto" onClick={generate} loading={busy} disabled={!editor} data-testid="home-generate" title={editor ? "⌘ / Ctrl + Enter" : "Viewers can’t generate"}>
              <Wand2 /> Generate · {cost} credits
            </Button>
          </div>
        </div>
      </section>

      {current && (
        <section className="mt-8" data-testid="home-results">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="font-serif text-lg">Fresh from the studio</h2>
            <Link href={`/w/${ws.slug}/studio`} className="flex items-center gap-1 text-sm text-muted-foreground hover:text-ink">Edit, vary or export in Create <ArrowRight className="size-4" /></Link>
          </div>
          <GenerationGrid generationId={current} columns={n === 1 ? 2 : 4} onOpen={(o) => (window.location.href = `/w/${ws.slug}/library?asset=${o.id}`)} />
        </section>
      )}

      <div className="mt-12 grid gap-8 lg:grid-cols-[1fr_320px]">
        <div className="grid content-start gap-10">
          <RecentWork />
          <RecentBoards />
        </div>
        <aside className="grid content-start gap-4">
          <BrandCard data={taste.data} loading={taste.isLoading} />
          {taste.data && <NextStep seed={taste.data.seed} />}
        </aside>
      </div>
    </div>
  );
}

function SectionHead({ title, href, cta }: { title: string; href: string; cta: string }) {
  return (
    <div className="mb-3 flex items-baseline justify-between">
      <h2 className="font-serif text-lg">{title}</h2>
      <Link href={href} className="flex items-center gap-1 text-sm text-muted-foreground hover:text-ink">{cta} <ArrowUpRight className="size-3.5" /></Link>
    </div>
  );
}

function RecentWork() {
  const ws = useWorkspace();
  const q = useQuery({
    queryKey: ["generations", ws.id, "home"],
    queryFn: () => apiFetch<{ generations: Generation[] }>(`/api/generations?workspace_id=${ws.id}&limit=6`),
  });
  const outputs = (q.data?.generations ?? []).filter((g) => g.status === "done").flatMap((g) => g.outputs).slice(0, 8);
  return (
    <section>
      <SectionHead title="Recent work" href={`/w/${ws.slug}/studio`} cta="All in Create" />
      {q.isLoading ? (
        <div className="grid grid-cols-4 gap-3">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="aspect-[4/5]" />)}</div>
      ) : outputs.length === 0 ? (
        <p className="rounded-lg border border-dashed border-ink/15 px-5 py-8 text-center text-sm text-muted-foreground">Nothing yet. Describe an image above and your first results land here.</p>
      ) : (
        <div className="grid grid-cols-4 gap-3" data-testid="recent-work">
          {outputs.map((o) => (
            <Link key={o.id} href={`/w/${ws.slug}/library?asset=${o.id}`} className="group overflow-hidden rounded-lg bg-muted">
              <img src={o.thumb_url} alt={o.caption ?? ""} loading="lazy" className="aspect-[4/5] w-full object-cover transition duration-300 group-hover:scale-[1.03]" />
            </Link>
          ))}
        </div>
      )}
    </section>
  );
}

function RecentBoards() {
  const ws = useWorkspace();
  const q = useQuery({ queryKey: ["boards", ws.id], queryFn: () => apiFetch<{ boards: { id: string; name: string; cover_urls: string[]; item_count: number }[] }>(`/api/boards?workspace_id=${ws.id}`) });
  const boards = (q.data?.boards ?? []).slice(0, 3);
  if (!q.isLoading && boards.length === 0) return null;
  return (
    <section>
      <SectionHead title="Boards" href={`/w/${ws.slug}/boards`} cta="All boards" />
      <div className="grid grid-cols-3 gap-3">
        {q.isLoading
          ? Array.from({ length: 3 }, (_, i) => <Skeleton key={i} className="aspect-[4/3]" />)
          : boards.map((b) => (
              <Link key={b.id} href={`/w/${ws.slug}/boards/${b.id}`} className="overflow-hidden rounded-lg border bg-white shadow-soft transition hover:-translate-y-0.5">
                <CoverMosaic urls={b.cover_urls} />
                <p className="truncate px-3 py-2 text-sm font-medium">{b.name} <span className="font-normal text-muted-foreground">· {b.item_count}</span></p>
              </Link>
            ))}
      </div>
    </section>
  );
}

function BrandCard({ data, loading }: { data?: TasteOverview; loading: boolean }) {
  const ws = useWorkspace();
  if (loading) return <Skeleton className="h-48" />;
  const t = data?.active;
  return (
    <section className="rounded-xl border bg-white p-5 shadow-soft" data-testid="brand-card">
      <div className="flex items-center justify-between">
        <h2 className="label-wide text-muted-foreground">Your brand</h2>
        <Link href={`/w/${ws.slug}/taste`} className="text-xs text-muted-foreground underline-offset-2 hover:text-ink hover:underline">Open</Link>
      </div>
      {t ? (
        <>
          <div className="mt-4 flex h-14 overflow-hidden rounded-lg">
            {t.palette.map((p) => <div key={p.hex} title={p.hex} style={{ background: p.hex, flexGrow: p.weight || 1 }} />)}
          </div>
          <p className="mt-4 font-serif text-xl leading-snug">{t.mood.slice(0, 3).map((m) => m.term).join(", ")}</p>
          <p className="mt-1 text-xs text-muted-foreground">Learned from {t.source_asset_count} images · version {t.version}</p>
        </>
      ) : (
        <>
          <p className="mt-3 font-serif text-xl leading-snug">Atelier hasn’t learned your look yet.</p>
          <p className="mt-1 text-sm text-muted-foreground">Show it 20 images you love and a few of your own. It takes about five minutes.</p>
          {ws.role === "owner" && <Link href={`/onboarding?ws=${ws.slug}`} className={cn(buttonVariants({ size: "sm" }), "mt-4")}>Teach Atelier your brand</Link>}
        </>
      )}
    </section>
  );
}

const NEXT: Record<SeedMeter["items"][number]["key"], { title: (n: number) => string; why: string; href: (slug: string) => string; cta: string }> = {
  inspiration: { title: (n) => `Add ${n} more images you love`, why: "Each one sharpens what Atelier knows about your look.", href: (s) => `/w/${s}/library?upload=inspiration`, cta: "Upload" },
  pastWork: { title: (n) => `Add ${n} of your past posts or ads`, why: "New work will match what you’ve already published.", href: (s) => `/w/${s}/library?upload=past_work`, cta: "Upload" },
  productPhotos: { title: (n) => `Add ${n} product photos`, why: "So generations show your real product, not a lookalike.", href: (s) => `/w/${s}/library?upload=product`, cta: "Upload" },
  logo: { title: () => "Add your logo", why: "Exports can place it for you in every size.", href: (s) => `/w/${s}/library?upload=logo`, cta: "Upload" },
  colors: { title: () => "Set your brand colours", why: "Keeps every generation on palette.", href: (s) => `/w/${s}/settings?tab=brand`, cta: "Set colours" },
  fonts: { title: () => "Set your brand fonts", why: "Text on exports uses your type.", href: (s) => `/w/${s}/settings?tab=brand`, cta: "Set fonts" },
  neverExamples: { title: (n) => `Show ${n} things you never want`, why: "Atelier learns what to avoid.", href: (s) => `/onboarding?ws=${s}`, cta: "Add examples" },
};

function NextStep({ seed }: { seed: SeedMeter }) {
  const ws = useWorkspace();
  const item = seed.items.find((i) => !i.done);
  if (!item || !canEdit(ws)) return null;
  const s = NEXT[item.key];
  return (
    <section className="rounded-xl border border-dashed border-ink/20 p-5" data-testid="next-step">
      <div className="flex items-center justify-between">
        <h2 className="label-wide text-muted-foreground">Next best step</h2>
        <span className="text-xs tabular-nums text-muted-foreground">{seed.percent}% set up</span>
      </div>
      <div className="mt-3 h-1 overflow-hidden rounded-full bg-ink/10"><div className="h-full rounded-full bg-signal" style={{ width: `${seed.percent}%` }} /></div>
      <p className="mt-4 font-medium">{s.title(Math.max(1, item.need - item.have))}</p>
      <p className="mt-1 text-sm text-muted-foreground">{s.why}</p>
      <Link href={s.href(ws.slug)} className={cn(buttonVariants({ variant: "outline", size: "sm" }), "mt-4")}>{s.cta}</Link>
    </section>
  );
}
