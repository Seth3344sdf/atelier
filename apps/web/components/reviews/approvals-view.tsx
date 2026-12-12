"use client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { Bell, FileText, Link2, Lock, MessageSquare, Plus, Presentation } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge, EmptyState, ErrorState, Input, Label, PageHeader, Select, Skeleton } from "@/components/ui/primitives";
import { toast } from "@/components/ui/toast";
import { apiFetch, cn, formatDate } from "@/lib/utils";
import { canEdit, useWorkspace } from "@/components/shell/workspace-context";
import { CreateLinkDialog } from "./create-link-dialog";
import { DecisionBadge } from "./review-board";

interface LinkSummary {
  id: string;
  kind: "review" | "brief" | "presentation";
  title: string;
  status: "live" | "expired" | "revoked";
  has_passcode: boolean;
  campaign_id: string | null;
  campaign_name: string | null;
  round: number;
  image_count: number;
  open_comments: number;
  approved: number;
  changes_requested: number;
  view_count: number;
  last_viewed_at: string | null;
  expires_at: string;
  created_at: string;
  cover_urls: string[];
}
interface HistoryEntry {
  id: string;
  asset_id: string;
  thumb_url: string | null;
  decision: "approved" | "changes_requested" | "rejected";
  reason: string | null;
  actor_kind: "team" | "client";
  actor_name: string;
  campaign_id: string | null;
  campaign_name: string | null;
  link_id: string | null;
  link_title: string | null;
  via: "review" | "rating";
  created_at: string;
}
interface Notification { id: string; kind: string; title: string; body: string | null; href: string | null; read: boolean; created_at: string }

const TABS = [{ id: "links", label: "Share links" }, { id: "decisions", label: "Decisions" }, { id: "inbox", label: "Inbox" }] as const;
type TabId = (typeof TABS)[number]["id"];
const KIND_LABEL = { review: "Client review", brief: "Designer brief", presentation: "Presentation" } as const;
const KIND_ICON = { review: Link2, brief: FileText, presentation: Presentation } as const;

