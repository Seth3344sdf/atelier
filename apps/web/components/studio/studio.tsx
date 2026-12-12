"use client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { ChevronDown, Code2, Download, Expand, ImagePlus, Images, Layers, Paintbrush, Scissors, Sparkles, Wand2, X, ZoomIn } from "lucide-react";
import { creditsFor, type GenerationMode } from "@atelier/shared";
import { Button } from "@/components/ui/button";
import { Badge, EmptyState, ErrorState, Label, Skeleton, Textarea } from "@/components/ui/primitives";
import { FormatPicker, Segmented, Toggle } from "@/components/ui/choice";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { toast } from "@/components/ui/toast";
import { apiFetch, cn, formatDate } from "@/lib/utils";
import { useWorkspace, canEdit } from "@/components/shell/workspace-context";
import { AssetPicker, type PickedAsset } from "./asset-picker";
import { MaskPainter } from "./mask-painter";
import { ExportDialog } from "@/components/export/export-dialog";
import { TastePicker } from "@/components/taste/taste-picker";
import { BrandMatchBadge, GenerationGrid, RateButtons, type GenOutput, type Generation } from "./generation-grid";

interface ModeDef {
  id: GenerationMode;
  label: string;
  blurb: string;
  icon: typeof Wand2;
  source: boolean;
  prompt: "required" | "optional" | "none";
  refs: boolean;
  outputs: boolean;
  size: boolean;
}

const MODES: ModeDef[] = [
  { id: "generate", label: "Generate", blurb: "From a prompt, guided by your taste profile and its reference images.", icon: Wand2, source: false, prompt: "required", refs: true, outputs: true, size: true },
  { id: "references", label: "From references", blurb: "Use specific images you choose as visual references.", icon: Images, source: false, prompt: "required", refs: true, outputs: true, size: true },
  { id: "variation", label: "Variations", blurb: "New takes on one image, keeping its idea and your style.", icon: Layers, source: true, prompt: "optional", refs: false, outputs: true, size: true },
  { id: "edit", label: "Edit", blurb: "Describe a change — “make it golden hour”, “swap the table for marble”.", icon: Sparkles, source: true, prompt: "required", refs: false, outputs: true, size: false },
  { id: "inpaint", label: "Inpaint", blurb: "Paint over an area and describe what should be there.", icon: Paintbrush, source: true, prompt: "required", refs: false, outputs: false, size: false },
  { id: "expand", label: "Expand", blurb: "Extend the canvas to a new format without cropping the subject.", icon: Expand, source: true, prompt: "optional", refs: false, outputs: false, size: true },
  { id: "remove_bg", label: "Remove background", blurb: "Cut out the subject onto transparency.", icon: Scissors, source: true, prompt: "none", refs: false, outputs: false, size: false },
  { id: "upscale", label: "Upscale", blurb: "2× or 4× sharper, for print and large placements.", icon: ZoomIn, source: true, prompt: "none", refs: false, outputs: false, size: false },
];

const STARTERS = [
  "Our product on a sunlit beach, golden hour",
  "Studio hero shot on a seamless backdrop",
  "Flat lay with natural props, top-down",
  "Lifestyle: product in hand, soft window light",
  "Minimal composition with space for a headline",
  "Seasonal: cosy autumn table setting",
];

const OUTPUT_COUNTS = [1, 2, 4, 8];

