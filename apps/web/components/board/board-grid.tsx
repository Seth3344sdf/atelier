"use client";
/**
 * Grid view of a board: a masonry of its images (not the canvas layout). It reads the same editor
 * as the canvas, so selection and every toolbar action work on both. Opening an image returns to
 * the canvas centred on it.
 */
import { useMemo, useState } from "react";
import { useValue, type Editor, type TLShapeId } from "tldraw";
import { ArrowUp, MessageSquare } from "lucide-react";
import { cn } from "@/lib/utils";
import { useBoardAssets } from "./asset-store";
import { openThreads, type Social } from "./board-social";
import type { ImageCardShape } from "./shapes";

export type GridSort = "board" | "votes";

export function BoardGrid({ editor, social, readonly, onOpen, onVote, onComment }: {
  editor: Editor; social: Social | undefined; readonly: boolean;
  onOpen: (shapeId: TLShapeId) => void; onVote: (assetId: string) => void; onComment: (assetId: string) => void;
}) {
  const assets = useBoardAssets((s) => s.assets);
  const [sort, setSort] = useState<GridSort>("board");
  // One tile per image on the board (an image placed twice shows once), in layer order.
  const shapes = useValue("grid shapes", () => {
    const seen = new Set<string>();
    return editor.getCurrentPageShapesSorted().filter((s): s is ImageCardShape => s.type === "atelier-image" && !seen.has((s as ImageCardShape).props.assetId) && Boolean(seen.add((s as ImageCardShape).props.assetId)))
      .map((s) => ({ id: s.id, assetId: s.props.assetId, w: s.props.w, h: s.props.h }));
  }, [editor]);
  const selected = useValue("grid selection", () => new Set(editor.getSelectedShapeIds()), [editor]);
  const threads = useMemo(() => openThreads(social), [social]);
  const ordered = useMemo(() => {
    if (sort !== "votes") return shapes;
    return [...shapes].sort((a, b) => (social?.votes[b.assetId]?.count ?? 0) - (social?.votes[a.assetId]?.count ?? 0));
  }, [shapes, sort, social]);
  const anyVotes = Object.values(social?.votes ?? {}).some((v) => v.count > 0);

  function pick(e: React.MouseEvent | React.KeyboardEvent, id: TLShapeId) {
    if (e.shiftKey || e.metaKey || e.ctrlKey) {
      const next = new Set(editor.getSelectedShapeIds());
      if (next.has(id)) next.delete(id);
      else next.add(id);
      editor.select(...next);
    } else editor.select(id);
  }

  if (!shapes.length) {
    return (
      <div className="grid h-full place-items-center p-8 text-center" data-testid="board-grid-empty">
        <div className="max-w-sm">
          <p className="font-serif text-[30px] leading-tight">No images on this board yet</p>
          <p className="mt-3 text-sm leading-relaxed text-muted-foreground">{readonly ? "When images are added they appear here." : "Switch to Canvas and drag images in from the library, or drop files from your computer."}</p>
        </div>
      </div>
    );
  }
  return (
    <div className="h-full overflow-y-auto" data-testid="board-grid" onClick={(e) => { if (e.target === e.currentTarget) editor.selectNone(); }}>
      <div className="mx-auto flex max-w-[1680px] items-center justify-between px-4 pb-2 pt-4 sm:px-6">
        <p className="eyebrow text-muted-foreground">{shapes.length} image{shapes.length === 1 ? "" : "s"}{selected.size > 0 ? ` · ${selected.size} selected` : ""}</p>
        <div className="flex items-center gap-1 text-xs" role="group" aria-label="Sort images">
          <span className="mr-1 text-muted-foreground">Sort</span>
          {(["board", "votes"] as const).map((s) => (
            <button key={s} type="button" aria-pressed={sort === s} onClick={() => setSort(s)} data-testid={`grid-sort-${s}`}
              title={s === "votes" && !anyVotes ? "No votes yet: the order stays as on the board" : undefined}
              className={cn("rounded px-2 py-1 transition-colors", sort === s ? "bg-ink/[0.09] text-ink" : "text-muted-foreground hover:text-ink")}>
              {s === "board" ? "Board order" : "Most votes"}
            </button>
          ))}
        </div>
      </div>
      <div className="mx-auto max-w-[1680px] columns-2 gap-3 px-4 pb-28 sm:columns-3 sm:px-6 lg:columns-4 2xl:columns-5">
        {ordered.map((s) => {
          const a = assets[s.assetId];
          const v = social?.votes[s.assetId];
          const isSel = selected.has(s.id);
          return (
            <div key={s.id} className="group relative mb-3 break-inside-avoid" data-testid="grid-tile" data-asset={s.assetId} data-selected={isSel}>
              <button type="button" onClick={(e) => pick(e, s.id)} onDoubleClick={() => onOpen(s.id)}
                onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); onOpen(s.id); } }}
                aria-pressed={isSel} aria-label={`${a?.caption ?? "Image"}. Enter opens it on the canvas.`}
                className={cn("block w-full overflow-hidden rounded-md bg-muted outline-offset-2 transition-[box-shadow,opacity]", isSel ? "ring-2 ring-ink" : "hover:opacity-95")}
                style={{ aspectRatio: `${Math.max(1, s.w)} / ${Math.max(1, s.h)}` }}>
                {a ? <img src={a.thumb_url} alt={a.caption ?? ""} loading="lazy" decoding="async" draggable={false} className="h-full w-full object-cover" />
                  : <span className="grid h-full place-items-center text-xs text-muted-foreground">image unavailable</span>}
              </button>
              <div className={cn("pointer-events-none absolute inset-x-0 bottom-0 flex items-end justify-between gap-2 rounded-b-md bg-gradient-to-t from-black/70 to-transparent p-2 transition-opacity",
                (v?.count ?? 0) > 0 || threads[s.assetId] ? "opacity-100" : "opacity-0 group-focus-within:opacity-100 group-hover:opacity-100")}>
                <button type="button" onClick={() => onVote(s.assetId)} aria-pressed={Boolean(v?.mine)} data-testid="grid-vote"
                  aria-label={v?.mine ? "Remove your vote" : "Vote for this image"}
                  className={cn("pointer-events-auto flex items-center gap-1 rounded-full px-2 py-1 text-[12px] backdrop-blur transition-colors", v?.mine ? "bg-paper text-[#0a0a0c]" : "bg-black/50 text-paper hover:bg-black/70")}>
                  <ArrowUp className="size-3.5" /> {v?.count ?? 0}
                </button>
                <button type="button" onClick={() => onComment(s.assetId)} data-testid="grid-comment" aria-label="Comments on this image"
                  className="pointer-events-auto flex items-center gap-1 rounded-full bg-black/50 px-2 py-1 text-[12px] text-paper backdrop-blur hover:bg-black/70">
                  <MessageSquare className="size-3.5" /> {threads[s.assetId] ?? 0}
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
