"use client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ExternalLink, ShieldAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge, Card, EmptyState, ErrorState, PageHeader, Skeleton, Textarea } from "@/components/ui/primitives";
import { toast } from "@/components/ui/toast";
import { apiFetch, cn, formatDate } from "@/lib/utils";

interface Notice {
  id: string;
  status: "received" | "actioned" | "rejected";
  complainant_name: string;
  complainant_email: string;
  work_description: string;
  infringing_url: string;
  signature: string;
  admin_notes: string | null;
  created_at: string;
  resolved_at: string | null;
  candidates: { id: string; thumb_url: string; status: string; source_url: string | null; workspace: string | null; saver: string | null; saver_strikes: number }[];
}

const FILTERS = [
  { id: "received", label: "Open" },
  { id: "actioned", label: "Actioned" },
  { id: "rejected", label: "Rejected" },
  { id: "", label: "All" },
];

export function Takedowns() {
  const [status, setStatus] = useState("received");
  const q = useQuery({
    queryKey: ["admin-takedowns", status],
    queryFn: () => apiFetch<{ notices: Notice[]; strike_limit: number }>(`/api/admin/takedowns${status ? `?status=${status}` : ""}`),
  });
  return (
    <div className="grid gap-6">
      <PageHeader title="Takedown notices" description="Review DMCA notices from /copyright. Removing deletes the image's bytes, emails the person who saved it, and records a strike; three strikes suspends the account." />
      <div className="flex gap-1">
        {FILTERS.map((f) => (
          <button key={f.id} type="button" onClick={() => setStatus(f.id)}
            className={cn("rounded-full border px-3 py-1 text-xs", status === f.id ? "border-primary bg-primary text-primary-foreground" : "bg-white hover:bg-muted")}>
            {f.label}
          </button>
        ))}
      </div>
      {q.isLoading ? <Skeleton className="h-64" /> : q.error || !q.data ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> :
        q.data.notices.length === 0 ? <EmptyState icon={<ShieldAlert />} title="No notices here" /> : (
          <div className="grid gap-4" data-testid="notice-list">
            {q.data.notices.map((n) => <NoticeCard key={n.id} n={n} strikeLimit={q.data.strike_limit} />)}
          </div>
        )}
    </div>
  );
}

function NoticeCard({ n, strikeLimit }: { n: Notice; strikeLimit: number }) {
  const qc = useQueryClient();
  const active = n.candidates.filter((c) => c.status === "active");
  const [picked, setPicked] = useState<Set<string>>(() => new Set(active.map((c) => c.id)));
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState<"remove" | "reject" | null>(null);
  const open = n.status === "received";

  async function act(action: "remove" | "reject") {
    if (action === "remove" && !confirm(`Remove ${picked.size} image(s) and record a strike for each saver?`)) return;
    setBusy(action);
    try {
      const body = action === "remove" ? { action, asset_ids: [...picked], notes: notes || undefined } : { action, notes };
      const r = await apiFetch<{ removed?: number; suspended?: string[] }>(`/api/admin/takedowns/${n.id}`, { method: "POST", body: JSON.stringify(body) });
      toast.success(action === "remove" ? `Removed ${r.removed} image(s)${r.suspended?.length ? ` · ${r.suspended.length} account(s) suspended` : ""}` : "Notice rejected");
      await qc.invalidateQueries({ queryKey: ["admin-takedowns"] });
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(null);
    }
  }

  return (
    <Card className="grid gap-3 p-5" data-testid="notice">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="font-medium">{n.complainant_name} <span className="text-sm font-normal text-muted-foreground">&lt;{n.complainant_email}&gt;</span></p>
          <p className="text-xs text-muted-foreground">Received {formatDate(n.created_at)} · signed “{n.signature}”{n.resolved_at ? ` · resolved ${formatDate(n.resolved_at)}` : ""}</p>
        </div>
        <Badge tone={n.status === "received" ? "warning" : n.status === "actioned" ? "danger" : "default"}>{n.status}</Badge>
      </div>
      <p className="text-sm"><span className="text-muted-foreground">Work: </span>{n.work_description}</p>
      <a href={n.infringing_url} target="_blank" rel="noreferrer noopener" className="flex items-center gap-1 truncate text-sm underline">
        <ExternalLink className="size-3.5 shrink-0" /> {n.infringing_url}
      </a>
      {n.candidates.length === 0 ? (
        <p className="rounded-md bg-muted p-3 text-sm">No stored image matches this URL. Reject with a note, or ask the complainant for the Atelier link.</p>
      ) : (
        <div className="flex flex-wrap gap-3" data-testid="candidates">
          {n.candidates.map((c) => (
            <label key={c.id} className={cn("w-40 overflow-hidden rounded-md border text-xs", c.status !== "active" && "opacity-50")}>
              <div className="relative aspect-square bg-muted">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                {c.thumb_url ? <img src={c.thumb_url} alt="" className="size-full object-cover" /> : <span className="grid size-full place-items-center">removed</span>}
                {open && c.status === "active" && (
                  <input type="checkbox" className="absolute left-2 top-2" aria-label="Select for removal" checked={picked.has(c.id)}
                    onChange={(e) => { const s = new Set(picked); if (e.target.checked) s.add(c.id); else s.delete(c.id); setPicked(s); }} />
                )}
              </div>
              <div className="grid gap-0.5 p-2">
                <span className="truncate">{c.workspace ?? "—"}</span>
                <span className="truncate text-muted-foreground">{c.saver ?? "unknown saver"}</span>
                <span className={cn(c.saver_strikes >= strikeLimit - 1 ? "text-danger" : "text-muted-foreground")}>{c.saver_strikes} / {strikeLimit} strikes</span>
              </div>
            </label>
          ))}
        </div>
      )}
      {n.admin_notes && <p className="text-sm text-muted-foreground">Notes: {n.admin_notes}</p>}
      {open && (
        <div className="grid gap-2">
          <Textarea rows={2} placeholder="Notes (required to reject)" value={notes} onChange={(e) => setNotes(e.target.value)} aria-label="Admin notes" />
          <div className="flex gap-2">
            <Button variant="danger" disabled={picked.size === 0} loading={busy === "remove"} onClick={() => act("remove")} data-testid="remove-assets">
              Remove {picked.size} image{picked.size === 1 ? "" : "s"}
            </Button>
            <Button variant="outline" disabled={notes.trim().length < 3} loading={busy === "reject"} onClick={() => act("reject")} data-testid="reject-notice">Reject</Button>
          </div>
        </div>
      )}
    </Card>
  );
}
