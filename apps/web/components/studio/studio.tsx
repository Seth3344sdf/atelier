"use client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { ChevronDown, Code2, Download, Expand, ImagePlus, Images, Layers, Paintbrush, Scissors, Sparkles, Wand2, X, ZoomIn } from "lucide-react";
import { SIZE_PRESETS, creditsFor, type GenerationMode } from "@atelier/shared";
import { Button } from "@/components/ui/button";
import { Badge, Card, EmptyState, ErrorState, Label, Select, Skeleton, Textarea } from "@/components/ui/primitives";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { toast } from "@/components/ui/toast";
import { apiFetch, cn, formatDate } from "@/lib/utils";
import { useWorkspace, canEdit } from "@/components/shell/workspace-context";
import { AssetPicker, type PickedAsset } from "./asset-picker";
import { MaskPainter } from "./mask-painter";
import { ExportDialog } from "@/components/export/export-dialog";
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

const OUTPUT_COUNTS = [1, 2, 4, 8, 12];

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
    reference_asset_ids: def.refs ? refs.map((r) => r.id) : [],
    source_asset_id: def.source ? source?.id ?? null : null,
    mask_data_url: mode === "inpaint" ? mask ?? undefined : undefined,
    upscale_factor: factor,
  }), [ws.id, mode, def, prompt, preset, n, quality, useTaste, refs, source, mask, factor]);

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

  function useAsSource(o: GenOutput, m: GenerationMode) {
    setSource({ id: o.id, thumb_url: o.thumb_url, url: o.url, width: o.width, height: o.height, caption: o.caption });
    setMode(m);
    setOpen(null);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  return (
    <div className="grid min-h-screen lg:grid-cols-[400px_1fr]">
      <aside className="border-r bg-white p-5 lg:sticky lg:top-0 lg:h-screen lg:overflow-y-auto">
        <h1 className="mb-4 font-serif text-2xl">Studio</h1>
        <div className="mb-4 grid grid-cols-4 gap-1.5" role="tablist" aria-label="Mode">
          {MODES.map((m) => (
            <button key={m.id} role="tab" aria-selected={mode === m.id} onClick={() => setMode(m.id)} data-testid={`mode-${m.id}`}
              className={cn("flex flex-col items-center gap-1 rounded-md border px-1 py-2 text-[11px] leading-tight", mode === m.id ? "border-primary bg-primary text-primary-foreground" : "hover:bg-muted")}>
              <m.icon className="size-4" />{m.label}
            </button>
          ))}
        </div>
        <p className="mb-4 text-sm text-muted-foreground">{def.blurb}</p>

        <div className="grid gap-4">
          {def.source && (
            <section className="grid gap-2">
              <Label>Source image</Label>
              {source ? (
                mode === "inpaint" && source.width && source.height ? (
                  <MaskPainter src={source.url} width={source.width} height={source.height} onMask={setMask} />
                ) : (
                  <div className="relative w-fit">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={source.thumb_url} alt="Source" className="max-h-48 rounded-md border" data-testid="source-thumb" />
                    <button type="button" aria-label="Remove source" onClick={() => setSource(null)} className="absolute right-1 top-1 rounded bg-black/50 p-0.5 text-white"><X className="size-3" /></button>
                  </div>
                )
              ) : null}
              <Button variant="outline" size="sm" className="w-fit" onClick={() => setPicker("source")} data-testid="pick-source"><ImagePlus /> {source ? "Change image" : "Choose from library"}</Button>
            </section>
          )}

          {def.prompt !== "none" && (
            <section className="grid gap-2">
              <Label htmlFor="prompt">Prompt {def.prompt === "optional" && <span className="font-normal text-muted-foreground">(optional)</span>}</Label>
              <Textarea id="prompt" value={prompt} onChange={(e) => setPrompt(e.target.value)} maxLength={2000} className="min-h-24" data-testid="prompt"
                placeholder={mode === "inpaint" ? "What should appear in the painted area?" : mode === "edit" ? "Describe the change" : "Describe the image — your brand style is added automatically"} />
              {(mode === "generate" || mode === "references") && (
                <div className="flex flex-wrap gap-1.5">
                  {STARTERS.map((s) => (
                    <button key={s} type="button" onClick={() => setPrompt(s)} className="rounded-full border px-2.5 py-1 text-xs hover:bg-muted">{s}</button>
                  ))}
                </div>
              )}
            </section>
          )}

          {def.refs && (
            <section className="grid gap-2">
              <Label>References {mode === "generate" && <span className="font-normal text-muted-foreground">(optional — your taste references are used otherwise)</span>}</Label>
              {refs.length > 0 && (
                <div className="flex flex-wrap gap-1.5" data-testid="ref-chips">
                  {refs.map((r) => (
                    <span key={r.id} className="relative">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={r.thumb_url} alt="" className="size-12 rounded object-cover" />
                      <button type="button" aria-label="Remove reference" onClick={() => setRefs(refs.filter((x) => x.id !== r.id))} className="absolute -right-1 -top-1 rounded-full bg-black/60 p-0.5 text-white"><X className="size-2.5" /></button>
                    </span>
                  ))}
                </div>
              )}
              <Button variant="outline" size="sm" className="w-fit" onClick={() => setPicker("refs")} data-testid="pick-refs"><Images /> {refs.length ? "Change references" : "Pick references"}</Button>
            </section>
          )}

          {def.size && (
            <section className="grid gap-2">
              <Label htmlFor="preset">{mode === "expand" ? "Expand to" : "Format"}</Label>
              <Select id="preset" value={preset} onChange={(e) => setPreset(e.target.value)} data-testid="preset">
                {SIZE_PRESETS.map((p) => <option key={p.id} value={p.id}>{p.label} — {p.width}×{p.height}</option>)}
              </Select>
            </section>
          )}

          {mode === "upscale" && (
            <section className="grid gap-2">
              <Label>Factor</Label>
              <div className="flex gap-2">{([2, 4] as const).map((f) => <Button key={f} size="sm" variant={factor === f ? "default" : "outline"} onClick={() => setFactor(f)}>{f}×</Button>)}</div>
            </section>
          )}

          <div className="grid grid-cols-2 gap-3">
            {def.outputs && (
              <section className="grid gap-2">
                <Label htmlFor="count">Images</Label>
                <Select id="count" value={n} onChange={(e) => setN(Number(e.target.value))} data-testid="count">
                  {OUTPUT_COUNTS.map((c) => <option key={c} value={c}>{c}</option>)}
                </Select>
              </section>
            )}
            {(mode === "generate" || mode === "references" || mode === "variation") && (
              <section className="grid gap-2">
                <Label htmlFor="quality">Quality</Label>
                <Select id="quality" value={quality} onChange={(e) => setQuality(e.target.value as "draft" | "final")}>
                  <option value="final">Final</option>
                  <option value="draft">Draft (½ credits)</option>
                </Select>
              </section>
            )}
          </div>

          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={useTaste} onChange={(e) => setUseTaste(e.target.checked)} /> Apply my taste profile
          </label>

          <section className="rounded-md border">
            <button type="button" onClick={() => setAdvanced((a) => !a)} className="flex w-full items-center justify-between px-3 py-2 text-sm" data-testid="advanced-toggle" aria-expanded={advanced}>
              <span className="flex items-center gap-2"><Code2 className="size-4" /> Advanced — exact prompt</span>
              <ChevronDown className={cn("size-4 transition", advanced && "rotate-180")} />
            </button>
            {advanced && <PromptPreview body={body} />}
          </section>

          <Button size="lg" onClick={run} loading={busy} disabled={!editor} data-testid="generate" title={problems[0]}>
            <Wand2 /> {def.label} · {cost} credit{cost === 1 ? "" : "s"}
          </Button>
          {!editor && <p className="text-xs text-muted-foreground">Viewers can't generate. Ask the workspace owner for editor access.</p>}
        </div>
      </aside>

      <main className="p-6">
        {current ? (
          <section className="mb-10">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="font-serif text-lg">Latest</h2>
              <Button variant="ghost" size="sm" onClick={() => setCurrent(null)}>Clear</Button>
            </div>
            <CurrentGeneration id={current} onOpen={setOpen} />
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
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={open.o.url} alt={open.o.caption ?? "Generated image"} className="max-h-[65vh] w-full rounded-md border object-contain" data-testid="output-full" />
              <div className="grid content-start gap-3 text-sm">
                <div className="flex items-center gap-2"><BrandMatchBadge score={open.o.brand_match} flagged={open.o.flagged} /><span className="text-muted-foreground">{open.o.width}×{open.o.height}</span></div>
                <RateButtons workspaceId={ws.id} generationId={open.g.id} assetId={open.o.id} rating={open.o.rating}
                  onRated={() => { void qc.invalidateQueries({ queryKey: ["generation", open.g.id] }); void qc.invalidateQueries({ queryKey: ["generations", ws.id] }); }} />
                {open.o.palette && <div className="flex h-5 overflow-hidden rounded">{open.o.palette.map((p) => <div key={p.hex} style={{ background: p.hex, flexGrow: p.proportion }} />)}</div>}
                {editor && (
                  <div className="grid gap-1.5">
                    <Button size="sm" variant="outline" onClick={() => useAsSource(open.o, "variation")}><Layers /> Variations</Button>
                    <Button size="sm" variant="outline" onClick={() => useAsSource(open.o, "edit")}><Sparkles /> Edit</Button>
                    <Button size="sm" variant="outline" onClick={() => useAsSource(open.o, "inpaint")}><Paintbrush /> Inpaint</Button>
                    <Button size="sm" variant="outline" onClick={() => useAsSource(open.o, "expand")}><Expand /> Expand to another size</Button>
                    <Button size="sm" variant="outline" onClick={() => useAsSource(open.o, "remove_bg")}><Scissors /> Remove background</Button>
                    <Button size="sm" variant="outline" onClick={() => useAsSource(open.o, "upscale")}><ZoomIn /> Upscale</Button>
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
    return <EmptyState icon={<Wand2 className="size-8" />} title="Nothing generated yet" description="Pick a mode on the left. Every image follows your brand's taste profile, and you can see the exact prompt under Advanced." />;
  }
  return (
    <section>
      <h2 className="mb-3 font-serif text-lg">History</h2>
      <div className="grid gap-6" data-testid="history">
        {list.map((g) => (
          <Card key={g.id} className="p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-sm">
              <span className="line-clamp-1 max-w-xl">{g.prompt || g.mode.replace("_", " ")}</span>
              <span className="flex items-center gap-2 text-xs text-muted-foreground">
                <Badge>{g.mode.replace("_", " ")}</Badge>{g.width}×{g.height} · {g.credits_used} cr · {formatDate(g.created_at)}
                {g.status === "failed" && <Badge tone="danger">failed · refunded</Badge>}
              </span>
            </div>
            {g.status === "done" ? (
              <div className="grid grid-cols-3 gap-2 md:grid-cols-6">
                {g.outputs.map((o) => (
                  <button key={o.id} type="button" onClick={() => onOpen({ g, o })} className="relative overflow-hidden rounded-md border" aria-label="Open image">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={o.thumb_url} alt={o.caption ?? ""} className="w-full" style={{ aspectRatio: `${o.width ?? g.width}/${o.height ?? g.height}` }} loading="lazy" />
                    {o.brand_match != null && <span className="absolute left-1 top-1"><BrandMatchBadge score={o.brand_match} flagged={o.flagged} /></span>}
                  </button>
                ))}
              </div>
            ) : g.status === "failed" ? (
              <p className="text-sm text-danger">{g.error ?? "Failed"}</p>
            ) : (
              <GenerationGrid generationId={g.id} columns={4} />
            )}
          </Card>
        ))}
      </div>
    </section>
  );
}
