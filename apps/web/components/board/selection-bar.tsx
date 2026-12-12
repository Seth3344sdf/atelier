"use client";
/**
 * What the selection is and what can be done with it, over the canvas.
 *  - one image: where it came from and how it may be used (origin, source, licence, credit, AI training), vote, comment, cover
 *  - several shapes: align, distribute, group, layer order
 * Reads the selection only (no per-frame work).
 */
import { useState } from "react";
import { useValue, type Editor } from "tldraw";
import {
  AlignCenterHorizontal, AlignCenterVertical, AlignEndHorizontal, AlignEndVertical, AlignHorizontalSpaceAround, AlignStartHorizontal, AlignStartVertical,
  AlignVerticalSpaceAround, ArrowUp, BringToFront, ChevronDown, ChevronUp, Group, ImageIcon, MessageSquare, SendToBack, Ungroup,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useBoardAssets, type BoardAsset } from "./asset-store";
import type { Social } from "./board-social";
import type { ImageCardShape } from "./shapes";
import { MoreMeButton } from "@/components/studio/more-me-button";

const ORIGIN: Record<string, string> = {
  extension: "Saved from the web with the extension", upload: "Uploaded", zip_import: "Imported from a ZIP", drive: "Imported from Google Drive", dropbox: "Imported from Dropbox",
  arena: "Imported from Are.na", stock_openverse: "Openverse", stock_unsplash: "Unsplash (hotlinked)", generated: "Generated in Atelier", edited: "Edited in Atelier",
};
const LICENSE: Record<string, { label: string; note: string }> = {
  owned: { label: "Owned by your brand", note: "Can be shared and exported." },
  generated: { label: "Generated", note: "Can be shared and exported." },
  cc0: { label: "CC0 / public domain", note: "Free to use. Can be shared and exported." },
  cc_by: { label: "CC BY", note: "Free to use with credit. Can be shared and exported with its credit." },
  unsplash: { label: "Unsplash licence", note: "Shown from Unsplash. Stays inside the workspace." },
  third_party_saved: { label: "Saved reference (someone else's work)", note: "Private reference only. Never shared, exported or used for training." },
};

/** The licence card of one asset. Exported for the grid and tests. */
export function AssetRights({ asset }: { asset: BoardAsset }) {
  const lic = LICENSE[asset.license] ?? { label: asset.license, note: "" };
  const host = (() => { try { return asset.source_page_url ? new URL(asset.source_page_url).hostname.replace(/^www\./, "") : null; } catch { return null; } })();
  return (
    <dl className="grid grid-cols-[76px_1fr] gap-x-3 gap-y-1.5 text-[12px] leading-snug" data-testid="asset-rights">
      <dt className="text-muted-foreground">Origin</dt>
      <dd data-testid="rights-origin">{ORIGIN[asset.origin ?? (asset.license === "generated" ? "generated" : "")] ?? "Unknown"}</dd>
      <dt className="text-muted-foreground">Source</dt>
      <dd data-testid="rights-source">
        {asset.source_page_url && host
          ? <a href={asset.source_page_url} target="_blank" rel="noreferrer noopener" className="underline decoration-ink/30 underline-offset-2 hover:decoration-ink">{host}</a>
          : <span className="text-muted-foreground">No source link</span>}
      </dd>
      <dt className="text-muted-foreground">Licence</dt>
      <dd data-testid="rights-license">{lic.label}{lic.note && <span className="block text-muted-foreground">{lic.note}</span>}</dd>
      <dt className="text-muted-foreground">Credit</dt>
      <dd data-testid="rights-attribution">{asset.attribution_text || <span className="text-muted-foreground">None recorded</span>}</dd>
      <dt className="text-muted-foreground">AI training</dt>
      <dd data-testid="rights-training">{asset.allow_ai_training ? "Allowed by your brand" : "Not allowed"}</dd>
    </dl>
  );
}

function Act({ label, onClick, children, testId, pressed }: { label: string; onClick: () => void; children: React.ReactNode; testId?: string; pressed?: boolean }) {
  return (
    <button type="button" onClick={onClick} title={label} aria-label={label} aria-pressed={pressed} data-testid={testId}
      className={cn("grid size-8 place-items-center rounded text-muted-foreground transition-colors hover:bg-ink/[0.08] hover:text-ink [&_svg]:size-4", pressed && "bg-ink/[0.1] text-ink")}>
      {children}
    </button>
  );
}

