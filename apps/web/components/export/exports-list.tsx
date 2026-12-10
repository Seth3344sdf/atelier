"use client";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { Download, PackageOpen } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge, Card, EmptyState, ErrorState, PageHeader, Skeleton } from "@/components/ui/primitives";
import { apiFetch, formatDate } from "@/lib/utils";
import { useWorkspace } from "@/components/shell/workspace-context";
import type { ExportView } from "./export-dialog";

export function ExportsList() {
  const ws = useWorkspace();
  const q = useQuery({
    queryKey: ["exports", ws.id],
    queryFn: () => apiFetch<{ exports: ExportView[] }>(`/api/exports?workspace_id=${ws.id}`),
    refetchInterval: (s) => (s.state.data?.exports.some((e) => e.status === "queued" || e.status === "running") ? 2000 : false),
  });
  return (
    <div className="p-8">
      <PageHeader title="Exports" description="ZIPs of your images resized for every channel. Download links are signed and expire after an hour — reopen this page for a fresh one." />
      {q.isLoading ? (
        <div className="grid gap-3">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-16" />)}</div>
      ) : q.error ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : !q.data?.exports.length ? (
        <EmptyState icon={<PackageOpen className="size-8" />} title="No exports yet" description="Select images in the Library or open one in Studio and choose Export. Campaigns export everything at once."
          action={<Button asChild variant="outline"><Link href={`/w/${ws.slug}/library`}>Go to Library</Link></Button>} />
      ) : (
        <div className="grid gap-2" data-testid="exports-list">
          {q.data.exports.map((e) => {
            const visible = e.files.filter((f) => f.subject_visible).length;
            return (
              <Card key={e.id} className="flex flex-wrap items-center justify-between gap-3 p-4">
                <div>
                  <p className="font-medium">{e.file_name ?? e.options.campaign_name ?? "Export"}</p>
                  <p className="text-xs text-muted-foreground">
                    {formatDate(e.created_at)} · {e.asset_ids.length} image{e.asset_ids.length === 1 ? "" : "s"} × {e.presets.length} size{e.presets.length === 1 ? "" : "s"}
                    {e.status === "done" && ` · subject visible in ${visible}/${e.files.length}`}
                    {e.campaign_id && <> · <Link className="underline" href={`/w/${ws.slug}/campaigns/${e.campaign_id}`}>campaign</Link></>}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <Badge tone={e.status === "done" ? "success" : e.status === "failed" ? "danger" : "default"}>{e.status}</Badge>
                  {e.download_url && <Button size="sm" asChild><a href={e.download_url} download={e.file_name ?? undefined}><Download /> Download</a></Button>}
                </div>
                {e.status === "failed" && e.error && <p className="w-full text-xs text-danger">{e.error}</p>}
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
