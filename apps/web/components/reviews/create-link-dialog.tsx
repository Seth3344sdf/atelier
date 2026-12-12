"use client";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Check, Copy, Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input, Label, Select, Spinner, Textarea } from "@/components/ui/primitives";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Toggle } from "@/components/ui/choice";
import { toast } from "@/components/ui/toast";
import { apiFetch, cn } from "@/lib/utils";
import { useWorkspace } from "@/components/shell/workspace-context";
import { shareBlock, type ShareCandidate } from "@/lib/reviews/eligibility";

interface LibraryItem extends ShareCandidate {
  thumb_url: string;
  source_title: string | null;
}
interface LinksResponse {
  links: { id: string; title: string; round: number; kind: string; campaign_id: string | null }[];
  policy: { link_expiry_max_days: number; passcode_required: boolean };
}
export interface CreatedLink {
  id: string;
  url: string;
  expires_at: string;
  round: number;
}

const BLOCK_LABEL: Record<string, string> = {
  third_party_saved: "Private: saved from the web",
  hotlinked: "Private: hotlinked stock",
  removed: "Removed",
  licence: "Licence does not allow sharing",
  missing: "Not found",
};

/**
 * Create a client review link. `assetIds` preselects images (a campaign's favourites); without it
 * the dialog offers the library, with images that may not leave the workspace shown but not selectable.
 */
