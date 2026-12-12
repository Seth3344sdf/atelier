"use client";
import { create } from "zustand";

export interface BoardAsset {
  id: string;
  url: string;
  thumb_url: string;
  width: number | null;
  height: number | null;
  palette: { hex: string; proportion: number }[] | null;
  tags: string[];
  caption: string | null;
  source_page_url: string | null;
  license: string;
  /** Present when the asset came from the API (missing only for a freshly generated image, which is "generated"). */
  origin?: string;
  source_url?: string | null;
  source_title?: string | null;
  attribution_text?: string | null;
  allow_ai_training?: boolean;
  is_brand_owned?: boolean;
  media_kind?: "image" | "video" | "audio";
  media_url?: string | null;
  duration_ms?: number | null;
}

/** assetId → signed URLs + metadata for every image on the board (URLs are short-lived, so never stored in the snapshot). */
export const useBoardAssets = create<{ assets: Record<string, BoardAsset>; add: (list: BoardAsset[]) => void }>((set) => ({
  assets: {},
  add: (list) => set((s) => ({ assets: { ...s.assets, ...Object.fromEntries(list.map((a) => [a.id, a])) } })),
}));