export function Studio() {
  const ws = useWorkspace();
  const qc = useQueryClient();
  const params = useSearchParams();
  const editor = canEdit(ws);
  const [mode, setMode] = useState<GenerationMode>((MODES.find((m) => m.id === params.get("mode"))?.id) ?? "generate");
  const [prompt, setPrompt] = useState(params.get("prompt") ?? "");
  const [preset, setPreset] = useState("ig_post");
  const [n, setN] = useState(4);
  const [quality, setQuality] = useState<"draft" | "final">("final");
  const [useTaste, setUseTaste] = useState(true);
  const [tasteTrack, setTasteTrack] = useState<string | null>(null);
  const [refs, setRefs] = useState<PickedAsset[]>([]);
  const [source, setSource] = useState<PickedAsset | null>(null);
  const [mask, setMask] = useState<string | null>(null);
  const [factor, setFactor] = useState<2 | 4>(2);
  const [picker, setPicker] = useState<"refs" | "source" | null>(null);
  const [advanced, setAdvanced] = useState(false);
  const [current, setCurrent] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<{ g: Generation; o: GenOutput } | null>(null);
  const [exportFor, setExportFor] = useState<string | null>(null);
  const def = MODES.find((m) => m.id === mode)!;
  const taste = useQuery({ queryKey: ["taste", ws.id], queryFn: () => apiFetch<{ active: { palette: { hex: string }[] } | null }>(`/api/taste?workspace_id=${ws.id}`) });

  // Deep link: /studio?mode=edit&source=<asset id>
  useEffect(() => {
    const id = params.get("source");
    if (!id) return;
    apiFetch<PickedAsset>(`/api/assets/${id}`).then(setSource).catch(() => toast.error("That image isn't available"));
  }, [params]);

  const body = useMemo(() => ({
    workspace_id: ws.id,
    mode,
    prompt: def.prompt === "none" ? "" : prompt,
    size_preset: preset,
    num_outputs: def.outputs ? n : 1,
    quality,
    use_taste: useTaste,
    taste_track_id: useTaste ? tasteTrack ?? undefined : undefined,
    reference_asset_ids: def.refs ? refs.map((r) => r.id) : [],
    source_asset_id: def.source ? source?.id ?? null : null,
    mask_data_url: mode === "inpaint" ? mask ?? undefined : undefined,
    upscale_factor: factor,
  }), [ws.id, mode, def, prompt, preset, n, quality, useTaste, tasteTrack, refs, source, mask, factor]);

  const kind = mode === "references" ? "generate" : mode;
  const cost = creditsFor(kind, def.outputs ? n : 1, quality);
  const problems = [
    def.source && !source && "Choose a source image",
    def.prompt === "required" && prompt.trim().length < 3 && "Write a prompt",
    mode === "references" && refs.length === 0 && "Pick at least one reference",
    mode === "inpaint" && !mask && "Paint the area to change",
  ].filter((x): x is string => Boolean(x));

  async function run() {
    if (problems.length) return toast.error(problems[0]!);
    setBusy(true);
    try {
      const r = await apiFetch<{ id: string; credits: number }>(def.source ? "/api/edit" : "/api/generate", { method: "POST", body: JSON.stringify(body) });
      setCurrent(r.id);
      void qc.invalidateQueries({ queryKey: ["credits", ws.id] });
      void qc.invalidateQueries({ queryKey: ["generations", ws.id] });
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  }

  function pickAsSource(o: GenOutput, m: GenerationMode) {
    setSource({ id: o.id, thumb_url: o.thumb_url, url: o.url, width: o.width, height: o.height, caption: o.caption });
    setMode(m);
    setOpen(null);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  const isEdit = def.source;
  const palette = taste.data?.active?.palette ?? [];
  function switchKind(k: "new" | "edit") {
    setMode(k === "new" ? "generate" : "variation");
  }

  return (
    <div className="grid min-h-screen lg:grid-cols-[380px_1fr]">
      <aside className="flex flex-col border-r bg-white lg:sticky lg:top-0 lg:h-screen">
        <div className="flex-1 overflow-y-auto px-6 pb-6 pt-7">
          <h1 className="font-serif text-[36px] leading-none">Create</h1>
          <Segmented label="What are you doing?" value={isEdit ? "edit" : "new"} onChange={switchKind} testId="kind"
            className="mt-4 flex w-full [&>button]:flex-1 [&>button]:py-1.5 [&>button]:text-sm"
            options={[{ value: "new", label: "New image" }, { value: "edit", label: "Edit an image" }]} />

          {isEdit && (
            <section className="mt-5 grid gap-3">
              {source ? (
                <div className="grid gap-2">
                  {mode === "inpaint" && source.width && source.height ? (
                    <MaskPainter src={source.url} width={source.width} height={source.height} onMask={setMask} />
                  ) : (
                    <div className="relative w-fit">
                      <img src={source.thumb_url} alt="Source" className="max-h-44 rounded-lg" data-testid="source-thumb" />
                      <button type="button" aria-label="Remove source" onClick={() => setSource(null)} className="absolute right-1.5 top-1.5 rounded-full bg-ink/70 p-1 text-white"><X className="size-3" /></button>
                    </div>
                  )}
                  <button type="button" onClick={() => setPicker("source")} className="w-fit text-xs text-muted-foreground underline underline-offset-2 hover:text-ink" data-testid="pick-source">Change image</button>
                </div>
              ) : (
                <button type="button" onClick={() => setPicker("source")} data-testid="pick-source"
                  className="flex h-32 flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-ink/20 text-sm text-muted-foreground transition-colors hover:border-ink/40 hover:text-ink">
                  <ImagePlus className="size-5" /> Choose an image from your library
                </button>
              )}
              <div role="tablist" aria-label="Tool" className="grid grid-cols-3 gap-1.5">
                {MODES.filter((m) => m.source).map((m) => (
                  <button key={m.id} type="button" role="tab" aria-selected={mode === m.id} onClick={() => setMode(m.id)} data-testid={`mode-${m.id}`}
                    className={cn("flex flex-col items-center gap-1 rounded-lg border px-1 py-2.5 text-[11px] leading-tight transition-colors",
                      mode === m.id ? "border-ink bg-ink text-primary-foreground" : "border-border hover:border-ink/30")}>
                    <m.icon className="size-4" strokeWidth={1.75} />{m.label}
                  </button>
                ))}
              </div>
              <p className="text-sm text-muted-foreground">{def.blurb}</p>
            </section>
          )}

          {def.prompt !== "none" && (
            <section className="mt-5 grid gap-2">
              <Label htmlFor="prompt">
                {isEdit ? (mode === "inpaint" ? "What goes in the painted area?" : "Describe the change") : "Describe the image"}
                {def.prompt === "optional" && <span className="font-normal text-muted-foreground"> (optional)</span>}
              </Label>
              <Textarea id="prompt" value={prompt} onChange={(e) => setPrompt(e.target.value)} maxLength={2000} className="min-h-28 text-[15px] leading-relaxed" data-testid="prompt"
                onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void run(); }}
                placeholder={mode === "edit" ? "“Make it golden hour”, “swap the table for marble”" : isEdit ? "Optional direction" : "What’s in the picture? Your brand style is added for you."} />
              {!isEdit && !prompt && (
                <ul className="grid gap-1 text-[13px] text-muted-foreground">
                  {STARTERS.slice(0, 3).map((x) => (
                    <li key={x}><button type="button" onClick={() => setPrompt(x)} className="text-left underline decoration-ink/20 underline-offset-4 transition-colors hover:text-ink hover:decoration-ink/60">{x}</button></li>
                  ))}
                </ul>
              )}
            </section>
          )}

          {def.size && (
            <section className="mt-5 grid gap-2">
              <p className="text-sm font-medium">{mode === "expand" ? "Expand to" : "Format"}</p>
              <FormatPicker value={preset} onChange={setPreset} label={mode === "expand" ? "Expand to" : "Format"} compact />
            </section>
          )}

          {mode === "upscale" && (
            <section className="mt-5 grid gap-2">
              <p className="text-sm font-medium">Sharper by</p>
              <Segmented label="Upscale factor" value={factor} onChange={setFactor} options={[{ value: 2 as const, label: "2×" }, { value: 4 as const, label: "4×" }]} className="w-fit" />
            </section>
          )}

          {(def.outputs || mode === "generate" || mode === "references" || mode === "variation") && (
            <div className="mt-5 flex flex-wrap gap-x-6 gap-y-4">
              {def.outputs && (
                <section className="grid gap-2">
                  <p className="text-sm font-medium">Images</p>
                  <Segmented label="Images" value={n} onChange={setN} testId="count" options={OUTPUT_COUNTS.map((c) => ({ value: c, label: c }))} />
                </section>
              )}
              {(mode === "generate" || mode === "references" || mode === "variation") && (
                <section className="grid gap-2">
                  <p className="text-sm font-medium">Quality</p>
                  <Segmented label="Quality" value={quality} onChange={setQuality} options={[{ value: "final", label: "Final" }, { value: "draft", label: "Draft · ½ credits" }]} />
                </section>
              )}
            </div>
          )}

          <div className="mt-5">
            <Toggle checked={useTaste} onChange={setUseTaste} testId="use-taste">
              Use my brand style
              {palette.length > 0 && <span className="flex -space-x-1" aria-hidden>{palette.slice(0, 5).map((p) => <span key={p.hex} className="size-3 rounded-full ring-1 ring-white" style={{ background: p.hex }} />)}</span>}
            </Toggle>
            {useTaste && <TastePicker value={tasteTrack} onChange={setTasteTrack} className="mt-3" />}
          </div>

          <section className="mt-6 border-t pt-4">
            <button type="button" onClick={() => setAdvanced((a) => !a)} className="flex w-full items-center justify-between text-sm text-muted-foreground hover:text-ink" data-testid="advanced-toggle" aria-expanded={advanced}>
              More options
              <ChevronDown className={cn("size-4 transition", advanced && "rotate-180")} />
            </button>
            {advanced && (
              <div className="mt-4 grid gap-4">
                {def.refs && (
                  <div className="grid gap-2">
                    <p className="text-sm font-medium">Use specific references <span className="font-normal text-muted-foreground">(otherwise your brand’s own are used)</span></p>
                    {refs.length > 0 && (
                      <div className="flex flex-wrap gap-1.5" data-testid="ref-chips">
                        {refs.map((r) => (
                          <span key={r.id} className="relative">
                            <img src={r.thumb_url} alt="" className="size-12 rounded-md object-cover" />
                            <button type="button" aria-label="Remove reference" onClick={() => setRefs(refs.filter((x) => x.id !== r.id))} className="absolute -right-1 -top-1 rounded-full bg-ink/70 p-0.5 text-white"><X className="size-2.5" /></button>
                          </span>
                        ))}
                      </div>
                    )}
                    <Button variant="outline" size="sm" className="w-fit" onClick={() => setPicker("refs")} data-testid="pick-refs"><Images /> {refs.length ? "Change references" : "Pick references"}</Button>
                  </div>
                )}
                <div className="rounded-lg border">
                  <p className="flex items-center gap-2 px-3 py-2 text-xs font-medium"><Code2 className="size-3.5" /> Exact prompt sent to the model</p>
                  <PromptPreview body={body} />
                </div>
              </div>
            )}
          </section>
        </div>

        <div className="border-t bg-white px-6 py-4">
          <Button variant="accent" size="lg" className="w-full" onClick={run} loading={busy} disabled={!editor} data-testid="generate" title={problems[0] ?? "⌘ / Ctrl + Enter"}>
            <Wand2 /> {isEdit ? def.label : "Generate"} · {cost} credit{cost === 1 ? "" : "s"}
          </Button>
          {!editor && <p className="mt-2 text-xs text-muted-foreground">Viewers can’t generate. Ask the workspace owner for editor access.</p>}
          {editor && problems[0] && <p className="mt-2 text-center text-xs text-muted-foreground">{problems[0]}</p>}
        </div>
      </aside>

      <main className="px-8 py-7">
        {current ? (
          <section className="mb-12">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="font-serif text-[26px] leading-tight">Just now</h2>
              <Button variant="ghost" size="sm" onClick={() => setCurrent(null)}>Clear</Button>
            </div>
            <CurrentGeneration id={current} onOpen={setOpen} />
            <p className="mt-3 text-xs text-muted-foreground">Click an image to rate it, vary it, edit it or export every size.</p>
          </section>
        ) : null}
        <History onOpen={setOpen} highlight={current} />
      </main>

      <AssetPicker open={picker === "source"} onOpenChange={(o) => !o && setPicker(null)} title="Choose a source image" onPick={(a) => { setSource(a[0] ?? null); setMask(null); }} />
      <AssetPicker open={picker === "refs"} onOpenChange={(o) => !o && setPicker(null)} title="Pick references" multiple max={14} initial={refs} onPick={setRefs} />

      {exportFor && <ExportDialog open onOpenChange={(o) => !o && setExportFor(null)} assetIds={[exportFor]} defaultName="studio" />}
      <Dialog open={open !== null && !exportFor} onOpenChange={(o) => !o && setOpen(null)}>
        {open && (
          <DialogContent title="Generated image" description={open.g.prompt || open.g.mode} wide>
            <div className="grid gap-4 md:grid-cols-[1fr_240px]">
              <img src={open.o.url} alt={open.o.caption ?? "Generated image"} className="max-h-[65vh] w-full rounded-md border object-contain" data-testid="output-full" />
              <div className="grid content-start gap-3 text-sm">
                <div className="flex items-center gap-2"><BrandMatchBadge score={open.o.brand_match} flagged={open.o.flagged} review={open.o.review} /><span className="text-muted-foreground">{open.o.width}×{open.o.height}</span></div>
                {open.o.review && (
                  <p className="text-sm text-muted-foreground" data-testid="review-note">
                    <span className="eyebrow mr-2 text-accent">Art director</span>{open.o.review.note}
                    {open.o.review.refined && <span className="ml-1">(regenerated once to fix the first attempt)</span>}
                  </p>
                )}
                <RateButtons workspaceId={ws.id} generationId={open.g.id} assetId={open.o.id} rating={open.o.rating}
                  onRated={() => { void qc.invalidateQueries({ queryKey: ["generation", open.g.id] }); void qc.invalidateQueries({ queryKey: ["generations", ws.id] }); }} />
                {open.o.palette && <div className="flex h-5 overflow-hidden rounded">{open.o.palette.map((p) => <div key={p.hex} style={{ background: p.hex, flexGrow: p.proportion }} />)}</div>}
                {editor && (
                  <div className="grid gap-1.5">
                    <Button size="sm" variant="outline" onClick={() => pickAsSource(open.o, "variation")}><Layers /> Variations</Button>
                    <Button size="sm" variant="outline" onClick={() => pickAsSource(open.o, "edit")}><Sparkles /> Edit</Button>
                    <Button size="sm" variant="outline" onClick={() => pickAsSource(open.o, "inpaint")}><Paintbrush /> Inpaint</Button>
                    <Button size="sm" variant="outline" onClick={() => pickAsSource(open.o, "expand")}><Expand /> Expand to another size</Button>
                    <Button size="sm" variant="outline" onClick={() => pickAsSource(open.o, "remove_bg")}><Scissors /> Remove background</Button>
                    <Button size="sm" variant="outline" onClick={() => pickAsSource(open.o, "upscale")}><ZoomIn /> Upscale</Button>
                  </div>
                )}
                <Button size="sm" onClick={() => setExportFor(open.o.id)} data-testid="export-output"><Download /> Export all sizes</Button>
                <div className="flex gap-2">
                  <Button size="sm" variant="ghost" asChild><a href={open.o.url} download><Download /> Original</a></Button>
                  <Button size="sm" variant="ghost" asChild><Link href={`/w/${ws.slug}/library?asset=${open.o.id}`}>In library</Link></Button>
                </div>
              </div>
            </div>
          </DialogContent>
        )}
      </Dialog>
    </div>
  );
}

