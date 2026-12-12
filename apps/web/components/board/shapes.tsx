"use client";
import { useEffect, useState } from "react";
import {
  BaseBoxShapeUtil,
  HTMLContainer,
  T,
  stopEventPropagation,
  useEditor,
  useIsEditing,
  useValue,
  type RecordProps,
  type TLBaseShape,
} from "tldraw";
import { useBoardAssets, type BoardAsset } from "./asset-store";

// ---------------------------------------------------------------------------
// Image card: references a library asset by id; URL resolved at render time.
// ---------------------------------------------------------------------------
export type ImageCardShape = TLBaseShape<"atelier-image", { w: number; h: number; assetId: string }>;

export class ImageCardUtil extends BaseBoxShapeUtil<ImageCardShape> {
  static override type = "atelier-image" as const;
  static override props: RecordProps<ImageCardShape> = { w: T.number, h: T.number, assetId: T.string };
  override getDefaultProps(): ImageCardShape["props"] {
    return { w: 240, h: 300, assetId: "" };
  }
  override isAspectRatioLocked() {
    return true;
  }
  override component(shape: ImageCardShape) {
    return <ImageCard shape={shape} />;
  }
  override indicator(shape: ImageCardShape) {
    return <rect width={shape.props.w} height={shape.props.h} rx={6} />;
  }
}

/** Thumbnails are 480px wide: past this many device pixels on screen, load the original. */
const THUMB_LIMIT = 560;

