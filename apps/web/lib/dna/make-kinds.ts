/** "Make something from your taste" (B13 to B16): the four choices. No I/O: safe for client components. */
import type { SizePresetId } from "@atelier/shared";

export const MAKE_KINDS = ["home", "fashion", "cover", "identity"] as const;
export type MakeKind = (typeof MAKE_KINDS)[number];

export interface MakeSpec {
  label: string;
  blurb: string;
  /** A quiz image that stands for the choice. */
  image: string;
  /** One generation per part; the drafts are split between the parts. */
  parts: { role: string; label: string; size: SizePresetId; outputs: number; prompt: string }[];
}

const NO_TEXT = "No text, letters, logos or watermarks anywhere in the image.";

export const MAKE_SPECS: Record<MakeKind, MakeSpec> = {
  home: {
    label: "Your dream home",
    blurb: "Four rooms of a house that follows your taste.",
    image: "/quiz/q-007-s.jpg",
    parts: [{
      role: "room", label: "Rooms", size: "fb_ig_landscape", outputs: 4,
      prompt: `Interior photograph of a room in a private home designed entirely in this taste: architecture, furniture, materials, objects and light all follow it. Editorial interiors photography, natural perspective, no people. ${NO_TEXT}`,
    }],
  },
  fashion: {
    label: "Your fashion collection",
    blurb: "Four looks from a collection in your palette and mood.",
    image: "/quiz/q-051-s.jpg",
    parts: [{
      role: "look", label: "Looks", size: "ig_post", outputs: 4,
      prompt: `One full-length look from a fashion collection designed in this taste: cut, fabric, colour and styling all follow it. Shown on a mannequin or a model seen from a distance against a plain studio ground, lookbook photography. ${NO_TEXT}`,
    }],
  },
  cover: {
    label: "Your magazine cover",
    blurb: "Four cover pictures. The masthead is set as real type on top, not drawn by the model.",
    image: "/quiz/q-047-s.jpg",
    parts: [{
      role: "cover", label: "Covers", size: "ig_post", outputs: 4,
      prompt: `Cover photograph for an independent culture magazine in this taste: one strong subject, with calm, uncluttered space in the top third where a title will be placed later. ${NO_TEXT}`,
    }],
  },
  identity: {
    label: "Your brand identity",
    blurb: "A starting board: two logo directions, your palette and type, and two application pictures.",
    image: "/quiz/q-036-s.jpg",
    parts: [
      {
        role: "logo", label: "Logo directions", size: "ig_square", outputs: 2,
        prompt: `Flat vector graphic, not a photograph and not an object: one simple abstract brand symbol drawn in solid shapes, centred on a plain flat ground, two colours from the palette, generous margin, no shading, no shadow. Symbol only. ${NO_TEXT}`,
      },
      {
        role: "application", label: "In use", size: "fb_ig_landscape", outputs: 2,
        prompt: `Still life of unbranded stationery and packaging (blank cards, a box, a paper bag) in this taste, showing the palette and materials of a brand identity. Studio photograph from above. ${NO_TEXT}`,
      },
    ],
  },
};

export const MAKE_DRAFTS = 4;
export const NOTE_MAX = 240;
