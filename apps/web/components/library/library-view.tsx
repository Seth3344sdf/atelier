"use client";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import { Check, ExternalLink, ImagePlus, Search, SlidersHorizontal, Sparkles, Tag, X, LayoutGrid, ShieldCheck, Trash2, Wand2, Download } from "lucide-react";
import { COLOR_FAMILIES, ASSET_ORIGINS, LICENSES } from "@atelier/shared";
import { Button } from "@/components/ui/button";
import { Badge, EmptyState, ErrorState, Input, PageHeader, Select, Skeleton, Spinner } from "@/components/ui/primitives";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { toast } from "@/components/ui/toast";
import { apiFetch, cn } from "@/lib/utils";
import { canEdit, useWorkspace } from "@/components/shell/workspace-context";
import { UploadDialog, type UploadKind } from "./upload-dialog";
import { Segmented } from "@/components/ui/choice";
import { ImportMenu } from "./import-menu";
import { ExportDialog } from "@/components/export/export-dialog";
import { WhyThisFits } from "@/components/taste/why-fits";
import { RegionMarker } from "@/components/taste/region-marker";
import { MoreMeButton } from "@/components/studio/more-me-button";
import { DirectorButton } from "@/components/director/director-panel";

export interface LibraryAsset {
  id: string;
  url: string;
  thumb_url: string;
  width: number | null;
  height: number | null;
  origin: string;
  license: string;
  source_url: string | null;
  source_page_url: string | null;
  source_title: string | null;
  attribution_text: string | null;
  caption: string | null;
  tags: string[];
  palette: { hex: string; proportion: number }[] | null;
  is_brand_owned: boolean;
  allow_ai_training: boolean;
  brand_match: number | null;
  processing: { embed?: string; analyze?: string };
  similarity?: number;
  /** Smart search: why this result matched. */
  why?: string[];
  /** Clips and sound keep a poster as their image and a playable file beside it. */
  media_kind?: "image" | "video" | "audio";
  media_url?: string | null;
  duration_ms?: number | null;
}
const clock = (ms: number | null | undefined) => { const t = Math.round((ms ?? 0) / 1000); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`; };

interface SmartResult {
  mode: "text" | "image";
  label: string;
  preview?: string;
  items: LibraryAsset[];
  source?: "claude" | "local";
  semantic?: boolean;
  searched?: number;
}

const COLOR_SWATCH: Record<string, string> = {
  red: "#d93b3b", orange: "#ef8a2b", yellow: "#f2cc2e", green: "#3f9a4a", teal: "#2a9d99", blue: "#2f6fd6",
  purple: "#7b4fd1", pink: "#e56fa8", brown: "#8a5a3c", black: "#111111", white: "#ffffff", gray: "#9a9a9a",
};

export function LibraryView() {
  const ws = useWorkspace();
  const qc = useQueryClient();
  const search = useSearchParams();
  // ?q= deep link (for example from a board's "what's missing" search).
  const [q, setQ] = useState(() => search.get("q") ?? "");
  const [debounced, setDebounced] = useState(() => search.get("q") ?? "");
  // Filters can be deep-linked: /library?origin=generated&tag=summer&board_id=…
  const [filters, setFilters] = useState<{ tag?: string; origin?: string; license?: string; color?: string; board_id?: string; product?: string }>(() => {
    const f: Record<string, string> = {};
    for (const k of ["tag", "origin", "license", "color", "board_id", "product"]) {
      const v = search.get(k);
      if (v) f[k] = v;
    }
    return f;
  });
  const [similarTo, setSimilarTo] = useState<LibraryAsset | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [detail, setDetail] = useState<LibraryAsset | null>(null);
  // Deep link from Home's "next best step": /library?upload=product
  const uploadParam = search.get("upload");
  const uploadKind: UploadKind = (["inspiration", "past_work", "product", "logo"] as const).find((k) => k === uploadParam) ?? "inspiration";
  const [uploadOpen, setUploadOpen] = useState(Boolean(uploadParam));
  const [showFilters, setShowFilters] = useState(() => ["tag", "license", "color", "board_id", "product"].some((k) => search.get(k)));
  const [exportOpen, setExportOpen] = useState(false);

  // Deep link from the extension toast / other pages: /library?asset=<id>
  useEffect(() => {
    const id = search.get("asset");
    if (!id) return;
    apiFetch<LibraryAsset>(`/api/assets/${id}`).then(setDetail).catch(() => undefined);
  }, [search]);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(q), 300);
    return () => clearTimeout(t);
  }, [q]);

  const params = useMemo(() => {
    const p = new URLSearchParams({ workspace_id: ws.id });
    if (debounced) p.set("q", debounced);
    for (const [k, v] of Object.entries(filters)) if (v) p.set(k, v);
    return p;
  }, [ws.id, debounced, filters]);

  const list = useInfiniteQuery({
    queryKey: ["assets", ws.id, params.toString()],
    queryFn: ({ pageParam }) => {
      const p = new URLSearchParams(params);
      if (pageParam) p.set("cursor", pageParam);
      return apiFetch<{ items: LibraryAsset[]; nextCursor: string | null }>(`/api/assets?${p}`);
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    enabled: !similarTo,
    refetchInterval: (query) => {
      const items = query.state.data?.pages.flatMap((p) => p.items) ?? [];
      return items.some((i) => i.processing?.analyze === "queued" || i.processing?.embed === "queued") ? 2500 : false;
    },
  });

  const similar = useQuery({
    queryKey: ["similar", ws.id, similarTo?.id],
    queryFn: () => apiFetch<{ items: LibraryAsset[] }>(`/api/assets/similar?workspace_id=${ws.id}&asset_id=${similarTo!.id}`),
    enabled: Boolean(similarTo),
  });

  const tags = useQuery({ queryKey: ["tags", ws.id], queryFn: () => apiFetch<{ tags: { name: string; n: number }[] }>(`/api/tags?workspace_id=${ws.id}`) });
  const boards = useQuery({ queryKey: ["boards", ws.id], queryFn: () => apiFetch<{ boards: { id: string; name: string }[] }>(`/api/boards?workspace_id=${ws.id}`) });

  // Smart search: by description (why each result matched is shown) or by a picture that is never saved.
  const [smart, setSmart] = useState<SmartResult | null>(null);
  const [smartBusy, setSmartBusy] = useState(false);
  const [smartError, setSmartError] = useState<string | null>(null);
  const [dropOver, setDropOver] = useState(false);
  const imageInput = useRef<HTMLInputElement>(null);
  async function smartText() {
    const text = q.trim();
    if (text.length < 2 || smartBusy) return;
    setSmartBusy(true);
    setSmartError(null);
    setSimilarTo(null);
    try {
      const r = await apiFetch<{ items: LibraryAsset[]; source: "claude" | "local"; semantic: boolean; searched: number }>("/api/assets/search", { method: "POST", body: JSON.stringify({ workspace_id: ws.id, q: text }) });
      setSmart({ mode: "text", label: text, items: r.items, source: r.source, semantic: r.semantic, searched: r.searched });
    } catch (e) {
      setSmartError(e instanceof Error ? e.message : "The search did not work. Try again.");
    } finally {
      setSmartBusy(false);
    }
  }
  async function smartImage(file: File | undefined) {
    if (!file || smartBusy) return;
    if (!file.type.startsWith("image/")) return void setSmartError("Use an image file to search with.");
    setSmartBusy(true);
    setSmartError(null);
    setSimilarTo(null);
    const preview = URL.createObjectURL(file);
    try {
      const fd = new FormData();
      fd.set("workspace_id", ws.id);
      fd.set("image", file);
      const r = await apiFetch<{ items: LibraryAsset[] }>("/api/assets/search", { method: "POST", body: fd });
      setSmart({ mode: "image", label: file.name || "pasted image", preview, items: r.items });
    } catch (e) {
      URL.revokeObjectURL(preview);
      setSmartError(e instanceof Error ? e.message : "The search did not work. Try again.");
    } finally {
      setSmartBusy(false);
    }
  }
  const clearSmart = () => {
    if (smart?.preview) URL.revokeObjectURL(smart.preview);
    setSmart(null);
    setSmartError(null);
  };

  const items = smart ? smart.items : similarTo ? similar.data?.items ?? [] : list.data?.pages.flatMap((p) => p.items) ?? [];
  const sentinel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = sentinel.current;
    if (!el || similarTo) return;
    const io = new IntersectionObserver((entries) => {
      if (entries[0]?.isIntersecting && list.hasNextPage && !list.isFetchingNextPage) void list.fetchNextPage();
    }, { rootMargin: "800px" });
    io.observe(el);
    return () => io.disconnect();
  }, [list, similarTo]);

  function toggle(id: string) {
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  }

  async function bulk(body: Record<string, unknown>, msg: string) {
    try {
      await apiFetch("/api/assets", { method: "PATCH", body: JSON.stringify({ workspace_id: ws.id, asset_ids: [...selected], ...body }) });
      toast.success(msg);
      setSelected(new Set());
      void qc.invalidateQueries({ queryKey: ["assets", ws.id] });
      void qc.invalidateQueries({ queryKey: ["tags", ws.id] });
    } catch (e) {
      toast.error(e);
    }
  }

  async function bulkTag() {
    const t = window.prompt("Tags to add (comma separated)");
    if (!t) return;
    await bulk({ add_tags: t.split(",").map((s) => s.trim()).filter(Boolean) }, "Tags added");
  }

  async function bulkOwned() {
    if (!window.confirm("Confirm your brand owns these images (your own photos, ads or product shots). Saved web images you don't own must not be marked.")) return;
    await bulk({ mark_brand_owned: true, attest_ownership: true }, "Marked as brand-owned");
  }

  async function bulkDelete() {
    if (!window.confirm(`Delete ${selected.size} image(s)? This cannot be undone.`)) return;
    try {
      await apiFetch("/api/assets", { method: "DELETE", body: JSON.stringify({ workspace_id: ws.id, asset_ids: [...selected] }) });
      setSelected(new Set());
      void qc.invalidateQueries({ queryKey: ["assets", ws.id] });
    } catch (e) {
      toast.error(e);
    }
  }

  const loading = smartBusy || (smart ? false : similarTo ? similar.isLoading : list.isLoading);
  const error = smart ? null : similarTo ? similar.error : list.error;
  const editable = canEdit(ws);
  const extraFilters = [filters.tag, filters.license, filters.color, filters.board_id, filters.product].filter(Boolean).length;

  return (
    <div className="p-8">
      <PageHeader
        title="Library"
        description="Everything you’ve saved, uploaded, imported and generated — private to this workspace."
        actions={editable && (
          <>
            <ImportMenu />
            <Button onClick={() => setUploadOpen(true)} data-testid="open-upload"><ImagePlus /> Upload</Button>
          </>
        )}
      />
      <div className="mb-5 flex flex-wrap items-center gap-3">
        <Segmented
          label="Show"
          value={filters.origin ?? ""}
          onChange={(v) => setFilters((f) => ({ ...f, origin: v || undefined }))}
          options={[
            { value: "", label: "All" },
            { value: "extension", label: "Saved" },
            { value: "upload", label: "Uploaded" },
            { value: "generated", label: "Generated" },
            { value: "stock_openverse", label: "Stock" },
          ]}
        />
        <div
          className={cn("relative ml-auto flex w-full max-w-[28rem] items-center rounded-md transition-shadow sm:w-[28rem]", dropOver && "ring-2 ring-ink")}
          data-testid="smart-search"
          onDragOver={(e) => { if (e.dataTransfer.types.includes("Files")) { e.preventDefault(); setDropOver(true); } }}
          onDragLeave={() => setDropOver(false)}
          onDrop={(e) => { if (e.dataTransfer.files.length) { e.preventDefault(); setDropOver(false); void smartImage(e.dataTransfer.files[0]); } }}
        >
          <Search className="absolute left-3 top-2.5 size-4 text-muted-foreground" />
          <Input
            aria-label="Search library" className="pl-9 pr-[9.5rem]" placeholder={dropOver ? "Drop to find similar images" : "Search, or describe what you want…"} value={q}
            onChange={(e) => { setQ(e.target.value); if (smart) clearSmart(); }}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void smartText(); } }}
            onPaste={(e) => { const f = [...e.clipboardData.files].find((x) => x.type.startsWith("image/")); if (f) { e.preventDefault(); void smartImage(f); } }}
          />
          <div className="absolute right-1 top-1 flex items-center gap-0.5">
            <button type="button" onClick={() => void smartText()} disabled={q.trim().length < 2 || smartBusy} data-testid="smart-search-go"
              title="Search by description: tags, captions, lighting, colour. Enter does the same."
              className="flex h-7 items-center gap-1 rounded px-2 text-[12px] text-muted-foreground transition-colors hover:bg-ink/[0.08] hover:text-ink disabled:opacity-40">
              <Sparkles className="size-3.5" /> {smartBusy ? "Searching…" : "Describe"}
            </button>
            <button type="button" onClick={() => imageInput.current?.click()} disabled={smartBusy} data-testid="smart-search-image" aria-label="Search with an image"
              title="Search with an image: pick, paste or drop one here. It is compared and not saved."
              className="grid size-7 place-items-center rounded text-muted-foreground transition-colors hover:bg-ink/[0.08] hover:text-ink disabled:opacity-40">
              <ImagePlus className="size-4" />
            </button>
            <input ref={imageInput} type="file" accept="image/*" hidden data-testid="smart-search-file" onChange={(e) => { void smartImage(e.target.files?.[0]); e.target.value = ""; }} />
          </div>
        </div>
        <Button variant={showFilters || extraFilters > 0 ? "default" : "outline"} onClick={() => setShowFilters((v) => !v)} aria-expanded={showFilters} data-testid="toggle-filters">
          <SlidersHorizontal /> Filters{extraFilters > 0 && <span className="tabular-nums"> · {extraFilters}</span>}
        </Button>
        {(Object.values(filters).some(Boolean) || q) && (
          <Button variant="ghost" onClick={() => { setFilters({}); setQ(""); }}><X /> Clear</Button>
        )}
      </div>
      {showFilters && (
        <div className="mb-5 flex flex-wrap items-center gap-2 rounded-xl border bg-white p-3 shadow-soft" data-testid="filters-panel">
            <Select aria-label="Tag" value={filters.tag ?? ""} onChange={(e) => setFilters((f) => ({ ...f, tag: e.target.value || undefined }))}>
              <option value="">All tags</option>
              {tags.data?.tags.map((t) => <option key={t.name} value={t.name}>{t.name} ({t.n})</option>)}
            </Select>
            <Select aria-label="Origin" value={filters.origin ?? ""} onChange={(e) => setFilters((f) => ({ ...f, origin: e.target.value || undefined }))}>
              <option value="">All origins</option>
              {ASSET_ORIGINS.map((o) => <option key={o} value={o}>{o.replace("_", " ")}</option>)}
            </Select>
            <Select aria-label="License" value={filters.license ?? ""} onChange={(e) => setFilters((f) => ({ ...f, license: e.target.value || undefined }))}>
              <option value="">All licences</option>
              {LICENSES.map((o) => <option key={o} value={o}>{o.replace(/_/g, " ")}</option>)}
            </Select>
            <Select aria-label="Board" value={filters.board_id ?? ""} onChange={(e) => setFilters((f) => ({ ...f, board_id: e.target.value || undefined }))}>
              <option value="">All boards</option>
              {boards.data?.boards.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </Select>
            <Button size="sm" variant={filters.product ? "default" : "outline"} aria-pressed={Boolean(filters.product)} onClick={() => setFilters((f) => ({ ...f, product: f.product ? undefined : "1" }))} data-testid="filter-products">Products</Button>
            <div className="flex items-center gap-1" role="group" aria-label="Colour">
              {COLOR_FAMILIES.map((c) => (
                <button
                  key={c}
                  title={c}
                  aria-label={`Colour ${c}`}
                  aria-pressed={filters.color === c}
                  onClick={() => setFilters((f) => ({ ...f, color: f.color === c ? undefined : c }))}
                  className={cn("size-5 rounded-full border", filters.color === c && "ring-2 ring-accent ring-offset-1")}
                  style={{ background: COLOR_SWATCH[c] }}
                />
              ))}
            </div>
        </div>
      )}

      {smartError && <p className="mb-4 rounded-lg border border-danger/40 p-3 text-sm text-danger" role="alert" data-testid="smart-error">{smartError}</p>}
      {smart && (
        <div className="mb-4 flex flex-wrap items-center gap-3 rounded-lg border bg-white p-3 text-sm" data-testid="smart-banner">
          {smart.preview && <img src={smart.preview} alt="The image you searched with" className="size-10 rounded object-cover" />}
          <span>
            {smart.mode === "image" ? `${smart.items.length} images that look like yours. Your image was compared and not saved.` : `${smart.items.length} result${smart.items.length === 1 ? "" : "s"} for “${smart.label}”`}
            {smart.mode === "text" && (
              <span className="ml-2 text-muted-foreground" data-testid="smart-source" data-source={smart.source}>
                {smart.source === "claude" ? "Query read by Claude" : "Basic keyword reading, no AI"} · {smart.semantic ? "matched on tags, captions, colour and visual meaning" : "matched on tags, captions and colour"} · {smart.searched} images searched
              </span>
            )}
          </span>
          <Button size="sm" variant="ghost" onClick={() => { clearSmart(); setQ(""); }} data-testid="smart-clear"><X /> Back to library</Button>
        </div>
      )}
      {similarTo && !smart && (
        <div className="mb-4 flex items-center gap-3 rounded-lg border bg-white p-3 text-sm">
          <img src={similarTo.thumb_url} alt="" className="size-10 rounded object-cover" />
          <span>Showing images similar to this one</span>
          <Button size="sm" variant="ghost" onClick={() => setSimilarTo(null)}><X /> Back to library</Button>
        </div>
      )}

      {selected.size > 0 && editable && (
        <div className="sticky top-0 z-20 mb-4 flex flex-wrap items-center gap-2 rounded-lg border bg-white p-3 shadow-sm" data-testid="bulk-bar">
          <span className="text-sm font-medium">{selected.size} selected</span>
          <Button size="sm" variant="outline" onClick={bulkTag}><Tag /> Tag</Button>
          <Select aria-label="Add to board" className="h-8" value="" onChange={(e) => e.target.value && bulk({ add_to_board: e.target.value }, "Added to board")}>
            <option value="">Add to board…</option>
            {boards.data?.boards.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </Select>
          <Button size="sm" variant="outline" onClick={bulkOwned}><ShieldCheck /> Mark brand-owned</Button>
          <Button size="sm" variant="outline" onClick={() => setExportOpen(true)} disabled={selected.size > 50} title={selected.size > 50 ? "Export up to 50 images at a time" : undefined} data-testid="bulk-export"><Download /> Export sizes</Button>
          <Button size="sm" variant="ghost" onClick={bulkDelete}><Trash2 /> Delete</Button>
          <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>Clear</Button>
        </div>
      )}

      {error ? (
        <ErrorState error={error} onRetry={() => void (similarTo ? similar.refetch() : list.refetch())} />
      ) : loading ? (
        <div className="masonry columns-2 md:columns-4 xl:columns-5">
          {Array.from({ length: 15 }, (_, i) => <Skeleton key={i} className={i % 3 ? "h-56" : "h-80"} />)}
        </div>
      ) : items.length === 0 ? (
        <EmptyState
          icon={<LayoutGrid className="size-8" />}
          title={Object.values(filters).some(Boolean) || q || smart ? "No matches" : "Your library is empty"}
          description={smart ? (smart.mode === "image" ? "Nothing in your library looks like that image yet." : "Nothing matched that description. Try fewer or plainer words.") : Object.values(filters).some(Boolean) || q ? "Try a different search or filter." : "Install the browser extension to save images as you browse, upload your past work, or import your own exports and CC0 stock."}
          action={editable && !q && <Button onClick={() => setUploadOpen(true)}><ImagePlus /> Upload images</Button>}
        />
      ) : (
        <div className="masonry columns-2 md:columns-4 xl:columns-5" data-testid="library-grid">
          {items.map((a) => (
            <figure key={a.id} className="group relative overflow-hidden rounded-lg bg-muted" data-testid="asset-card">
              <button className="block w-full" onClick={() => setDetail(a)} aria-label={a.caption ?? "Open image"}>
                <img
                  src={a.thumb_url}
                  alt={a.caption ?? a.source_title ?? ""}
                  loading="lazy"
                  className="w-full bg-muted"
                  style={{ aspectRatio: a.width && a.height ? `${a.width}/${a.height}` : undefined }}
                />
              </button>
              {editable && (
                <button
                  onClick={() => toggle(a.id)}
                  aria-label="Select"
                  aria-pressed={selected.has(a.id)}
                  className={cn("absolute left-2 top-2 flex size-6 items-center justify-center rounded-full border bg-white/90 transition-opacity", selected.has(a.id) ? "bg-accent text-white opacity-100" : "opacity-0 group-hover:opacity-100")}
                >
                  {selected.has(a.id) && <Check className="size-4" />}
                </button>
              )}
              <div className="absolute right-2 top-2 flex gap-1 opacity-0 transition-opacity group-hover:opacity-100">
                <button onClick={() => setSimilarTo(a)} className="rounded-sm bg-white/90 px-2 py-1 text-xs" title="Find similar">
                  <Sparkles className="inline size-3" /> Similar
                </button>
              </div>
              <figcaption className="pointer-events-none absolute inset-x-0 bottom-0 grid gap-1 p-2">
                {a.tags.length > 0 && a.processing?.analyze !== "queued" && (
                  <div className="flex flex-wrap gap-1 opacity-0 transition-opacity group-hover:opacity-100">
                    {a.tags.slice(0, 3).map((t) => <Badge key={t} className="bg-white/90">{t}</Badge>)}
                  </div>
                )}
                <div className="flex flex-wrap gap-1">
                  {a.processing?.analyze === "queued" && <Badge className="bg-white/90"><Spinner className="mr-1 size-3" /> analysing</Badge>}
                  {a.media_kind && a.media_kind !== "image" && <Badge className="bg-white/90" data-testid="media-badge">{a.media_kind === "audio" ? "sound" : "clip"} {clock(a.duration_ms)}</Badge>}
                  {a.is_brand_owned && <Badge tone="success" className="bg-white/90">owned</Badge>}
                  {a.brand_match !== null && <Badge tone={a.brand_match >= 0.6 ? "success" : "warning"} className="bg-white/90">{Math.round(a.brand_match * 100)}% brand</Badge>}
                  {typeof a.similarity === "number" && <Badge tone="accent" className="bg-white/90">{Math.round(a.similarity * 100)}% similar</Badge>}
                </div>
                {a.why && a.why.length > 0 && <p className="mt-1 rounded-sm bg-black/70 px-1.5 py-1 text-[11px] leading-snug text-paper" data-testid="search-why">{a.why.join(" · ")}</p>}
              </figcaption>
            </figure>
          ))}
        </div>
      )}
      <div ref={sentinel} className="h-10" />
      {list.isFetchingNextPage && <div className="flex justify-center"><Spinner /></div>}

      <UploadDialog open={uploadOpen} onOpenChange={setUploadOpen} initialKind={uploadKind} />
      <ExportDialog open={exportOpen} onOpenChange={setExportOpen} assetIds={[...selected]} />
      <AssetDetail asset={detail} onClose={() => setDetail(null)} onSimilar={(a) => { setDetail(null); setSimilarTo(a); }} />
    </div>
  );
}

function AssetDetail({ asset, onClose, onSimilar }: { asset: LibraryAsset | null; onClose: () => void; onSimilar: (a: LibraryAsset) => void }) {
  const ws = useWorkspace();
  return (
    <Dialog open={Boolean(asset)} onOpenChange={(o) => !o && onClose()}>
      {asset && (
        <DialogContent title={asset.caption ?? asset.source_title ?? "Image"} wide>
          <div className="grid gap-6 md:grid-cols-[1fr_280px]">
            {/* The image with the parts people marked as liked or disliked (taste signals). */}
            {asset.media_kind && asset.media_kind !== "image" && asset.media_url ? (
              <div className="grid content-start gap-2" data-testid="media-detail">
                {asset.media_kind === "audio"
                  ? <><img src={asset.url} alt="Waveform of this sound" className="w-full rounded" /><audio src={asset.media_url} controls className="w-full" /></>
                  : <video src={asset.media_url} poster={asset.url} controls loop playsInline className="max-h-[70vh] w-full rounded bg-black" />}
                <p className="text-xs text-muted-foreground">{asset.media_kind === "audio" ? "Sound" : "Clip"}, {clock(asset.duration_ms)}. Motion and sound are kept for reference and are not used for taste yet.</p>
              </div>
            ) : (
              <RegionMarker workspaceId={ws.id} assetId={asset.id} src={asset.url} alt={asset.caption ?? ""} editable={canEdit(ws)} />
            )}
            <div className="space-y-3 text-sm">
              <div><span className="text-muted-foreground">Origin:</span> {asset.origin.replace("_", " ")}</div>
              <div><span className="text-muted-foreground">Licence:</span> {asset.license.replace(/_/g, " ")}</div>
              {asset.attribution_text && <div><span className="text-muted-foreground">Attribution:</span> {asset.attribution_text}</div>}
              {(asset.source_page_url || asset.source_url) && (
                <a href={asset.source_page_url ?? asset.source_url ?? "#"} target="_blank" rel="noreferrer noopener" className="flex items-center gap-1 text-accent underline" data-testid="source-link">
                  Source <ExternalLink className="size-3" />
                </a>
              )}
              <div><span className="text-muted-foreground">Size:</span> {asset.width}×{asset.height}</div>
              <div><span className="text-muted-foreground">AI training:</span> {asset.allow_ai_training ? "allowed (brand-owned)" : "never"}</div>
              {asset.palette && (
                <div className="flex gap-1">
                  {asset.palette.map((p) => <span key={p.hex} title={`${p.hex} · ${Math.round(p.proportion * 100)}%`} className="size-7 rounded border" style={{ background: p.hex }} />)}
                </div>
              )}
              <div className="flex flex-wrap gap-1">{asset.tags.map((t) => <Badge key={t}>{t}</Badge>)}</div>
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" size="sm" onClick={() => onSimilar(asset)}><Sparkles /> Find similar</Button>
                <Button variant="outline" size="sm" asChild><Link href={`/w/${ws.slug}/studio?image=${asset.id}`} data-testid="open-in-studio"><Wand2 /> Open in Studio</Link></Button>
                {/* Not on saved web images or hotlinked stock: those are private references, not material to restyle. */}
                {(!asset.media_kind || asset.media_kind === "image") && asset.license !== "third_party_saved" && asset.license !== "unsplash" && <MoreMeButton assetId={asset.id} />}
                {(!asset.media_kind || asset.media_kind === "image") && <DirectorButton assetId={asset.id} />}
              </div>
              {(!asset.media_kind || asset.media_kind === "image") && <WhyThisFits assetId={asset.id} thumbUrl={asset.thumb_url} label="Why this fits your brand" />}
            </div>
          </div>
        </DialogContent>
      )}
    </Dialog>
  );
}