function ImageCard({ shape }: { shape: ImageCardShape }) {
  const editor = useEditor();
  const asset = useBoardAssets((s) => s.assets[shape.props.assetId]);
  // Booleans, so a card re-renders only when it crosses a threshold, not on every zoom frame.
  // Only cards in view fetch their original: zooming into one corner of a big board stays light.
  const sharp = useValue(
    "needs-original",
    () => shape.props.w * editor.getZoomLevel() * (window.devicePixelRatio || 1) > THUMB_LIMIT && !editor.getCulledShapes().has(shape.id),
    [editor, shape.id, shape.props.w],
  );
  const lifted = useValue("lifted", () => editor.isIn("select.translating") && editor.getSelectedShapeIds().includes(shape.id), [editor, shape.id]);
  const [wantOriginal, setWantOriginal] = useState(false);
  const [thumbReady, setThumbReady] = useState(false);
  const [originalReady, setOriginalReady] = useState(false);
  // Once the original is loaded it stays: zooming back out must not flicker.
  useEffect(() => {
    if (sharp) setWantOriginal(true);
  }, [sharp]);
  const fill = { position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover", pointerEvents: "none" } as const;
  return (
    <HTMLContainer style={{ width: shape.props.w, height: shape.props.h }}>
      <div
        style={{
          position: "relative", width: "100%", height: "100%", borderRadius: 6, overflow: "hidden", background: "#1c1c22",
          boxShadow: lifted ? "0 18px 40px -12px rgba(0,0,0,.75), 0 0 0 1px rgba(242,239,232,.12)" : "0 2px 10px -4px rgba(0,0,0,.6)",
          transform: lifted ? "scale(1.015)" : "scale(1)",
          transition: "transform 160ms cubic-bezier(.2,.8,.2,1), box-shadow 160ms ease",
        }}
      >
        {asset ? (
          <>
            <img src={asset.thumb_url} alt={asset.caption ?? ""} draggable={false} decoding="async" onLoad={() => setThumbReady(true)}
              style={{ ...fill, opacity: thumbReady ? 1 : 0, transition: "opacity 260ms ease" }} data-testid="board-image" />
            {asset.media_kind && asset.media_kind !== "image" && <MediaOverlay asset={asset} />}
            {wantOriginal && (!asset.media_kind || asset.media_kind === "image") && (
              <img src={asset.url} alt="" aria-hidden draggable={false} decoding="async" onLoad={() => setOriginalReady(true)}
                style={{ ...fill, opacity: originalReady ? 1 : 0, transition: "opacity 200ms ease" }} data-testid="board-image-original" />
            )}
          </>
        ) : (
          <div style={{ display: "grid", placeItems: "center", height: "100%", color: "#a3a099", fontSize: 12 }}>image unavailable</div>
        )}
      </div>
    </HTMLContainer>
  );
}

/** A clip on the board: its poster with the duration, and a player in place once asked for. */
function MediaOverlay({ asset }: { asset: BoardAsset }) {
  const [playing, setPlaying] = useState(false);
  const s = Math.round((asset.duration_ms ?? 0) / 1000);
  const duration = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  if (playing && asset.media_url) {
    return (
      <div style={{ position: "absolute", inset: 0, zIndex: 2, background: "#000", pointerEvents: "all", display: "grid", placeItems: "center" }} onPointerDown={stopEventPropagation} data-testid="board-media-player">
        {asset.media_kind === "audio"
          ? <audio src={asset.media_url} controls autoPlay style={{ width: "92%" }} onEnded={() => setPlaying(false)} />
          : <video src={asset.media_url} poster={asset.thumb_url} controls autoPlay loop playsInline style={{ width: "100%", height: "100%", objectFit: "contain" }} />}
        <button type="button" aria-label="Close the player" onClick={() => setPlaying(false)}
          style={{ position: "absolute", top: 6, right: 6, width: 24, height: 24, borderRadius: 12, border: 0, background: "rgba(0,0,0,.7)", color: "#f2efe8", cursor: "pointer", font: "14px system-ui" }}>×</button>
      </div>
    );
  }
  return (
    <button type="button" aria-label={`Play ${asset.media_kind === "audio" ? "sound" : "clip"} (${duration})`} data-testid="board-media-play"
      onPointerDown={stopEventPropagation} onClick={() => setPlaying(true)}
      style={{ position: "absolute", left: 8, bottom: 8, zIndex: 2, pointerEvents: "all", display: "flex", alignItems: "center", gap: 6, padding: "4px 9px 4px 7px", borderRadius: 999, border: 0, background: "rgba(0,0,0,.66)", color: "#f2efe8", font: "12px ui-monospace, monospace", cursor: "pointer" }}>
      <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden><path d="M1 0 L10 5 L1 10 Z" fill="currentColor" /></svg>
      {asset.media_kind === "audio" ? "sound " : ""}{duration}
    </button>
  );
}

// ---------------------------------------------------------------------------
// Sticky note
// ---------------------------------------------------------------------------
export const NOTE_COLORS = ["#fff4b8", "#ffd9c9", "#d7f0dd", "#dbe7ff", "#f1e1ff"] as const;
export type NoteShape = TLBaseShape<"atelier-note", { w: number; h: number; text: string; color: string }>;

export class NoteUtil extends BaseBoxShapeUtil<NoteShape> {
  static override type = "atelier-note" as const;
  static override props: RecordProps<NoteShape> = { w: T.number, h: T.number, text: T.string, color: T.string };
  override getDefaultProps(): NoteShape["props"] {
    return { w: 200, h: 160, text: "", color: NOTE_COLORS[0] };
  }
  override canEdit() {
    return true;
  }
  override component(shape: NoteShape) {
    return <Note shape={shape} util={this} />;
  }
  override indicator(shape: NoteShape) {
    return <rect width={shape.props.w} height={shape.props.h} />;
  }
}

function Note({ shape, util }: { shape: NoteShape; util: NoteUtil }) {
  const editing = useIsEditing(shape.id);
  return (
    <HTMLContainer style={{ width: shape.props.w, height: shape.props.h, background: shape.props.color, boxShadow: "0 2px 6px rgba(0,0,0,.15)", padding: 12, pointerEvents: editing ? "all" : "none" }}>
      {editing ? (
        <textarea
          autoFocus
          defaultValue={shape.props.text}
          onPointerDown={stopEventPropagation}
          onChange={(e) => util.editor.updateShape<NoteShape>({ id: shape.id, type: "atelier-note", props: { text: e.target.value.slice(0, 5000) } })}
          style={{ width: "100%", height: "100%", border: 0, background: "transparent", resize: "none", outline: "none", font: "15px/1.4 system-ui" }}
        />
      ) : (
        <div style={{ font: "15px/1.4 system-ui", whiteSpace: "pre-wrap", overflow: "hidden", height: "100%", color: shape.props.text ? "#1f1f1f" : "#888" }}>
          {shape.props.text || "Double-click to write"}
        </div>
      )}
    </HTMLContainer>
  );
}

// ---------------------------------------------------------------------------
// Colour swatch
// ---------------------------------------------------------------------------
export type SwatchShape = TLBaseShape<"atelier-swatch", { w: number; h: number; hex: string; label: string }>;

export class SwatchUtil extends BaseBoxShapeUtil<SwatchShape> {
  static override type = "atelier-swatch" as const;
  static override props: RecordProps<SwatchShape> = { w: T.number, h: T.number, hex: T.string, label: T.string };
  override getDefaultProps(): SwatchShape["props"] {
    return { w: 96, h: 120, hex: "#c2512f", label: "" };
  }
  override component(shape: SwatchShape) {
    return (
      <HTMLContainer style={{ width: shape.props.w, height: shape.props.h, borderRadius: 8, overflow: "hidden", boxShadow: "0 1px 4px rgba(0,0,0,.15)", background: "#fff", display: "flex", flexDirection: "column" }}>
        <div style={{ flex: 1, background: shape.props.hex }} data-testid="board-swatch" />
        <div style={{ padding: "4px 6px", font: "600 11px ui-monospace, monospace", color: "#333", background: "#fff" }}>
          {shape.props.hex.toUpperCase()}
          {shape.props.label && <span style={{ color: "#888", fontWeight: 400 }}> · {shape.props.label}</span>}
        </div>
      </HTMLContainer>
    );
  }
  override indicator(shape: SwatchShape) {
    return <rect width={shape.props.w} height={shape.props.h} rx={8} />;
  }
}

// ---------------------------------------------------------------------------
// Generation slot: a placeholder that fills itself when the job completes.
// ---------------------------------------------------------------------------
export type SlotShape = TLBaseShape<"atelier-slot", { w: number; h: number; generationId: string; status: string; prompt: string; assetId: string; index: number }>;

export class GenerationSlotUtil extends BaseBoxShapeUtil<SlotShape> {
  static override type = "atelier-slot" as const;
  static override props: RecordProps<SlotShape> = { w: T.number, h: T.number, generationId: T.string, status: T.string, prompt: T.string, assetId: T.string, index: T.number };
  override getDefaultProps(): SlotShape["props"] {
    return { w: 270, h: 338, generationId: "", status: "queued", prompt: "", assetId: "", index: 0 };
  }
  override isAspectRatioLocked() {
    return true;
  }
  override component(shape: SlotShape) {
    return <Slot shape={shape} util={this} />;
  }
  override indicator(shape: SlotShape) {
    return <rect width={shape.props.w} height={shape.props.h} rx={6} />;
  }
}

interface GenStatus {
  status: string;
  error: string | null;
  outputs: { id: string; url: string; thumb_url: string; width: number | null; height: number | null; palette: { hex: string; proportion: number }[] | null; tags: string[]; caption: string | null; brand_match: number | null }[];
}

function Slot({ shape, util }: { shape: SlotShape; util: GenerationSlotUtil }) {
  const asset = useBoardAssets((s) => (shape.props.assetId ? s.assets[shape.props.assetId] : undefined));
  const add = useBoardAssets((s) => s.add);
  const { generationId, status, index, assetId } = shape.props;
  useEffect(() => {
    if (!generationId || (status === "done" && assetId) || status === "failed") return;
    let stop = false;
    const tick = async () => {
      try {
        const r = await fetch(`/api/generations/${generationId}`);
        if (!r.ok) return;
        const g = (await r.json()) as GenStatus;
        if (stop) return;
        const out = g.outputs[index];
        if (g.status === "done" && out) {
          add([{ ...out, source_page_url: null, license: "generated" }]);
          util.editor.updateShape<SlotShape>({ id: shape.id, type: "atelier-slot", props: { status: "done", assetId: out.id } });
          return;
        }
        if (g.status === "failed" || (g.status === "done" && !out)) {
          util.editor.updateShape<SlotShape>({ id: shape.id, type: "atelier-slot", props: { status: "failed" } });
          return;
        }
        if (g.status !== status) util.editor.updateShape<SlotShape>({ id: shape.id, type: "atelier-slot", props: { status: g.status } });
      } catch {
        // network blip: keep polling
      }
      if (!stop) setTimeout(tick, 2000);
    };
    void tick();
    return () => {
      stop = true;
    };
  }, [generationId, status, index, assetId, add, util, shape.id]);

  return (
    <HTMLContainer style={{ width: shape.props.w, height: shape.props.h, borderRadius: 6, overflow: "hidden", border: asset ? "none" : "1px dashed rgba(242,239,232,.28)", background: "#131317" }} data-testid="generation-slot">
      {asset ? (
        <img src={asset.thumb_url} alt={shape.props.prompt} draggable={false} style={{ width: "100%", height: "100%", objectFit: "cover", pointerEvents: "none" }} />
      ) : (
        <div style={{ display: "grid", placeItems: "center", height: "100%", padding: 16, textAlign: "center", font: "12px system-ui", color: "#f2efe8" }}>
          <div>
            <div style={{ fontWeight: 600, marginBottom: 6, color: status === "failed" ? "#ff7a6b" : "#e6bf66" }}>{status === "failed" ? "Generation failed" : status === "running" ? "Generating…" : "Queued…"}</div>
            <div style={{ color: "#a3a099" }}>{shape.props.prompt.slice(0, 120)}</div>
          </div>
        </div>
      )}
    </HTMLContainer>
  );
}

export const shapeUtils = [ImageCardUtil, NoteUtil, SwatchUtil, GenerationSlotUtil];
export type AtelierShape = ImageCardShape | NoteShape | SwatchShape | SlotShape;
