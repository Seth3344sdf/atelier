import { ArrowRight } from "lucide-react";
import { cn } from "@/lib/utils";

interface Pal { sky: [string, string]; sun: string; ground: string; product?: string; stripe: string }

/** A small sun-and-horizon "photo", drawn in SVG so it is crisp at any size and in any aspect. */
function Poster({ pal, ratio, product, headline, className, id }: { pal: Pal; ratio: number; product?: "bottle" | "jar"; headline?: boolean; className?: string; id: string }) {
  const W = 100;
  const H = W * ratio;
  const horizon = H * 0.64;
  const sunY = horizon - H * 0.06;
  const r = Math.min(W, H) * 0.24;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className={cn("block w-full", className)} aria-hidden>
      <defs>
        <linearGradient id={`sky-${id}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={pal.sky[0]} />
          <stop offset="1" stopColor={pal.sky[1]} />
        </linearGradient>
        <clipPath id={`above-${id}`}><rect width={W} height={horizon} /></clipPath>
      </defs>
      <rect width={W} height={H} fill={`url(#sky-${id})`} />
      <circle cx={W / 2} cy={sunY} r={r} fill={pal.sun} clipPath={`url(#above-${id})`} />
      {[0, 1, 2].map((i) => (
        <rect key={i} x="0" y={sunY - r * 0.05 + i * r * 0.3} width={W} height={r * (0.07 + i * 0.04)} fill={pal.sky[1]} clipPath={`url(#above-${id})`} />
      ))}
      <rect y={horizon} width={W} height={H - horizon} fill={pal.ground} />
      <rect y={horizon} width={W} height={H * 0.012} fill={pal.stripe} />
      {product === "bottle" && (
        <g>
          <ellipse cx={W / 2} cy={horizon + H * 0.15} rx={W * 0.13} ry={H * 0.018} fill="#000" opacity="0.18" />
          <rect x={W / 2 - W * 0.07} y={horizon - H * 0.1} width={W * 0.14} height={H * 0.25} rx={W * 0.03} fill={pal.product} />
          <rect x={W / 2 - W * 0.035} y={horizon - H * 0.15} width={W * 0.07} height={H * 0.06} rx={W * 0.012} fill={pal.stripe} />
        </g>
      )}
      {product === "jar" && (
        <g>
          <ellipse cx={W / 2} cy={horizon + H * 0.13} rx={W * 0.17} ry={H * 0.02} fill="#000" opacity="0.18" />
          <rect x={W / 2 - W * 0.12} y={horizon - H * 0.02} width={W * 0.24} height={H * 0.15} rx={W * 0.05} fill={pal.product} />
        </g>
      )}
      {headline && (
        <g>
          <rect x={W * 0.08} y={H * 0.07} width={W * 0.5} height={Math.max(3.2, H * 0.035)} rx="1" fill="#161513" />
          <rect x={W * 0.08} y={H * 0.07 + Math.max(5, H * 0.05)} width={W * 0.3} height={Math.max(2, H * 0.02)} rx="1" fill="#161513" opacity="0.5" />
        </g>
      )}
    </svg>
  );
}

const REFS: { pal: Pal; ratio: number; product?: "bottle" | "jar"; rot: string }[] = [
  { pal: { sky: ["#f4d6b0", "#e9a56f"], sun: "#d9572b", ground: "#8c4a2f", stripe: "#f4d6b0" }, ratio: 1.25, rot: "-rotate-6" },
  { pal: { sky: ["#e4ebe6", "#bcd0c9"], sun: "#f1c27d", ground: "#5b7f78", stripe: "#e4ebe6" }, ratio: 1, rot: "rotate-3" },
  { pal: { sky: ["#efe4d6", "#e3cdb2"], sun: "#c8553d", ground: "#d9c3a5", product: "#3b2a22", stripe: "#efe4d6" }, ratio: 1.25, product: "jar", rot: "-rotate-2" },
];

const BRAND: Pal = { sky: ["#f6e8d6", "#f1b98a"], sun: "#ff6a2b", ground: "#c8553d", product: "#2b211c", stripe: "#f6e8d6" };
const SWATCHES = ["#f6e8d6", "#f1b98a", "#ff6a2b", "#c8553d", "#2b211c"];

function Stage({ n, title, children, className }: { n: string; title: string; children: React.ReactNode; className?: string }) {
  return (
    <div className={cn("flex flex-col", className)}>
      <p className="font-mono text-xs text-accent">{n}</p>
      <p className="mt-1 text-sm font-medium">{title}</p>
      <div className="mt-5 flex flex-1 items-center">{children}</div>
    </div>
  );
}

function Arrow() {
  return (
    <div aria-hidden className="hidden items-center justify-center md:flex">
      <span className="flex size-9 items-center justify-center rounded-full border border-border bg-background text-muted-foreground"><ArrowRight className="size-4" /></span>
    </div>
  );
}

/** Landing hero: what Atelier actually does, in three frames. */
export function ProductFlow({ className }: { className?: string }) {
  return (
    <div className={cn("rounded-2xl border border-border bg-white p-6 shadow-float md:p-10", className)}>
      <div className="grid gap-10 md:grid-cols-[1fr_auto_0.9fr_auto_1.5fr] md:gap-6">
        <Stage n="01" title="Save images you love">
          <div className="relative mx-auto h-48 w-full max-w-[220px]">
            {REFS.map((r, i) => (
              <div key={i} className={cn("absolute w-[46%] overflow-hidden rounded-md shadow-soft ring-4 ring-white", r.rot)} style={{ left: `${i * 27}%`, top: `${[6, 0, 34][i]}%` }}>
                <Poster id={`ref${i}`} pal={r.pal} ratio={r.ratio} product={r.product} />
              </div>
            ))}
          </div>
        </Stage>
        <Arrow />
        <Stage n="02" title="Atelier learns your look">
          <div className="w-full rounded-xl border border-border bg-background p-4">
            <div className="flex h-10 overflow-hidden rounded-md">{SWATCHES.map((c) => <span key={c} className="flex-1" style={{ background: c }} />)}</div>
            <p className="mt-3 font-serif text-lg leading-snug">warm, sun-faded, minimal</p>
            <ul className="mt-2 grid gap-1 text-xs text-muted-foreground">
              <li>Low golden light, soft shadows</li>
              <li>One hero object, lots of air</li>
              <li>Never: neon, clutter</li>
            </ul>
          </div>
        </Stage>
        <Arrow />
        <Stage n="03" title="Get on-brand posts in every size">
          <div className="flex w-full items-end gap-3">
            {[
              { ratio: 1.25, w: "w-[32%]", label: "Post 4:5" },
              { ratio: 1, w: "w-[27%]", label: "Square" },
              { ratio: 16 / 9, w: "w-[26%]", label: "Story 9:16" },
            ].map((o, i) => (
              <figure key={o.label} className={o.w}>
                <div className="relative overflow-hidden rounded-md shadow-soft">
                  <Poster id={`out${i}`} pal={BRAND} ratio={o.ratio} product="bottle" headline />
                  {i === 0 && <span className="absolute bottom-1.5 left-1.5 rounded-full bg-white/95 px-1.5 py-0.5 text-[9px] font-medium text-success">94% brand</span>}
                </div>
                <figcaption className="mt-1.5 text-[11px] text-muted-foreground">{o.label}</figcaption>
              </figure>
            ))}
          </div>
        </Stage>
      </div>
    </div>
  );
}
