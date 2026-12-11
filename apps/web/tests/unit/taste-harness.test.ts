import { describe, expect, it } from "vitest";
import type Anthropic from "@anthropic-ai/sdk";
import {
  AnthropicLLM,
  chooseReferences,
  completeCritique,
  CRITIQUE_SYSTEM,
  compileContent,
  synthesisContent,
  SYNTHESIS_SYSTEM,
  type SynthesisInput,
} from "@/lib/providers/llm";
import { flaggedSlots, grammarText, mergeRefinement, pickExamples } from "@/lib/taste/harness";

const img = { data: "aGVsbG8=", media_type: "image/jpeg" as const };

const grammar = {
  essence: "Old pictures in new materials: museum light on black.",
  style_brief: "x ".repeat(120).trim(),
  negative_brief: "stock smiles, neon, stray text",
  palette_usage: "Near-black ground; gold #916C3E for the hero; lapis #263067 as the single accent.",
  lighting_rules: ["One hard key from the upper left", "Everything else falls to black"],
  composition_rules: ["One hero, centred", "Generous dark negative space", "Low camera"],
  materials: ["gold leaf", "holographic foil"],
  motifs: [{ motif: "angel wings", use_when: "the request is celebratory" }],
  signature_moves: ["Finish carries the image, not props", "Black is a material"],
  never: ["daylight", "white backgrounds"],
  mood: ["gilded", "hushed", "devotional"],
  gaps: [],
  confidence: "medium" as const,
};

/** A stand-in for the Anthropic client that records requests and replays canned answers. */
function fakeClient(answers: (string | { refusal: true })[]) {
  const calls: Record<string, unknown>[] = [];
  const client = {
    beta: {
      messages: {
        create: async (params: Record<string, unknown>) => {
          calls.push(params);
          const a = answers.shift() ?? "{}";
          if (typeof a !== "string") return { model: "claude-opus-5-5", stop_reason: "refusal", content: [], usage: { input_tokens: 10, output_tokens: 0 } };
          return { model: "claude-opus-5-5", stop_reason: "end_turn", content: [{ type: "thinking", thinking: "" }, { type: "text", text: a }], usage: { input_tokens: 1000, output_tokens: 200 } };
        },
      },
    },
  };
  return { client: client as unknown as Anthropic, calls };
}

const synthesisInput: SynthesisInput = {
  brandName: "Demo Studio",
  industry: "fragrance",
  kit: { colors: ["#916C3E"], fonts: ["Instrument Serif"], doList: ["Show the product"], dontList: ["No neon"] },
  stats: { palette: [{ hex: "#916C3E", role: "primary", weight: 0.4 }], mood: ["moody"], lighting: ["low-key"], composition: ["centred"] },
  positives: [
    { role: "past work", caption: "Gold-leaf angel", image: img },
    { role: "product", caption: null, image: img },
    { role: "inspiration", caption: "Chrome Earth", image: img },
  ],
  negatives: [{ role: "rejected generation", note: "looks like stock", image: img }],
};

