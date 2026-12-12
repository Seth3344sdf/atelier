"use client";
/**
 * Shared by the Brand page and its sub-pages (Evolution, Compare and blend, Predictions, Learning):
 * the row of links, and the "which profile" control. The chosen profile travels in `?track=<id>`.
 */
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Select } from "@/components/ui/primitives";
import { cn } from "@/lib/utils";
import { useWorkspace } from "@/components/shell/workspace-context";
import { TRACK_KIND_LABEL } from "@/lib/taste/model";
import { useTasteTracks } from "./taste-picker";

export type TasteSection = "profile" | "evolution" | "compare" | "predictions" | "learning";
const SECTIONS: { key: TasteSection; label: string; path: string }[] = [
  { key: "profile", label: "Profile", path: "" },
  { key: "evolution", label: "Evolution", path: "/evolution" },
  { key: "compare", label: "Compare and blend", path: "/compare" },
  { key: "predictions", label: "Predictions", path: "/predictions" },
  { key: "learning", label: "Learning", path: "/learning" },
];

/** The track id from the URL (null = the default brand profile) and the query-string piece API calls need. */
export function useTrackParam() {
  const track = useSearchParams().get("track");
  return { track, qs: track ? `&track_id=${track}` : "" };
}

export function TasteNav({ current, count }: { current: TasteSection; count?: Partial<Record<TasteSection, number>> }) {
  const ws = useWorkspace();
  const { track } = useTrackParam();
  return (
    <nav aria-label="Taste" className="mb-8 flex flex-wrap gap-x-6 gap-y-2 border-b border-border text-[13px]" data-testid="taste-nav">
      {SECTIONS.map((s) => (
        <Link
          key={s.key}
          href={`/w/${ws.slug}/taste${s.path}${track ? `?track=${track}` : ""}`}
          aria-current={s.key === current ? "page" : undefined}
          data-testid={`taste-nav-${s.key}`}
          className={cn("-mb-px border-b pb-2.5 transition-colors", s.key === current ? "border-ink text-ink" : "border-transparent text-muted-foreground hover:text-ink")}
        >
          {s.label}
          {count?.[s.key] ? <span className="ml-1.5 rounded-sm bg-accent/15 px-1 text-[11px] text-accent" data-testid={`taste-nav-count-${s.key}`}>{count[s.key]}</span> : null}
        </Link>
      ))}
    </nav>
  );
}

/** Choose which profile a sub-page is about. Hidden while the workspace has only its brand profile. */
export function TrackSelect({ label = "Profile" }: { label?: string }) {
  const q = useTasteTracks();
  const router = useRouter();
  const pathname = usePathname();
  const { track } = useTrackParam();
  const tracks = q.data?.tracks ?? [];
  if (tracks.length < 2) return null;
  const selected = tracks.find((t) => t.id === track) ?? tracks.find((t) => t.is_default);
  return (
    <label className="flex items-center gap-2 text-sm">
      <span className="text-muted-foreground">{label}</span>
      <Select
        className="h-9 min-w-40"
        value={selected?.id ?? ""}
        data-testid="track-select"
        onChange={(e) => {
          const t = tracks.find((x) => x.id === e.target.value);
          router.replace(t && !t.is_default ? `${pathname}?track=${t.id}` : pathname, { scroll: false });
        }}
      >
        {tracks.map((t) => <option key={t.id} value={t.id}>{t.name}{t.is_default ? "" : ` · ${TRACK_KIND_LABEL[t.kind].toLowerCase()}`}</option>)}
      </Select>
    </label>
  );
}

export function PaletteStrip({ palette, className }: { palette: { hex: string; weight?: number }[]; className?: string }) {
  if (palette.length === 0) return <div className={cn("h-5 rounded-sm bg-muted", className)} aria-label="No colours" />;
  return (
    <div className={cn("flex h-5 overflow-hidden rounded-sm", className)} role="img" aria-label={`Palette: ${palette.map((p) => p.hex.toUpperCase()).join(", ")}`} data-testid="palette-strip">
      {palette.map((p) => <span key={p.hex} title={p.hex.toUpperCase()} style={{ background: p.hex, flexGrow: Math.max(0.08, p.weight ?? 1) }} />)}
    </div>
  );
}

export const pct = (n: number) => `${Math.round(n * 100)}%`;
