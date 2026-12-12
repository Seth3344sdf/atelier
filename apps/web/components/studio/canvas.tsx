"use client";
/**
 * The editor's canvas: one image, and on top of it whichever layer the current tool needs:
 * the before/after slider, a selection (box, brush or colour pick), the live grade preview, or
 * draggable text layers. The image is fitted into the available space and every layer shares its
 * rectangle, so positions are fractions of the image.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { gradePixels, type GradeSwatch } from "@/lib/editor/grade";
import { floodSelect, maskCoverage } from "@/lib/editor/wand";
import type { Box, TextLayer } from "@/lib/editor/ops";

export interface Selection { box?: Box; mask_data_url?: string }
export type SelectTool = "box" | "brush" | "wand";
export type CanvasMode = "view" | "select" | "grade" | "text";

interface Img { url: string; /** Shown underneath while the full image loads. */ thumb?: string; width: number; height: number; alt: string }

async function loadPixels(url: string, maxSide: number): Promise<{ data: ImageData; w: number; h: number }> {
  const img = new Image();
  img.crossOrigin = "anonymous";
  await new Promise<void>((res, rej) => { img.onload = () => res(); img.onerror = () => rej(new Error("The image could not be loaded for a preview")); img.src = url; });
  const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.max(1, Math.round(img.naturalWidth * scale)), h = Math.max(1, Math.round(img.naturalHeight * scale));
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const ctx = c.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(img, 0, 0, w, h);
  return { data: ctx.getImageData(0, 0, w, h), w, h };
}