export function ApprovalsView() {
  const ws = useWorkspace();
  const sp = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const raw = sp.get("tab");
  const tab: TabId = TABS.some((t) => t.id === raw) ? (raw as TabId) : "links";
  const [open, setOpen] = useState(false);
  const qc = useQueryClient();
  const inbox = useQuery({ queryKey: ["notifications", ws.id], queryFn: () => apiFetch<{ notifications: Notification[]; unread: number }>(`/api/reviews/notifications?workspace_id=${ws.id}`), refetchInterval: 30_000 });

  return (
    <div className="mx-auto max-w-6xl px-5 py-8 md:px-8">
      <PageHeader title="Approvals" description="Send work to a client on a private link, collect comments and decisions, and keep the record of what was approved and why."
        actions={canEdit(ws) && <Button onClick={() => setOpen(true)} data-testid="new-review-link"><Plus /> New review link</Button>} />
      <div role="tablist" aria-label="Approvals sections" className="mb-6 flex gap-1 overflow-x-auto border-b border-border">
        {TABS.map((t) => (
          <button key={t.id} role="tab" type="button" aria-selected={tab === t.id} data-testid={`approvals-tab-${t.id}`}
            onClick={() => router.replace(`${pathname}?tab=${t.id}`, { scroll: false })}
            className={cn("-mb-px whitespace-nowrap border-b-2 px-4 py-2 text-sm transition-colors", tab === t.id ? "border-primary font-medium text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}>
            {t.label}{t.id === "inbox" && (inbox.data?.unread ?? 0) > 0 && <span className="ml-1.5 rounded-full bg-accent px-1.5 text-[11px] font-semibold text-accent-foreground" data-testid="inbox-unread">{inbox.data!.unread}</span>}
          </button>
        ))}
      </div>
      <div role="tabpanel">
        {tab === "links" && <LinksTab onNew={() => setOpen(true)} />}
        {tab === "decisions" && <DecisionsTab />}
        {tab === "inbox" && <InboxTab q={inbox} />}
      </div>
      <CreateLinkDialog open={open} onOpenChange={setOpen} onCreated={() => qc.invalidateQueries({ queryKey: ["review-links", ws.id] })} />
    </div>
  );
}

function LinksTab({ onNew }: { onNew: () => void }) {
  const ws = useWorkspace();
  const q = useQuery({ queryKey: ["review-links", ws.id, null], queryFn: () => apiFetch<{ links: LinkSummary[] }>(`/api/reviews?workspace_id=${ws.id}`) });
  if (q.isLoading) return <div className="grid gap-3">{Array.from({ length: 3 }, (_, i) => <Skeleton key={i} className="h-24" />)}</div>;
  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  if (!q.data?.links.length) {
    return <EmptyState icon={<Link2 />} title="Nothing shared yet" description="Pick favourites in a campaign and choose “Send for client review”, or make a link from any images your brand owns or generated."
      action={canEdit(ws) && <Button onClick={onNew}><Plus /> New review link</Button>} />;
  }
  return (
    <ul className="grid gap-3" data-testid="review-links">
      {q.data.links.map((l) => {
        const Icon = KIND_ICON[l.kind];
        return (
          <li key={l.id}>
            <Link href={`/w/${ws.slug}/approvals/${l.id}`} className="flex flex-wrap items-center gap-4 rounded-lg border border-border bg-white p-4 transition-colors hover:border-ink/30" data-testid="review-link-row">
              <div className="grid h-16 w-28 shrink-0 grid-cols-4 gap-0.5 overflow-hidden rounded-md bg-muted">
                {l.cover_urls.map((u) => <img key={u} src={u} alt="" className="size-full object-cover" />)}
              </div>
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-2"><span className="truncate font-medium">{l.title}</span>
                  <Badge tone={l.status === "live" ? "success" : "default"} data-testid="link-status">{l.status === "live" ? "Live" : l.status === "revoked" ? "Switched off" : "Expired"}</Badge>
                  {l.has_passcode && <Lock className="size-3.5 text-muted-foreground" aria-label="Passcode protected" />}
                </p>
                <p className="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                  <Icon className="size-3.5" strokeWidth={1.5} /> {KIND_LABEL[l.kind]}{l.round > 1 ? ` · round ${l.round}` : ""} · {l.image_count} image{l.image_count === 1 ? "" : "s"}
                  {l.campaign_name && <> · {l.campaign_name}</>} · {l.status === "live" ? `expires ${formatDate(l.expires_at)}` : `made ${formatDate(l.created_at)}`} · opened {l.view_count} time{l.view_count === 1 ? "" : "s"}
                </p>
              </div>
              {l.kind === "review" && (
                <div className="flex items-center gap-3 text-xs">
                  <span className="text-success">{l.approved} approved</span>
                  <span className={l.changes_requested ? "text-warning" : "text-muted-foreground"}>{l.changes_requested} to change</span>
                  <span className="flex items-center gap-1 text-muted-foreground"><MessageSquare className="size-3.5" /> {l.open_comments}</span>
                </div>
              )}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

function DecisionsTab() {
  const ws = useWorkspace();
  const [who, setWho] = useState("all");
  const [decision, setDecision] = useState("all");
  const [campaign, setCampaign] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const params = new URLSearchParams({ workspace_id: ws.id, who, decision });
  if (campaign) params.set("campaign_id", campaign);
  if (from) params.set("from", from);
  if (to) params.set("to", to);
  const q = useQuery({
    queryKey: ["decision-history", ws.id, who, decision, campaign, from, to],
    queryFn: () => apiFetch<{ entries: HistoryEntry[]; totals: Record<string, number>; campaigns: { id: string; name: string }[] }>(`/api/reviews/decisions?${params.toString()}`),
  });
  const totals = q.data?.totals ?? {};
  const all = (totals.approved ?? 0) + (totals.changes_requested ?? 0) + (totals.rejected ?? 0);
  const filtered = who !== "all" || decision !== "all" || campaign || from || to;
  return (
    <div>
      <div className="mb-5 flex flex-wrap items-end gap-3" data-testid="decision-filters">
        <div className="grid gap-1.5"><Label htmlFor="f-who">Who</Label>
          <Select id="f-who" value={who} onChange={(e) => setWho(e.target.value)} data-testid="filter-who"><option value="all">Everyone</option><option value="client">Client</option><option value="team">Team</option></Select></div>
        <div className="grid gap-1.5"><Label htmlFor="f-decision">Decision</Label>
          <Select id="f-decision" value={decision} onChange={(e) => setDecision(e.target.value)} data-testid="filter-decision"><option value="all">All</option><option value="approved">Approved</option><option value="changes_requested">Changes requested</option><option value="rejected">Rejected</option></Select></div>
        <div className="grid gap-1.5"><Label htmlFor="f-campaign">Campaign</Label>
          <Select id="f-campaign" value={campaign} onChange={(e) => setCampaign(e.target.value)} className="max-w-52"><option value="">All campaigns</option>{q.data?.campaigns.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></div>
        <div className="grid gap-1.5"><Label htmlFor="f-from">From</Label><Input id="f-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="w-40" /></div>
        <div className="grid gap-1.5"><Label htmlFor="f-to">To</Label><Input id="f-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} className="w-40" /></div>
      </div>
      {q.isLoading ? <div className="grid gap-2">{Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-16" />)}</div>
        : q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} />
        : (
          <>
            <p className="mb-4 text-sm text-muted-foreground" data-testid="decision-totals">
              {all === 0 ? "No decisions recorded yet." : `${all} decision${all === 1 ? "" : "s"} in this workspace: ${totals.approved ?? 0} approved, ${totals.changes_requested ?? 0} with changes requested, ${totals.rejected ?? 0} rejected.`}
              {filtered && all > 0 ? ` Showing ${q.data!.entries.length} for these filters.` : ""}
            </p>
            {q.data!.entries.length === 0 ? (
              <EmptyState title={filtered ? "Nothing matches these filters" : "No decisions yet"} description={filtered ? "Widen the dates or clear a filter." : "Decisions appear here when a client approves or asks for changes on a review link, and when your team approves or rejects generated images."} />
            ) : (
              <ul className="divide-y divide-border rounded-lg border border-border bg-white" data-testid="decision-list">
                {q.data!.entries.map((e) => (
                  <li key={`${e.via}-${e.id}`} className="flex items-start gap-4 p-4" data-testid="decision-row">
                    {e.thumb_url ? <img src={e.thumb_url} alt="" className="size-14 shrink-0 rounded-md object-cover" /> : <span className="size-14 shrink-0 rounded-md bg-muted" />}
                    <div className="min-w-0 flex-1 text-sm">
                      <p className="flex flex-wrap items-center gap-2"><DecisionBadge decision={e.decision} /><span className="font-medium">{e.actor_name}</span><Badge>{e.actor_kind === "client" ? "Client" : "Team"}</Badge></p>
                      {e.reason && <p className="mt-1 text-muted-foreground">“{e.reason}”</p>}
                      <p className="mt-1 text-xs text-muted-foreground">
                        {new Date(e.created_at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}
                        {e.campaign_name && <> · {e.campaign_name}</>}
                        {e.link_id ? <> · <Link className="underline underline-offset-2" href={`/w/${ws.slug}/approvals/${e.link_id}`}>{e.link_title ?? "review"}</Link></> : e.via === "rating" ? " · rated in the app" : ""}
                      </p>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
    </div>
  );
}

function InboxTab({ q }: { q: ReturnType<typeof useQuery<{ notifications: Notification[]; unread: number }>> }) {
  const ws = useWorkspace();
  const qc = useQueryClient();
  async function markRead() {
    try {
      await apiFetch("/api/reviews/notifications", { method: "POST", body: JSON.stringify({ workspace_id: ws.id }) });
      void qc.invalidateQueries({ queryKey: ["notifications", ws.id] });
    } catch (e) {
      toast.error(e);
    }
  }
  if (q.isLoading) return <Skeleton className="h-40" />;
  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const list = q.data?.notifications ?? [];
  if (list.length === 0) return <EmptyState icon={<Bell />} title="Nothing new" description="When a client comments or decides on a review link, it shows up here. Owners and editors also get an email, unless that is switched off in Settings." />;
  return (
    <div>
      <div className="mb-3 flex justify-end"><Button size="sm" variant="outline" onClick={markRead} disabled={(q.data?.unread ?? 0) === 0} data-testid="mark-read">Mark all as read</Button></div>
      <ul className="divide-y divide-border rounded-lg border border-border bg-white" data-testid="notification-list">
        {list.map((n) => (
          <li key={n.id} className="flex items-start gap-3 p-4 text-sm">
            <span className={cn("mt-1.5 size-2 shrink-0 rounded-full", n.read ? "bg-transparent" : "bg-accent")} aria-label={n.read ? "Read" : "Unread"} />
            <div className="min-w-0 flex-1">
              {n.href ? <Link href={n.href} className="font-medium underline-offset-2 hover:underline">{n.title}</Link> : <p className="font-medium">{n.title}</p>}
              {n.body && <p className="mt-0.5 text-muted-foreground">“{n.body}”</p>}
              <p className="mt-1 text-xs text-muted-foreground">{new Date(n.created_at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</p>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
