"use client";
import { useState } from "react";
import { ScanSearch } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/primitives";
import { apiFetch, cn } from "@/lib/utils";
import { useWorkspace } from "@/components/shell/workspace-context";
import { CHECK_DIMENSIONS, CHECK_DIMENSION_LABEL, PASS_SCORE, REVIEW_SCORE, VERDICT_LABEL, type ImageCheck } from "@/lib/agency/consistency-model";

interface Result {
  id: string;
  source: "claude" | "local";
  checks: ImageCheck[];
  summary: { pass: number; review: number; off_brand: number; average: number | null };
  basis: string;
  created_at: string;
}

const DEFECT_LABEL: Record<string, string> = {
  stray_text: "Stray text", interface_or_frame: "Interface or frame", watermark_or_logo: "Watermark or logo", artifacts: "Artefacts",
  off_brief: "Off brief", off_palette: "Off palette", cluttered: "Cluttered",
};
export const MAX_CHECK = 12;

/**
 * "Check consistency" for a selection of images: a verdict and a score per image, with the score
 * for palette, light, composition and finish, the reasons, and what to change. Says which engine
 * answered, and never shows a dimension the basic check did not measure as a number.
 */
export function ConsistencyPanel({ assetIds, thumbs, campaignId, editor }: { assetIds: string[]; thumbs: Map<string, string>; campaignId?: string; editor: boolean }) {
  const ws = useWorkspace();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState<string | null>(null);
  const ids = assetIds.slice(0, MAX_CHECK);

  async function run() {
    setBusy(true);
    setError(null);
    try {
      setResult(await apiFetch<Result>("/api/agency/consistency", { method: "POST", body: JSON.stringify({ workspace_id: ws.id, asset_ids: ids, campaign_id: campaignId ?? null }) }));
    } catch (e) {
      setError(e instanceof Error ? e.message : "The check could not run");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label="Brand consistency" className="mb-10" data-testid="consistency-panel">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-serif text-[22px] leading-tight">Brand consistency</h2>
          <p className="text-sm text-muted-foreground">
            {ids.length === 0 ? "Pick favourites to check them against the brand." : `Checks ${ids.length} favourite${ids.length === 1 ? "" : "s"} against your brand rules and taste profile. Free: no credits.`}
            {assetIds.length > MAX_CHECK ? ` Only the first ${MAX_CHECK} are checked at once.` : ""}
          </p>
        </div>
        {editor && <Button variant="outline" onClick={run} loading={busy} disabled={ids.length === 0} data-testid="check-consistency"><ScanSearch /> {result ? "Check again" : "Check consistency"}</Button>}
      </div>
      {busy && <p className="mt-3 text-sm text-muted-foreground" role="status">Reading the images against the brand. This takes up to a minute.</p>}
      {error && <p role="alert" className="mt-3 rounded-md border border-danger/25 bg-danger/5 p-3 text-sm text-danger" data-testid="consistency-error">{error} <button className="underline" onClick={run}>Try again</button></p>}
      {result && (
        <div className="mt-4" data-testid="consistency-result">
          <p className="mb-4 flex flex-wrap items-center gap-2 text-sm">
            <Badge tone={result.source === "claude" ? "accent" : "default"} data-testid="consistency-source">{result.source === "claude" ? "Reviewed by Claude" : "Basic check"}</Badge>
            <span className="text-muted-foreground">
              {result.summary.pass} on brand, {result.summary.review} need a look, {result.summary.off_brand} off brand.
              {result.source === "local" ? " The basic check measures palette and similarity to your reference images only; light, composition and finish are not measured." : ""}
              {result.basis ? ` Compared with: ${result.basis}.` : ""}
            </span>
          </p>
          <ul className="grid gap-3 lg:grid-cols-2">
            {result.checks.map((c) => (
              <li key={c.asset_id} className="flex gap-4 rounded-lg border border-border bg-white p-4" data-testid="consistency-item" data-verdict={c.verdict}>
                {thumbs.get(c.asset_id) ? <img src={thumbs.get(c.asset_id)} alt="" className="h-28 w-[90px] shrink-0 rounded-md object-cover" /> : <span className="h-28 w-[90px] shrink-0 rounded-md bg-muted" />}
                <div className="min-w-0 flex-1 text-sm">
                  <p className="flex flex-wrap items-center gap-2">
                    <Badge tone={c.verdict === "pass" ? "success" : c.verdict === "review" ? "warning" : "danger"} data-testid="consistency-verdict">{VERDICT_LABEL[c.verdict]}</Badge>
                    <span className="font-mono text-[13px]" data-testid="consistency-score">{c.score}/100</span>
                  </p>
                  <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2">
                    {CHECK_DIMENSIONS.map((d) => {
                      const s = c.dimensions[d];
                      return (
                        <div key={d} title={s.note}>
                          <dt className="flex justify-between text-xs text-muted-foreground"><span>{CHECK_DIMENSION_LABEL[d]}</span><span className="font-mono">{s.score === null ? "not measured" : s.score}</span></dt>
                          <dd className="mt-1 h-1 overflow-hidden rounded-full bg-muted">
                            {s.score !== null && <span className={cn("block h-full rounded-full", s.score >= PASS_SCORE ? "bg-success" : s.score >= REVIEW_SCORE ? "bg-warning" : "bg-danger")} style={{ width: `${s.score}%` }} />}
                          </dd>
                        </div>
                      );
                    })}
                  </dl>
                  {c.defects.length > 0 && <p className="mt-3 flex flex-wrap gap-1">{c.defects.map((d) => <Badge key={d} tone="warning">{DEFECT_LABEL[d] ?? d}</Badge>)}</p>}
                  <ul className="mt-3 grid gap-1 text-muted-foreground" data-testid="consistency-reasons">{c.reasons.map((r, i) => <li key={i}>{r}</li>)}</ul>
                  {c.changes.length > 0 && (
                    <div className="mt-3">
                      <p className="eyebrow text-muted-foreground">What to change</p>
                      <ul className="mt-1 grid gap-1" data-testid="consistency-changes">{c.changes.map((r, i) => <li key={i}>{r}</li>)}</ul>
                    </div>
                  )}
                </div>
              </li>
            ))}
          </ul>
          <p className="mt-3 text-xs text-muted-foreground">{PASS_SCORE} and above is on brand, {REVIEW_SCORE} to {PASS_SCORE - 1} needs a look, below {REVIEW_SCORE} is off brand. A missing mandatory colour needs a look whatever the score; a prohibited colour is off brand.</p>
        </div>
      )}
    </section>
  );
}
