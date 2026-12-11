"use client";
import { SIZE_PRESETS } from "@atelier/shared";
import { cn } from "@/lib/utils";

type Tone = "light" | "dark";

/** Pill radio group: every option visible, one click to change. Replaces small <select>s. */
export function Segmented<T extends string | number>({
  label, value, onChange, options, tone = "light", className, testId,
}: {
  label: string;
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: React.ReactNode; title?: string }[];
  tone?: Tone;
  className?: string;
  testId?: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} data-testid={testId}
      className={cn("inline-flex rounded-full p-0.5", tone === "dark" ? "bg-white/10" : "bg-muted", className)}>
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button key={String(o.value)} type="button" role="radio" aria-checked={on} title={o.title} onClick={() => onChange(o.value)}
            className={cn(
              "rounded-full px-3 py-1 text-xs font-medium tabular-nums transition-colors",
              tone === "dark"
                ? on ? "bg-white text-ink" : "text-white/70 hover:text-white"
                : on ? "bg-white text-ink shadow-soft" : "text-muted-foreground hover:text-ink",
            )}>
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

export const COMMON_FORMATS = [
  { id: "ig_post", label: "Post", ratio: "4:5" },
  { id: "ig_square", label: "Square", ratio: "1:1" },
  { id: "story", label: "Story", ratio: "9:16" },
  { id: "fb_ig_landscape", label: "Landscape", ratio: "1.91:1" },
] as const;

function Shape({ id, on, tone }: { id: string; on: boolean; tone: Tone }) {
  const p = SIZE_PRESETS.find((s) => s.id === id);
  const w = p ? p.width : 1, h = p ? p.height : 1;
  const k = 16 / Math.max(w, h);
  return (
    <span aria-hidden className="flex size-4 items-center justify-center">
      <span className={cn("block rounded-[2px] border-[1.5px]", on ? "border-signal bg-signal/20" : tone === "dark" ? "border-white/50" : "border-ink/40")}
        style={{ width: Math.max(5, w * k), height: Math.max(5, h * k) }} />
    </span>
  );
}

/** Format chips with their real shape, plus every other preset one click away. */
export function FormatPicker({ value, onChange, tone = "light", label = "Format" }: { value: string; onChange: (id: string) => void; tone?: Tone; label?: string }) {
  const other = !COMMON_FORMATS.some((f) => f.id === value);
  return (
    <div className="flex flex-wrap items-center gap-1.5" role="radiogroup" aria-label={label} data-testid="format-picker">
      {COMMON_FORMATS.map((f) => {
        const on = f.id === value;
        return (
          <button key={f.id} type="button" role="radio" aria-checked={on} aria-label={`${f.label} ${f.ratio}`} onClick={() => onChange(f.id)}
            className={cn(
              "flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors",
              tone === "dark"
                ? on ? "border-white bg-white text-ink" : "border-white/15 text-white/80 hover:border-white/40"
                : on ? "border-ink bg-ink text-primary-foreground" : "border-border bg-white hover:border-ink/30",
            )}>
            <Shape id={f.id} on={on} tone={on && tone === "light" ? "dark" : tone} />
            {f.label}
            <span className={cn("tabular-nums", on ? "opacity-60" : "opacity-50")}>{f.ratio}</span>
          </button>
        );
      })}
      <select aria-label="Other sizes" value={other ? value : ""} onChange={(e) => e.target.value && onChange(e.target.value)}
        className={cn(
          "w-36 truncate rounded-full border px-3 py-1.5 text-xs font-medium",
          tone === "dark"
            ? cn("bg-transparent", other ? "border-white text-white" : "border-white/15 text-white/80")
            : cn("bg-white", other ? "border-ink" : "border-border"),
        )}>
        <option value="">More sizes…</option>
        {SIZE_PRESETS.filter((p) => !COMMON_FORMATS.some((f) => f.id === p.id)).map((p) => (
          <option key={p.id} value={p.id} className="text-ink">{p.label} · {p.width}×{p.height}</option>
        ))}
      </select>
    </div>
  );
}

/** On/off switch with a visible state word, for "use my brand style". */
export function Toggle({ checked, onChange, children, tone = "light", testId }: { checked: boolean; onChange: (v: boolean) => void; children: React.ReactNode; tone?: Tone; testId?: string }) {
  return (
    <button type="button" role="switch" aria-checked={checked} onClick={() => onChange(!checked)} data-testid={testId}
      className={cn("flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors",
        tone === "dark" ? (checked ? "border-white/40 text-white" : "border-white/15 text-white/60") : (checked ? "border-ink/30 bg-white" : "border-border text-muted-foreground"))}>
      <span className={cn("relative h-3.5 w-6 rounded-full transition-colors", checked ? "bg-signal" : tone === "dark" ? "bg-white/20" : "bg-ink/15")}>
        <span className={cn("absolute top-0.5 size-2.5 rounded-full bg-white shadow transition-all", checked ? "left-3" : "left-0.5")} />
      </span>
      {children}
    </button>
  );
}