export function SelectionBar({ editor, readonly, social, coverId, onVote, onComment, onSetCover }: {
  editor: Editor; readonly: boolean; social: Social | undefined; coverId: string | null;
  onVote: (assetId: string) => void; onComment: (assetId: string) => void; onSetCover: (assetId: string) => void;
}) {
  const sel = useValue("selection bar", () => editor.getSelectedShapes().map((s) => ({ id: s.id, type: s.type, assetId: s.type === "atelier-image" ? (s as ImageCardShape).props.assetId : "" })), [editor]);
  const assets = useBoardAssets((s) => s.assets);
  const [open, setOpen] = useState(true);
  if (!sel.length) return null;
  const ids = sel.map((s) => s.id);
  const one = sel.length === 1 && sel[0]!.assetId ? assets[sel[0]!.assetId] : undefined;
  const v = one ? social?.votes[one.id] : undefined;
  const threads = one ? (social?.comments ?? []).filter((c) => c.asset_id === one.id && !c.parent_id && !c.resolved_at).length : 0;
  const hasGroup = sel.some((s) => s.type === "group");

  return (
    <div className="pointer-events-auto absolute bottom-16 left-3 z-[360] w-[340px] max-w-[calc(100%-24px)] rounded-lg border bg-white/95 shadow-float backdrop-blur" data-testid="selection-bar"
      onPointerDown={(e) => e.stopPropagation()}>
      {one ? (
        <>
          <div className="flex items-center gap-1 px-2 py-1.5">
            <button type="button" onClick={() => onVote(one.id)} aria-pressed={Boolean(v?.mine)} data-testid="selection-vote" aria-label={v?.mine ? "Remove your vote" : "Vote for this image"}
              className={cn("flex h-8 items-center gap-1 rounded px-2 text-[12px] transition-colors", v?.mine ? "bg-paper text-[#0a0a0c]" : "text-muted-foreground hover:bg-ink/[0.08] hover:text-ink")}>
              <ArrowUp className="size-4" /> {v?.count ?? 0}
            </button>
            <button type="button" onClick={() => onComment(one.id)} data-testid="selection-comment" aria-label="Comment on this image"
              className="flex h-8 items-center gap-1 rounded px-2 text-[12px] text-muted-foreground hover:bg-ink/[0.08] hover:text-ink">
              <MessageSquare className="size-4" /> {threads}
            </button>
            {!readonly && (
              <>
                <Act label={coverId === one.id ? "This is the board's cover" : "Use as the board's cover"} onClick={() => onSetCover(one.id)} testId="selection-cover" pressed={coverId === one.id}><ImageIcon /></Act>
                <Act label="Bring to front" onClick={() => editor.bringToFront(ids)}><BringToFront /></Act>
                <Act label="Send to back" onClick={() => editor.sendToBack(ids)}><SendToBack /></Act>
              </>
            )}
            <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} data-testid="selection-details-toggle"
              className="ml-auto flex h-8 items-center gap-1 rounded px-2 text-[12px] text-muted-foreground hover:bg-ink/[0.08] hover:text-ink">
              <span className="whitespace-nowrap">Source and licence</span> {open ? <ChevronDown className="size-3.5 shrink-0" /> : <ChevronUp className="size-3.5 shrink-0" />}
            </button>
          </div>
          {open && (
            <div className="border-t px-3 py-2.5">
              <AssetRights asset={one} />
              {/* Not on saved web images or hotlinked stock: those stay private references. */}
              {!readonly && (!one.media_kind || one.media_kind === "image") && one.license !== "third_party_saved" && one.license !== "unsplash" && <MoreMeButton assetId={one.id} className="mt-2.5" />}
            </div>
          )}
        </>
      ) : readonly ? (
        <p className="px-3 py-2 text-[12px] text-muted-foreground">{sel.length} selected</p>
      ) : (
        <div className="flex flex-wrap items-center gap-0.5 px-2 py-1.5" role="group" aria-label="Arrange the selection">
          {sel.length > 1 && (
            <>
              <Act label="Align left" onClick={() => editor.alignShapes(ids, "left")} testId="align-left"><AlignStartVertical /></Act>
              <Act label="Align centres horizontally" onClick={() => editor.alignShapes(ids, "center-horizontal")}><AlignCenterVertical /></Act>
              <Act label="Align right" onClick={() => editor.alignShapes(ids, "right")}><AlignEndVertical /></Act>
              <Act label="Align top" onClick={() => editor.alignShapes(ids, "top")} testId="align-top"><AlignStartHorizontal /></Act>
              <Act label="Align centres vertically" onClick={() => editor.alignShapes(ids, "center-vertical")}><AlignCenterHorizontal /></Act>
              <Act label="Align bottom" onClick={() => editor.alignShapes(ids, "bottom")}><AlignEndHorizontal /></Act>
              {sel.length > 2 && (
                <>
                  <Act label="Space evenly across" onClick={() => editor.distributeShapes(ids, "horizontal")}><AlignHorizontalSpaceAround /></Act>
                  <Act label="Space evenly down" onClick={() => editor.distributeShapes(ids, "vertical")}><AlignVerticalSpaceAround /></Act>
                </>
              )}
              <Act label="Group (Ctrl/⌘ + G)" onClick={() => { editor.markHistoryStoppingPoint("group"); editor.groupShapes(ids); }} testId="group-selection"><Group /></Act>
            </>
          )}
          {hasGroup && <Act label="Ungroup" onClick={() => { editor.markHistoryStoppingPoint("ungroup"); editor.ungroupShapes(ids); }} testId="ungroup-selection"><Ungroup /></Act>}
          <Act label="Bring to front" onClick={() => editor.bringToFront(ids)} testId="bring-front"><BringToFront /></Act>
          <Act label="Send to back" onClick={() => editor.sendToBack(ids)} testId="send-back"><SendToBack /></Act>
          <span className="ml-auto pr-1 text-[11px] text-muted-foreground">{sel.length} selected</span>
        </div>
      )}
    </div>
  );
}