function PromptPreview({ body }: { body: object }) {
  const key = JSON.stringify({ ...body, mask_data_url: undefined });
  const [debounced, setDebounced] = useState(key);
  useEffect(() => { const t = setTimeout(() => setDebounced(key), 400); return () => clearTimeout(t); }, [key]);
  const q = useQuery({
    queryKey: ["gen-preview", debounced],
    queryFn: () => apiFetch<{ final_prompt: string; negative_prompt: string; credits: number; width: number; height: number; size_label: string; model: string; reference_ids: string[]; uses_taste: boolean }>(
      "/api/generate/preview", { method: "POST", body: debounced },
    ),
    retry: false,
  });
  if (q.isLoading) return <div className="p-3"><Skeleton className="h-24" /></div>;
  if (q.error) return <p className="p-3 text-xs text-muted-foreground">{q.error instanceof Error ? q.error.message : "Preview unavailable"}</p>;
  const p = q.data!;
  return (
    <div className="grid gap-2 border-t p-3 text-xs" data-testid="prompt-preview">
      <div className="flex flex-wrap gap-1.5">
        <Badge>{p.size_label} · {p.width}×{p.height}</Badge>
        <Badge>{p.model}</Badge>
        <Badge>{p.reference_ids.length} reference{p.reference_ids.length === 1 ? "" : "s"}</Badge>
        <Badge tone={p.uses_taste ? "success" : "default"}>{p.uses_taste ? "taste on" : "taste off"}</Badge>
      </div>
      <pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded bg-muted p-2 font-mono text-[11px] leading-relaxed" data-testid="final-prompt">{p.final_prompt}</pre>
      <p className="font-medium">Negative</p>
      <pre className="whitespace-pre-wrap rounded bg-muted p-2 font-mono text-[11px]">{p.negative_prompt || "—"}</pre>
      <p className="text-muted-foreground">Generated at the closest supported aspect ratio, then smart-cropped or expanded to the exact size.</p>
    </div>
  );
}

