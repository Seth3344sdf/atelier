"use client";
import { useMemo, useState } from "react";

export interface ChartPoint { day: string; value: number | null }
export interface ChartBand { from: string; to: string; label: string }

/**
 * One measure over time on one axis (two measures get two charts, never a second axis).
 * A single series, so it is drawn in the text ink and needs no legend; hover shows the day's value,
 * and the page keeps a table of the same numbers.
 */
export function LineChart({ title, points, bands = [], format, height = 150, testId }: { title: string; points: ChartPoint[]; bands?: ChartBand[]; format: (v: number) => string; height?: number; testId?: string }) {
  const [hover, setHover] = useState<number | null>(null);
  const W = 640;
  const pad = { l: 46, r: 12, t: 18, b: 22 };
  const geo = useMemo(() => {
    const vals = points.flatMap((p) => (p.value === null ? [] : [p.value]));
    const max = vals.length ? Math.max(...vals) * 1.15 || 1 : 1;
    const x = (i: number) => pad.l + (points.length <= 1 ? 0.5 : i / (points.length - 1)) * (W - pad.l - pad.r);
    const y = (v: number) => pad.t + (1 - v / max) * (height - pad.t - pad.b);
    let d = "";
    let pen = false;
    points.forEach((p, i) => {
      if (p.value === null) { pen = false; return; }
      d += `${pen ? "L" : "M"}${x(i).toFixed(1)},${y(p.value).toFixed(1)} `;
      pen = true;
    });
    return { max, x, y, d };
  }, [points, height, pad.l, pad.r, pad.t, pad.b]);
  if (points.length === 0) return null;
  const ticks = [0, geo.max / 2, geo.max];
  const idx = (day: string) => points.findIndex((p) => p.day === day);
  const h = hover !== null ? points[hover] : null;
  return (
    <figure className="m-0" data-testid={testId}>
      <figcaption className="eyebrow mb-1 text-muted-foreground">{title}</figcaption>
      <svg viewBox={`0 0 ${W} ${height}`} className="w-full" role="img" aria-label={`${title}, ${points[0]!.day} to ${points.at(-1)!.day}`}
        onMouseLeave={() => setHover(null)}
        onMouseMove={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          const px = ((e.clientX - r.left) / r.width) * W;
          const i = Math.round(((px - pad.l) / (W - pad.l - pad.r)) * (points.length - 1));
          setHover(Math.max(0, Math.min(points.length - 1, i)));
        }}>
        {bands.map((b) => {
          const a = idx(b.from);
          const z = idx(b.to);
          if (a < 0 || z < 0) return null;
          return (
            <g key={b.label}>
              <rect x={geo.x(a)} y={pad.t} width={Math.max(2, geo.x(z) - geo.x(a))} height={height - pad.t - pad.b} fill="currentColor" className="text-ink" opacity={0.06} />
              <text x={(geo.x(a) + geo.x(z)) / 2} y={pad.t - 5} textAnchor="middle" className="fill-muted-foreground" fontSize="10">{b.label}</text>
            </g>
          );
        })}
        {ticks.map((t) => (
          <g key={t}>
            <line x1={pad.l} x2={W - pad.r} y1={geo.y(t)} y2={geo.y(t)} stroke="currentColor" className="text-border" strokeWidth={1} />
            <text x={pad.l - 6} y={geo.y(t) + 3} textAnchor="end" className="fill-muted-foreground" fontSize="10">{format(t)}</text>
          </g>
        ))}
        <text x={pad.l} y={height - 6} className="fill-muted-foreground" fontSize="10">{points[0]!.day}</text>
        <text x={W - pad.r} y={height - 6} textAnchor="end" className="fill-muted-foreground" fontSize="10">{points.at(-1)!.day}</text>
        <path d={geo.d} fill="none" stroke="currentColor" className="text-ink" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        {h && h.value !== null && (
          <g>
            <line x1={geo.x(hover!)} x2={geo.x(hover!)} y1={pad.t} y2={height - pad.b} stroke="currentColor" className="text-muted-foreground" strokeWidth={1} strokeDasharray="3 3" />
            <circle cx={geo.x(hover!)} cy={geo.y(h.value)} r={4} fill="currentColor" className="text-ink" stroke="#131317" strokeWidth={2} />
          </g>
        )}
      </svg>
      <p className="h-4 text-xs tabular-nums text-muted-foreground" aria-live="off">{h ? `${h.day}: ${h.value === null ? "no delivery" : format(h.value)}` : " "}</p>
    </figure>
  );
}
