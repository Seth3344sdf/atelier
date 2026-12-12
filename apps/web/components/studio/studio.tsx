"use client";
/**
 * Create (Studio). Two states of one dark workspace:
 *  - composing: say what to make on the right, drafts appear in the centre, ranked by taste;
 *  - editing: one image is open with its history (components/studio/editor.tsx).
 * Deep links: ?image=<asset> opens the editor (?source= is the older name), ?do=more-me starts
 * "Make it more me" on it, ?board=<id> preloads that board's images as references, ?prompt= fills the prompt.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ChevronDown, Code2, Images, Wand2, X } from "lucide-react";
import { creditsFor, type GenerationMode } from "@atelier/shared";
import { Button } from "@/components/ui/button";
import { Badge, EmptyState, ErrorState, Label, Skeleton, Textarea } from "@/components/ui/primitives";
import { FormatPicker, Segmented, Toggle } from "@/components/ui/choice";
import { toast } from "@/components/ui/toast";
import { apiFetch, cn, formatDate } from "@/lib/utils";
import { useWorkspace, canEdit } from "@/components/shell/workspace-context";
import { TastePicker } from "@/components/taste/taste-picker";
import { REFERENCE_ROLES, creativityPlan, strengthWords, type ReferenceRole, type RouteChoice } from "@/lib/editor/router";
import type { Idea } from "@/lib/editor/ideas";
import { AssetPicker, type PickedAsset } from "./asset-picker";
import { DefectBadges, GenerationGrid, RankMark, byRank, type GenOutput, type Generation } from "./generation-grid";
import { Editor } from "./editor";
import { StudioFrame } from "./frame";

const OUTPUT_COUNTS = [1, 2, 4, 8];
type Ref = PickedAsset & { role: ReferenceRole | null; strength: number };

export function Studio() {
  const ws = useWorkspace();
  const params = useSearchParams();
  const [image, setImage] = useState<string | null>(() => params.get("image") ?? params.get("source"));
  const [auto, setAuto] = useState<"more-me" | null>(() => (params.get("do") === "more-me" ? "more-me" : null));
  const [tasteTrack, setTasteTrack] = useState<string | null>(null);
  // What was typed and the drafts on screen survive opening an image and coming back.
  const [prompt, setPrompt] = useState(params.get("prompt") ?? "");
  const [current, setCurrent] = useState<string | null>(null);

  // Keep the address in step with what is open, without a navigation; a reload must never repeat a paid action.
  const open = useCallback((id: string | null) => {
    setImage(id);
    setAuto(null);
    const url = new URL(window.location.href);
    for (const k of ["image", "source", "mode", "do"]) url.searchParams.delete(k);
    if (id) url.searchParams.set("image", id);
    window.history.replaceState(null, "", url);
  }, []);
  useEffect(() => {
    if (params.get("do")) {
      const url = new URL(window.location.href);
      url.searchParams.delete("do");
      window.history.replaceState(null, "", url);
    }
  }, [params]);

  if (image) return <Editor key={ws.id} assetId={image} onOpen={open} onClose={() => open(null)} tasteTrack={tasteTrack} autoRun={auto} onDrafts={(id) => { setCurrent(id); open(null); }} />;
  return <Composer onOpen={(o) => open(o.id)} tasteTrack={tasteTrack} setTasteTrack={setTasteTrack} prompt={prompt} setPrompt={setPrompt} current={current} setCurrent={setCurrent} />;
}

function Composer({ onOpen, tasteTrack, setTasteTrack, prompt, setPrompt, current, setCurrent }: {
  onOpen: (o: GenOutput) => void; tasteTrack: string | null; setTasteTrack: (id: string | null) => void;
  prompt: string; setPrompt: (p: string) => void; current: string | null; setCurrent: (id: string | null) => void;
}) {
  const ws = useWorkspace();
  const qc = useQueryClient();
  const params = useSearchParams();
  const editor = canEdit(ws);
  const [preset, setPreset] = useState("ig_post");
  const [n, setN] = useState(4);
  const [quality, setQuality] = useState<"draft" | "final">("final");
  const [useTaste, setUseTaste] = useState(true);
  const [creativity, setCreativity] = useState(50);
  const [refs, setRefs] = useState<Ref[]>([]);
  const [picker, setPicker] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const [modelOverride, setModelOverride] = useState("");
  const [busy, setBusy] = useState(false);
  const boardId = params.get("board");
  const [board, setBoard] = useState<{ id: string; name: string } | null>(null);
  const taste = useQuery({ queryKey: ["taste", ws.id], queryFn: () => apiFetch<{ active: { palette: { hex: string }[] } | null }>(`/api/taste?workspace_id=${ws.id}`) });
  const ideas = useQuery({
    queryKey: ["editor-ideas", ws.id, tasteTrack], staleTime: 60_000,
    queryFn: () => apiFetch<{ ideas: Idea[]; from_taste: boolean }>(`/api/editor/ideas?workspace_id=${ws.id}${tasteTrack ? `&track=${tasteTrack}` : ""}`),
  });

  // Create from board: the board's images become the references.
  useEffect(() => {
    if (!boardId || !/^[0-9a-f-]{36}$/i.test(boardId)) return;
    apiFetch<{ board: { id: string; name: string }; assets: PickedAsset[] }>(`/api/boards/${boardId}`)
      .then((b) => {
        setBoard({ id: b.board.id, name: b.board.name });
        setRefs(b.assets.slice(0, 10).map((a) => ({ id: a.id, thumb_url: a.thumb_url, url: a.url, width: a.width, height: a.height, caption: a.caption, role: null, strength: 60 })));
      })
      .catch(() => toast.error("That board could not be opened, so no references were added."));
  }, [boardId]);

  const mode: GenerationMode = refs.length > 0 ? "references" : "generate";
  const body = useMemo(() => ({
    workspace_id: ws.id,
    board_id: board?.id,
    mode,
    prompt,
    size_preset: preset,
    num_outputs: n,
    quality,
    use_taste: useTaste,
    taste_track_id: useTaste ? tasteTrack ?? undefined : undefined,
    reference_asset_ids: refs.map((r) => r.id),
    reference_roles: refs.filter((r) => r.role).map((r) => ({ asset_id: r.id, role: r.role!, strength: r.strength })),
    creativity: useTaste ? creativity : undefined,
    model_override: modelOverride || undefined,
  }), [ws.id, board, mode, prompt, preset, n, quality, useTaste, tasteTrack, refs, creativity, modelOverride]);

  const cost = creditsFor("generate", n, quality);
  // An empty prompt is fine when references say what to make.
  const problem = prompt.trim().length < 3 && refs.length === 0 ? "Describe the image, tap an idea, or add references" : null;

  async function run() {
    if (problem) return toast.error(problem);
    setBusy(true);
    try {
      const r = await apiFetch<{ id: string; credits: number }>("/api/generate", { method: "POST", headers: { "Idempotency-Key": crypto.randomUUID() }, body: JSON.stringify(body) });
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
  const creative = creativityPlan(creativity);
  const patchRef = (id: string, p: Partial<Ref>) => setRefs((rs) => rs.map((r) => (r.id === id ? { ...r, ...p } : r)));

  const left = (
    <div className="grid gap-4 p-5 text-sm" data-testid="references-rail">
      <p className="eyebrow text-muted-foreground">References</p>
      {board && (
        <p className="flex items-center gap-2 text-[13px]" data-testid="from-board">
          <span className="min-w-0 flex-1 truncate">From board “{board.name}”</span>
          <button type="button" aria-label="Remove the board's references" onClick={() => { setBoard(null); setRefs([]); }} className="text-muted-foreground hover:text-ink"><X className="size-3.5" /></button>
        </p>
      )}
      {refs.length === 0 ? (
        <p className="text-[13px] leading-relaxed text-muted-foreground">None chosen: your taste profile’s own images guide the result. Add references to steer one thing, such as the light from one image and the composition from another.</p>
      ) : (
        <ul className="grid gap-4" data-testid="ref-chips">
          {refs.map((r, i) => (
            <li key={r.id} className="flex items-start gap-2.5" data-testid="ref-item">
              <span className="relative shrink-0">
                <img src={r.thumb_url} alt={r.caption ?? `Reference ${i + 1}`} className="size-14 rounded-sm object-cover" />
                <button type="button" aria-label={`Remove reference ${i + 1}`} onClick={() => setRefs(refs.filter((x) => x.id !== r.id))} className="absolute -right-1.5 -top-1.5 rounded-full bg-background p-0.5 text-muted-foreground ring-1 ring-border hover:text-ink"><X className="size-3" /></button>
              </span>
              <div className="grid min-w-0 flex-1 gap-1.5">
                <select value={r.role ?? ""} onChange={(e) => patchRef(r.id, { role: (e.target.value || null) as ReferenceRole | null })} aria-label={`What reference ${i + 1} supplies`} data-testid="ref-role"
                  className="h-8 w-full min-w-0 rounded-md border border-border bg-transparent px-2 text-[13px]">
                  <option value="">Everything</option>
                  {(Object.keys(REFERENCE_ROLES) as ReferenceRole[]).map((k) => <option key={k} value={k}>{REFERENCE_ROLES[k].label} only</option>)}
                </select>
                {r.role && (
                  <label className="grid gap-0.5 text-xs text-muted-foreground">
                    <input type="range" min={0} max={100} step={5} value={r.strength} onChange={(e) => patchRef(r.id, { strength: Number(e.target.value) })} className="w-full min-w-0" aria-label={`Strength of reference ${i + 1}`} data-testid="ref-strength" />
                    <span>Follow it {strengthWords(r.strength)}</span>
                  </label>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      <Button variant="outline" size="sm" className="w-fit" onClick={() => setPicker(true)} data-testid="pick-refs"><Images /> {refs.length ? "Change references" : "Add references"}</Button>
    </div>
  );

  const center = (
    <div className="px-6 py-7 lg:px-10">
      {current ? (
        <section className="mb-14">
          <div className="mb-4 flex items-center justify-between">
            <h2 className="font-serif text-[30px] leading-tight">Drafts</h2>
            <Button variant="ghost" size="sm" onClick={() => setCurrent(null)}>Clear</Button>
          </div>
          <GenerationGrid generationId={current} columns={n > 4 ? 4 : 2} onOpen={onOpen} />
          <p className="mt-4 text-xs text-muted-foreground">Ranked by how close each is to your taste. Open one to edit it, compare versions or export.</p>
        </section>
      ) : null}
      <History onOpen={onOpen} highlight={current} />
    </div>
  );

  const right = (
    <>
      <div className="flex-1 overflow-y-auto px-6 pb-6 pt-7">
        <h1 className="font-serif text-[40px] leading-none">Create</h1>
        <section className="mt-6 grid gap-2">
          <Label htmlFor="prompt">Describe the image{refs.length > 0 && <span className="font-normal text-muted-foreground"> (optional with references)</span>}</Label>
          <Textarea id="prompt" value={prompt} onChange={(e) => setPrompt(e.target.value)} maxLength={2000} className="min-h-24 text-[15px] leading-relaxed" data-testid="prompt"
            onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void run(); }}
            placeholder="A few words are enough. Your taste writes the rest." />
          {!prompt && (
            <div data-testid="ideas">
              <p className="mb-2 text-xs text-muted-foreground">{ideas.data?.ideas.some((i) => i.basis !== "starter") ? "Ideas from your taste and recent work" : "Starting points"}</p>
              {ideas.isLoading ? <Skeleton className="h-16" /> : (
                <ul className="flex flex-wrap gap-1.5">
                  {(ideas.data?.ideas ?? []).map((x) => (
                    <li key={x.text}>
                      <button type="button" onClick={() => setPrompt(x.text)} data-testid="idea" data-basis={x.basis}
                        className="rounded-full border border-border px-3 py-1.5 text-left text-[13px] leading-snug text-muted-foreground transition-colors hover:border-ink/40 hover:text-ink">{x.text}</button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </section>

        <section className="mt-6 grid gap-2">
          <p className="text-sm font-medium">Format</p>
          <FormatPicker value={preset} onChange={setPreset} label="Format" compact />
        </section>

        <div className="mt-6 flex flex-wrap gap-x-6 gap-y-4">
          <section className="grid gap-2">
            <p className="text-sm font-medium">Drafts</p>
            <Segmented label="Images" value={n} onChange={setN} testId="count" options={OUTPUT_COUNTS.map((c) => ({ value: c, label: c }))} />
          </section>
          <section className="grid gap-2">
            <p className="text-sm font-medium">Quality</p>
            <Segmented label="Quality" value={quality} onChange={(v) => { setQuality(v); setModelOverride(""); }} testId="quality" options={[{ value: "final", label: "Final" }, { value: "draft", label: "Draft · ½" }]} />
          </section>
        </div>

        <div className="mt-6 grid gap-4">
          <Toggle checked={useTaste} onChange={setUseTaste} testId="use-taste">
            Use my taste
            {palette.length > 0 && <span className="flex -space-x-1" aria-hidden>{palette.slice(0, 5).map((p) => <span key={p.hex} className="size-3 rounded-full ring-1 ring-background" style={{ background: p.hex }} />)}</span>}
          </Toggle>
          {useTaste && <TastePicker value={tasteTrack} onChange={setTasteTrack} />}
          {useTaste && (
            <label className="grid gap-2 text-[13px]" data-testid="creativity">
              <span className="flex justify-between text-muted-foreground"><span>Closer to my taste</span><span>More surprising</span></span>
              <input type="range" min={0} max={100} step={5} value={creativity} onChange={(e) => setCreativity(Number(e.target.value))} aria-label="Closer to my taste, or more surprising" aria-valuetext={creative.label} data-testid="creativity-slider" />
              <span className="text-xs text-muted-foreground" data-testid="creativity-note">
                {creative.level === "closer" ? "Rules are followed strictly and all of your reference images are used." : creative.level === "surprising" ? `Rules become a starting point: ${creative.tasteReferences === 1 ? "one of your reference images" : "three of your reference images"}, and off-taste drafts are not redone.` : "Balanced: your rules guide the result."}
              </span>
            </label>
          )}
        </div>

        <section className="mt-7 border-t border-border pt-4">
          <button type="button" onClick={() => setAdvanced((a) => !a)} className="flex w-full items-center justify-between text-sm text-muted-foreground hover:text-ink" data-testid="advanced-toggle" aria-expanded={advanced}>
            Advanced
            <ChevronDown className={cn("size-4 transition", advanced && "rotate-180")} />
          </button>
          {advanced && <PromptPreview body={body} model={modelOverride} setModel={setModelOverride} />}
        </section>
      </div>

      <div className="sticky bottom-0 border-t border-border bg-background px-6 py-4">
        <Button variant="accent" size="lg" className="h-auto min-h-11 w-full whitespace-normal py-2" onClick={run} loading={busy} disabled={!editor} data-testid="generate" title={problem ?? "⌘ / Ctrl + Enter"}>
          <Wand2 /> Generate {n} · {cost} credit{cost === 1 ? "" : "s"}
        </Button>
        {!editor && <p className="mt-2 text-xs text-muted-foreground">Viewers can’t generate. Ask the workspace owner for editor access.</p>}
        {editor && <p className="mt-2 text-center text-xs text-muted-foreground" data-testid="generate-note">{problem ?? `The most this costs is ${cost} credit${cost === 1 ? "" : "s"}. Failed or cancelled drafts are refunded.`}</p>}
      </div>
      <AssetPicker open={picker} onOpenChange={setPicker} title="Pick references" multiple max={14} initial={refs}
        onPick={(a) => setRefs(a.map((x) => refs.find((r) => r.id === x.id) ?? { ...x, role: null, strength: 60 }))} />
    </>
  );

  return <StudioFrame left={left} center={center} right={right} first="right" />;
}

interface Preview { final_prompt: string; negative_prompt: string; credits: number; max_credits: number; width: number; height: number; size_label: string; model: string; reference_ids: string[]; uses_taste: boolean; route: RouteChoice }

function PromptPreview({ body, model, setModel }: { body: object; model: string; setModel: (m: string) => void }) {
  const key = JSON.stringify(body);
  const [debounced, setDebounced] = useState(key);
  useEffect(() => { const t = setTimeout(() => setDebounced(key), 400); return () => clearTimeout(t); }, [key]);
  const q = useQuery({ queryKey: ["gen-preview", debounced], queryFn: () => apiFetch<Preview>("/api/generate/preview", { method: "POST", body: debounced }), retry: false, placeholderData: (prev) => prev });
  if (q.isLoading) return <div className="mt-4"><Skeleton className="h-24" /></div>;
  if (q.error) return <p className="mt-4 text-xs text-muted-foreground">{q.error instanceof Error ? q.error.message : "Preview unavailable"}</p>;
  const p = q.data!;
  return (
    <div className="mt-4 grid min-w-0 gap-4 text-xs [&>*]:min-w-0" data-testid="prompt-preview">
      <div className="grid gap-2" data-testid="model-route">
        <p className="text-sm font-medium">Model</p>
        <p className="leading-relaxed text-muted-foreground" data-testid="route-reason">{p.route.reason}</p>
        {p.route.warnings.map((w) => <p key={w} className="leading-relaxed text-warning" data-testid="route-warning">{w}</p>)}
        {p.route.options.length > 1 && (
          <label className="grid gap-1.5 text-muted-foreground">
            Use a different model
            <select value={p.route.overridden ? p.route.model : model} onChange={(e) => setModel(e.target.value)} aria-label="Choose the model by hand" data-testid="model-override" className="h-8 w-full min-w-0 rounded-md border border-border bg-transparent px-2 text-[13px] text-foreground">
              <option value="">Chosen automatically</option>
              {p.route.options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
            </select>
          </label>
        )}
      </div>
      <div className="grid gap-2">
        <p className="flex items-center gap-2 text-sm font-medium"><Code2 className="size-3.5" /> Exact prompt sent to the model</p>
        <div className="flex flex-wrap gap-1.5">
          <Badge>{p.size_label} · {p.width}×{p.height}</Badge>
          <Badge>{p.reference_ids.length} reference{p.reference_ids.length === 1 ? "" : "s"}</Badge>
          <Badge tone={p.uses_taste ? "success" : "default"}>{p.uses_taste ? "taste on" : "taste off"}</Badge>
          <Badge>at most {p.max_credits} credit{p.max_credits === 1 ? "" : "s"}</Badge>
        </div>
        <pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded bg-muted p-2 font-mono text-[11px] leading-relaxed" data-testid="final-prompt">{p.final_prompt}</pre>
        <p className="font-medium">Avoid</p>
        <pre className="whitespace-pre-wrap rounded bg-muted p-2 font-mono text-[11px]">{p.negative_prompt || "(nothing listed)"}</pre>
        <p className="leading-relaxed text-muted-foreground">With Final quality and Claude configured, an art-director pass rewrites this prompt and reviews the drafts. Made at the closest supported aspect ratio, then cropped or extended to the exact size.</p>
      </div>
    </div>
  );
}

function History({ onOpen, highlight }: { onOpen: (o: GenOutput) => void; highlight: string | null }) {
  const ws = useWorkspace();
  const q = useQuery({
    queryKey: ["generations", ws.id],
    queryFn: () => apiFetch<{ generations: Generation[] }>(`/api/generations?workspace_id=${ws.id}&limit=24`),
    refetchInterval: (s) => (s.state.data?.generations.some((g) => g.status === "queued" || g.status === "running") ? 2500 : false),
  });
  if (q.isLoading) return <div className="grid gap-4">{Array.from({ length: 3 }, (_, i) => <Skeleton key={i} className="h-40" />)}</div>;
  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  // Edits live with their image (its version strip), so the list below is what was created.
  const list = (q.data?.generations ?? []).filter((g) => g.id !== highlight && !g.editor);
  if (list.length === 0 && !highlight) {
    return <EmptyState icon={<Wand2 className="size-8" />} title="Nothing generated yet" description="Describe an image on the right, or tap an idea, and press Generate. Every draft follows your taste; the exact prompt is under Advanced." />;
  }
  if (list.length === 0) return null;
  return (
    <section>
      <h2 className="mb-5 font-serif text-[26px] leading-tight">Recent</h2>
      <div className="grid gap-10" data-testid="history">
        {list.map((g) => (
          <article key={g.id} className="grid gap-3">
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
              <p className="line-clamp-1 max-w-2xl text-sm">{g.prompt || (g.mode === "references" ? "From references" : g.mode.replace("_", " "))}</p>
              <span className="flex items-center gap-2 text-xs text-muted-foreground">
                {g.mode !== "generate" && g.mode !== "references" && <Badge>{g.mode.replace("_", " ")}</Badge>}
                {g.width}×{g.height} · {g.credits_used} credit{g.credits_used === 1 ? "" : "s"} · {formatDate(g.created_at)}
                {g.status === "failed" && <Badge tone={g.error === "Cancelled" ? "default" : "danger"}>{g.error === "Cancelled" ? "cancelled · refunded" : "failed · refunded"}</Badge>}
              </span>
            </div>
            {g.status === "done" ? (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                {byRank(g.outputs).map((o) => (
                  <button key={o.id} type="button" onClick={() => onOpen(o)} className="group relative overflow-hidden rounded-md bg-muted" aria-label="Open image" data-testid="history-output">
                    <img src={o.thumb_url} alt={o.caption ?? ""} className="w-full transition duration-300 group-hover:scale-[1.02]" style={{ aspectRatio: `${o.width ?? g.width}/${o.height ?? g.height}` }} loading="lazy" />
                    {/* Quiet by default: the picture first, the one mark that helps choosing, and defects when there are any. */}
                    <span className="absolute left-1.5 top-1.5 flex flex-col items-start gap-1">
                      {o.rank === 1 && g.outputs.length > 1 && <RankMark rank={o.rank} reason={o.rank_reason ? `Closest to your taste. ${o.rank_reason}` : "Closest to your taste"} short />}
                      <DefectBadges defects={o.defects} />
                    </span>
                  </button>
                ))}
              </div>
            ) : g.status === "failed" ? (
              g.error === "Cancelled" ? null : <p className="text-sm text-danger">{g.error ?? "Failed"}</p>
            ) : (
              <GenerationGrid generationId={g.id} columns={4} onOpen={onOpen} />
            )}
          </article>
        ))}
      </div>
    </section>
  );
}
