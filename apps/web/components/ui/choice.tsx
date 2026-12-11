"use client";
import { SIZE_PRESETS } from "@atelier/shared";
import { cn } from "@/lib/utils";

type Tone = "light" | "dark";

/** Segmented radio group: every option visible, one click to change. Replaces small <select>s. */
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
      className={cn("inline-flex rounded-md border p-0.5", tone === "dark" ? "border-white/15" : "border-border bg-white", className)}>
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button key={String(o.value)} type="button" role="radio" aria-checked={on} title={o.title} onClick={() => onChange(o.value)}
            className={cn(
              "rounded-[5px] px-3 py-1 text-[13px] tabular-nums transition-colors",
              tone === "dark"
                ? on ? "bg-white text-ink" : "text-white/65 hover:text-white"
                : on ? "bg-ink text-white" : "text-muted-foreground hover:text-ink",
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

/** The four common formats as one segmented row, plus every other preset one click away. */
export function FormatPicker({ value, onChange, tone = "light", label = "Format", compact = false, more = true }: {
  value: string;
  onChange: (id: string) => void;
  tone?: Tone;
  label?: string;
  /** Four equal cells, name over ratio: fits a narrow side panel. */
  compact?: boolean;
  /** Show the "More sizes…" menu for the other presets. */
  more?: boolean;
}) {
  const other = !COMMON_FORMATS.some((f) => f.id === value);
  return (
    <div className={cn("flex flex-wrap items-center gap-2", compact && "grid")} data-testid="format-picker">
      <div role="radiogroup" aria-label={label} className={cn("rounded-md border p-0.5", compact ? "grid grid-cols-4" : "inline-flex", tone === "dark" ? "border-white/15" : "border-border bg-white")}>
        {COMMON_FORMATS.map((f) => {
          const on = f.id === value;
          return (
            <button key={f.id} type="button" role="radio" aria-checked={on} aria-label={`${f.label} ${f.ratio}`} onClick={() => onChange(f.id)}
              className={cn(
                "rounded-[5px] text-[13px] transition-colors",
                compact ? "flex flex-col items-center py-1.5 leading-tight" : "flex items-baseline gap-1.5 px-3 py-1",
                tone === "dark"
                  ? on ? "bg-white text-ink" : "text-white/70 hover:text-white"
                  : on ? "bg-ink text-white" : "text-muted-foreground hover:text-ink",
              )}>
              {f.label}
              <span className="text-[11px] tabular-nums opacity-60">{f.ratio}</span>
            </button>
          );
        })}
      </div>
      {more && <select aria-label="Other sizes" value={other ? value : ""} onChange={(e) => e.target.value && onChange(e.target.value)}
        className={cn(
          "h-[30px] truncate rounded-md border px-2.5 text-[13px]", compact ? "w-full" : "w-36",
          tone === "dark"
            ? cn("bg-transparent", other ? "border-white text-white" : "border-white/15 text-white/70")
            : cn("bg-white", other ? "border-ink text-ink" : "border-border text-muted-foreground"),
        )}>
        <option value="">More sizes…</option>
        {SIZE_PRESETS.filter((p) => !COMMON_FORMATS.some((f) => f.id === p.id)).map((p) => (
          <option key={p.id} value={p.id} className="text-ink">{p.label} · {p.width}×{p.height}</option>
        ))}
      </select>}
    </div>
  );
}

/** On/off switch with its label, for "use my brand style". */
export function Toggle({ checked, onChange, children, tone = "light", testId }: { checked: boolean; onChange: (v: boolean) => void; children: React.ReactNode; tone?: Tone; testId?: string }) {
  return (
    <button type="button" role="switch" aria-checked={checked} onClick={() => onChange(!checked)} data-testid={testId}
      className={cn("flex items-center gap-2.5 text-[13px] transition-colors",
        tone === "dark" ? (checked ? "text-white" : "text-white/60") : (checked ? "text-ink" : "text-muted-foreground"))}>
      <span className={cn("relative h-[18px] w-8 shrink-0 rounded-full transition-colors", checked ? (tone === "dark" ? "bg-white" : "bg-ink") : tone === "dark" ? "bg-white/20" : "bg-ink/15")}>
        <span className={cn("absolute top-[3px] size-3 rounded-full transition-all", checked ? "left-[17px]" : "left-[3px]", checked && tone === "dark" ? "bg-ink" : "bg-white")} />
      </span>
      {children}
    </button>
  );
}
