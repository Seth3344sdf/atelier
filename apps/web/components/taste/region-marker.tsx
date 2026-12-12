"use client";
/**
 * Mark which part of an image someone likes or dislikes (taste core, A6).
 *
 *   <RegionMarker workspaceId assetId src alt editable />
 *
 * Shows the image with the saved regions drawn on it. "Mark a part" lets the person drag a box
 * (or place one with the keyboard: arrows move it, Shift+arrows resize it), choose like or
 * dislike, tick what it is about and save. Regions are region signals in the taste ledger
 * (/api/taste/regions) and can be removed.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Crosshair, ThumbsDown, ThumbsUp, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input, Spinner } from "@/components/ui/primitives";
import { toast } from "@/components/ui/toast";
import { apiFetch, cn } from "@/lib/utils";
import { REGION_ASPECTS, type RegionAspect, type RegionBox } from "@/lib/taste/model";

interface Region {
  id: string;
  kind: "region_like" | "region_dislike";
  region: RegionBox;
  aspects: RegionAspect[];
  note: string | null;
  mine: boolean;
}

const clamp = (n: number) => Math.max(0, Math.min(1, n));
const pct = (n: number) => `${(n * 100).toFixed(2)}%`;
const MIN = 0.03;

function fit(b: RegionBox): RegionBox {
  const w = Math.max(MIN, Math.min(1, b.w));
  const h = Math.max(MIN, Math.min(1, b.h));
  return { x: Math.max(0, Math.min(1 - w, b.x)), y: Math.max(0, Math.min(1 - h, b.y)), w, h };
}

export function RegionMarker({ workspaceId, assetId, src, alt, editable, imgClassName }: {
  workspaceId: string;
  assetId: string;
  src: string;
  alt: string;
  editable: boolean;
  imgClassName?: string;
}) {
  const qc = useQueryClient();
  const key = ["taste-regions", workspaceId, assetId];
  const q = useQuery({ queryKey: key, queryFn: () => apiFetch<{ regions: Region[] }>(`/api/taste/regions?workspace_id=${workspaceId}&asset_id=${assetId}`) });
  const [marking, setMarking] = useState(false);
  const [box, setBox] = useState<RegionBox | null>(null);
  const [kind, setKind] = useState<"like" | "dislike">("like");
  const [aspects, setAspects] = useState<RegionAspect[]>([]);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const frame = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number } | null>(null);

  const regions = q.data?.regions ?? [];

  function point(e: React.PointerEvent): { x: number; y: number } {
    const r = frame.current!.getBoundingClientRect();
    return { x: clamp((e.clientX - r.left) / r.width), y: clamp((e.clientY - r.top) / r.height) };
  }
  function down(e: React.PointerEvent) {
    if (!marking) return;
    e.preventDefault();
    frame.current?.setPointerCapture(e.pointerId);
    const p = point(e);
    drag.current = p;
    setBox({ x: p.x, y: p.y, w: 0, h: 0 });
  }
  function move(e: React.PointerEvent) {
    if (!drag.current) return;
    const p = point(e);
    const s = drag.current;
    setBox({ x: Math.min(s.x, p.x), y: Math.min(s.y, p.y), w: Math.abs(p.x - s.x), h: Math.abs(p.y - s.y) });
  }
  function up() {
    if (!drag.current) return;
    drag.current = null;
    setBox((b) => (b && b.w >= MIN && b.h >= MIN ? fit(b) : null));
  }
  function nudge(e: React.KeyboardEvent) {
    if (!box) return;
    const step = 0.02;
    const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
    if (!d) return;
    e.preventDefault();
    setBox(fit(e.shiftKey ? { ...box, w: box.w + d[0]!, h: box.h + d[1]! } : { ...box, x: box.x + d[0]!, y: box.y + d[1]! }));
  }
  function cancel() {
    setMarking(false);
    setBox(null);
    setAspects([]);
    setNote("");
    setKind("like");
  }
  async function save() {
    if (!box) return;
    setBusy(true);
    try {
      const r = await apiFetch<{ recorded: boolean; reason?: string }>("/api/taste/regions", {
        method: "POST",
        body: JSON.stringify({ workspace_id: workspaceId, asset_id: assetId, kind, region: fit(box), aspects, note: note.trim() || undefined }),
      });
      if (r.recorded) toast.success(kind === "like" ? "Saved. Atelier will look for more of this." : "Saved. Atelier will steer away from this.");
      else toast.info(r.reason ?? "Not recorded");
      cancel();
      void qc.invalidateQueries({ queryKey: key });
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  }
  async function remove(id: string) {
    try {
      await apiFetch(`/api/taste/regions?workspace_id=${workspaceId}&id=${id}`, { method: "DELETE" });
      void qc.invalidateQueries({ queryKey: key });
    } catch (e) {
      toast.error(e);
    }
  }

  return (
    <div data-testid="region-marker">
      <div className="flex justify-center rounded bg-muted">
        <div
          ref={frame}
          className={cn("relative inline-block max-w-full touch-none select-none", marking && "cursor-crosshair")}
          onPointerDown={down}
          onPointerMove={move}
          onPointerUp={up}
          onPointerCancel={up}
          data-testid="region-frame"
        >
          <img src={src} alt={alt} draggable={false} className={cn("block h-auto max-h-[58vh] w-auto max-w-full rounded", imgClassName)} />
          {regions.map((r, i) => (
            <div
              key={r.id}
              className={cn("pointer-events-none absolute border-2", r.kind === "region_like" ? "border-accent" : "border-danger")}
              style={{ left: pct(r.region.x), top: pct(r.region.y), width: pct(r.region.w), height: pct(r.region.h) }}
              data-testid="region-box"
            >
              <span className={cn("absolute left-0 top-0 px-1 font-mono text-[10px] leading-4 text-[#0a0a0c]", r.kind === "region_like" ? "bg-accent" : "bg-danger")}>{i + 1}</span>
            </div>
          ))}
          {box && (
            <div
              role="group"
              tabIndex={0}
              aria-label="Selected part of the image. Arrow keys move it, Shift and arrow keys resize it."
              onKeyDown={nudge}
              className="absolute border-2 border-dashed border-paper bg-paper/10 outline-none focus-visible:ring-2 focus-visible:ring-paper"
              style={{ left: pct(box.x), top: pct(box.y), width: pct(box.w), height: pct(box.h) }}
              data-testid="region-draft"
            />
          )}
        </div>
      </div>

      {editable && !marking && (
        <div className="mt-3 flex items-center gap-3">
          <Button variant="outline" size="sm" onClick={() => setMarking(true)} data-testid="mark-region"><Crosshair /> Mark a part you like or dislike</Button>
          {q.isLoading && <Spinner className="size-4" />}
        </div>
      )}

      {marking && (
        <div className="mt-3 grid gap-3 rounded-md border border-border p-3" data-testid="region-form">
          {!box ? (
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
              <span>Drag a box over the part you mean.</span>
              <span className="flex gap-2">
                <Button variant="ghost" size="sm" onClick={() => setBox({ x: 0.25, y: 0.25, w: 0.5, h: 0.5 })} data-testid="region-center">Use the middle</Button>
                <Button variant="ghost" size="sm" onClick={cancel}>Cancel</Button>
              </span>
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2" role="radiogroup" aria-label="Like or dislike this part">
                <Button variant={kind === "like" ? "default" : "outline"} size="sm" role="radio" aria-checked={kind === "like"} onClick={() => setKind("like")} data-testid="region-like"><ThumbsUp /> I like this</Button>
                <Button variant={kind === "dislike" ? "default" : "outline"} size="sm" role="radio" aria-checked={kind === "dislike"} onClick={() => setKind("dislike")} data-testid="region-dislike"><ThumbsDown /> I do not like this</Button>
              </div>
              <fieldset>
                <legend className="mb-1.5 text-xs text-muted-foreground">What about it? (optional)</legend>
                <div className="flex flex-wrap gap-x-4 gap-y-1.5">
                  {REGION_ASPECTS.map((a) => (
                    <label key={a} className="flex items-center gap-1.5 text-sm capitalize">
                      <input type="checkbox" checked={aspects.includes(a)} data-testid={`aspect-${a}`}
                        onChange={(e) => setAspects((cur) => (e.target.checked ? [...cur, a] : cur.filter((x) => x !== a)))} />
                      {a}
                    </label>
                  ))}
                </div>
              </fieldset>
              <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} placeholder="A note, if it helps (optional)" aria-label="Note about this part" />
              <div className="flex justify-end gap-2">
                <Button variant="ghost" size="sm" onClick={cancel}>Cancel</Button>
                <Button size="sm" onClick={save} loading={busy} data-testid="save-region">Save</Button>
              </div>
            </>
          )}
        </div>
      )}

      {q.error ? (
        <p className="mt-3 text-xs text-danger" role="alert">Could not load the marked parts. <button className="underline" onClick={() => void q.refetch()}>Try again</button></p>
      ) : regions.length > 0 ? (
        <ul className="mt-3 grid gap-1 text-sm" data-testid="region-list">
          {regions.map((r, i) => (
            <li key={r.id} className="flex items-center justify-between gap-2">
              <span>
                <span className="font-mono text-xs text-muted-foreground">{i + 1}</span>{" "}
                {r.kind === "region_like" ? "Liked" : "Disliked"}
                {r.aspects.length > 0 && <span className="text-muted-foreground">: {r.aspects.join(", ")}</span>}
                {r.note && <span className="text-muted-foreground"> · {r.note}</span>}
              </span>
              {editable && (
                <button type="button" onClick={() => void remove(r.id)} aria-label={`Remove marked part ${i + 1}`} className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-ink" data-testid="remove-region">
                  <X className="size-3.5" />
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
