/**
 * The quiz image set: public-domain and CC0 images from Wikimedia Commons, stored under
 * public/quiz with a manifest (built by scripts/quiz-images.ts, labelled by scripts/quiz-label.ts).
 * Every entry keeps its title, maker, licence and source page; they are listed on /credits.
 */
import manifest from "@/public/quiz/manifest.json";
import type { QuizImage } from "./axes";

export const QUIZ_IMAGES = manifest as unknown as QuizImage[];
export const QUIZ_BY_ID = new Map(QUIZ_IMAGES.map((i) => [i.id, i]));

export function quizImage(id: string): QuizImage | null {
  return QUIZ_BY_ID.get(id) ?? null;
}

/** What a page may show of an image: enough to render and credit it. */
export interface PublicImage {
  id: string;
  src: string;
  small: string;
  width: number;
  height: number;
  alt: string;
  title: string;
  creator: string;
  year: string;
  license: string;
  page: string;
}

export function publicImage(i: QuizImage): PublicImage {
  return { id: i.id, src: i.src, small: i.small, width: i.width, height: i.height, alt: i.alt, title: i.title, creator: i.creator, year: i.year, license: i.license, page: i.page };
}

export const publicImages = (ids: string[]): PublicImage[] => ids.flatMap((id) => { const i = QUIZ_BY_ID.get(id); return i ? [publicImage(i)] : []; });
