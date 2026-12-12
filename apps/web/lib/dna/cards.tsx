import "server-only";
/**
 * Share cards rendered on the server as PNG (B8): story 1080x1920, portrait 1080x1350,
 * square 1080x1080 and link preview 1200x630.
 *
 * A card shows only derived text (name, leans, palette) and images of the public-domain quiz set
 * (or, for a recap, images the caller has already filtered to what may leave the workspace).
 * It never shows a private library image.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ImageResponse } from "next/og";
import sharp from "sharp";
import { AXIS_INFO } from "./axes";
import { leadingAxes, type AxisScore } from "./profile";

export { CARD_FORMATS, isCardFormat, type CardFormat } from "./card-formats";
import { CARD_FORMATS, type CardFormat } from "./card-formats";

const INK = "#f2efe8";
const MUTED = "#a3a099";
const BG = "#08080a";

type Font = { name: string; data: Buffer; weight: 400 | 500; style: "normal" | "italic" };
let fonts: Promise<Font[]> | null = null;
function loadFonts(): Promise<Font[]> {
  const dir = join(process.cwd(), "public", "quiz", "fonts");
  fonts ??= Promise.all([
    readFile(join(dir, "card-instrument-serif-400.woff")).then((data): Font => ({ name: "Instrument Serif", data, weight: 400, style: "normal" })),
    readFile(join(dir, "card-instrument-serif-400-italic.woff")).then((data): Font => ({ name: "Instrument Serif", data, weight: 400, style: "italic" })),
    readFile(join(dir, "card-inter-400.woff")).then((data): Font => ({ name: "Inter", data, weight: 400, style: "normal" })),
    readFile(join(dir, "card-inter-500.woff")).then((data): Font => ({ name: "Inter", data, weight: 500, style: "normal" })),
    readFile(join(dir, "card-ibm-plex-mono-400.woff")).then((data): Font => ({ name: "IBM Plex Mono", data, weight: 400, style: "normal" })),
  ]);
  return fonts;
}

/** A picture cropped to the box it will fill, as a data URI. `src` is a public path (/quiz/q-001.jpg) or bytes. */
export async function cardImage(src: string | Buffer, width: number, height: number): Promise<string> {
  const input = typeof src === "string" ? await readFile(join(process.cwd(), "public", src.replace(/^\/+/, ""))) : src;
  const buf = await sharp(input).rotate().resize(Math.round(width), Math.round(height), { fit: "cover", position: "centre" }).jpeg({ quality: 84 }).toBuffer();
  return `data:image/jpeg;base64,${buf.toString("base64")}`;
}

export interface CardContent {
  eyebrow: string;
  title: string;
  /** One short line under the title, e.g. "Cool · Minimal · Archival". */
  line: string;
  palette: string[];
  /** Public paths or bytes; the layout uses as many as it has room for. */
  images: (string | Buffer)[];
  footer?: string;
}

const eyebrow = (size: number) => ({ fontFamily: "IBM Plex Mono", fontSize: size, letterSpacing: size * 0.14, textTransform: "uppercase" as const, color: MUTED });

function Palette({ colours, height }: { colours: string[]; height: number }) {
  return (
    <div style={{ display: "flex", width: "100%", height }}>
      {colours.map((c, i) => <div key={i} style={{ display: "flex", flex: 1, backgroundColor: c }} />)}
    </div>
  );
}

function Footer({ size, text }: { size: number; text: string }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", width: "100%" }}>
      <div style={{ display: "flex", fontFamily: "Instrument Serif", fontSize: size * 2, color: INK }}>Atelier</div>
      <div style={{ display: "flex", ...eyebrow(size * 0.8) }}>{text}</div>
    </div>
  );
}

async function Pictures({ images, width, height, gap, layout }: { images: (string | Buffer)[]; width: number; height: number; gap: number; layout: "hero" | "row" | "grid" }) {
  if (images.length === 0) return <div style={{ display: "flex", width, height }} />;
  if (layout === "row" || images.length < 3) {
    const n = Math.min(images.length, 3);
    const w = (width - gap * (n - 1)) / n;
    const data = await Promise.all(images.slice(0, n).map((s) => cardImage(s, w, height)));
    return (
      <div style={{ display: "flex", width, height, gap }}>
        {data.map((d, i) => <img key={i} src={d} width={w} height={height} alt="" />)}
      </div>
    );
  }
  if (layout === "grid") {
    const n = images.length >= 4 ? 4 : 2;
    const w = (width - gap) / 2, h = n === 4 ? (height - gap) / 2 : height;
    const data = await Promise.all(images.slice(0, n).map((s) => cardImage(s, w, h)));
    return (
      <div style={{ display: "flex", flexWrap: "wrap", width, height, gap }}>
        {data.map((d, i) => <img key={i} src={d} width={w} height={h} alt="" />)}
      </div>
    );
  }
  // hero: one large picture with two stacked beside it
  const big = Math.round(width * 0.62);
  const small = width - big - gap;
  const sh = (height - gap) / 2;
  const [a, b, c] = await Promise.all([cardImage(images[0]!, big, height), cardImage(images[1]!, small, sh), cardImage(images[2]!, small, sh)]);
  return (
    <div style={{ display: "flex", width, height, gap }}>
      <img src={a} width={big} height={height} alt="" />
      <div style={{ display: "flex", flexDirection: "column", gap }}>
        <img src={b} width={small} height={sh} alt="" />
        <img src={c} width={small} height={sh} alt="" />
      </div>
    </div>
  );
}

