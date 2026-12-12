"use client";
/**
 * "For this board": library images that fit the board (and the workspace's taste) but are not on
 * it, plus openly licensed suggestions on request. Dismissing one keeps it away and ranks images
 * very like it lower.
 */
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type Editor } from "tldraw";
import { ChevronDown, ChevronUp, Plus, X } from "lucide-react";
import { apiFetch, cn } from "@/lib/utils";
import { toast } from "@/components/ui/toast";
import { useBoardAssets, type BoardAsset } from "./asset-store";
import { placeImages } from "./board-actions";
import { StockPicks } from "./ideas-panel";

interface Reco {
  enough: boolean; sample: number; min: number; uses_taste: boolean; dismissed: number;
  library: (BoardAsset & { reason: string; fit: number })[];
  stock: { query: string; results: { key: string; id: string; title: string | null; thumbnail: string; license: string; attribution: string }[]; error: string | null };
}

export function ForThisBoard({ editor, boardId, readonly }: { editor: Editor; boardId: string; readonly: boolean }) {
  const qc = useQueryClient();
  const [open, setOpenState] = useState(() => { try { return localStorage.getItem("atelier:for-board-open") === "1"; } catch { return false; } });
  const [stock, setStock] = useState(false);
  const key = ["board-reco", boardId, stock];
  const q = useQuery({ queryKey: key, queryFn: () => apiFetch<Reco>(`/api/boards/${boardId}/recommendations${stock ? "?stock=1" : ""}`), enabled: open, staleTime: 60_000, refetchOnWindowFocus: false });
  const setOpen = (v: boolean) => { setOpenState(v); try { localStorage.setItem("atelier:for-board-open", v ? "1" : "0"); } catch { /* ignore */ } };
  const drop = (id: string) => qc.setQueryData<Reco>(key, (d) => (d ? { ...d, library: d.library.filter((a) => a.id !== id) } : d));

  function add(a: BoardAsset) {
    useBoardAssets.getState().add([a]);
    placeImages(editor, [{ assetId: a.id, width: a.width, height: a.height }], { select: true });
    drop(a.id);
  }
  async function dismiss(body: { asset_id?: string; external_key?: string }) {
    if (body.asset_id) drop(body.asset_id);
    try {
      await apiFetch(`/api/boards/${boardId}/recommendations`, { method: "POST", body: JSON.stringify(body) });
      if (body.asset_id) void q.refetch();
    } catch (e) {
      toast.error(e);
      void q.refetch();
    }
  }

  return (
    <div className="shrink-0 border-t bg-white" data-testid="for-this-board">
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} data-testid="for-board-toggle"
        className="flex w-full items-center justify-between px-4 py-2 text-left text-[12px] text-muted-foreground hover:text-ink">
        <span className="eyebrow">For this board</span>
        {open ? <ChevronDown className="size-4" /> : <ChevronUp className="size-4" />}
      </button>
      {open && (
        <div className="px-4 pb-3">
          {q.isLoading ? (
            <div className="flex gap-2">{Array.from({ length: 6 }, (_, i) => <div key={i} className="size-24 shrink-0 animate-pulse rounded bg-muted" />)}</div>
          ) : q.error ? (
            <p className="text-[13px] text-danger" role="alert">Suggestions could not be loaded. <button type="button" className="underline" onClick={() => void q.refetch()}>Try again</button></p>
          ) : !q.data!.enough ? (
            <p className="text-[13px] text-muted-foreground" data-testid="for-board-not-enough">Not enough to go on yet. Suggestions start once the board has {q.data!.min} analysed images (it has {q.data!.sample}).</p>
          ) : (
            <>
              {q.data!.library.length === 0 ? (
                <p className="text-[13px] text-muted-foreground" data-testid="for-board-empty">Nothing else in your library fits this board yet. Save more images, or look at open-licence ones.</p>
              ) : (
                <div className="flex gap-2 overflow-x-auto pb-1" data-testid="for-board-list">
                  {q.data!.library.map((a) => (
                    <div key={a.id} className="group relative size-24 shrink-0 overflow-hidden rounded bg-muted" data-testid="for-board-item" title={`${a.reason} · similarity ${a.fit.toFixed(2)}`}>
                      <button type="button" className="block h-full w-full" disabled={readonly} onClick={() => add(a)} aria-label={`Add to the board: ${a.caption ?? "image"}`} data-testid="for-board-add">
                        <img src={a.thumb_url} alt={a.caption ?? ""} loading="lazy" className="h-full w-full object-cover" />
                        {!readonly && <span className="absolute bottom-1 left-1 grid size-5 place-items-center rounded-full bg-black/60 text-paper opacity-0 transition-opacity group-hover:opacity-100"><Plus className="size-3" /></span>}
                      </button>
                      {!readonly && (
                        <button type="button" aria-label="Not for this board" data-testid="for-board-dismiss" onClick={() => void dismiss({ asset_id: a.id })}
                          className="absolute right-1 top-1 grid size-5 place-items-center rounded-full bg-black/60 text-paper opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100"><X className="size-3" /></button>
                      )}
                    </div>
                  ))}
                </div>
              )}
              <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                <span>From your library, by similarity to {q.data!.sample} images on this board{q.data!.uses_taste ? " and your taste profile" : ""}.{q.data!.dismissed ? ` ${q.data!.dismissed} dismissed.` : ""}</span>
                {!stock && <button type="button" className={cn("underline underline-offset-2 hover:text-ink")} onClick={() => setStock(true)} data-testid="for-board-stock">Also suggest open-licence images</button>}
              </div>
              {stock && (q.isFetching && !q.data!.stock.results.length ? <p className="mt-2 text-[12px] text-muted-foreground">Searching Openverse…</p>
                : q.data!.stock.results.length || q.data!.stock.error ? <div className="max-w-xl"><StockPicks editor={editor} stock={q.data!.stock} readonly={readonly} onDismiss={(k) => void dismiss({ external_key: k })} /></div>
                : <p className="mt-2 text-[12px] text-muted-foreground">No open-licence images found for “{q.data!.stock.query}”.</p>)}
            </>
          )}
        </div>
      )}
    </div>
  );
}
