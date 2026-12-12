"use client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { FileUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge, Card, ErrorState, Input, Label, PageHeader, Select, Skeleton } from "@/components/ui/primitives";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { toast } from "@/components/ui/toast";
import { apiFetch, formatDate } from "@/lib/utils";
import { useWorkspace, canEdit } from "@/components/shell/workspace-context";
import { FIELD_LABEL, FIELDS, PLATFORM_LABEL, PLATFORMS, type Field, type Mapping, type Platform } from "@/lib/performance/detect";
import { fmtInt, fmtMoney } from "@/lib/performance/metrics";
import { PerformanceNav } from "./nav";
import type { ConnectionView, ImportPreview } from "./types";

const MAX_BYTES = 8_000_000;
interface Result { rows_imported: number; rows_skipped: number; creatives: number; creatives_new: number; linked: number; attributed_to_ads: number; platform: Platform; warnings: string[] }
interface HistoryRow { id: string; platform: string; source: string; file_name: string | null; rows_imported: number; rows_skipped: number; creatives_touched: number; creatives_linked: number; created_at: string }

export function ImportView() {
  const ws = useWorkspace();
  const qc = useQueryClient();
  const editor = canEdit(ws);
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<{ name: string; csv: string } | null>(null);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [platform, setPlatform] = useState<Platform | null>(null);
  const [mapping, setMapping] = useState<Mapping | null>(null);
  const [busy, setBusy] = useState<"preview" | "import" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const history = useQuery({ queryKey: ["performance-imports", ws.id], queryFn: () => apiFetch<{ imports: HistoryRow[] }>(`/api/performance/import?workspace_id=${ws.id}`) });

  async function runPreview(f: { name: string; csv: string }, p: Platform | null, m: Mapping | null) {
    setBusy("preview");
    setError(null);
    try {
      const r = await apiFetch<ImportPreview>("/api/performance/import/preview", { method: "POST", body: JSON.stringify({ workspace_id: ws.id, file_name: f.name, csv: f.csv, ...(p ? { platform: p } : {}), ...(m ? { mapping: m } : {}) }) });
      setPreview(r);
      setPlatform(r.platform);
      setMapping(r.mapping);
    } catch (e) {
      setPreview(null);
      setError(e instanceof Error ? e.message : "Could not read this file");
    } finally {
      setBusy(null);
    }
  }
  async function choose(f: File | undefined) {
    if (!f) return;
    setResult(null);
    if (f.size > MAX_BYTES) return void setError("This file is larger than 8 MB. Export a shorter date range.");
    const csv = await f.text();
    const next = { name: f.name, csv };
    setFile(next);
    await runPreview(next, null, null);
  }
  // A file chosen before the page became interactive fires no change event: pick it up once.
  useEffect(() => {
    void choose(input.current?.files?.[0]);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  async function commit() {
    if (!file || !preview) return;
    setBusy("import");
    setError(null);
    try {
      const r = await apiFetch<Result>("/api/performance/import", { method: "POST", body: JSON.stringify({ workspace_id: ws.id, file_name: file.name, csv: file.csv, platform, mapping }) });
      setResult(r);
      setFile(null);
      setPreview(null);
      if (input.current) input.current.value = "";
      void qc.invalidateQueries({ queryKey: ["performance", ws.id] });
      void history.refetch();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Import failed");
    } finally {
      setBusy(null);
    }
  }
  const remap = (field: Field, header: string) => {
    if (!file || !mapping) return;
    const next: Mapping = { ...mapping };
    if (header) next[field] = header;
    else delete next[field];
    void runPreview(file, platform, next);
  };

  return (
    <div className="p-8">
      <PageHeader title="Import results" description="Bring in what your ads did. A CSV export is enough: no keys, no account connection, and the file is read only by this workspace." />
      <PerformanceNav />
      <div className="grid gap-8 xl:grid-cols-[1fr_360px]">
        <div className="grid content-start gap-6">
          <Card className="p-6">
            <h2 className="font-serif text-[22px] leading-tight">CSV export</h2>
            <p className="mt-1 text-sm leading-relaxed text-muted-foreground">Export at ad level with a daily breakdown from Meta Ads Manager, TikTok Ads Manager or Google Ads, or a sales report from Shopify. Atelier recognises the columns; you can correct the mapping before anything is saved. Importing the same file twice changes nothing.</p>
            {editor ? (
              <div className="mt-4 flex flex-wrap items-center gap-3">
                <input ref={input} id="perf-file" type="file" accept=".csv,text/csv,text/plain" className="sr-only" data-testid="csv-file" onChange={(e) => void choose(e.target.files?.[0])} />
                <Button onClick={() => input.current?.click()} loading={busy === "preview" && !preview}><FileUp /> Choose a CSV file</Button>
                <Label htmlFor="perf-file" className="sr-only">CSV file</Label>
                {file && <span className="text-sm text-muted-foreground" data-testid="file-name">{file.name}</span>}
              </div>
            ) : (
              <p className="mt-4 text-sm text-muted-foreground">Viewers cannot import. Ask an editor or the owner.</p>
            )}
            <p className="mt-4 text-sm text-muted-foreground">Try it with a sample: <a className="underline underline-offset-4" href="/samples/meta-ads-sample.csv" download data-testid="sample-meta">Meta Ads export</a> · <a className="underline underline-offset-4" href="/samples/generic-sample.csv" download data-testid="sample-generic">generic format with audiences</a></p>
            {error && <p role="alert" className="mt-4 rounded-md border border-danger/25 bg-danger/5 p-3 text-sm text-danger" data-testid="import-error">{error}</p>}
          </Card>

          {result && (
            <Card className="p-6" data-testid="import-result">
              <h2 className="font-serif text-[22px] leading-tight">Imported</h2>
              <p className="mt-2 text-sm leading-relaxed">{fmtInt(result.rows_imported)} daily rows for {result.creatives} creative{result.creatives === 1 ? "" : "s"} ({result.creatives_new} new) from {PLATFORM_LABEL[result.platform]}.{result.rows_skipped ? ` ${result.rows_skipped} rows were skipped.` : ""}</p>
              <p className="mt-1 text-sm leading-relaxed text-muted-foreground">{result.linked} matched to library images automatically.{result.attributed_to_ads ? ` ${result.attributed_to_ads} sales rows were attached to existing ads.` : ""} Link the rest by hand on the overview.</p>
              <Button asChild className="mt-4"><Link href={`/w/${ws.slug}/performance`} data-testid="view-results">View results</Link></Button>
            </Card>
          )}

          {preview && file && (
            <Card className="p-6" data-testid="import-preview">
              <div className="flex flex-wrap items-center gap-3">
                <h2 className="font-serif text-[22px] leading-tight">Preview</h2>
                <Badge tone={preview.detected.confidence === "high" ? "success" : "default"} data-testid="detected-platform">{preview.detected.confidence === "high" ? `Recognised: ${preview.detected.label}` : "Format not recognised: check the columns"}</Badge>
                <div className="ml-auto flex items-center gap-2">
                  <Label htmlFor="perf-platform" className="text-sm font-normal text-muted-foreground">Read as</Label>
                  <Select id="perf-platform" value={platform ?? preview.platform} data-testid="platform-select" onChange={(e) => void runPreview(file, e.target.value as Platform, null)}>
                    {PLATFORMS.map((p) => <option key={p} value={p}>{PLATFORM_LABEL[p]}</option>)}
                  </Select>
                </div>
              </div>

              {preview.summary && (
                <p className="mt-3 text-sm leading-relaxed" data-testid="preview-summary">
                  {fmtInt(preview.summary.rows_ready)} daily rows for {preview.summary.creatives} creatives, {preview.summary.first_day} to {preview.summary.last_day}.
                  {" "}{preview.platform === "shopify" ? `${fmtMoney(preview.summary.revenue)} revenue from ${fmtInt(preview.summary.conversions)} orders.` : `${fmtMoney(preview.summary.spend)} spend, ${fmtInt(preview.summary.impressions)} impressions.`}
                  {preview.summary.rows_skipped > 0 && ` ${preview.summary.rows_skipped} rows cannot be read and will be skipped.`}
                </p>
              )}
              {preview.missing.length > 0 && <p role="alert" className="mt-3 text-sm text-warning" data-testid="missing-columns">Choose a column for: {preview.missing.map((f) => FIELD_LABEL[f]).join(", ")}.</p>}
              {preview.warnings.map((w) => <p key={w} className="mt-2 text-sm text-muted-foreground" data-testid="import-warning">{w}</p>)}

              <h3 className="eyebrow mt-6 text-muted-foreground">Column mapping</h3>
              <div className="mt-2 grid gap-x-6 gap-y-2 sm:grid-cols-2" data-testid="mapping">
                {FIELDS.map((f) => (
                  <div key={f} className="flex items-center justify-between gap-3">
                    <Label htmlFor={`map-${f}`} className="text-sm font-normal">{FIELD_LABEL[f]}</Label>
                    <Select id={`map-${f}`} className="w-52" value={mapping?.[f] ?? ""} onChange={(e) => remap(f, e.target.value)} data-testid={`map-${f}`} disabled={busy !== null}>
                      <option value="">Not in this file</option>
                      {preview.headers.map((h) => <option key={h} value={h}>{h}</option>)}
                    </Select>
                  </div>
                ))}
              </div>

              {preview.sample.length > 0 && (
                <>
                  <h3 className="eyebrow mt-6 text-muted-foreground">First rows as they will be stored</h3>
                  <div className="mt-2 overflow-x-auto rounded-md border border-border">
                    <table className="w-full min-w-[720px] text-xs tabular-nums" data-testid="preview-rows">
                      <thead className="border-b border-border text-muted-foreground"><tr>{["Day", "Creative", "Audience", "Spend", "Impr.", "Clicks", "Conv.", "Revenue", "New cust."].map((h) => <th key={h} scope="col" className="px-2 py-1.5 text-left font-normal">{h}</th>)}</tr></thead>
                      <tbody>
                        {preview.sample.map((r, i) => (
                          <tr key={i} className="border-b border-border last:border-0"><td className="px-2 py-1.5">{r.day}</td><td className="max-w-56 truncate px-2 py-1.5">{r.name}</td><td className="px-2 py-1.5">{r.audience || "-"}</td><td className="px-2 py-1.5">{r.spend.toFixed(2)}</td><td className="px-2 py-1.5">{r.impressions}</td><td className="px-2 py-1.5">{r.clicks}</td><td className="px-2 py-1.5">{r.conversions}</td><td className="px-2 py-1.5">{r.revenue === null ? "n/a" : r.revenue.toFixed(2)}</td><td className="px-2 py-1.5">{r.new_customers === null ? "n/a" : r.new_customers}</td></tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
              {preview.skipped.length > 0 && (
                <details className="mt-4 text-sm"><summary className="cursor-pointer text-muted-foreground">Skipped rows ({preview.summary?.rows_skipped})</summary>
                  <ul className="mt-2 grid gap-1 text-xs text-muted-foreground">{preview.skipped.map((s) => <li key={s.line}>Line {s.line}: {s.reason}</li>)}</ul></details>
              )}
              <div className="mt-6 flex items-center gap-3">
                <Button onClick={commit} disabled={!preview.ready} loading={busy === "import"} data-testid="confirm-import">Import {preview.summary ? fmtInt(preview.summary.rows_ready) : ""} rows</Button>
                <Button variant="ghost" onClick={() => { setFile(null); setPreview(null); if (input.current) input.current.value = ""; }}>Cancel</Button>
              </div>
            </Card>
          )}

          <Card className="p-6">
            <h2 className="font-serif text-[22px] leading-tight">Generic format</h2>
            <p className="mt-1 text-sm leading-relaxed text-muted-foreground">For any other source, a CSV with one row per ad per day and these column names. Only the first four are required.</p>
            <p className="mt-3 break-words font-mono text-xs leading-relaxed" data-testid="generic-format">date, ad_name (or ad_id), spend, impressions, clicks, conversions, revenue, new_customers, frequency, campaign, ad_set, audience, file_name, currency</p>
            <p className="mt-3 text-sm leading-relaxed text-muted-foreground">Ads are matched to library images when the ad name or <span className="font-mono text-xs">file_name</span> equals the image&apos;s original file name, or contains an Atelier id such as <span className="font-mono text-xs">atl-3f2a9c1e</span> (shown on each image&apos;s creative page).</p>
          </Card>

          <section aria-label="Import history">
            <h2 className="mb-3 font-serif text-[22px] leading-tight">History</h2>
            {history.isLoading ? <Skeleton className="h-20" /> : history.error ? <ErrorState error={history.error} onRetry={() => history.refetch()} /> : history.data!.imports.length === 0 ? (
              <p className="text-sm text-muted-foreground" data-testid="history-empty">Nothing imported yet.</p>
            ) : (
              <ul className="divide-y divide-border rounded-lg border border-border bg-white text-sm" data-testid="import-history">
                {history.data!.imports.map((h) => (
                  <li key={h.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                    <span>{h.file_name ?? (h.source === "api" ? "Synced from the platform" : "CSV")} <span className="text-muted-foreground">· {PLATFORM_LABEL[h.platform as Platform] ?? h.platform}</span></span>
                    <span className="text-xs tabular-nums text-muted-foreground">{fmtInt(h.rows_imported)} rows · {h.creatives_touched} creatives · {h.creatives_linked} linked · {formatDate(h.created_at)}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
        <Integrations />
      </div>
    </div>
  );
}

function Integrations() {
  const ws = useWorkspace();
  const params = useSearchParams();
  const owner = ws.role === "owner";
  const editor = canEdit(ws);
  const q = useQuery({ queryKey: ["performance-integrations", ws.id], queryFn: () => apiFetch<{ integrations: ConnectionView[] }>(`/api/performance/integrations?workspace_id=${ws.id}`) });
  const qc = useQueryClient();
  const [shop, setShop] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [products, setProducts] = useState(false);
  const synced = useRef(new Set<string>());

  useEffect(() => {
    const result = params.get("result");
    const platform = params.get("connect");
    if (!result || !platform) return;
    if (result === "connected") toast.success("Connected. Syncing the last 30 days.");
    else if (result === "cancelled") toast.info("Connection cancelled. Nothing was changed.");
    else toast.error("The connection did not complete. Try again, or import a CSV.");
  }, [params]);

  async function sync(platform: string, quiet = false) {
    setBusy(platform);
    try {
      const r = await apiFetch<{ rows: number; creatives: number; linked: number }>(`/api/performance/integrations/${platform}/sync`, { method: "POST", body: JSON.stringify({ workspace_id: ws.id }) });
      if (!quiet) toast.success(`Synced ${r.rows} daily rows for ${r.creatives} creatives`);
      void qc.invalidateQueries({ queryKey: ["performance", ws.id] });
    } catch (e) {
      if (!quiet) toast.error(e);
    } finally {
      setBusy(null);
      void q.refetch();
    }
  }
  // Daily sync without a scheduler: when an editor opens this page and the last sync is over a day old, sync once.
  useEffect(() => {
    if (!editor) return;
    for (const i of q.data?.integrations ?? []) {
      if (i.configured && i.connection?.stale && i.connection.status !== "error" && !synced.current.has(i.platform)) {
        synced.current.add(i.platform);
        void sync(i.platform, true);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q.data, editor]);

  async function connect(platform: string, manage = false) {
    setBusy(platform);
    try {
      const extra = `${platform === "shopify" ? `&shop=${encodeURIComponent(shop)}` : ""}${manage ? "&manage=1" : ""}`;
      const r = await apiFetch<{ url: string }>(`/api/performance/integrations/${platform}/connect?workspace_id=${ws.id}${extra}`);
      window.location.assign(r.url);
    } catch (e) {
      toast.error(e);
      setBusy(null);
    }
  }
  async function disconnect(platform: string) {
    setBusy(platform);
    try {
      await apiFetch(`/api/performance/integrations/${platform}/sync?workspace_id=${ws.id}`, { method: "DELETE" });
      toast.info("Disconnected. Imported results are kept.");
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(null);
      void q.refetch();
    }
  }

  return (
    <aside aria-label="Connections" className="grid content-start gap-4">
      <h2 className="font-serif text-[22px] leading-tight">Connections</h2>
      <p className="-mt-2 text-sm leading-relaxed text-muted-foreground">Optional. A connection reads results every day so you do not have to export. Atelier never spends from an ad account.</p>
      {q.isLoading ? [0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-28" />) : q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : q.data!.integrations.map((i) => (
        <Card key={i.platform} className="p-4" data-testid={`integration-${i.platform}`}>
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-medium">{i.label}</h3>
            <Badge tone={i.connection ? (i.connection.status === "error" ? "danger" : "success") : "default"} data-testid="integration-status">{!i.configured ? "Not configured" : i.connection ? (i.connection.status === "error" ? "Needs attention" : "Connected") : "Not connected"}</Badge>
          </div>
          {!i.configured ? (
            <p className="mt-2 text-xs leading-relaxed text-muted-foreground">This server has no {i.label} app keys ({i.env_keys.join(", ")}). Use the CSV import on this page instead: it gives the same results.</p>
          ) : i.connection ? (
            <>
              <p className="mt-2 text-xs leading-relaxed text-muted-foreground">{i.connection.accounts.map((a) => a.name).join(", ") || i.connection.shop_domain} · {i.connection.last_synced_at ? `last synced ${formatDate(i.connection.last_synced_at)}` : "not synced yet"}</p>
              {i.connection.last_error && <p role="alert" className="mt-1 text-xs text-danger">{i.connection.last_error}</p>}
              <div className="mt-3 flex flex-wrap gap-2">
                {editor && <Button size="sm" variant="outline" loading={busy === i.platform} onClick={() => sync(i.platform)}>Sync now</Button>}
                {editor && i.platform === "shopify" && <Button size="sm" variant="outline" onClick={() => setProducts(true)}>Import product images</Button>}
                {owner && i.platform === "meta" && !i.connection.can_launch && <Button size="sm" variant="ghost" onClick={() => connect("meta", true)}>Allow launching tests</Button>}
                {owner && <Button size="sm" variant="ghost" onClick={() => disconnect(i.platform)}>Disconnect</Button>}
              </div>
            </>
          ) : (
            <>
              <p className="mt-2 text-xs leading-relaxed text-muted-foreground">{i.access}</p>
              {i.platform === "shopify" && owner && <div className="mt-2"><Label htmlFor="shop-domain" className="sr-only">Shop address</Label><Input id="shop-domain" placeholder="my-shop.myshopify.com" value={shop} onChange={(e) => setShop(e.target.value)} /></div>}
              {owner ? <Button size="sm" className="mt-3" loading={busy === i.platform} onClick={() => connect(i.platform)}>Connect</Button> : <p className="mt-2 text-xs text-muted-foreground">Only the workspace owner can connect an account.</p>}
            </>
          )}
        </Card>
      ))}
      {products && <ShopifyImages onClose={() => setProducts(false)} />}
    </aside>
  );
}

/** Pick product images from the connected shop and confirm they are yours before anything is imported. */
function ShopifyImages({ onClose }: { onClose: () => void }) {
  const ws = useWorkspace();
  const q = useQuery({ queryKey: ["shopify-images", ws.id], queryFn: () => apiFetch<{ images: { product: string; src: string }[] }>(`/api/performance/integrations/shopify-images?workspace_id=${ws.id}`) });
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  async function run() {
    setBusy(true);
    try {
      const r = await apiFetch<{ imported: number; duplicates: number; failed: number }>("/api/performance/integrations/shopify-images", { method: "POST", body: JSON.stringify({ workspace_id: ws.id, urls: [...picked], confirm_ownership: true }) });
      toast.success(`Imported ${r.imported} product image${r.imported === 1 ? "" : "s"}${r.duplicates ? `, ${r.duplicates} already in your library` : ""}${r.failed ? `, ${r.failed} failed` : ""}`);
      onClose();
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title="Import product images" description="Choose the images to add to your library as brand-owned product photos. Nothing is imported until you confirm." wide>
        {q.isLoading ? <Skeleton className="h-40" /> : q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : q.data!.images.length === 0 ? <p className="text-sm text-muted-foreground">This shop has no product images.</p> : (
          <ul className="grid max-h-[50vh] grid-cols-4 gap-2 overflow-y-auto md:grid-cols-6">
            {q.data!.images.map((i) => (
              <li key={i.src}><label className="block cursor-pointer"><input type="checkbox" className="sr-only peer" checked={picked.has(i.src)} onChange={(e) => setPicked((s) => { const n = new Set(s); if (e.target.checked) n.add(i.src); else n.delete(i.src); return n; })} />
                <img src={i.src} alt={i.product} referrerPolicy="no-referrer" className="aspect-square w-full rounded-md border border-border object-cover peer-checked:border-ink peer-checked:ring-2 peer-checked:ring-ink peer-focus-visible:outline" /></label></li>
            ))}
          </ul>
        )}
        <label className="mt-4 flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} /> These are our own product photos and we have the right to use them.</label>
        <div className="mt-4 flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button disabled={!confirm || picked.size === 0 || picked.size > 50} loading={busy} onClick={run}>Import {picked.size || ""} image{picked.size === 1 ? "" : "s"}</Button></div>
      </DialogContent>
    </Dialog>
  );
}
