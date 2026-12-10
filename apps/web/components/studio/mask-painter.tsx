"use client";
import { useEffect, useRef, useState } from "react";
import { Eraser, Paintbrush, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";

/**
 * Paint the area to repaint over the source image. Produces a PNG mask at the
 * source's pixel size: white = repaint, black = keep.
 */
export function MaskPainter({ src, width, height, onMask }: { src: string; width: number; height: number; onMask: (dataUrl: string | null) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [brush, setBrush] = useState(40);
  const [erase, setErase] = useState(false);
  const drawing = useRef(false);
  const painted = useRef(false);
  // Work canvas: max 1024 on the long side, scaled up on export.
  const scale = Math.min(1, 1024 / Math.max(width, height));
  const cw = Math.round(width * scale);
  const ch = Math.round(height * scale);

  useEffect(() => {
    const c = canvas.current!;
    c.getContext("2d")!.clearRect(0, 0, cw, ch);
    painted.current = false;
    onMask(null);
  }, [src, cw, ch]); // eslint-disable-line react-hooks/exhaustive-deps

  function point(e: React.PointerEvent) {
    const r = canvas.current!.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * cw, y: ((e.clientY - r.top) / r.height) * ch };
  }
  function paint(e: React.PointerEvent) {
    if (!drawing.current) return;
    const ctx = canvas.current!.getContext("2d")!;
    const { x, y } = point(e);
    ctx.globalCompositeOperation = erase ? "destination-out" : "source-over";
    ctx.fillStyle = "rgba(255, 64, 64, 0.55)";
    ctx.beginPath();
    ctx.arc(x, y, (brush * cw) / canvas.current!.getBoundingClientRect().width / 2, 0, Math.PI * 2);
    ctx.fill();
    painted.current = true;
  }
  function exportMask() {
    if (!painted.current) return onMask(null);
    const out = document.createElement("canvas");
    out.width = width;
    out.height = height;
    const o = out.getContext("2d")!;
    o.fillStyle = "#000";
    o.fillRect(0, 0, width, height);
    // Draw the painted alpha as white.
    const tmp = document.createElement("canvas");
    tmp.width = cw;
    tmp.height = ch;
    const t = tmp.getContext("2d")!;
    t.drawImage(canvas.current!, 0, 0);
    t.globalCompositeOperation = "source-in";
    t.fillStyle = "#fff";
    t.fillRect(0, 0, cw, ch);
    o.drawImage(tmp, 0, 0, width, height);
    onMask(out.toDataURL("image/png"));
  }
  return (
    <div className="grid gap-2">
      <div className="relative w-full overflow-hidden rounded-md border" style={{ aspectRatio: `${width}/${height}` }}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={src} alt="Source" className="absolute inset-0 size-full object-contain" draggable={false} />
        <canvas
          ref={canvas}
          width={cw}
          height={ch}
          data-testid="mask-canvas"
          className="absolute inset-0 size-full cursor-crosshair touch-none"
          onPointerDown={(e) => { drawing.current = true; (e.target as HTMLCanvasElement).setPointerCapture(e.pointerId); paint(e); }}
          onPointerMove={paint}
          onPointerUp={() => { drawing.current = false; exportMask(); }}
          onPointerLeave={() => { if (drawing.current) { drawing.current = false; exportMask(); } }}
        />
      </div>
      <div className="flex items-center gap-2 text-sm">
        <Button type="button" size="sm" variant={erase ? "outline" : "default"} onClick={() => setErase(false)}><Paintbrush /> Paint</Button>
        <Button type="button" size="sm" variant={erase ? "default" : "outline"} onClick={() => setErase(true)}><Eraser /> Erase</Button>
        <label className="flex items-center gap-2">Brush <input type="range" min={8} max={120} value={brush} onChange={(e) => setBrush(Number(e.target.value))} aria-label="Brush size" /></label>
        <Button type="button" size="sm" variant="ghost" onClick={() => { canvas.current!.getContext("2d")!.clearRect(0, 0, cw, ch); painted.current = false; onMask(null); }}><RotateCcw /> Clear</Button>
      </div>
    </div>
  );
}
