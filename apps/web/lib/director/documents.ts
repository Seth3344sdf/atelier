/**
 * Documents the director writes from a direction: the photoshoot brief (E12), the campaign's
 * creative strategy (E14) and the campaign concept (E17). The shapes, and the local versions built
 * from the direction and the profile without Claude. Pure; unit tested in
 * tests/unit/director-documents.test.ts.
 */
import { z } from "zod";
import { CHANNELS, getPreset, presetsForChannels, type ChannelId } from "@atelier/shared";
import type { DirectionContent, Shot } from "./model";
import { shotSchema } from "./model";

const line = (max = 300) => z.string().trim().min(1).max(max);

/** A photoshoot brief. Every field is something a photographer or stylist can act on. */
export const shootBriefSchema = z.object({
  title: line(120),
  /** What the shoot is for, in two or three sentences. */
  objective: line(600),
  /** The one idea every frame has to carry. */
  idea: line(500),
  shot_list: z.array(shotSchema).min(1).max(8),
  set_and_props: z.array(line()).max(8),
  light: z.array(line()).max(6),
  styling: z.array(line()).max(6),
  /** What must not appear. */
  avoid: z.array(line()).max(8),
  /** Sizes to deliver, as "Label, WxH". */
  deliverables: z.array(line(120)).max(24),
  /** Images of the workspace's own to bring to the shoot. */
  reference_asset_ids: z.array(z.string().uuid()).max(8).default([]),
});
export type ShootBrief = z.infer<typeof shootBriefSchema>;

export const strategySchema = z.object({
  title: line(120),
  objective: line(500),
  audience: line(500),
  idea: line(500),
  /** Three or four things every image shares, each with the rule it comes from when there is one. */
  visual_pillars: z.array(z.object({ title: line(80), text: line(), rule: z.string().max(300).nullable().default(null) })).min(2).max(5),
  /** Where it runs: "Instagram: post 1080x1350, story 1080x1920". */
  formats: z.array(line(200)).max(12),
  /** How success is judged. Proposals to agree, not measurements. */
  success: z.array(line()).min(1).max(5),
});
export type Strategy = z.infer<typeof strategySchema>;

export const DEFAULT_CHANNELS: ChannelId[] = ["instagram"];

export function deliverablesFor(channels: readonly string[]): string[] {
  return presetsForChannels(channels).flatMap((id) => {
    const p = getPreset(id);
    return p ? [`${p.label}, ${p.width}×${p.height}`] : [];
  });
}

export function formatsFor(channels: readonly string[]): string[] {
  return channels.flatMap((c) => {
    const def = CHANNELS[c as ChannelId];
    if (!def) return [];
    const sizes = def.presets.flatMap((id) => {
      const p = getPreset(id);
      return p ? [`${p.label.toLowerCase()} ${p.width}×${p.height}`] : [];
    });
    return [`${def.label}: ${sizes.join(", ")}`];
  });
}

export interface DocContext {
  brief: string;
  profile: string;
  never: string[];
  channels: readonly string[];
  /** Owned or generated images that may leave the workspace on paper. */
  reference_asset_ids: string[];
  campaign?: string | null;
}

const uniq = (xs: string[]) => [...new Set(xs.map((x) => x.trim()).filter(Boolean))];

export function localShootBrief(c: DirectionContent, ctx: DocContext): ShootBrief {
  const recs = c.recommendations;
  return {
    title: `${c.name}: photoshoot brief`.slice(0, 120),
    objective: `${ctx.brief.trim().replace(/[.!?]+$/, "")}. Shot in the direction “${c.name}” for the ${ctx.profile} profile.`.slice(0, 600),
    idea: c.idea,
    shot_list: c.shots,
    set_and_props: uniq([...recs.environments.map((r) => r.text), ...recs.materials.map((r) => r.text)]).slice(0, 8),
    light: uniq([...recs.lighting.map((r) => r.text), ...c.shots.map((s) => s.light_setup)]).slice(0, 6),
    styling: uniq([...c.shots.map((s) => s.styling), `Colour: ${c.palette_use}`]).slice(0, 6),
    avoid: uniq(ctx.never).slice(0, 8),
    deliverables: deliverablesFor(ctx.channels.length ? ctx.channels : DEFAULT_CHANNELS),
    reference_asset_ids: ctx.reference_asset_ids.slice(0, 8),
  };
}

