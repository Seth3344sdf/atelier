"use client";
import { useInfiniteQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { Download, ScrollText } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState, ErrorState, Input, Label, PageHeader, Select, Skeleton } from "@/components/ui/primitives";
import { ApiError, apiFetch } from "@/lib/utils";
import { useWorkspace } from "@/components/shell/workspace-context";

interface Entry { id: number; action: string; label: string; actor: string; target_type: string | null; target_id: string | null; meta: Record<string, unknown>; created_at: string }
interface Page { entries: Entry[]; next_before: number | null; actions: string[] }

function detail(meta: Record<string, unknown>): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(meta ?? {})) {
    if (v === null || v === undefined || v === "" || typeof v === "object") continue;
    parts.push(`${k.replace(/_/g, " ")}: ${String(v)}`);
    if (parts.length === 3) break;
  }
  return parts.join(" · ");
}

/** The workspace activity log: who did what and when, with filters and a CSV download. Owners and administrators. */
export function ActivityView() {
  const ws = useWorkspace();
  const [action, setAction] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const params = new URLSearchParams({ workspace_id: ws.id });
  if (action) params.set("action", action);
  if (from) params.set("from", from);
  if (to) params.set("to", to);
  const q = useInfiniteQuery({
    queryKey: ["activity", ws.id, action, from, to],
    initialPageParam: 0,
    queryFn: ({ pageParam }) => apiFetch<Page>(`/api/agency/activity?${params.toString()}&limit=50${pageParam ? `&before=${pageParam}` : ""}`),
    getNextPageParam: (last) => last.next_before ?? undefined,
    retry: false,
  });
  const forbidden = q.error instanceof ApiError && q.error.status === 403;
  const entries = q.data?.pages.flatMap((p) => p.entries) ?? [];
  const actions = q.data?.pages[0]?.actions ?? [];
  const filtered = Boolean(action || from || to);
  return (
    <div className="mx-auto max-w-5xl px-5 py-8 md:px-8">
      <PageHeader title="Activity" description="Who did what in this workspace, and when. Kept for accountability; it holds no image content."
        actions={!forbidden && <Button variant="outline" asChild><a href={`/api/agency/activity?${params.toString()}&format=csv`} download data-testid="activity-csv"><Download /> Download CSV</a></Button>} />
      {forbidden ? (
        <EmptyState icon={<ScrollText />} title="For owners and administrators" description="The activity log is only shown to the people who run the workspace." action={<Button asChild variant="outline"><Link href={`/w/${ws.slug}`}>Back to home</Link></Button>} />
      ) : (
        <>
          <div className="mb-5 flex flex-wrap items-end gap-3">
            <div className="grid gap-1.5"><Label htmlFor="act-action">Action</Label>
              <Select id="act-action" value={action} onChange={(e) => setAction(e.target.value)} className="max-w-64" data-testid="activity-action"><option value="">Everything</option>{actions.map((a) => <option key={a} value={a}>{a}</option>)}</Select></div>
            <div className="grid gap-1.5"><Label htmlFor="act-from">From</Label><Input id="act-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="w-40" /></div>
            <div className="grid gap-1.5"><Label htmlFor="act-to">To</Label><Input id="act-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} className="w-40" /></div>
          </div>
          {q.isLoading ? <div className="grid gap-2">{Array.from({ length: 8 }, (_, i) => <Skeleton key={i} className="h-12" />)}</div>
            : q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} />
            : entries.length === 0 ? <EmptyState icon={<ScrollText />} title={filtered ? "Nothing matches these filters" : "No activity yet"} description={filtered ? "Widen the dates or choose “Everything”." : "Actions appear here as people work in the workspace."} />
            : (
              <>
                <div className="overflow-x-auto rounded-lg border border-border bg-white">
                  <table className="w-full min-w-[640px] text-left text-sm" data-testid="activity-table">
                    <thead className="text-xs text-muted-foreground"><tr><th className="px-4 py-2.5 font-normal">When</th><th className="px-4 py-2.5 font-normal">Who</th><th className="px-4 py-2.5 font-normal">What</th><th className="px-4 py-2.5 font-normal">Details</th></tr></thead>
                    <tbody>
                      {entries.map((e) => (
                        <tr key={e.id} className="border-t border-border align-top" data-testid="activity-row">
                          <td className="whitespace-nowrap px-4 py-2.5 text-muted-foreground">{new Date(e.created_at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</td>
                          <td className="px-4 py-2.5">{e.actor}</td>
                          <td className="px-4 py-2.5">{e.label}</td>
                          <td className="px-4 py-2.5 text-xs text-muted-foreground">{detail(e.meta)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {q.hasNextPage && <div className="mt-4 flex justify-center"><Button variant="outline" onClick={() => q.fetchNextPage()} loading={q.isFetchingNextPage} data-testid="activity-more">Show older</Button></div>}
              </>
            )}
        </>
      )}
    </div>
  );
}
