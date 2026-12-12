"use client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { Copy, ExternalLink, Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge, Card, ErrorState, Input, Label, Select, Skeleton } from "@/components/ui/primitives";
import { Toggle } from "@/components/ui/choice";
import { toast } from "@/components/ui/toast";
import { apiFetch, formatDate } from "@/lib/utils";
import { useWorkspace } from "@/components/shell/workspace-context";
import { ReviewBoard, type BoardComment, type BoardDecision, type BoardImage } from "./review-board";
import { BriefDocument, PresentationDocument, type BriefDoc, type PresentationDoc } from "./document-view";
import { CreateLinkDialog } from "./create-link-dialog";

interface Detail {
  link: {
    id: string; workspace_id: string; kind: "review" | "brief" | "presentation"; title: string; message: string | null; status: "live" | "expired" | "revoked";
    has_passcode: boolean; allow_comments: boolean; allow_decisions: boolean; allow_download: boolean; round: number; expires_at: string; created_at: string;
    view_count: number; last_viewed_at: string | null; campaign_id: string | null; asset_ids: string[]; document: Record<string, unknown> | null;
  };
  url: string | null;
  images: { key: number; asset_id: string; url: string | null; thumb_url: string | null; width: number | null; height: number | null; available: boolean; previous_url: string | null }[];
  comments: { id: string; asset_id: string; parent_id: string | null; author_kind: "team" | "client"; author_name: string; body: string; pin: { x: number; y: number } | null; resolved_at: string | null; created_at: string }[];
  decisions: { id: string; asset_id: string; decision: BoardDecision["decision"]; reason: string | null; actor_kind: "team" | "client"; actor_user_id?: string | null; actor_name: string; created_at: string }[];
  parent: { id: string; title: string; round: number } | null;
  campaign: { id: string; name: string } | null;
  can_edit: boolean;
}

