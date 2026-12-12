"use client";
/** E5: at most three suggestions in the export dialog. Advice only: the export button never waits for it. */
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { apiFetch } from "@/lib/utils";
import { useWorkspace } from "@/components/shell/workspace-context";
import type { ExportCheck, ExportSuggestion } from "@/lib/director/analysis";

export interface ExportSettings {
  assetIds: string[];
  presets: string[];
  fit: "smart" | "crop" | "expand";
  overlay: { logo: boolean; logo_position: string; text?: string; text_position: string } | null;
}

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

export function ExportCheckPanel({ settings, onFix }: { settings: ExportSettings; onFix: (fix: NonNullable<ExportSuggestion["fix"]>) => void }) {
  const ws = useWorkspace();
  const key = useDebounced(JSON.stringify(settings), 500);
  const s = JSON.parse(key) as ExportSettings;
  const q = useQuery({
    queryKey: ["export-check", ws.id, key],
    queryFn: () => apiFetch<ExportCheck>("/api/director/export-check", { method: "POST", body: JSON.stringify({ workspace_id: ws.id, asset_ids: s.assetIds, presets: s.presets, fit: s.fit, overlay: s.overlay }) }),
    enabled: s.assetIds.length > 0 && s.presets.length > 0,
    staleTime: 30_000,
    retry: false,
  });
  if (s.presets.length === 0) return null;
  return (
    <section className="rounded-md border border-border p-3 text-sm" aria-label="Before you export" aria-live="polite" data-testid="export-check">
      <p className="eyebrow text-muted-foreground">Before you export</p>
      {q.isLoading ? (
        <p className="mt-1.5 text-muted-foreground" data-testid="export-check-loading">Checking crops, the headline and brand match…</p>
      ) : q.error ? (
        <p className="mt-1.5 text-muted-foreground" data-testid="export-check-error">The check could not run. You can still export.</p>
      ) : q.data && q.data.suggestions.length === 0 ? (
        <p className="mt-1.5" data-testid="export-check-clear">Nothing to flag in {q.data.checked.files} file{q.data.checked.files === 1 ? "" : "s"}. {q.data.note}</p>
      ) : q.data && (
        <>
          <ul className="mt-2 grid gap-2.5">
            {q.data.suggestions.map((x) => (
              <li key={x.title} data-testid="export-suggestion" data-kind={x.kind}>
                <p className="font-medium">{x.title}</p>
                <p className="text-muted-foreground">{x.detail}</p>
                {x.fix && <button type="button" className="mt-0.5 font-medium underline underline-offset-2" onClick={() => onFix(x.fix!)} data-testid="export-fix">{x.fix.label}</button>}
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-muted-foreground">Suggestions only. The export runs either way. {q.data.note}</p>
        </>
      )}
    </section>
  );
}
