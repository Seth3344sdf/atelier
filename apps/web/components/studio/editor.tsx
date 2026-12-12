"use client";
/**
 * The image editor: one image and its history. The canvas in the centre, the conversation and a
 * few direct tools on the right, versions and sibling drafts along the bottom, history and layers
 * on the left. Every change is a new version; nothing is overwritten.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, ArrowUp, Check, Download, Expand, HelpCircle, ImageIcon, Layers, Lock, MousePointerSquareDashed, Palette, Scissors, Sparkles, Sun, Trash2, Type, Wand2, X, ZoomIn } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge, ErrorState, Input, Skeleton, Spinner } from "@/components/ui/primitives";
import { FormatPicker, Segmented } from "@/components/ui/choice";
import { toast } from "@/components/ui/toast";
import { apiFetch, cn } from "@/lib/utils";
import { useWorkspace, canEdit } from "@/components/shell/workspace-context";
import { ExportDialog } from "@/components/export/export-dialog";
import { LIGHT_PRESETS, type EditOp, type LightPreset, type TextLayer } from "@/lib/editor/ops";
import type { EditorState, VersionView } from "@/lib/editor/versions";
import type { WhyPanel } from "@/lib/editor/why";
import type { AssetProtectionReport } from "@/lib/editor/protect";
import type { GradeSwatch } from "@/lib/editor/grade";
import { EditorCanvas, type Selection, type SelectTool } from "./canvas";
import { AssetPicker, type PickedAsset } from "./asset-picker";
import { BrandMatchBadge, CancelButton, DefectBadges, RankMark, RateButtons, byRank, useGeneration, type Generation } from "./generation-grid";
import { StudioFrame } from "./frame";
import { Treatments } from "./treatments";

type Tool = "select" | "background" | "light" | "grade" | "text" | "protect" | "why" | "more" | "treatments";
type EditResponse = { status: "queued"; generation_id: string; credits: number; label: string; reply: string; source: string } | { status: "done"; version: { asset_id: string }; credits: 0; label: string; reply: string; source: string };
interface AssetInfo { id: string; url: string; thumb_url: string; width: number | null; height: number | null; caption: string | null; brand_match: number | null; generation_id: string | null; is_product_photo: boolean }

const TOOLS: { id: Tool; label: string; icon: typeof Wand2 }[] = [
  { id: "select", label: "Select", icon: MousePointerSquareDashed },
  { id: "background", label: "Background", icon: ImageIcon },
  { id: "light", label: "Light", icon: Sun },
  { id: "grade", label: "Grade", icon: Palette },
  { id: "text", label: "Text", icon: Type },
  { id: "protect", label: "Protect", icon: Lock },
  { id: "why", label: "Why?", icon: HelpCircle },
  { id: "more", label: "More", icon: Layers },
];

const credit = (n: number) => (n === 0 ? "free" : `${n} credit${n === 1 ? "" : "s"}`);

export function Editor({ assetId, onOpen, onClose, tasteTrack, autoRun, onDrafts }: {
  /** A set of new drafts was started from this image (variations): show them in Create. */
  onDrafts: (generationId: string) => void;
  assetId: string;
  onOpen: (assetId: string) => void;
  onClose: () => void;
  tasteTrack: string | null;
  /** Start "Make it more me" as soon as the image is open (the one-button entry from other pages). */
  autoRun?: "more-me" | null;
}) {
  const ws = useWorkspace();
  const qc = useQueryClient();
  const editor = canEdit(ws);
  const key = useMemo(() => ["editor", ws.id, assetId], [ws.id, assetId]);
  const q = useQuery({ queryKey: key, queryFn: () => apiFetch<EditorState>(`/api/editor/image?workspace_id=${ws.id}&asset_id=${assetId}`) });
  const asset = useQuery({ queryKey: ["asset", assetId], queryFn: () => apiFetch<AssetInfo>(`/api/assets/${assetId}`) });
  const [tool, setTool] = useState<Tool | null>(null);
  const [selectTool, setSelectTool] = useState<SelectTool>("box");
  const [brush, setBrush] = useState(36);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [selectionText, setSelectionText] = useState("");
  const [pending, setPending] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [instruction, setInstruction] = useState("");
  const [compareId, setCompareId] = useState<string | null>(null);
  const [comparing, setComparing] = useState(false);
  const [holding, setHolding] = useState(false);
  const [strength, setStrength] = useState(50);
  const [texts, setTexts] = useState<TextLayer[]>([]);
  const [activeText, setActiveText] = useState<string | null>(null);
  const [bg, setBg] = useState("");
  const [bgPick, setBgPick] = useState(false);
  const [options, setOptions] = useState(1);
  const [exporting, setExporting] = useState<"checking" | "open" | AssetProtectionReport | null>(null);
  const threadEnd = useRef<HTMLDivElement>(null);
  const ranAuto = useRef(false);

  // Signed image addresses change on every fetch; keep the first one seen per image so pictures do not reload and flicker.
  const urls = useRef(new Map<string, { url: string; thumb_url: string; at: number }>());
  const versions = useMemo(() => (q.data?.versions ?? []).map((v) => {
    const seen = urls.current.get(v.asset_id);
    if (seen && Date.now() - seen.at < 40 * 60_000) return { ...v, url: seen.url, thumb_url: seen.thumb_url };
    urls.current.set(v.asset_id, { url: v.url, thumb_url: v.thumb_url, at: Date.now() });
    return v;
  }), [q.data?.versions]);
  const current = versions.find((v) => v.asset_id === assetId) ?? null;
  const original = versions.find((v) => v.is_original) ?? null;
  const parent = current ? versions.find((v) => v.id === current.parent_id) ?? null : null;
  const other = versions.find((v) => v.id === compareId) ?? parent ?? (current?.is_original ? null : original);
  const layers = q.data?.layers ?? [];
  const width = current?.width ?? asset.data?.width ?? 1024;
  const height = current?.height ?? asset.data?.height ?? 1024;

  // A job started before a reload is picked up again.
  useEffect(() => { if (q.data?.pending_generation_id && !pending) setPending(q.data.pending_generation_id); }, [q.data?.pending_generation_id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setTool(null); setSelection(null); setTexts([]); setExporting(null); setCompareId(null); }, [assetId]);
  useEffect(() => { threadEnd.current?.scrollIntoView({ block: "end" }); }, [q.data?.messages.length]);

  const gen = useGeneration(pending);
  useEffect(() => {
    const g = gen.data;
    if (!g || !pending || g.id !== pending) return;
    if (g.status === "done") {
      setPending(null);
      void qc.invalidateQueries({ queryKey: ["editor", ws.id] });
      void qc.invalidateQueries({ queryKey: ["credits", ws.id] });
      const best = byRank(g.outputs)[0];
      if (best) {
        // No toast: the new version is on the canvas with before/after on and Keep / Discard under it.
        onOpen(best.id);
        setComparing(true);
        setOptions(g.outputs.length);
      }
    } else if (g.status === "failed") {
      setPending(null);
      void qc.invalidateQueries({ queryKey: key });
      void qc.invalidateQueries({ queryKey: ["credits", ws.id] });
      if (g.error !== "Cancelled") toast.error(`That did not work. Your credit was refunded. ${g.error ?? ""}`.trim());
    }
  }, [gen.data, pending]); // eslint-disable-line react-hooks/exhaustive-deps

  // Hold C to see the other version; release to return.
  useEffect(() => {
    const typing = (e: KeyboardEvent) => ["INPUT", "TEXTAREA", "SELECT"].includes((e.target as HTMLElement)?.tagName) || (e.target as HTMLElement)?.isContentEditable;
    const downKey = (e: KeyboardEvent) => { if (e.key.toLowerCase() === "c" && !e.metaKey && !e.ctrlKey && !typing(e)) setHolding(true); };
    const upKey = (e: KeyboardEvent) => { if (e.key.toLowerCase() === "c") setHolding(false); };
    window.addEventListener("keydown", downKey);
    window.addEventListener("keyup", upKey);
    return () => { window.removeEventListener("keydown", downKey); window.removeEventListener("keyup", upKey); };
  }, []);

  const run = useCallback(async (body: { instruction?: string; ops?: EditOp[]; selection?: Selection }) => {
    if (!editor) return toast.error("Viewers cannot edit. Ask the workspace owner for editor access.");
    setBusy(true);
    try {
      const r = await apiFetch<EditResponse>("/api/editor/edit", {
        method: "POST", headers: { "Idempotency-Key": crypto.randomUUID() },
        body: JSON.stringify({ workspace_id: ws.id, asset_id: assetId, taste_track_id: tasteTrack ?? undefined, ...body }),
      });
      void qc.invalidateQueries({ queryKey: ["credits", ws.id] });
      void qc.invalidateQueries({ queryKey: key });
      setSelection(null);
      if (r.status === "queued") setPending(r.generation_id);
      else {
        setTool(null);
        void qc.invalidateQueries({ queryKey: ["editor", ws.id] });
        onOpen(r.version.asset_id);
      }
      return true;
    } catch (e) {
      toast.error(e);
      return false;
    } finally {
      setBusy(false);
    }
  }, [editor, ws.id, assetId, tasteTrack, qc, key, onOpen]);

  useEffect(() => {
    if (autoRun === "more-me" && q.data && !ranAuto.current && !pending) {
      ranAuto.current = true;
      void run({ ops: [{ type: "restyle" }] });
    }
  }, [autoRun, q.data, pending, run]);

  async function versionAction(v: VersionView, action: "accept" | "discard") {
    try {
      const r = await apiFetch<{ accepted?: boolean }>("/api/editor/versions", { method: "POST", body: JSON.stringify({ workspace_id: ws.id, version_id: v.id, action }) });
      if (action === "accept") toast.success(r.accepted ? "Kept. Your taste profile learns from this edit." : "Already kept.");
      else {
        toast.success("Discarded. Nothing was learned from it.");
        const back = versions.find((x) => x.id === v.parent_id) ?? original;
        if (back) onOpen(back.asset_id);
      }
      void qc.invalidateQueries({ queryKey: ["editor", ws.id] });
    } catch (e) {
      toast.error(e);
    }
  }

  async function startExport() {
    setExporting("checking");
    try {
      // Exporting an edit is a way of keeping it.
      if (current && !current.is_original) await apiFetch("/api/editor/versions", { method: "POST", body: JSON.stringify({ workspace_id: ws.id, version_id: current.id, action: "accept", how: "export" }) }).catch(() => null);
      const report = layers.length ? await apiFetch<AssetProtectionReport>(`/api/editor/protect/verify?workspace_id=${ws.id}&asset_id=${assetId}`) : null;
      void qc.invalidateQueries({ queryKey: key });
      if (report && report.protected && !report.verified) setExporting(report);
      else {
        if (report?.verified) toast.success(`Protected layers verified: ${report.pixels.toLocaleString()} pixels identical to the original.`);
        setExporting("open");
      }
    } catch (e) {
      setExporting(null);
      toast.error(e);
    }
  }

  const send = async () => {
    const text = instruction.trim();
    if (text.length < 3) return toast.error("Say what to change, for example “make the light warmer”.");
    if (await run({ instruction: text, selection: selection ?? undefined })) setInstruction("");
  };

  const working = Boolean(pending) || busy;
  const unkept = current && !current.is_original && !current.accepted_at;
  const canvasMode = tool === "select" ? "select" : tool === "grade" ? "grade" : tool === "text" ? "text" : "view";
  const palette = useQuery({
    queryKey: ["grade-palette", ws.id, tasteTrack], enabled: tool === "grade" || tool === "text",
    queryFn: () => apiFetch<{ palette: GradeSwatch[] }>(`/api/editor/palette?workspace_id=${ws.id}${tasteTrack ? `&track=${tasteTrack}` : ""}`),
  });
  const gradeLive = useMemo(() => (palette.data ? { palette: palette.data.palette, strength: strength / 100 } : null), [palette.data, strength]);
  const notice = useCallback((m: string) => toast.error(m), []);

  if (q.isLoading) return <StudioFrame center={<div className="flex flex-1 items-center justify-center p-8"><Skeleton className="h-[60vh] w-full max-w-xl" /></div>} right={<div className="p-6"><Skeleton className="h-40" /></div>} />;
  if (q.error || !current) {
    return <StudioFrame center={<div className="p-8"><ErrorState title="This image could not be opened" error={q.error ?? undefined} onRetry={() => q.refetch()} /><Button variant="ghost" className="mt-4" onClick={onClose}><ArrowLeft /> Back to Create</Button></div>} right={null} />;
  }

  const depth = (v: VersionView) => { let d = 0, p = v.parent_id; while (p && d < 12) { d++; p = versions.find((x) => x.id === p)?.parent_id ?? null; } return d; };

  const left = (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-7 p-5 text-sm">
      <section data-testid="history-list" className="min-w-0">
        <p className="eyebrow mb-3 text-muted-foreground">History</p>
        <ol className="grid grid-cols-[minmax(0,1fr)] gap-0.5">
          {versions.map((v) => (
            <li key={v.id} className="min-w-0" style={{ paddingLeft: Math.min(depth(v), 4) * 8 }}>
              <button type="button" onClick={() => onOpen(v.asset_id)} aria-current={v.id === current.id}
                className={cn("flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] transition-colors hover:bg-ink/[0.06]", v.id === current.id ? "bg-ink/[0.08] text-ink" : "text-muted-foreground")}>
                <span className="min-w-0 truncate" title={v.label}>{v.label}</span>
                {v.accepted_at && <Check className="size-3 shrink-0 text-success" aria-label="Kept" />}
                {v.protection?.verified && <Lock className="size-3 shrink-0 text-accent" aria-label="Protected layers verified" />}
              </button>
            </li>
          ))}
        </ol>
      </section>
      <section data-testid="layers-list">
        <p className="eyebrow mb-3 text-muted-foreground">Layers</p>
        {layers.length === 0 && texts.length === 0 ? (
          <p className="text-[13px] leading-relaxed text-muted-foreground">No locked layers. Use Protect to lock the product or add your logo.</p>
        ) : (
          <ul className="grid gap-1.5 text-[13px]">
            {layers.map((l) => (
              <li key={l.id} className="flex items-center gap-2" data-testid={`layer-${l.kind}`}>
                <Lock className="size-3.5 shrink-0 text-accent" /> {l.kind === "product" ? "Product" : "Logo"}
                <span className="text-muted-foreground" title={`${l.opaque_pixels.toLocaleString()} pixels are put back exactly after every edit`}>locked</span>
              </li>
            ))}
            {texts.map((t) => <li key={t.id} className="flex items-center gap-2 text-muted-foreground"><Type className="size-3.5" /> <span className="truncate">{t.text}</span></li>)}
          </ul>
        )}
      </section>
    </div>
  );

  const center = (
    <>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-5 py-3">
        <Button variant="ghost" size="sm" onClick={onClose} data-testid="editor-close"><ArrowLeft /> Create</Button>
        <p className="min-w-0 flex-1 truncate text-sm" data-testid="version-label">
          {current.label}<span className="ml-2 text-muted-foreground">{width}×{height}</span>
          {current.protection?.verified && <span className="ml-2 inline-flex items-center gap-1 text-xs text-accent" data-testid="lock-badge" title={`Protected layers verified: ${current.protection.layers.map((l) => l.kind).join(" and ")} identical to the original`}><Lock className="size-3" /> Protected</span>}
          {current.protection && !current.protection.verified && <span className="ml-2 text-xs text-warning" data-testid="lock-warning" title={current.protection.skipped ?? `${current.protection.changed} protected pixels differ`}>Not protected</span>}
        </p>
        <Button size="sm" variant="outline" onClick={startExport} loading={exporting === "checking"} data-testid="editor-export"><Download /> Export</Button>
      </div>
      {exporting && typeof exporting === "object" && (
        <div className="mx-5 mb-2 flex flex-wrap items-center gap-3 rounded-md border border-warning/40 px-3 py-2 text-sm" data-testid="export-warning" role="alert">
          <span className="flex-1">The protected layers do not match on this version. {exporting.reason}</span>
          <Button size="sm" variant="outline" onClick={() => setExporting("open")}>Export anyway</Button>
          <Button size="sm" variant="ghost" onClick={() => setExporting(null)}>Cancel</Button>
        </div>
      )}
      <div className="h-[62vh] px-5 pb-3 xl:h-auto xl:min-h-0 xl:flex-1">
        <EditorCanvas
          image={{ url: current.url, thumb: current.thumb_url, width, height, alt: asset.data?.caption ?? current.label }}
          mode={working ? "view" : canvasMode}
          compare={other ? { url: other.url, label: other.label } : null}
          comparing={comparing && canvasMode === "view"} holding={holding}
          selectTool={selectTool} brush={brush} selection={selection} onSelection={setSelection}
          grade={gradeLive} textLayers={texts} onTextLayers={setTexts} activeText={activeText} onActiveText={setActiveText} onNotice={notice}
          busy={working ? (<><Spinner /><span>{gen.data?.status === "running" ? "Working on it…" : "Starting…"}</span>{pending && <CancelButton generationId={pending} credits={gen.data?.credits_used} className="mt-0 text-paper/80" />}</>) : undefined}
        />
      </div>
      {(other || (unkept && editor)) && (
        <div className="flex flex-wrap items-center justify-center gap-x-5 gap-y-2 px-5 pb-3" data-testid="version-bar">
          {unkept && editor && (
            <span className="flex items-center gap-1.5" data-testid="keep-bar">
              <Button size="sm" onClick={() => versionAction(current, "accept")} data-testid="keep-version"><Check /> Keep</Button>
              <Button size="sm" variant="ghost" onClick={() => versionAction(current, "discard")} data-testid="discard-version"><Trash2 /> Discard</Button>
              {options > 1 && current.label.startsWith("More me") && <span className="text-xs text-muted-foreground" data-testid="options-note">{options} options below, best first</span>}
            </span>
          )}
          {other && (
            <span className="flex items-center gap-1.5">
              <Button size="sm" variant={comparing ? "default" : "outline"} aria-pressed={comparing} onClick={() => setComparing((c) => !c)} data-testid="compare-toggle">Before / after</Button>
              {versions.length > 2 && (
                <select aria-label="Compare with" value={other.id} onChange={(e) => { setCompareId(e.target.value); setComparing(true); }} data-testid="compare-with"
                  className="h-8 max-w-40 truncate rounded-md border border-border bg-transparent px-2 text-[13px] text-muted-foreground">
                  {versions.filter((v) => v.id !== current.id).map((v) => <option key={v.id} value={v.id}>with {v.label}</option>)}
                </select>
              )}
              <Button size="sm" variant="ghost" title="Hold to see the other version (or hold the C key)" data-testid="hold-compare"
                onPointerDown={() => setHolding(true)} onPointerUp={() => setHolding(false)} onPointerLeave={() => setHolding(false)}
                onKeyDown={(e) => { if (e.key === " " || e.key === "Enter") setHolding(true); }} onKeyUp={() => setHolding(false)}>
                Hold <kbd className="rounded-sm border border-border px-1 font-mono text-[10px]">C</kbd>
              </Button>
            </span>
          )}
        </div>
      )}
    </>
  );

  const bottom = <Strip versions={versions} current={current} generationId={asset.data?.generation_id ?? null} rootAssetId={q.data!.root_asset_id} onOpen={onOpen} onCompare={(v) => { setCompareId(v.id); setComparing(true); }} />;

  const sub = (title: string, children: React.ReactNode) => (
    <div className="grid gap-4" data-testid={`tool-${tool}`}>
      <div className="flex items-center justify-between">
        <p className="font-serif text-[22px] leading-none">{title}</p>
        <button type="button" aria-label="Close tool" onClick={() => { setTool(null); setSelection(null); }} className="rounded-md p-1 text-muted-foreground hover:text-ink"><X className="size-4" /></button>
      </div>
      {children}
    </div>
  );

  let panel: React.ReactNode = null;
  if (tool === "select") {
    panel = sub("Select", (
      <>
        <Segmented label="Selection tool" value={selectTool} onChange={(v) => { setSelectTool(v); setSelection(null); }} testId="select-tool"
          options={[{ value: "box" as const, label: "Box" }, { value: "brush" as const, label: "Brush" }, { value: "wand" as const, label: "Pick area", title: "Click an area: everything connected of a similar colour is selected" }]} className="w-fit" />
        <p className="text-[13px] leading-relaxed text-muted-foreground">
          {selectTool === "box" ? "Drag a box around what you want to change." : selectTool === "brush" ? "Paint over what you want to change." : "Click a part of the image. It picks the connected area of similar colour, not an object: use the box if it grabs too much."}
        </p>
        {selectTool === "brush" && <label className="flex items-center gap-3 text-[13px]">Brush <input type="range" min={10} max={120} value={brush} onChange={(e) => setBrush(Number(e.target.value))} className="flex-1" aria-label="Brush size" /></label>}
        <div className="grid gap-2">
          <Button onClick={() => run({ ops: [{ type: "remove", selected: true }], selection: selection! })} disabled={!selection || working} data-testid="remove-selection"><Trash2 /> Remove · 1 credit</Button>
          <div className="flex gap-2">
            <Input value={selectionText} onChange={(e) => setSelectionText(e.target.value)} placeholder="Or: what should be here instead?" aria-label="What should be in the selection" data-testid="selection-text"
              onKeyDown={(e) => { if (e.key === "Enter" && selection && selectionText.trim().length >= 3) void run({ ops: [{ type: "replace", with: selectionText.trim(), selected: true }], selection }); }} />
            <Button variant="outline" disabled={!selection || selectionText.trim().length < 3 || working} data-testid="edit-selection"
              onClick={() => run({ ops: [{ type: "replace", with: selectionText.trim(), selected: true }], selection: selection! })}>Edit this</Button>
          </div>
          {!selection && <p className="text-xs text-muted-foreground" data-testid="selection-hint">Nothing selected yet.</p>}
          {selection && <button type="button" className="w-fit text-xs text-muted-foreground underline underline-offset-4 hover:text-ink" onClick={() => setSelection(null)}>Clear selection</button>}
        </div>
      </>
    ));
  } else if (tool === "background") {
    panel = sub("Change background", (
      <>
        <p className="text-[13px] leading-relaxed text-muted-foreground">The subject is cut out and kept as it is. A new background is made behind it and the light on the subject is matched to it.</p>
        <Input value={bg} onChange={(e) => setBg(e.target.value)} placeholder="A marble counter by a window (or leave empty to use your taste)" aria-label="New background" data-testid="background-text" maxLength={400} />
        <Button onClick={() => run({ ops: [{ type: "background", description: bg.trim() }] })} disabled={working} data-testid="background-run"><ImageIcon /> {bg.trim() ? "Change background" : "Background from my taste"} · 1 credit</Button>
        <Button variant="outline" onClick={() => setBgPick(true)} disabled={working} data-testid="background-pick">Use an image from the library · 1 credit</Button>
      </>
    ));
  } else if (tool === "light") {
    panel = sub("Light", (
      <>
        <div className="grid grid-cols-2 gap-2">
          {(Object.keys(LIGHT_PRESETS) as LightPreset[]).map((p) => (
            <Button key={p} variant="outline" disabled={working} onClick={() => run({ ops: [{ type: "light", preset: p }] })} data-testid={`light-${p}`}>{LIGHT_PRESETS[p].label}</Button>
          ))}
        </div>
        <p className="text-[13px] leading-relaxed text-muted-foreground">Each is one edit: 1 credit, a new version. For anything else, describe the light in the box below.</p>
      </>
    ));
  } else if (tool === "grade") {
    panel = sub("Grade to my palette", (
      <>
        {palette.isLoading ? <Skeleton className="h-6" /> : palette.data?.palette.length ? (
          <>
            <div className="flex h-5 overflow-hidden rounded-sm" aria-label="Palette the grade pulls toward">{palette.data.palette.map((p, i) => <span key={`${p.hex}${i}`} className="flex-1" style={{ background: p.hex }} />)}</div>
            <label className="grid gap-2 text-[13px]">
              <span className="flex justify-between"><span>Strength</span><span className="tabular-nums text-muted-foreground" data-testid="grade-value">{strength}%</span></span>
              <input type="range" min={0} max={100} value={strength} onChange={(e) => setStrength(Number(e.target.value))} aria-label="Grade strength" data-testid="grade-strength" />
            </label>
            <p className="text-[13px] leading-relaxed text-muted-foreground">Shadows move toward your dark colours, highlights toward your light ones. Brightness is not changed. No AI, no credit.</p>
            <Button onClick={() => run({ ops: [{ type: "grade", strength: strength / 100 }] })} disabled={working || strength === 0} data-testid="grade-save">Save as a version · free</Button>
          </>
        ) : <p className="text-[13px] text-muted-foreground" data-testid="grade-empty">There is no palette to grade toward yet. Add brand colours in the Brand kit, or build a taste profile.</p>}
      </>
    ));
  } else if (tool === "text") {
    panel = sub("Text", <TextTool productLocked={layers.some((l) => l.kind === "product")} layers={texts} setLayers={setTexts} active={activeText} setActive={setActiveText} swatches={palette.data?.palette.map((p) => p.hex) ?? []} disabled={working}
      onSave={() => run({ ops: [{ type: "text", layers: texts }] })} />);
  } else if (tool === "protect") {
    panel = sub("Protect", <ProtectTool assetId={assetId} layers={layers} selection={selection} onChanged={(openId) => { void qc.invalidateQueries({ queryKey: ["editor", ws.id] }); if (openId) onOpen(openId); }} disabled={working || !editor} onSelect={() => { setTool("select"); setSelectTool("box"); }} isProduct={Boolean(asset.data?.is_product_photo)} />);
  } else if (tool === "why") {
    panel = sub("Why?", <WhyTool assetId={assetId} tasteTrack={tasteTrack} disabled={working || !editor} onFix={(text) => run({ ops: [{ type: "instruct", text }] })} />);
  } else if (tool === "more") {
    panel = sub("More", <MoreTool disabled={working || !editor} run={run} onTreatments={() => setTool("treatments")} onVariations={async () => {
      try {
        const r = await apiFetch<{ id: string }>("/api/edit", { method: "POST", headers: { "Idempotency-Key": crypto.randomUUID() }, body: JSON.stringify({ workspace_id: ws.id, mode: "variation", source_asset_id: assetId, num_outputs: 4, taste_track_id: tasteTrack ?? undefined }) });
        void qc.invalidateQueries({ queryKey: ["credits", ws.id] });
        onDrafts(r.id);
      } catch (e) {
        toast.error(e);
      }
    }} />);
  } else if (tool === "treatments") {
    panel = sub("Treatments", <Treatments assetId={assetId} canSave={!current.is_original} tasteTrack={tasteTrack} disabled={!editor} />);
  }

  const right = (
    <>
      <div className="flex-1 overflow-y-auto px-5 pb-4 pt-5">
        <div className="mb-4 flex items-center gap-2">
          <BrandMatchBadge score={asset.data?.brand_match ?? current.score ?? null} />
          {!current.is_original && asset.data && <RateButtons workspaceId={ws.id} generationId={current.generation_id ?? undefined} assetId={assetId} rating={null} />}
          <span className="flex-1" />
          <a href={current.url} download className="text-xs text-muted-foreground underline decoration-ink/20 underline-offset-4 hover:text-ink">Download</a>
          <Link href={`/w/${ws.slug}/library?asset=${assetId}`} className="text-xs text-muted-foreground underline decoration-ink/20 underline-offset-4 hover:text-ink">In library</Link>
        </div>
        <Button variant="accent" size="lg" className="w-full" disabled={working || !editor} onClick={() => run({ ops: [{ type: "restyle" }] })} data-testid="more-me">
          <Sparkles /> Make it more me · 1 credit
        </Button>
        <p className="mt-2 text-xs leading-relaxed text-muted-foreground">Restyles toward your taste. The subject and the composition stay. You see before and after, then keep or discard.</p>
        <div role="toolbar" aria-label="Tools" className="mt-5 grid grid-cols-4 gap-1.5">
          {TOOLS.map((t) => (
            <button key={t.id} type="button" aria-pressed={tool === t.id} onClick={() => { setTool(tool === t.id ? null : t.id); setSelection(null); setComparing(false); }} data-testid={`tool-btn-${t.id}`}
              className={cn("flex flex-col items-center gap-1.5 rounded-lg px-1 py-2.5 text-[11px] leading-tight transition-colors", tool === t.id ? "bg-ink text-primary-foreground" : "text-muted-foreground hover:bg-ink/[0.06] hover:text-ink")}>
              <t.icon className="size-4" strokeWidth={1.75} />{t.label}
            </button>
          ))}
        </div>
        <div className="mt-6">
          {panel ?? (
            <div data-testid="thread">
              {q.data!.messages.length === 0 ? (
                <p className="text-[13px] leading-relaxed text-muted-foreground" data-testid="thread-empty">Tell Atelier what to change, in your own words. Each message makes a new version; the original is never touched.</p>
              ) : (
                <ol className="grid gap-3">
                  {q.data!.messages.map((m) => {
                    const v = m.version_id ? versions.find((x) => x.id === m.version_id) : null;
                    return (
                      <li key={m.id} className={cn("text-[13px] leading-relaxed", m.role === "user" ? "ml-8 rounded-lg bg-ink/[0.07] px-3 py-2" : "mr-4 text-muted-foreground")} data-testid={`msg-${m.role}`} data-source={m.source ?? undefined}>
                        {m.role === "assistant" && m.source && m.source !== "tool" && (
                          <span className="eyebrow mr-2" data-testid="msg-source" title={m.source === "claude" ? "Claude read your instruction" : "Claude was not available: a basic keyword reading was used"}>{m.source === "claude" ? "Claude" : "Basic reading"}</span>
                        )}
                        {m.body}
                        {v && v.asset_id !== assetId && <button type="button" onClick={() => onOpen(v.asset_id)} className="ml-2 underline decoration-ink/25 underline-offset-4 hover:text-ink">Open</button>}
                      </li>
                    );
                  })}
                </ol>
              )}
              <div ref={threadEnd} />
            </div>
          )}
        </div>
      </div>
      <div className="sticky bottom-0 border-t border-border bg-background px-5 py-4">
        <label htmlFor="instruction" className="sr-only">Describe a change</label>
        <div className="flex items-end gap-2">
          <textarea id="instruction" value={instruction} onChange={(e) => setInstruction(e.target.value)} rows={2} maxLength={1000} disabled={!editor} data-testid="instruction"
            placeholder={selection ? "What should happen in the selection?" : "Make the light warmer, remove the cup…"}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void send(); } }}
            className="min-h-[52px] flex-1 resize-none rounded-md border border-border bg-transparent px-3 py-2 text-sm placeholder:text-muted-foreground focus-visible:border-ink focus-visible:outline-none" />
          <Button size="icon" onClick={send} loading={busy} disabled={working || !editor} aria-label="Send instruction (1 credit)" data-testid="send-instruction"><ArrowUp /></Button>
        </div>
        <p className="mt-2 text-xs text-muted-foreground">{editor ? "Each message is one edit: 1 credit, refunded if it fails." : "Viewers can look at versions but cannot edit."}</p>
      </div>
      <AssetPicker open={bgPick} onOpenChange={setBgPick} title="Choose a background image" onPick={(a: PickedAsset[]) => { if (a[0]) void run({ ops: [{ type: "background", description: "", asset_id: a[0].id }] }); }} />
      {exporting === "open" && <ExportDialog open onOpenChange={(o) => !o && setExporting(null)} assetIds={[assetId]} defaultName="studio" />}
    </>
  );

  return <StudioFrame left={left} center={center} bottom={bottom} right={right} />;
}