/** One share link, for the team: what the client sees, every thread and decision, and the link's controls. */
export function LinkDetail({ id }: { id: string }) {
  const ws = useWorkspace();
  const qc = useQueryClient();
  const key = ["review-link", id];
  const q = useQuery({ queryKey: key, queryFn: () => apiFetch<Detail>(`/api/reviews/${id}`), refetchInterval: 20_000 });
  const [nextRound, setNextRound] = useState(false);
  const [passcode, setPasscode] = useState("");
  const [days, setDays] = useState(14);
  const refresh = () => qc.invalidateQueries({ queryKey: key });

  if (q.isLoading) return <div className="mx-auto max-w-6xl px-5 py-8 md:px-8"><Skeleton className="h-10 w-80" /><Skeleton className="mt-6 h-96" /></div>;
  if (q.error || !q.data) return <div className="mx-auto max-w-6xl px-5 py-8 md:px-8"><ErrorState error={q.error} onRetry={() => q.refetch()} /></div>;
  const { link, images, comments, decisions, url, can_edit } = q.data;
  const index = new Map(images.map((i) => [i.asset_id, i.key]));

  async function patch(body: Record<string, unknown>, ok: string) {
    try {
      await apiFetch(`/api/reviews/${id}`, { method: "PATCH", body: JSON.stringify(body) });
      toast.success(ok);
      void refresh();
      void qc.invalidateQueries({ queryKey: ["review-links", ws.id] });
    } catch (e) {
      toast.error(e);
    }
  }
  const post = async (path: string, body: Record<string, unknown>) => {
    await apiFetch(path, { method: "POST", body: JSON.stringify({ workspace_id: ws.id, link_id: id, ...body }) });
    await refresh();
  };

  const boardImages: BoardImage[] = images.map((i) => {
    const mine = decisions.filter((d) => d.asset_id === i.asset_id);
    const client = [...mine].reverse().find((d) => d.actor_kind === "client");
    const own = [...mine].reverse().find((d) => d.actor_kind === "team" && d.actor_user_id === ws.userId);
    return {
      key: i.key, src: i.url, thumb: i.thumb_url, prevSrc: i.previous_url, available: i.available, width: i.width, height: i.height,
      decision: client ? { decision: client.decision, reason: client.reason, by: client.actor_name, at: client.created_at } : null,
      ownDecision: own?.decision ?? null,
      history: mine.map((d) => ({ decision: d.decision, reason: d.reason, by: d.actor_name, at: d.created_at, from: d.actor_kind })),
    };
  });
  const boardComments: BoardComment[] = comments.flatMap((c) => {
    const image = index.get(c.asset_id);
    return image === undefined ? [] : [{ id: c.id, image, parent_id: c.parent_id, author: c.author_name, from: c.author_kind, body: c.body, pin: c.pin, resolved: Boolean(c.resolved_at), at: c.created_at }];
  });

  return (
    <div className="mx-auto max-w-6xl px-5 py-8 md:px-8">
      <Link href={`/w/${ws.slug}/approvals`} className="text-sm text-muted-foreground underline underline-offset-2">Approvals</Link>
      <div className="mt-2 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="font-serif text-[36px] leading-tight" data-testid="link-title-heading">{link.title}</h1>
          <p className="mt-1 flex flex-wrap items-center gap-x-2 text-sm text-muted-foreground">
            <Badge tone={link.status === "live" ? "success" : "default"} data-testid="link-detail-status">{link.status === "live" ? "Live" : link.status === "revoked" ? "Switched off" : "Expired"}</Badge>
            {link.kind === "review" ? `Round ${link.round}` : link.kind === "brief" ? "Designer brief" : "Presentation"} · {link.status === "live" ? `expires ${formatDate(link.expires_at)}` : `made ${formatDate(link.created_at)}`}
            · opened {link.view_count} time{link.view_count === 1 ? "" : "s"}{link.last_viewed_at ? `, last ${formatDate(link.last_viewed_at)}` : ""}
            {link.has_passcode && <span className="flex items-center gap-1"><Lock className="size-3.5" /> passcode</span>}
            {q.data.campaign && <Link className="underline underline-offset-2" href={`/w/${ws.slug}/campaigns/${q.data.campaign.id}`}>{q.data.campaign.name}</Link>}
            {q.data.parent && <Link className="underline underline-offset-2" href={`/w/${ws.slug}/approvals/${q.data.parent.id}`}>follows round {q.data.parent.round}</Link>}
          </p>
        </div>
        {can_edit && link.kind === "review" && <Button variant="outline" onClick={() => setNextRound(true)} data-testid="next-round">Start the next round</Button>}
      </div>

      {can_edit && (
        <Card className="mt-6 grid gap-4 p-5" data-testid="link-controls">
          {url ? (
            <div className="flex flex-wrap items-center gap-2">
              <Input readOnly value={url} aria-label="Share link" onFocus={(e) => e.currentTarget.select()} className="min-w-0 flex-1 font-mono text-[12px]" data-testid="detail-link-url" />
              <Button variant="outline" onClick={() => navigator.clipboard.writeText(url).then(() => toast.success("Link copied"), () => toast.error("Could not copy"))} data-testid="detail-link-copy"><Copy /> Copy</Button>
              <Button variant="outline" asChild><a href={url} target="_blank" rel="noreferrer"><ExternalLink /> Open</a></Button>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">{link.status === "revoked" ? "This link is switched off. Nobody can open it. Create a new one to share again." : "This link has expired. Extend it below, or create a new one."}</p>
          )}
          {link.status !== "revoked" && (
            <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
              {link.kind === "review" && (
                <>
                  <Toggle checked={link.allow_comments} onChange={(v) => patch({ allow_comments: v }, v ? "Comments on" : "Comments off")} testId="toggle-comments">Client can comment</Toggle>
                  <Toggle checked={link.allow_decisions} onChange={(v) => patch({ allow_decisions: v }, v ? "Decisions on" : "Decisions off")} testId="toggle-decisions">Client can decide</Toggle>
                </>
              )}
              <Toggle checked={link.allow_download} onChange={(v) => patch({ allow_download: v }, v ? "Downloads on" : "Downloads off")} testId="toggle-download">Client can download</Toggle>
              <div className="flex items-end gap-2">
                <div className="grid gap-1"><Label htmlFor="ld-days" className="text-xs">Extend to</Label>
                  <Select id="ld-days" value={days} onChange={(e) => setDays(Number(e.target.value))}>{[7, 14, 30, 60, 90].map((d) => <option key={d} value={d}>{d} days from now</option>)}</Select></div>
                <Button size="sm" variant="outline" onClick={() => patch({ expires_in_days: days }, "Expiry updated (within the workspace maximum)")} data-testid="extend-link">Set</Button>
              </div>
              <div className="flex items-end gap-2">
                <div className="grid gap-1"><Label htmlFor="ld-pass" className="text-xs">{link.has_passcode ? "Change passcode" : "Add a passcode"}</Label>
                  <Input id="ld-pass" value={passcode} onChange={(e) => setPasscode(e.target.value)} placeholder="At least 4 characters" className="w-44" autoComplete="off" /></div>
                <Button size="sm" variant="outline" disabled={passcode.length < 4} onClick={() => patch({ passcode }, "Passcode set").then(() => setPasscode(""))}>Set</Button>
                {link.has_passcode && <Button size="sm" variant="ghost" onClick={() => patch({ passcode: null }, "Passcode removed")}>Remove</Button>}
              </div>
              <Button size="sm" variant="danger" className="ml-auto" data-testid="revoke-link"
                onClick={() => window.confirm("Switch this link off? Anyone who has it will see “This link is not available”. This can't be undone.") && patch({ revoke: true }, "Link switched off")}>Switch off</Button>
            </div>
          )}
        </Card>
      )}

      <div className="mt-8">
        {link.kind === "review" ? (
          images.length === 0 ? <p className="text-sm text-muted-foreground">No images on this link.</p> : (
            <ReviewBoard
              images={boardImages}
              comments={boardComments}
              canComment
              canDecide
              onResolve={can_edit ? async (commentId, resolved) => { await apiFetch(`/api/reviews/comments/${commentId}`, { method: "PATCH", body: JSON.stringify({ workspace_id: ws.id, resolved }) }); await refresh(); } : undefined}
              onComment={(c) => post("/api/reviews/comments", { asset_id: images[c.image]!.asset_id, body: c.body, pin: c.pin, parent_id: c.parent_id })}
              onDecision={(d) => post("/api/reviews/decisions", { asset_id: images[d.image]!.asset_id, decision: d.decision, reason: d.reason })}
            />
          )
        ) : link.document ? (
          <div className="rounded-lg border border-border">
            {link.kind === "brief"
              ? <BriefDocument doc={link.document as unknown as BriefDoc} images={images.map((i) => ({ key: i.key, src: i.url, available: i.available }))} logo={null} />
              : <PresentationDocument doc={link.document as unknown as PresentationDoc} images={images.map((i) => ({ key: i.key, src: i.url, available: i.available }))} logo={null} />}
          </div>
        ) : null}
      </div>
      <CreateLinkDialog open={nextRound} onOpenChange={setNextRound} campaignId={link.campaign_id} parentId={link.id} campaignName={`${link.title.replace(/, round \d+$/i, "")}, round ${link.round + 1}`}
        onCreated={() => qc.invalidateQueries({ queryKey: ["review-links", ws.id] })} />
    </div>
  );
}
