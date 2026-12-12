"use client";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Camera, Megaphone, Plus } from "lucide-react";
import { CHANNELS, CHANNEL_IDS, type ChannelId } from "@atelier/shared";
import { Button } from "@/components/ui/button";
import { Badge, EmptyState, ErrorState, Input, Label, PageHeader, Select, Skeleton, Textarea } from "@/components/ui/primitives";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { toast } from "@/components/ui/toast";
import { apiFetch, formatDate } from "@/lib/utils";
import { canEdit, useWorkspace } from "@/components/shell/workspace-context";
import { ProductShotsDialog } from "@/components/agency/product-shots";
import { PastCampaigns } from "@/components/agency/past-campaigns";
import { DocumentButtons } from "@/components/agency/campaign-extras";
import { APPROVAL_LABEL, type ApprovalState } from "@/lib/agency/workflow";

interface CampaignSummary { id: string; name: string; brief: string | null; channels: ChannelId[]; status: string; approval_state: ApprovalState; kind: string; created_at: string; board_name: string | null; favorites: number; generated: number; cover_urls: string[] }

export const STATUS_LABEL: Record<string, string> = { draft: "Brief", generating: "Generating", selecting: "Picking favourites", exporting: "Exporting", done: "Done" };

export function CampaignsList() {
  const ws = useWorkspace();
  const [open, setOpen] = useState(false);
  const [shots, setShots] = useState(false);
  const q = useQuery({ queryKey: ["campaigns", ws.id], queryFn: () => apiFetch<{ campaigns: CampaignSummary[] }>(`/api/campaigns?workspace_id=${ws.id}`) });
  return (
    <div className="p-8">
      <PageHeader title="Campaigns" description="From a moodboard to a ZIP of every channel size: brief, 12 on-brand options, favourites, approval, export."
        actions={canEdit(ws) && (
          <>
            <DocumentButtons />
            <Button variant="outline" onClick={() => setShots(true)} data-testid="product-shots"><Camera /> Product shots</Button>
            <Button onClick={() => setOpen(true)} data-testid="new-campaign"><Plus /> New campaign</Button>
          </>
        )} />
      {q.isLoading ? (
        <div className="grid gap-4 md:grid-cols-3">{Array.from({ length: 3 }, (_, i) => <Skeleton key={i} className="h-56" />)}</div>
      ) : q.error ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : !q.data?.campaigns.length ? (
        <EmptyState icon={<Megaphone className="size-8" />} title="No campaigns yet" description="Start from a moodboard: open a board, tick “Moodboard”, then “Make campaign” — or create one here."
          action={canEdit(ws) && <Button onClick={() => setOpen(true)}><Plus /> New campaign</Button>} />
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3" data-testid="campaigns">
          {q.data.campaigns.map((c) => (
            <Link key={c.id} href={`/w/${ws.slug}/campaigns/${c.id}`} className="overflow-hidden rounded-lg border bg-white hover:shadow-md">
              <div className="grid h-36 grid-cols-4 gap-0.5 bg-muted">
                {c.cover_urls.map((u) => <img key={u} src={u} alt="" className="size-full object-cover" />)}
              </div>
              <div className="p-4">
                <div className="flex items-center justify-between gap-2"><h3 className="font-medium">{c.name}</h3>
                  <span className="flex shrink-0 gap-1">{c.approval_state !== "draft" && <Badge tone={c.approval_state === "approved" ? "success" : c.approval_state === "changes_requested" ? "warning" : "accent"}>{APPROVAL_LABEL[c.approval_state]}</Badge>}<Badge tone={c.status === "done" ? "success" : "default"}>{STATUS_LABEL[c.status] ?? c.status}</Badge></span></div>
                <p className="mt-1 line-clamp-2 text-sm text-muted-foreground">{c.brief}</p>
                <p className="mt-2 text-xs text-muted-foreground">{c.channels.map((ch) => CHANNELS[ch]?.label ?? ch).join(", ")} · {c.generated} options · {c.favorites} favourites · {formatDate(c.created_at)}</p>
              </div>
            </Link>
          ))}
        </div>
      )}
      <div className="mt-14"><PastCampaigns /></div>
      <NewCampaignDialog open={open} onOpenChange={setOpen} />
      <ProductShotsDialog open={shots} onOpenChange={setShots} />
    </div>
  );
}

function NewCampaignDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const ws = useWorkspace();
  const router = useRouter();
  const boards = useQuery({ queryKey: ["boards", ws.id], queryFn: () => apiFetch<{ boards: { id: string; name: string; is_moodboard: boolean; item_count: number }[] }>(`/api/boards?workspace_id=${ws.id}`), enabled: open });
  const [boardId, setBoardId] = useState("");
  const [name, setName] = useState("");
  const [brief, setBrief] = useState("");
  const [channels, setChannels] = useState<ChannelId[]>(["instagram"]);
  const [kind, setKind] = useState<"standard" | "social_set">("standard");
  const [cw, setCw] = useState("");
  const [ch, setCh] = useState("");
  const [busy, setBusy] = useState(false);
  const customOk = (!cw && !ch) || (Number(cw) >= 64 && Number(cw) <= 4096 && Number(ch) >= 64 && Number(ch) <= 4096);
  const custom = cw && ch && customOk ? [`custom:${Math.round(Number(cw))}x${Math.round(Number(ch))}`] : [];
  const list = [...(boards.data?.boards ?? [])].sort((a, b) => Number(b.is_moodboard) - Number(a.is_moodboard));
  async function create() {
    setBusy(true);
    try {
      const c = await apiFetch<{ id: string }>("/api/campaigns", { method: "POST", body: JSON.stringify({ workspace_id: ws.id, source_board_id: boardId || list[0]?.id, name: name || "Untitled campaign", brief, channels: kind === "social_set" && !channels.includes("instagram") ? ["instagram", ...channels] : channels, kind, custom_sizes: custom }) });
      router.push(`/w/${ws.slug}/campaigns/${c.id}`);
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open && (
        <DialogContent title="New campaign" description="The moodboard's images become the visual references for 12 on-brand options.">
          {boards.data && list.length === 0 ? (
            <EmptyState title="Make a moodboard first" description="Create a board and drag in the images that set the mood." action={<Button asChild><Link href={`/w/${ws.slug}/boards`}>Go to boards</Link></Button>} />
          ) : (
            <div className="grid gap-3">
              <div className="grid gap-1.5"><Label htmlFor="c-board">Moodboard</Label>
                <Select id="c-board" value={boardId || list[0]?.id || ""} onChange={(e) => setBoardId(e.target.value)}>
                  {list.map((b) => <option key={b.id} value={b.id}>{b.name}{b.is_moodboard ? " (moodboard)" : ""} · {b.item_count} images</option>)}
                </Select>
              </div>
              <div className="grid gap-1.5"><Label htmlFor="c-name">Name</Label><Input id="c-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Summer launch" maxLength={80} /></div>
              <div className="grid gap-1.5"><Label htmlFor="c-brief">Brief</Label><Textarea id="c-brief" value={brief} onChange={(e) => setBrief(e.target.value)} placeholder="What are we selling, to whom, and how should it feel?" maxLength={2000} /></div>
              <fieldset className="grid gap-2 sm:grid-cols-2">
                <legend className="mb-1.5 text-sm font-medium">What to make</legend>
                {([["standard", "12 options", "Twelve on-brand options at the lead format; pick favourites and export every size."], ["social_set", "Social set", "Nine squares that read as one 3×3 grid, plus three stories."]] as const).map(([id, label, hint]) => (
                  <label key={id} className={`cursor-pointer rounded-md border p-3 text-sm ${kind === id ? "border-ink bg-ink/[0.05]" : "border-border text-muted-foreground"}`}>
                    <input type="radio" name="campaign-kind" className="sr-only" checked={kind === id} onChange={() => setKind(id)} data-testid={`kind-${id}`} />
                    <span className="block font-medium text-foreground">{label}</span><span className="text-xs">{hint} 12 credits.</span>
                  </label>
                ))}
              </fieldset>
              <p className="text-sm font-medium">Channels <span className="font-normal text-muted-foreground">(decide the export sizes)</span></p>
              <div className="flex flex-wrap gap-3">
                {CHANNEL_IDS.map((c) => (
                  <label key={c} className="flex items-center gap-1.5 text-sm">
                    <input type="checkbox" checked={channels.includes(c)} onChange={(e) => setChannels((s) => (e.target.checked ? [...s, c] : s.filter((x) => x !== c)))} /> {CHANNELS[c].label}
                  </label>
                ))}
              </div>
              <div className="flex flex-wrap items-end gap-2">
                <div className="grid gap-1.5"><Label htmlFor="c-cw">Custom size <span className="font-normal text-muted-foreground">(optional, pixels)</span></Label>
                  <div className="flex items-center gap-2"><Input id="c-cw" inputMode="numeric" value={cw} onChange={(e) => setCw(e.target.value.replace(/\D/g, ""))} placeholder="Width" className="w-24" data-testid="custom-width" /><span aria-hidden>×</span><Input aria-label="Custom height" inputMode="numeric" value={ch} onChange={(e) => setCh(e.target.value.replace(/\D/g, ""))} placeholder="Height" className="w-24" data-testid="custom-height" /></div></div>
                {!customOk && <p role="alert" className="text-xs text-danger">Each side must be 64 to 4096 pixels.</p>}
              </div>
              <div className="flex justify-end"><Button onClick={create} loading={busy} disabled={brief.trim().length < 5 || channels.length === 0 || !customOk} data-testid="create-campaign">Create</Button></div>
            </div>
          )}
        </DialogContent>
      )}
    </Dialog>
  );
}