export function CreateLinkDialog({ open, onOpenChange, campaignId, campaignName, assetIds, parentId, onCreated }: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  campaignId?: string | null;
  campaignName?: string;
  assetIds?: string[];
  /** The earlier round this link follows, preselected. */
  parentId?: string;
  onCreated?: (l: CreatedLink) => void;
}) {
  const ws = useWorkspace();
  const fixed = Boolean(assetIds);
  const [picked, setPicked] = useState<string[]>([]);
  const [title, setTitle] = useState("");
  const [message, setMessage] = useState("");
  const [days, setDays] = useState(14);
  const [passcode, setPasscode] = useState("");
  const [comments, setComments] = useState(true);
  const [decisions, setDecisions] = useState(true);
  const [download, setDownload] = useState(false);
  const [parent, setParent] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<CreatedLink | null>(null);

  const links = useQuery({ queryKey: ["review-links", ws.id, campaignId ?? null], queryFn: () => apiFetch<LinksResponse>(`/api/reviews?workspace_id=${ws.id}${campaignId ? `&campaign_id=${campaignId}` : ""}`), enabled: open });
  const library = useQuery({ queryKey: ["review-picker", ws.id], queryFn: () => apiFetch<{ items: LibraryItem[] }>(`/api/assets?workspace_id=${ws.id}&limit=60`), enabled: open && !fixed });
  const maxDays = links.data?.policy.link_expiry_max_days ?? 30;
  const passRequired = links.data?.policy.passcode_required ?? false;
  const previous = (links.data?.links ?? []).filter((l) => l.kind === "review" || l.id === parentId);

  useEffect(() => {
    if (!open) return;
    setCreated(null);
    setError(null);
    setPicked(assetIds ?? []);
    setTitle(campaignName ?? "");
    setPasscode("");
    setParent(parentId ?? "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  useEffect(() => {
    if (days > maxDays) setDays(maxDays);
  }, [maxDays, days]);

  async function create() {
    setBusy(true);
    setError(null);
    try {
      const link = await apiFetch<CreatedLink>("/api/reviews", {
        method: "POST",
        body: JSON.stringify({
          workspace_id: ws.id, campaign_id: campaignId ?? null, title: title.trim(), message: message.trim() || undefined, asset_ids: picked,
          passcode: passcode || undefined, expires_in_days: days, allow_comments: comments, allow_decisions: decisions, allow_download: download,
          parent_link_id: parent || null,
        }),
      });
      setCreated(link);
      onCreated?.(link);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not create the link");
    } finally {
      setBusy(false);
    }
  }
  const copy = () => created && navigator.clipboard.writeText(created.url).then(() => toast.success("Link copied"), () => toast.error("Could not copy. Select the link and copy it."));
  const canCreate = picked.length > 0 && title.trim().length > 0 && (!passRequired || passcode.length >= 4) && (passcode.length === 0 || passcode.length >= 4);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open && (
        <DialogContent title={created ? "Review link ready" : "Send for client review"} wide={!fixed && !created}
          description={created ? undefined : "The client opens a private page with only these images. No account needed. Saved web images and hotlinked stock can never be shared."}>
          {created ? (
            <div className="grid gap-4" data-testid="link-created">
              <p className="text-sm text-muted-foreground">Send this link to your client. It works until {new Date(created.expires_at).toLocaleDateString(undefined, { month: "long", day: "numeric", year: "numeric" })}{passcode ? ", and asks for the passcode you set (send that separately)" : ""}. You can switch it off at any time.</p>
              <div className="flex items-center gap-2">
                <Input readOnly value={created.url} aria-label="Review link" onFocus={(e) => e.currentTarget.select()} className="font-mono text-[12px]" data-testid="link-url" />
                <Button onClick={copy} aria-label="Copy link" data-testid="link-copy"><Copy /> Copy</Button>
              </div>
              <div className="flex justify-end"><Button variant="outline" onClick={() => onOpenChange(false)}>Done</Button></div>
            </div>
          ) : (
            <div className="grid gap-4">
              {!fixed && (
                <div>
                  <p className="mb-2 text-sm font-medium">Images <span className="font-normal text-muted-foreground">({picked.length} chosen)</span></p>
                  {library.isLoading ? <div className="flex justify-center py-8"><Spinner /></div>
                    : library.error ? <p role="alert" className="text-sm text-danger">Could not load your library. <button className="underline" onClick={() => library.refetch()}>Try again</button></p>
                    : (library.data?.items.length ?? 0) === 0 ? <p className="py-6 text-sm text-muted-foreground">Your library is empty. Upload or generate images first.</p>
                    : (
                      <ul className="grid max-h-64 grid-cols-4 gap-2 overflow-y-auto pr-1 md:grid-cols-6" data-testid="link-picker">
                        {library.data!.items.map((a) => {
                          const block = shareBlock(a);
                          const on = picked.includes(a.id);
                          return (
                            <li key={a.id}>
                              <button type="button" disabled={Boolean(block)} aria-pressed={on} title={block ? BLOCK_LABEL[block] : a.source_title ?? "Image"}
                                data-testid={block ? "link-picker-blocked" : "link-picker-item"}
                                onClick={() => setPicked((s) => (on ? s.filter((x) => x !== a.id) : [...s, a.id]))}
                                className={cn("relative block w-full overflow-hidden rounded-md border", on ? "border-ink" : "border-border", block && "cursor-not-allowed")}>
                                <img src={a.thumb_url} alt={a.source_title ?? "Library image"} className={cn("aspect-square w-full object-cover", block && "opacity-30")} />
                                {on && <span className="absolute right-1 top-1 flex size-5 items-center justify-center rounded-full bg-ink text-background"><Check className="size-3" /></span>}
                                {block && <span className="absolute inset-0 flex items-center justify-center"><Lock className="size-4" /></span>}
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  <p className="mt-2 text-xs text-muted-foreground">Images with a lock are private to your workspace (saved from the web, or hotlinked stock) and can&apos;t be shared.</p>
                </div>
              )}
              {fixed && <p className="text-sm" data-testid="link-count">{picked.length} image{picked.length === 1 ? "" : "s"} from this campaign&apos;s favourites.</p>}
              <div className="grid gap-1.5"><Label htmlFor="rl-title">Title the client sees</Label><Input id="rl-title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} placeholder="Spring launch, first round" data-testid="link-title" /></div>
              <div className="grid gap-1.5"><Label htmlFor="rl-message">Note to the client <span className="font-normal text-muted-foreground">(optional)</span></Label><Textarea id="rl-message" value={message} onChange={(e) => setMessage(e.target.value)} maxLength={1000} className="min-h-16" /></div>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="grid gap-1.5">
                  <Label htmlFor="rl-days">Expires after</Label>
                  <Select id="rl-days" value={days} onChange={(e) => setDays(Number(e.target.value))} data-testid="link-days">
                    {[3, 7, 14, 30, 60, 90].filter((d) => d <= maxDays).concat([3, 7, 14, 30, 60, 90].includes(maxDays) ? [] : [maxDays]).map((d) => <option key={d} value={d}>{d} days</option>)}
                  </Select>
                  <p className="text-xs text-muted-foreground">Workspace maximum: {maxDays} days.</p>
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="rl-pass">Passcode <span className="font-normal text-muted-foreground">({passRequired ? "required by workspace policy" : "optional"})</span></Label>
                  <Input id="rl-pass" value={passcode} onChange={(e) => setPasscode(e.target.value)} maxLength={64} placeholder="At least 4 characters" autoComplete="off" data-testid="link-passcode" />
                </div>
              </div>
              {previous.length > 0 && (
                <div className="grid gap-1.5">
                  <Label htmlFor="rl-parent">Follows an earlier round <span className="font-normal text-muted-foreground">(lets the client compare side by side)</span></Label>
                  <Select id="rl-parent" value={parent} onChange={(e) => setParent(e.target.value)} data-testid="link-parent">
                    <option value="">No, this is the first round</option>
                    {previous.map((l) => <option key={l.id} value={l.id}>Round {l.round}: {l.title}</option>)}
                  </Select>
                </div>
              )}
              <div className="flex flex-wrap gap-x-6 gap-y-2">
                <Toggle checked={comments} onChange={setComments} testId="link-allow-comments">Client can comment</Toggle>
                <Toggle checked={decisions} onChange={setDecisions} testId="link-allow-decisions">Client can approve or request changes</Toggle>
                <Toggle checked={download} onChange={setDownload} testId="link-allow-download">Client can download</Toggle>
              </div>
              {error && <p role="alert" className="rounded-md border border-danger/25 bg-danger/5 p-3 text-sm text-danger" data-testid="link-error">{error}</p>}
              <div className="flex justify-end"><Button onClick={create} loading={busy} disabled={!canCreate} data-testid="link-create">Create link</Button></div>
            </div>
          )}
        </DialogContent>
      )}
    </Dialog>
  );
}
