/** The share card sizes. No I/O: safe to import from client components. */
export const CARD_FORMATS = {
  story: { width: 1080, height: 1920, label: "Story", note: "1080 × 1920 · Instagram and TikTok" },
  portrait: { width: 1080, height: 1350, label: "Portrait", note: "1080 × 1350 · feed post" },
  square: { width: 1080, height: 1080, label: "Square", note: "1080 × 1080" },
  link: { width: 1200, height: 630, label: "Link preview", note: "1200 × 630" },
} as const;
export type CardFormat = keyof typeof CARD_FORMATS;
export const isCardFormat = (v: string): v is CardFormat => Object.prototype.hasOwnProperty.call(CARD_FORMATS, v);