describe("taste harness: learn", () => {
  it("shows Claude every image with its role, examples before counter-examples, and the reason for a rejection", () => {
    const blocks = synthesisContent(synthesisInput);
    const texts = blocks.flatMap((b) => (b.type === "text" ? [b.text] : []));
    expect(blocks.filter((b) => b.type === "image")).toHaveLength(4);
    expect(texts[0]).toContain("Never (from the brand's don't-list): No neon");
    const order = texts.findIndex((t) => t.startsWith("EXAMPLES")) < texts.findIndex((t) => t.startsWith("COUNTER-EXAMPLES"));
    expect(order).toBe(true);
    expect(texts).toContain("#1 · past work · Gold-leaf angel");
    expect(texts).toContain("#4 · rejected generation · reason given: looks like stock");
  });

  it("asks for the grammar with high effort, structured output and refusal fallbacks", async () => {
    const { client, calls } = fakeClient([JSON.stringify(grammar)]);
    const g = await new AnthropicLLM(client).synthesizeTaste(synthesisInput);
    expect(g.essence).toBe(grammar.essence);
    const req = calls[0]!;
    expect(req.system).toBe(SYNTHESIS_SYSTEM);
    expect(req.max_tokens).toBe(16000);
    expect(req.fallbacks).toBe("default");
    expect(req.betas).toEqual(["server-side-fallback-2026-07-01"]);
    const oc = req.output_config as { effort: string; format: { type: string } };
    expect(oc.effort).toBe("high");
    expect(oc.format.type).toBe("json_schema");
  });

  it("retries once with the validation error, then accepts the corrected answer", async () => {
    const { client, calls } = fakeClient([JSON.stringify({ ...grammar, essence: "" }), JSON.stringify(grammar)]);
    const g = await new AnthropicLLM(client).synthesizeTaste(synthesisInput);
    expect(g.essence).toBe(grammar.essence);
    expect(calls).toHaveLength(2);
    const second = calls[1]!.messages as { role: string; content: unknown }[];
    expect(second.at(-1)!.content).toMatch(/That output was invalid \(essence:/);
  });

  it("gives up on a refusal instead of retrying it", async () => {
    const { client, calls } = fakeClient([{ refusal: true }]);
    await expect(new AnthropicLLM(client).synthesizeTaste(synthesisInput)).rejects.toThrow(/declined/);
    expect(calls).toHaveLength(1);
  });

  it("picks brand work first, approved outputs next, inspiration last; never-examples and rejections are counter-examples", () => {
    const row = (id: string, o: Partial<{ origin: string; owned: boolean; past: boolean; product: boolean; rating: "approved" | "rejected" | "favorite" | null }>) => ({
      id, origin: o.origin ?? "upload", is_brand_owned: Boolean(o.owned), is_past_work: Boolean(o.past), is_product_photo: Boolean(o.product),
      caption: null, rating: o.rating ?? null, reason: null,
    });
    const rows = [
      row("insp", { origin: "extension" }),
      row("gen-ok", { origin: "generated", rating: "approved" }),
      row("gen-bad", { origin: "generated", rating: "rejected" }),
      row("past", { past: true }),
      row("never", {}),
      row("gen-unrated", { origin: "generated" }),
    ];
    const { positives, negatives } = pickExamples(rows, new Set(["never"]), []);
    expect(positives.map((p) => `${p.row.id}:${p.role}`)).toEqual(["past:past work", "gen-ok:approved generation", "insp:inspiration"]);
    expect(negatives.map((p) => `${p.row.id}:${p.role}`).sort()).toEqual(["gen-bad:rejected generation", "never:never example"]);
  });
});

describe("taste harness: direct", () => {
  const candidates = [
    { id: "u1", caption: null, userSelected: true, image: img },
    { id: "t1", caption: "gold angel", userSelected: false, image: img },
    { id: "t2", caption: null, userSelected: false, image: img },
  ];
  it("keeps the user's own references, drops ids Claude made up, and caps the rest", () => {
    expect(chooseReferences(["t2", "nope", "t1"], { candidates, maxRefs: 2 })).toEqual(["u1", "t2"]);
    expect(chooseReferences([], { candidates, maxRefs: 6 })).toEqual(["u1"]);
  });
  it("marks user-selected candidates and passes the brand grammar and aspect ratio", () => {
    const blocks = compileContent({ userPrompt: "a perfume bottle", mode: "generate", format: { width: 1080, height: 1350, ratio: "4:5" },
      brand: grammarText({ style_brief: "Brief.", grammar, palette: [{ hex: "#916C3E", role: "primary" }] }), negativeBrief: "neon", candidates, maxRefs: 6, imageModel: "fal-ai/nano-banana/edit" });
    const texts = blocks.flatMap((b) => (b.type === "text" ? [b.text] : []));
    expect(texts[0]).toContain("Aspect ratio 4:5");
    expect(texts[0]).toContain("Essence: Old pictures in new materials");
    expect(texts[0]).toContain("Motifs (only when the request invites them): angel wings (the request is celebratory)");
    expect(texts).toContain("id u1 · selected by the user");
  });
  it("renders a plain brief when there is no grammar yet", () => {
    expect(grammarText({ style_brief: "Soft daylight.", grammar: null })).toBe("Style: Soft daylight.");
    expect(grammarText(null)).toMatch(/No brand profile yet/);
  });
});

describe("taste harness: judge", () => {
  const review = (index: number, score: number, defects: ("stray_text" | "off_palette")[] = []) =>
    ({ index, score, palette: score, light: score, composition: score, finish: score, defects, note: "n" });

  it("returns one review per output in order, filling gaps, and keeps the prompt when no revision is given", () => {
    const c = completeCritique({ outputs: [review(2, 80)], revised_prompt: " " }, 3, "original");
    expect(c.outputs.map((o) => o.index)).toEqual([1, 2, 3]);
    expect(c.outputs[0]!.defects).toEqual(["off_brief"]);
    expect(c.revised_prompt).toBe("original");
  });
  it("flags low scores and anything with a defect", () => {
    expect(flaggedSlots([review(1, 90), review(2, 55), review(3, 88, ["stray_text"])], 0.6)).toEqual([1, 2]);
  });
  it("replaces a flagged image only when the retry scores higher", () => {
    const merged = mergeRefinement(
      [{ item: "a", review: review(1, 90) }, { item: "b", review: review(2, 40) }, { item: "c", review: review(3, 70, ["stray_text"]) }],
      [1, 2],
      [{ item: "b2", review: review(1, 75) }, { item: "c2", review: review(2, 65) }],
    );
    expect(merged.map((m) => `${m.item}:${m.refined}`)).toEqual(["a:false", "b2:true", "c:false"]);
  });
  it("asks Claude to judge every candidate with the calibrated rubric", async () => {
    const { client, calls } = fakeClient([JSON.stringify({ outputs: [review(1, 72), review(2, 91)], revised_prompt: "better" })]);
    const c = await new AnthropicLLM(client).critiqueOutputs({ userPrompt: "p", prompt: "orig", brand: "b", negativeBrief: "", references: [img], outputs: [img, img] });
    expect(c.outputs.map((o) => o.score)).toEqual([72, 91]);
    expect(calls[0]!.system).toBe(CRITIQUE_SYSTEM);
    const content = (calls[0]!.messages as { content: { type: string; text?: string }[] }[])[0]!.content;
    expect(content.filter((b) => b.type === "image")).toHaveLength(3);
    expect(content.at(-1)!.text).toBe("Review all 2 candidates.");
  });
});