/** Shrink long titles so they stay on two lines. */
function titleSize(base: number, title: string): number {
  const n = title.length;
  return n <= 14 ? base : n <= 20 ? base * 0.84 : n <= 28 ? base * 0.68 : base * 0.56;
}

export async function renderCard(format: CardFormat, content: CardContent): Promise<ImageResponse> {
  const { width, height } = CARD_FORMATS[format];
  const footer = content.footer ?? "AI with your taste";
  let body: React.ReactElement;
  if (format === "link") {
    const pad = 56;
    const picW = 500, picH = height - pad * 2;
    body = (
      <div style={{ display: "flex", width, height, backgroundColor: BG, padding: pad, gap: 48 }}>
        <div style={{ display: "flex", flexDirection: "column", justifyContent: "space-between", flex: 1 }}>
          <div style={{ display: "flex", flexDirection: "column" }}>
            <div style={{ display: "flex", ...eyebrow(17) }}>{content.eyebrow}</div>
            <div style={{ display: "flex", marginTop: 22, fontFamily: "Instrument Serif", fontSize: titleSize(96, content.title), lineHeight: 0.98, color: INK }}>{content.title}</div>
            <div style={{ display: "flex", marginTop: 20, fontFamily: "Inter", fontSize: 24, color: MUTED }}>{content.line}</div>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
            <Palette colours={content.palette} height={44} />
            <Footer size={16} text={footer} />
          </div>
        </div>
        {content.images.length > 0 ? await Pictures({ images: content.images, width: picW, height: picH, gap: 10, layout: "grid" }) : null}
      </div>
    );
  } else {
    const pad = format === "story" ? 84 : 64;
    const inner = width - pad * 2;
    const picH = format === "story" ? 900 : format === "portrait" ? 620 : 420;
    const bare = content.images.length === 0;
    // A card with no pictures is a type card: the title carries it.
    const title = titleSize(bare ? (format === "square" ? 150 : 184) : format === "square" ? 112 : 132, content.title);
    body = (
      <div style={{ display: "flex", flexDirection: "column", justifyContent: "space-between", width, height, backgroundColor: BG, padding: pad, paddingTop: format === "story" ? 150 : pad, paddingBottom: format === "story" ? 150 : pad }}>
        <div style={{ display: "flex", flexDirection: "column" }}>
          <div style={{ display: "flex", ...eyebrow(22) }}>{content.eyebrow}</div>
          {bare ? null : (
            <div style={{ display: "flex", marginTop: format === "story" ? 44 : 28 }}>
              {await Pictures({ images: content.images, width: inner, height: picH, gap: 12, layout: format === "square" ? "row" : "hero" })}
            </div>
          )}
        </div>
        <div style={{ display: "flex", flexDirection: "column" }}>
          <div style={{ display: "flex", fontFamily: "Instrument Serif", fontSize: title, lineHeight: 0.98, color: INK }}>{content.title}</div>
          <div style={{ display: "flex", marginTop: bare ? 36 : 22, fontFamily: "Inter", fontSize: bare ? 36 : 30, lineHeight: 1.35, color: MUTED }}>{content.line}</div>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 34 }}>
          <Palette colours={content.palette} height={format === "story" ? 110 : 72} />
          <Footer size={22} text={footer} />
        </div>
      </div>
    );
  }
  return new ImageResponse(body, {
    width,
    height,
    fonts: await loadFonts(),
    headers: { "X-Robots-Tag": "noindex", "Cache-Control": "private, max-age=300" },
  });
}

/** "Cool · Minimal · Archival": the strongest leans, in plain labels. */
export function leanLine(scores: AxisScore[]): string {
  const lead = leadingAxes(scores).slice(0, 3);
  if (lead.length === 0) return "A balanced eye";
  return lead.map((s) => (s.value >= 0 ? AXIS_INFO[s.axis].high : AXIS_INFO[s.axis].low).label).join(" · ");
}