function CurrentGeneration({ id, onOpen }: { id: string; onOpen: (x: { g: Generation; o: GenOutput }) => void }) {
  const qc = useQueryClient();
  return <GenerationGrid generationId={id} columns={4} onOpen={(o) => { const g = qc.getQueryData<Generation>(["generation", id]); if (g) onOpen({ g, o }); }} />;
}

function History({ onOpen, highlight }: { onOpen: (x: { g: Generation; o: GenOutput }) => void; highlight: string | null }) {
  const ws = useWorkspace();
  const q = useQuery({
    queryKey: ["generations", ws.id],
    queryFn: () => apiFetch<{ generations: Generation[] }>(`/api/generations?workspace_id=${ws.id}&limit=24`),
    refetchInterval: (s) => (s.state.data?.generations.some((g) => g.status === "queued" || g.status === "running") ? 2500 : false),
  });
  if (q.isLoading) return <div className="grid gap-4">{Array.from({ length: 3 }, (_, i) => <Skeleton key={i} className="h-40" />)}</div>;
  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const list = (q.data?.generations ?? []).filter((g) => g.id !== highlight);
  if (list.length === 0 && !highlight) {
    return <EmptyState icon={<Wand2 className="size-8" />} title="Nothing generated yet" description="Describe an image on the left and press Generate. Every result follows your brand style; the exact prompt is under More options." />;
  }
  return (
    <section>
      <h2 className="mb-4 font-serif text-[26px] leading-tight">Recent</h2>
      <div className="grid gap-10" data-testid="history">
        {list.map((g) => (
          <article key={g.id} className="grid gap-3">
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
              <p className="line-clamp-1 max-w-2xl text-sm">{g.prompt || g.mode.replace("_", " ")}</p>
              <span className="flex items-center gap-2 text-xs text-muted-foreground">
                {g.mode !== "generate" && <Badge>{g.mode.replace("_", " ")}</Badge>}
                {g.width}×{g.height} · {g.credits_used} credits · {formatDate(g.created_at)}
                {g.status === "failed" && <Badge tone="danger">failed · refunded</Badge>}
              </span>
            </div>
            {g.status === "done" ? (
              <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-6">
                {g.outputs.map((o) => (
                  <button key={o.id} type="button" onClick={() => onOpen({ g, o })} className="group relative overflow-hidden rounded-lg bg-muted" aria-label="Open image">
                    <img src={o.thumb_url} alt={o.caption ?? ""} className="w-full transition duration-300 group-hover:scale-[1.03]" style={{ aspectRatio: `${o.width ?? g.width}/${o.height ?? g.height}` }} loading="lazy" />
                    {o.brand_match != null && <span className="absolute left-1.5 top-1.5"><BrandMatchBadge score={o.brand_match} flagged={o.flagged} review={o.review} /></span>}
                  </button>
                ))}
              </div>
            ) : g.status === "failed" ? (
              <p className="text-sm text-danger">{g.error ?? "Failed"}</p>
            ) : (
              <GenerationGrid generationId={g.id} columns={4} />
            )}
          </article>
        ))}
      </div>
    </section>
  );
}