/** Versions of this image, and the other drafts from the generation it came from. */
function Strip({ versions, current, generationId, rootAssetId, onOpen, onCompare }: { versions: VersionView[]; current: VersionView; generationId: string | null; rootAssetId: string; onOpen: (id: string) => void; onCompare: (v: VersionView) => void }) {
  const qc = useQueryClient();
  // The drafts that were made together with the original of this family.
  const root = useQuery({ queryKey: ["asset", rootAssetId], queryFn: () => apiFetch<{ generation_id: string | null }>(`/api/assets/${rootAssetId}`), staleTime: 60_000 });
  const gid = root.data?.generation_id ?? (current.is_original ? generationId : null);
  const cached = gid ? qc.getQueryData<Generation>(["generation", gid]) : undefined;
  const gen = useQuery({ queryKey: ["generation", gid], queryFn: () => apiFetch<Generation>(`/api/generations/${gid}`), enabled: Boolean(gid) && !cached, staleTime: 60_000 });
  const g = cached ?? gen.data;
  const drafts = g && !g.editor ? byRank(g.outputs).filter((o) => o.id !== rootAssetId) : [];
  return (
    <div className="flex gap-6 overflow-x-auto border-t border-border px-5 py-3" data-testid="strip">
      <div className="shrink-0">
        <p className="eyebrow mb-2 text-muted-foreground">Versions</p>
        <ol className="flex gap-2" data-testid="version-strip">
          {versions.map((v) => (
            <li key={v.id} className="group relative">
              <button type="button" onClick={() => onOpen(v.asset_id)} aria-current={v.id === current.id} aria-label={`Open version: ${v.label}`} title={v.label} data-testid="version-thumb"
                className={cn("block overflow-hidden rounded-md outline-offset-2 transition", v.id === current.id ? "outline outline-2 outline-paper" : "opacity-70 hover:opacity-100")}>
                <img src={v.thumb_url} alt="" className="h-16 w-auto min-w-10 bg-muted object-cover" />
              </button>
              {v.protection?.verified && <Lock className="pointer-events-none absolute left-1 top-1 size-3 text-paper drop-shadow" aria-hidden />}
              {v.id !== current.id && (
                <button type="button" onClick={() => onCompare(v)} className="absolute inset-x-0 bottom-0 hidden bg-background/85 py-0.5 text-center text-[10px] text-paper group-hover:block group-focus-within:block" data-testid="compare-with-thumb">Compare</button>
              )}
              <span className="mt-1 block max-w-20 truncate text-[10px] text-muted-foreground">{v.label}</span>
            </li>
          ))}
        </ol>
      </div>
      {drafts.length > 0 && (
        <div className="shrink-0">
          <p className="eyebrow mb-2 text-muted-foreground">Other drafts</p>
          <ul className="flex gap-2" data-testid="draft-strip">
            {drafts.map((o) => (
              <li key={o.id} className="relative">
                <button type="button" onClick={() => onOpen(o.id)} aria-label="Open draft" className="block overflow-hidden rounded-md opacity-70 transition hover:opacity-100" title={o.rank_reason ?? undefined}>
                  <img src={o.thumb_url} alt={o.caption ?? ""} className="h-16 w-auto" loading="lazy" />
                </button>
                <span className="mt-1 flex items-center gap-1"><RankMark rank={o.rank} reason={o.rank_reason} /></span>
                <DefectBadges defects={o.defects} className="mt-1" />
              </li>
            ))}
            {g?.alternates?.map((a) => (
              <li key={a.id}>
                <button type="button" onClick={() => onOpen(a.id)} aria-label="Open earlier draft" className="block overflow-hidden rounded-md opacity-60 transition hover:opacity-100" title="Replaced by the review's second attempt">
                  <img src={a.thumb_url} alt="" className="h-16 w-auto" loading="lazy" />
                </button>
                <span className="mt-1 block text-[10px] text-muted-foreground">Earlier draft</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function TextTool({ layers, setLayers, active, setActive, swatches, onSave, disabled, productLocked }: { productLocked: boolean; layers: TextLayer[]; setLayers: (l: TextLayer[]) => void; active: string | null; setActive: (id: string | null) => void; swatches: string[]; onSave: () => void; disabled: boolean }) {
  const ws = useWorkspace();
  const kit = useQuery({ queryKey: ["brand-kit", ws.id], queryFn: () => apiFetch<{ kit: { fonts: { family: string }[]; colors: { hex: string }[] } | null }>(`/api/brand-kit?workspace_id=${ws.id}`), staleTime: 60_000 });
  const fonts = [...new Set((kit.data?.kit?.fonts ?? []).map((f) => f.family).filter((f) => /^[\w .'-]+$/.test(f)))];
  const colours = [...new Set(["#ffffff", "#0a0a0c", ...(kit.data?.kit?.colors ?? []).map((c) => c.hex.toLowerCase()), ...swatches.map((s) => s.toLowerCase())])].slice(0, 9);
  const cur = layers.find((l) => l.id === active) ?? null;
  const patch = (p: Partial<TextLayer>) => cur && setLayers(layers.map((l) => (l.id === cur.id ? { ...l, ...p } : l)));
  const add = () => {
    const id = `t${Date.now().toString(36)}`;
    setLayers([...layers, { id, text: "Your headline", x: 0.5, y: 0.14 + layers.length * 0.1, size: 0.07, color: "#ffffff", font: fonts[0] ?? "", weight: 700 }]);
    setActive(id);
  };
  return (
    <>
      <p className="text-[13px] leading-relaxed text-muted-foreground">Words are set as real type on top of the image, never drawn by the image model. Drag a line on the image to move it.</p>
      {layers.length > 0 && (
        <ul className="grid gap-1">
          {layers.map((l) => (
            <li key={l.id} className="flex items-center gap-2">
              <button type="button" onClick={() => setActive(l.id)} aria-pressed={l.id === active} className={cn("flex-1 truncate rounded-md px-2 py-1.5 text-left text-[13px]", l.id === active ? "bg-ink/[0.08]" : "text-muted-foreground hover:bg-ink/[0.05]")}>{l.text}</button>
              <button type="button" aria-label={`Delete text layer ${l.text}`} onClick={() => { setLayers(layers.filter((x) => x.id !== l.id)); if (active === l.id) setActive(null); }} className="p-1 text-muted-foreground hover:text-ink"><Trash2 className="size-3.5" /></button>
            </li>
          ))}
        </ul>
      )}
      {cur && (
        <div className="grid gap-3" data-testid="text-controls">
          <Input value={cur.text} maxLength={140} onChange={(e) => patch({ text: e.target.value })} aria-label="Text" data-testid="text-input" />
          <div className="flex gap-2">
            <select value={cur.font} onChange={(e) => patch({ font: e.target.value })} aria-label="Font" data-testid="text-font" className="h-9 flex-1 rounded-md border border-border bg-transparent px-2 text-[13px]">
              {fonts.map((f) => <option key={f} value={f}>{f} (brand kit)</option>)}
              <option value="">Clean sans-serif</option>
            </select>
            <Segmented label="Weight" value={cur.weight} onChange={(w) => patch({ weight: w })} options={[{ value: 400 as const, label: "Regular" }, { value: 700 as const, label: "Bold" }]} />
          </div>
          <label className="flex items-center gap-3 text-[13px]">Size <input type="range" min={2} max={30} value={Math.round(cur.size * 100)} onChange={(e) => patch({ size: Number(e.target.value) / 100 })} className="flex-1" aria-label="Text size" data-testid="text-size" /></label>
          <div className="flex flex-wrap items-center gap-1.5" role="radiogroup" aria-label="Text colour">
            {colours.map((c) => <button key={c} type="button" role="radio" aria-checked={cur.color.toLowerCase() === c} aria-label={`Colour ${c}`} onClick={() => patch({ color: c })} className={cn("size-6 rounded-full border border-border", cur.color.toLowerCase() === c && "outline outline-2 outline-offset-2 outline-paper")} style={{ background: c }} />)}
          </div>
          {cur.font && <p className="text-xs text-muted-foreground">Set in {cur.font} when that font is installed where Atelier runs; otherwise a clean sans-serif is used, and this preview shows the same.</p>}
        </div>
      )}
      {productLocked && <p className="text-xs leading-relaxed text-warning" data-testid="text-product-note">The locked product always stays on top: text placed over it is hidden behind it. Put text beside the product.</p>}
      <Button variant="outline" onClick={add} disabled={layers.length >= 8 || kit.isLoading} data-testid="text-add"><Type /> Add text</Button>
      <Button onClick={onSave} disabled={disabled || layers.length === 0 || layers.some((l) => !l.text.trim())} data-testid="text-save">Save as a version · free</Button>
    </>
  );
}

function ProtectTool({ assetId, layers, selection, onChanged, disabled, onSelect, isProduct }: { assetId: string; layers: EditorState["layers"]; selection: Selection | null; onChanged: (openAssetId?: string) => void; disabled: boolean; onSelect: () => void; isProduct: boolean }) {
  const ws = useWorkspace();
  const [busy, setBusy] = useState<string | null>(null);
  const [corner, setCorner] = useState<"br" | "bl" | "tr" | "tl">("br");
  const [check, setCheck] = useState<AssetProtectionReport | null>(null);
  const product = layers.find((l) => l.kind === "product"), logo = layers.find((l) => l.kind === "logo");
  const logoBox = { br: { x: 0.76, y: 0.84 }, bl: { x: 0.06, y: 0.84 }, tr: { x: 0.76, y: 0.06 }, tl: { x: 0.06, y: 0.06 } }[corner];
  async function add(kind: "product" | "logo") {
    setBusy(kind);
    try {
      const r = await apiFetch<{ opaque_pixels: number; version_asset_id: string | null }>("/api/editor/protect", {
        method: "POST", body: JSON.stringify({ workspace_id: ws.id, asset_id: assetId, kind, box: kind === "logo" ? { ...logoBox, w: 0.18, h: 0.1 } : selection?.box }),
      });
      toast.success(kind === "product" ? `Product locked: ${r.opaque_pixels.toLocaleString()} pixels will stay exactly as they are.` : "Logo added from the original file and locked.");
      onChanged(r.version_asset_id ?? undefined);
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(null);
    }
  }
  async function remove(id: string) {
    try {
      await apiFetch(`/api/editor/protect?workspace_id=${ws.id}&id=${id}`, { method: "DELETE" });
      toast.success("Unlocked. Later edits may change it; versions already made stay as they are.");
      onChanged();
    } catch (e) {
      toast.error(e);
    }
  }
  async function verify() {
    setBusy("verify");
    try {
      setCheck(await apiFetch<AssetProtectionReport>(`/api/editor/protect/verify?workspace_id=${ws.id}&asset_id=${assetId}`));
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(null);
    }
  }
  return (
    <>
      <p className="text-[13px] leading-relaxed text-muted-foreground">Locked layers are put back over every edit, pixel for pixel, and checked. Use it for the product and the logo, where a model must not redraw anything.</p>
      <div className="grid gap-2">
        <p className="text-sm">Product{isProduct && <span className="ml-2 text-xs text-muted-foreground">this is one of your product photos</span>}</p>
        {product ? (
          <p className="flex items-center gap-2 text-[13px]" data-testid="product-locked"><Lock className="size-3.5 text-accent" /> Locked · {product.opaque_pixels.toLocaleString()} px <button type="button" className="ml-auto text-xs text-muted-foreground underline underline-offset-4 hover:text-ink" onClick={() => remove(product.id)}>Unlock</button></p>
        ) : (
          <>
            <Button onClick={() => add("product")} loading={busy === "product"} disabled={disabled} data-testid="protect-product"><Lock /> Lock the product · free</Button>
            <p className="text-xs text-muted-foreground">{selection?.box ? "Only what is inside your box is locked." : <>The subject is cut out of the original automatically. <button type="button" className="underline underline-offset-4 hover:text-ink" onClick={onSelect}>Draw a box</button> first to limit it.</>}</p>
          </>
        )}
      </div>
      <div className="grid gap-2">
        <p className="text-sm">Logo</p>
        {logo ? (
          <p className="flex items-center gap-2 text-[13px]" data-testid="logo-locked"><Lock className="size-3.5 text-accent" /> Locked · original file <button type="button" className="ml-auto text-xs text-muted-foreground underline underline-offset-4 hover:text-ink" onClick={() => remove(logo.id)}>Unlock</button></p>
        ) : (
          <>
            <label className="flex items-center gap-2 text-[13px] text-muted-foreground">Position
              <select value={corner} onChange={(e) => setCorner(e.target.value as typeof corner)} aria-label="Logo position" data-testid="logo-position" className="h-8 flex-1 rounded-md border border-border bg-transparent px-2 text-[13px] text-foreground">
                <option value="br">Bottom right</option><option value="bl">Bottom left</option><option value="tr">Top right</option><option value="tl">Top left</option>
              </select>
            </label>
            <Button variant="outline" onClick={() => add("logo")} loading={busy === "logo"} disabled={disabled} data-testid="protect-logo">Add my logo · free</Button>
            <p className="text-xs text-muted-foreground">Uses the logo file from your Brand kit, never a redrawn one.</p>
          </>
        )}
      </div>
      {layers.length > 0 && (
        <div className="grid gap-2">
          <Button variant="ghost" size="sm" className="w-fit" onClick={verify} loading={busy === "verify"} data-testid="protect-verify">Check this version</Button>
          {check && (
            <p className={cn("text-[13px]", check.verified ? "text-success" : "text-warning")} data-testid="protect-report" role="status">
              {check.verified ? `Verified: ${check.pixels.toLocaleString()} protected pixels are identical to the original.` : check.reason}
            </p>
          )}
        </div>
      )}
    </>
  );
}

function WhyTool({ assetId, tasteTrack, onFix, disabled }: { assetId: string; tasteTrack: string | null; onFix: (text: string) => void; disabled: boolean }) {
  const ws = useWorkspace();
  const q = useQuery({
    queryKey: ["why", ws.id, assetId, tasteTrack], staleTime: Infinity, retry: false,
    queryFn: () => apiFetch<WhyPanel>("/api/editor/why", { method: "POST", body: JSON.stringify({ workspace_id: ws.id, asset_id: assetId, taste_track_id: tasteTrack }) }),
  });
  if (q.isLoading) return <div className="grid gap-2" data-testid="why-loading"><Skeleton className="h-4" /><Skeleton className="h-4 w-4/5" /><Skeleton className="h-4 w-3/5" /></div>;
  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const w = q.data!;
  return (
    <div className="grid gap-4 text-[13px] leading-relaxed" data-testid="why-panel">
      <p className="flex items-center gap-2">
        <Badge>{w.source === "claude" ? "Claude looked at the image" : "Basic check: measured, not viewed"}</Badge>
        {w.score !== null && <span className="text-muted-foreground">Fit {Math.round(w.score * 100)}%</span>}
      </p>
      {w.score === null ? (
        <p className="text-muted-foreground" data-testid="why-nothing">{w.breaks[0]?.text ?? "This taste profile has not learned anything yet, so there is nothing to compare this image with."}</p>
      ) : (
        <>
          {w.breaks.length > 0 ? (
            <div>
              <p className="mb-1.5 text-sm text-ink">What strains your taste</p>
              <ul className="grid gap-2">{w.breaks.map((b, i) => <li key={i} data-testid="why-break">{b.text}{b.rule && <span className="mt-0.5 block text-muted-foreground">Rule: “{b.rule}”</span>}</li>)}</ul>
            </div>
          ) : <p className="text-muted-foreground" data-testid="why-clean">Nothing in this image breaks a rule or shows a defect that could be found.</p>}
          {w.fits.length > 0 && (
            <div>
              <p className="mb-1.5 text-sm text-ink">What fits</p>
              <ul className="grid gap-1.5 text-muted-foreground">{w.fits.map((f, i) => <li key={i}>{f}</li>)}</ul>
            </div>
          )}
          {w.thin && <p className="text-xs text-muted-foreground">Few checkable reasons were found for this image, so this is a short answer rather than a padded one.</p>}
          <p className="text-xs text-muted-foreground">Based on {w.basis.rules} rule{w.basis.rules === 1 ? "" : "s"}, {w.basis.colours} palette colour{w.basis.colours === 1 ? "" : "s"}{w.basis.pairs ? ` and ${w.basis.pairs} past picks` : ""}.</p>
        </>
      )}
      {w.fix_instruction && (
        <div className="grid gap-2">
          <p className="rounded-md bg-ink/[0.06] px-3 py-2 text-muted-foreground" data-testid="why-fix-text">{w.fix_instruction}</p>
          <Button onClick={() => onFix(w.fix_instruction!)} disabled={disabled} data-testid="why-fix"><Wand2 /> Fix it · 1 credit</Button>
        </div>
      )}
    </div>
  );
}

function MoreTool({ run, disabled, onTreatments, onVariations }: { run: (b: { ops: EditOp[] }) => Promise<unknown>; disabled: boolean; onTreatments: () => void; onVariations: () => void }) {
  const [preset, setPreset] = useState("story");
  return (
    <>
      <div className="grid gap-2">
        <p className="text-sm">Expand to another format</p>
        <FormatPicker value={preset} onChange={setPreset} label="Expand to" compact />
        <Button variant="outline" disabled={disabled} onClick={() => run({ ops: [{ type: "expand", size_preset: preset }] })} data-testid="more-expand"><Expand /> Expand · 1 credit</Button>
      </div>
      <div className="grid gap-2">
        <p className="text-sm">Sharper, for print and large placements</p>
        <div className="grid grid-cols-2 gap-2">
          <Button variant="outline" disabled={disabled} onClick={() => run({ ops: [{ type: "upscale", factor: 2 }] })} data-testid="more-upscale"><ZoomIn /> 2× · 2 credits</Button>
          <Button variant="outline" disabled={disabled} onClick={() => run({ ops: [{ type: "upscale", factor: 4 }] })}><ZoomIn /> 4× · 2 credits</Button>
        </div>
      </div>
      <Button variant="outline" disabled={disabled} onClick={() => run({ ops: [{ type: "cutout" }] })} data-testid="more-cutout"><Scissors /> Remove background · 1 credit</Button>
      <Button variant="outline" disabled={disabled} onClick={onVariations} data-testid="more-variations"><Layers /> 4 variations as new drafts · 4 credits</Button>
      <Button variant="ghost" onClick={onTreatments} data-testid="more-treatments">Treatments: repeat this look on other images</Button>
      <p className="text-xs text-muted-foreground">Costs are shown before you click and are the most you pay: {credit(1)} or {credit(2)} per step, refunded if it fails.</p>
    </>
  );
}
