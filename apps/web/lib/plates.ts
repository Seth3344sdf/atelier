/**
 * The plates on the public pages: public-domain images given one of three material finishes.
 * Every source is public domain or CC0 on Wikimedia Commons (see scripts/commons-sources.json for
 * title, maker, licence and link); the finish is rendered by scripts/plates.ts. Nothing is drawn
 * by hand and nothing is AI-generated.
 */
import sources from "@/scripts/commons-sources.json";

export type Material = "holo" | "chrome" | "gold";

export const MATERIALS: Record<Material, { label: string; pair: string }> = {
  holo: { label: "Holographic foil", pair: "Botanical print" },
  chrome: { label: "Liquid chrome", pair: "NASA photograph" },
  gold: { label: "Gold leaf", pair: "Medieval painting" },
};

export interface CommonsSource {
  slug: string;
  family: "botanical" | "nasa" | "medieval";
  title: string;
  creator: string;
  year: string;
  license: string;
  page: string;
  original: string;
  fetch: string;
}

export const SOURCES = sources as CommonsSource[];

export const PLATES = [
  { name: "holo-canna", material: "holo", source: "besler-canna", raw: "src-canna" },
  { name: "holo-crown", material: "holo", source: "besler-crown-imperial", raw: null },
  { name: "holo-oleander", material: "holo", source: "besler-oleander", raw: null },
  { name: "holo-rose", material: "holo", source: "redoute-gallica", raw: "src-rose" },
  { name: "chrome-earth", material: "chrome", source: "blue-marble", raw: "src-earth" },
  { name: "chrome-saturn", material: "chrome", source: "saturn-rings", raw: "src-saturn" },
  { name: "chrome-earthrise", material: "chrome", source: "earthrise", raw: null },
  { name: "chrome-iapetus", material: "chrome", source: "iapetus", raw: null },
  { name: "gold-angel", material: "gold", source: "martini-gabriel-lilies", raw: "src-angel" },
  { name: "gold-gabriel", material: "gold", source: "martini-angel", raw: null },
  { name: "gold-wilton", material: "gold", source: "wilton-right", raw: "src-wilton" },
  { name: "gold-king", material: "gold", source: "wilton-edward", raw: null },
] as const satisfies readonly { name: string; material: Material; source: string; raw: string | null }[];

export type PlateName = (typeof PLATES)[number]["name"];

export function plate(name: PlateName) {
  const p = PLATES.find((x) => x.name === name)!;
  const source = SOURCES.find((s) => s.slug === p.source)!;
  return { ...p, src: `/plates/${p.name}.jpg`, rawSrc: p.raw ? `/plates/${p.raw}.jpg` : null, source, alt: `${source.title}, ${source.creator}, rendered in ${MATERIALS[p.material].label.toLowerCase()}` };
}