export function localStrategy(c: DirectionContent, ctx: DocContext): Strategy {
  const recs = c.recommendations;
  const pillars = [
    ...recs.lighting.slice(0, 1).map((r) => ({ title: "Light", text: r.text, rule: r.rule })),
    ...recs.composition.slice(0, 1).map((r) => ({ title: "Composition", text: r.text, rule: r.rule })),
    ...recs.materials.slice(0, 1).map((r) => ({ title: "Materials", text: r.text, rule: r.rule })),
    { title: "Colour", text: c.palette_use, rule: null },
    { title: "Look", text: c.look, rule: null },
  ].slice(0, 4);
  const channels = ctx.channels.length ? ctx.channels : DEFAULT_CHANNELS;
  return {
    title: `${ctx.campaign ?? c.name}: creative strategy`.slice(0, 120),
    objective: `${ctx.brief.trim().replace(/[.!?]+$/, "")}.`.slice(0, 500),
    audience: "Not stated in the brief. Name who this is for before production: the brief gives no audience, and this basic version does not guess one.",
    idea: c.idea,
    visual_pillars: pillars,
    formats: formatsFor(channels),
    success: [
      "The client approves the set in the first review round.",
      `Every final image keeps the rules this direction follows (${c.follows.length} of the ${ctx.profile} profile's).`,
      "Agree one number per channel before launch (for example saves on Instagram, click-through on ads) and compare it with the last campaign.",
    ],
  };
}

// ---------------------------------------------------------------------------
// E17 Campaign concept across formats
// ---------------------------------------------------------------------------

export const CONCEPT_MAX_HEROES = 4;

export const conceptSchema = z.object({
  /** Copy lines to set as text over the images (real type at export, never drawn by the image model). */
  copy_lines: z.array(line(80)).min(1).max(5),
  /** Frames of a short video, in order. */
  storyboard: z.array(z.object({ frame: z.number().int().min(1).max(12), shot: line(200), motion: line(200), seconds: z.number().min(1).max(10) })).min(3).max(8),
});
export type Concept = z.infer<typeof conceptSchema>;

/** What the campaign's images are generated from. */
export function conceptPrompt(c: DirectionContent, brief: string): string {
  const recs = [...c.recommendations.lighting, ...c.recommendations.composition, ...c.recommendations.materials, ...c.recommendations.environments].map((r) => r.text);
  return [brief.trim(), `Direction “${c.name}”: ${c.idea}`, c.look, recs.length ? `Art direction: ${recs.slice(0, 6).join("; ")}.` : "", `Colour: ${c.palette_use}`].filter(Boolean).join("\n").slice(0, 1900);
}

const motionFor = (s: Shot, i: number) => (i === 0 ? "Slow push in" : /detail|close|macro/i.test(`${s.title} ${s.lens}`) ? "Rack focus across the surface" : "Slow lateral move, subject held in frame");

export function localConcept(c: DirectionContent, brief: string): Concept {
  const subject = brief.trim().replace(/\s+/g, " ").replace(/[.!?]+$/, "");
  const head = subject.split(/[,:;]/)[0]!.trim().slice(0, 60);
  const frames = [...c.shots, { ...c.shots[0]!, title: "End frame", description: `${c.shots[0]!.description}, held, with room for the logo` }].slice(0, 6);
  return {
    copy_lines: [...new Set([head, c.name, `${head}, ${c.name.toLowerCase()}`.slice(0, 80)])].slice(0, 3),
    storyboard: frames.map((s, i) => ({ frame: i + 1, shot: `${s.title}: ${s.description}`.slice(0, 200), motion: i === frames.length - 1 ? "Hold" : motionFor(s, i), seconds: i === frames.length - 1 ? 2 : 3 })),
  };
}

/** Credits a concept will use: one per hero image. Stated before anything is generated. */
export function conceptCost(heroes: number): number {
  return Math.max(0, Math.min(CONCEPT_MAX_HEROES, Math.floor(heroes)));
}