export function EditorCanvas({ image, mode, compare, comparing, holding, selectTool = "box", brush = 36, selection, onSelection, grade, textLayers, onTextLayers, activeText, onActiveText, busy, onNotice }: {
  image: Img;
  mode: CanvasMode;
  /** The other version for before/after. */
  compare?: { url: string; label: string } | null;
  comparing?: boolean;
  /** Hold-to-compare: show the other version whole while a key or button is held. */
  holding?: boolean;
  selectTool?: SelectTool;
  brush?: number;
  selection?: Selection | null;
  onSelection?: (s: Selection | null) => void;
  grade?: { palette: GradeSwatch[]; strength: number } | null;
  textLayers?: TextLayer[];
  onTextLayers?: (l: TextLayer[]) => void;
  activeText?: string | null;
  onActiveText?: (id: string) => void;
  busy?: React.ReactNode;
  onNotice?: (msg: string) => void;
}) {
  const outer = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState<{ w: number; h: number } | null>(null);
  const [pos, setPos] = useState(50);
  const paint = useRef<HTMLCanvasElement>(null);
  const gradeCanvas = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ x: number; y: number } | null>(null);
  const [draft, setDraft] = useState<Box | null>(null);
  const drawing = useRef(false);
  const painted = useRef(false);
  const ratio = image.width / image.height;

  useLayoutEffect(() => {
    const el = outer.current;
    if (!el) return;
    const measure = () => {
      const { width, height } = el.getBoundingClientRect();
      if (!width || !height) return;
      const w = Math.min(width, height * ratio);
      setFit({ w: Math.floor(w), h: Math.floor(w / ratio) });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ratio]);

  // Work canvas for brush and colour pick: at most 1024 px on the long side, scaled up on export.
  const scale = Math.min(1, 1024 / Math.max(image.width, image.height));
  const cw = Math.round(image.width * scale), ch = Math.round(image.height * scale);

  const clearPaint = useCallback(() => {
    paint.current?.getContext("2d")?.clearRect(0, 0, cw, ch);
    painted.current = false;
  }, [cw, ch]);
  useEffect(() => { clearPaint(); setDraft(null); }, [image.url, selectTool, mode, clearPaint]);
  useEffect(() => { if (!selection) { clearPaint(); setDraft(null); } }, [selection, clearPaint]);

  const exportMask = useCallback(() => {
    if (!painted.current || !paint.current) return onSelection?.(null);
    const out = document.createElement("canvas");
    out.width = image.width; out.height = image.height;
    const o = out.getContext("2d")!;
    o.fillStyle = "#000";
    o.fillRect(0, 0, image.width, image.height);
    const tmp = document.createElement("canvas");
    tmp.width = cw; tmp.height = ch;
    const t = tmp.getContext("2d")!;
    t.drawImage(paint.current, 0, 0);
    t.globalCompositeOperation = "source-in";
    t.fillStyle = "#fff";
    t.fillRect(0, 0, cw, ch);
    o.drawImage(tmp, 0, 0, image.width, image.height);
    onSelection?.({ mask_data_url: out.toDataURL("image/png") });
  }, [cw, ch, image.width, image.height, onSelection]);

  const frac = (e: React.PointerEvent, el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    return { x: Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)), y: Math.max(0, Math.min(1, (e.clientY - r.top) / r.height)) };
  };

  function down(e: React.PointerEvent<HTMLDivElement>) {
    if (mode !== "select") return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const p = frac(e, e.currentTarget);
    if (selectTool === "box") { drag.current = p; setDraft({ x: p.x, y: p.y, w: 0, h: 0 }); }
    else if (selectTool === "brush") { drawing.current = true; dab(p); }
    else void wand(p);
  }
  function move(e: React.PointerEvent<HTMLDivElement>) {
    if (mode !== "select") return;
    const p = frac(e, e.currentTarget);
    if (selectTool === "box" && drag.current) {
      const s = drag.current;
      setDraft({ x: Math.min(s.x, p.x), y: Math.min(s.y, p.y), w: Math.abs(p.x - s.x), h: Math.abs(p.y - s.y) });
    } else if (selectTool === "brush" && drawing.current) dab(p);
  }
  function up() {
    if (mode !== "select") return;
    if (selectTool === "box" && drag.current) {
      drag.current = null;
      if (draft && draft.w > 0.01 && draft.h > 0.01) onSelection?.({ box: draft });
      else { setDraft(null); onSelection?.(null); }
    } else if (selectTool === "brush" && drawing.current) { drawing.current = false; exportMask(); }
  }
  function dab(p: { x: number; y: number }) {
    const ctx = paint.current?.getContext("2d");
    if (!ctx || !fit) return;
    ctx.fillStyle = "rgba(185, 163, 255, 0.55)";
    ctx.beginPath();
    ctx.arc(p.x * cw, p.y * ch, ((brush / fit.w) * cw) / 2, 0, Math.PI * 2);
    ctx.fill();
    painted.current = true;
  }
  async function wand(p: { x: number; y: number }) {
    try {
      const { data, w, h } = await loadPixels(image.url, 512);
      const mask = floodSelect(data.data, w, h, Math.min(w - 1, Math.floor(p.x * w)), Math.min(h - 1, Math.floor(p.y * h)), 34);
      const cover = maskCoverage(mask);
      if (cover > 0.9) return onNotice?.("That picks almost the whole image. Click a more distinct area, or use the box.");
      const overlay = new ImageData(w, h);
      for (let i = 0; i < mask.length; i++) if (mask[i]) overlay.data.set([185, 163, 255, 140], i * 4);
      const tmp = document.createElement("canvas");
      tmp.width = w; tmp.height = h;
      tmp.getContext("2d")!.putImageData(overlay, 0, 0);
      const ctx = paint.current!.getContext("2d")!;
      ctx.clearRect(0, 0, cw, ch);
      ctx.drawImage(tmp, 0, 0, cw, ch);
      painted.current = true;
      exportMask();
    } catch {
      onNotice?.("Picking by colour is not available for this image. Use the box or the brush.");
    }
  }

  // Live grade preview: the same maths the server uses, on a small copy of the image.
  useEffect(() => {
    if (mode !== "grade" || !grade) return;
    let cancelled = false;
    const t = setTimeout(() => {
      void loadPixels(image.url, 640).then(({ data, w, h }) => {
        const c = gradeCanvas.current;
        if (cancelled || !c) return;
        c.width = w; c.height = h;
        const out = gradePixels(data.data, 4, grade.palette, grade.strength);
        c.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(out), w, h), 0, 0);
      }).catch(() => onNotice?.("The live preview is not available for this image. Save to see the result."));
    }, 30);
    return () => { cancelled = true; clearTimeout(t); };
  }, [mode, grade, image.url, onNotice]);

  const showCompare = Boolean(compare) && (comparing || holding);
  const box = draft ?? selection?.box ?? null;
  const textDrag = useRef<string | null>(null);

  return (
    <div ref={outer} className="flex size-full min-h-0 items-center justify-center" data-testid="editor-canvas" data-mode={mode}>
      {fit && (
        <div className={cn("relative select-none overflow-hidden rounded-sm bg-muted", mode === "select" && "cursor-crosshair touch-none")} style={{ width: fit.w, height: fit.h, backgroundImage: image.thumb ? `url("${image.thumb}")` : undefined, backgroundSize: "100% 100%" }}
          onPointerDown={down} onPointerMove={move} onPointerUp={up}>
          <img src={image.url} alt={image.alt} draggable={false} className="absolute inset-0 size-full" data-testid="canvas-image" />
          {mode === "grade" && <canvas ref={gradeCanvas} className="absolute inset-0 size-full" data-testid="grade-preview" aria-label="Grade preview" />}
          {showCompare && compare && (
            <>
              <img src={compare.url} alt={compare.label} draggable={false} className="absolute inset-0 size-full" data-testid="compare-image"
                style={holding ? undefined : { clipPath: `inset(0 ${100 - pos}% 0 0)` }} />
              {!holding && (
                <>
                  <span aria-hidden className="pointer-events-none absolute inset-y-0 w-px bg-paper/90" style={{ left: `${pos}%` }} />
                  <input type="range" min={0} max={100} value={pos} onChange={(e) => setPos(Number(e.target.value))} aria-label="Before and after position" data-testid="compare-slider"
                    className="absolute inset-0 size-full cursor-ew-resize opacity-0" />
                </>
              )}
              <span className="pointer-events-none absolute bottom-2 left-2 rounded-sm bg-background/80 px-1.5 py-0.5 text-xs text-paper">{compare.label}</span>
              {!holding && <span className="pointer-events-none absolute bottom-2 right-2 rounded-sm bg-background/80 px-1.5 py-0.5 text-xs text-paper">This version</span>}
            </>
          )}
          {mode === "select" && (
            <>
              <canvas ref={paint} width={cw} height={ch} className="pointer-events-none absolute inset-0 size-full" data-testid="select-paint" />
              {box && selectTool === "box" && (
                <span className="pointer-events-none absolute border border-paper shadow-[0_0_0_9999px_rgb(0_0_0/0.45)]" data-testid="select-box"
                  style={{ left: `${box.x * 100}%`, top: `${box.y * 100}%`, width: `${box.w * 100}%`, height: `${box.h * 100}%` }} />
              )}
            </>
          )}
          {mode === "text" && textLayers?.map((l) => (
            <span key={l.id} role="button" tabIndex={0} aria-label={`Text layer: ${l.text}. Drag to move.`} data-testid="text-layer"
              onPointerDown={(e) => { textDrag.current = l.id; onActiveText?.(l.id); e.currentTarget.setPointerCapture(e.pointerId); }}
              onPointerMove={(e) => {
                if (textDrag.current !== l.id) return;
                const p = frac(e, e.currentTarget.parentElement!);
                onTextLayers?.(textLayers.map((x) => (x.id === l.id ? { ...x, x: p.x, y: p.y } : x)));
              }}
              onPointerUp={() => { textDrag.current = null; }}
              onKeyDown={(e) => {
                const d = { ArrowLeft: [-0.01, 0], ArrowRight: [0.01, 0], ArrowUp: [0, -0.01], ArrowDown: [0, 0.01] }[e.key];
                if (!d) return;
                e.preventDefault();
                onTextLayers?.(textLayers.map((x) => (x.id === l.id ? { ...x, x: Math.max(0, Math.min(1, x.x + d[0]!)), y: Math.max(0, Math.min(1, x.y + d[1]!)) } : x)));
              }}
              className={cn("absolute -translate-x-1/2 -translate-y-1/2 cursor-move touch-none whitespace-nowrap leading-none outline-offset-4", activeText === l.id && "outline outline-1 outline-dashed outline-paper/70")}
              style={{ left: `${l.x * 100}%`, top: `${l.y * 100}%`, fontSize: l.size * fit.h, color: l.color, fontWeight: l.weight, fontFamily: l.font ? `"${l.font}", Helvetica, Arial, sans-serif` : "Helvetica, Arial, sans-serif" }}>
              {l.text}
            </span>
          ))}
          {busy && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-background/70 text-sm text-paper backdrop-blur-[2px]" data-testid="canvas-busy" role="status">
              {busy}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
