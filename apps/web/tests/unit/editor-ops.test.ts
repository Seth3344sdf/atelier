import { describe, expect, it } from "vitest";
import { editOpsSchema, EditPlanError, executionFor, interpretLocal, opsCredits, opsLabel, treatmentOps, type EditOp } from "@/lib/editor/ops";
import { buildIdeas, STARTER_IDEAS } from "@/lib/editor/ideas";
import { detectDefects } from "@/lib/editor/defects";
import { creativityPlan, lookOf, referenceRoleText, routeModel, wantsLettering, type ModelSpec } from "@/lib/editor/router";
import { rankDrafts, rankReason } from "@/lib/generations-read";
import { buildFix } from "@/lib/editor/why";
import { generateRequestSchema } from "@atelier/shared";

describe("interpretLocal: an instruction becomes structured operations", () => {
  it("reads a lighting change and picks the preset", () => {
    expect(interpretLocal("make the light warmer")).toEqual([{ type: "light", preset: "warmer", text: "make the light warmer" }]);
    expect(interpretLocal("golden hour lighting")[0]).toMatchObject({ type: "light", preset: "golden_hour" });
  });
  it("reads a removal with its target", () => {
    expect(interpretLocal("remove the cup")).toEqual([{ type: "remove", target: "the cup" }]);
  });
  it("splits two changes joined by and", () => {
    const ops = interpretLocal("make the light warmer and remove the cup");
    expect(ops.map((o) => o.type)).toEqual(["light", "remove"]);
  });
  it("uses the selection when one is marked", () => {
    expect(interpretLocal("remove this", { hasSelection: true })).toEqual([{ type: "remove", selected: true, target: undefined }]);
    expect(interpretLocal("a brass candlestick", { hasSelection: true })).toEqual([{ type: "replace", with: "a brass candlestick", selected: true }]);
  });
  it("reads a background change, a restyle and an upscale", () => {
    expect(interpretLocal("change the background to a marble counter")).toEqual([{ type: "background", description: "a marble counter" }]);
    expect(interpretLocal("make it more me")).toEqual([{ type: "restyle" }]);
    expect(interpretLocal("upscale 4x")).toEqual([{ type: "upscale", factor: 4 }]);
    expect(interpretLocal("remove the background")).toEqual([{ type: "cutout" }]);
  });
  it("passes anything else through unchanged, never inventing detail", () => {
    expect(interpretLocal("add a sprig of rosemary on the board")).toEqual([{ type: "instruct", text: "add a sprig of rosemary on the board" }]);
  });
  it("always produces operations the schema accepts", () => {
    for (const t of ["warmer", "remove the cup and make it softer", "swap the table for marble", "x y z"]) expect(editOpsSchema.safeParse(interpretLocal(t)).success).toBe(true);
  });
});

describe("executionFor: how a list of operations runs", () => {
  it("folds several instructions into one edit (one image-model call, one credit)", () => {
    const ops: EditOp[] = [{ type: "light", preset: "warmer" }, { type: "remove", target: "the cup" }];
    const e = executionFor(ops);
    expect(e.pipeline).toBe("edit");
    expect(e.prompt).toMatch(/^1\. Make the light warmer.*2\. Remove the cup/);
    expect(opsCredits(ops)).toBe(1);
  });
  it("runs grade and text locally, for no credit", () => {
    const ops: EditOp[] = [{ type: "grade", strength: 0.5 }];
    expect(executionFor(ops)).toMatchObject({ pipeline: "local", aiOps: [], postOps: ops });
    expect(opsCredits(ops)).toBe(0);
  });
  it("keeps local steps as post-steps of an AI edit", () => {
    const e = executionFor([{ type: "restyle" }, { type: "grade", strength: 0.4 }]);
    expect(e.pipeline).toBe("restyle");
    expect(e.postOps).toEqual([{ type: "grade", strength: 0.4 }]);
  });
  it("uses the inpaint pipeline for a selection and asks for the selection", () => {
    expect(executionFor([{ type: "remove", selected: true }])).toMatchObject({ pipeline: "inpaint", needsSelection: true });
  });
  it("routes background, expand, upscale and cut-out to their own pipelines", () => {
    expect(executionFor([{ type: "background", description: "a beach" }]).pipeline).toBe("background");
    expect(executionFor([{ type: "expand", size_preset: "story" }]).pipeline).toBe("expand");
    expect(executionFor([{ type: "upscale", factor: 2 }]).pipeline).toBe("upscale");
    expect(executionFor([{ type: "cutout" }]).pipeline).toBe("remove_bg");
    expect(opsCredits([{ type: "upscale", factor: 2 }])).toBe(2);
  });
  it("refuses combinations it cannot run as one step, with a plain reason", () => {
    expect(() => executionFor([{ type: "remove", selected: true }, { type: "light", preset: "warmer" }])).toThrow(EditPlanError);
    expect(() => executionFor([{ type: "upscale", factor: 2 }, { type: "light", preset: "warmer" }])).toThrow(/on its own/);
  });
  it("labels versions briefly", () => {
    expect(opsLabel([{ type: "restyle" }])).toBe("More me");
    expect(opsLabel([{ type: "light", preset: "golden_hour" }, { type: "grade", strength: 0.3 }])).toBe("Light: golden hour +1");
  });
});

describe("treatmentOps: what of a version chain can be repeated elsewhere", () => {
  it("drops selections and size changes and keeps the last grade only", () => {
    const chain: EditOp[][] = [
      [{ type: "light", preset: "softer" }],
      [{ type: "remove", selected: true }],
      [{ type: "grade", strength: 0.2 }],
      [{ type: "upscale", factor: 2 }],
      [{ type: "grade", strength: 0.6 }],
    ];
    expect(treatmentOps(chain)).toEqual([{ type: "light", preset: "softer" }, { type: "grade", strength: 0.6 }]);
  });
});

describe("one-tap ideas", () => {
  it("draws on the taste and recent work, then fills with starters", () => {
    const ideas = buildIdeas({ motifs: [{ motif: "bread on linen" }], subjects: ["candles"], mood: ["calm"], lighting: ["Soft window light"], recentPrompts: ["Our loaf on a marble counter"], products: 2 });
    expect(ideas.length).toBeGreaterThanOrEqual(4);
    expect(ideas.length).toBeLessThanOrEqual(6);
    expect(ideas[0]).toEqual({ text: "Our loaf on a marble counter, a new angle", basis: "recent" });
    expect(ideas.some((i) => i.basis === "taste" && /Bread on linen, soft window light/.test(i.text))).toBe(true);
    expect(new Set(ideas.map((i) => i.text)).size).toBe(ideas.length);
  });
  it("gives starters, labelled as such, when there is no taste yet", () => {
    const ideas = buildIdeas({ motifs: [], subjects: [], mood: [], lighting: [], recentPrompts: [], products: 0 });
    expect(ideas).toHaveLength(6);
    expect(ideas.every((i) => i.basis === "starter" && STARTER_IDEAS.includes(i.text))).toBe(true);
  });
});

describe("an empty prompt with references is valid", () => {
  const ws = "3b241101-e2bb-4255-8caf-4136c566a962";
  it("accepts generate and references modes without a prompt when references are chosen", () => {
    expect(generateRequestSchema.safeParse({ workspace_id: ws, mode: "generate", prompt: "", reference_asset_ids: [ws] }).success).toBe(true);
    expect(generateRequestSchema.safeParse({ workspace_id: ws, mode: "references", prompt: "", reference_asset_ids: [ws] }).success).toBe(true);
  });
  it("still asks for a prompt when there is nothing to go on", () => {
    expect(generateRequestSchema.safeParse({ workspace_id: ws, mode: "generate", prompt: "" }).success).toBe(false);
    expect(generateRequestSchema.safeParse({ workspace_id: ws, mode: "edit", prompt: "", source_asset_id: ws }).success).toBe(false);
  });
});

describe("local defect checks", () => {
  const img = (w: number, h: number, f: (x: number, y: number) => number) => Uint8Array.from({ length: w * h }, (_, i) => f(i % w, Math.floor(i / w)));
  it("flags a flat image as blank", () => {
    expect(detectDefects(img(64, 64, () => 128), 64, 64)).toEqual(["blank"]);
  });
  it("flags solid bars top and bottom around a busy middle", () => {
    const g = img(64, 64, (x, y) => (y < 6 || y >= 58 ? 0 : (x * 37 + y * 91) % 255));
    expect(detectDefects(g, 64, 64)).toEqual(["letterbox"]);
  });
  it("leaves an ordinary picture and a plain studio backdrop alone", () => {
    expect(detectDefects(img(64, 64, (x, y) => (x * 37 + y * 91) % 255), 64, 64)).toEqual([]);
    const backdrop = img(64, 64, (x, y) => (x > 20 && x < 44 && y > 20 && y < 44 ? (x * 53) % 255 : 240));
    expect(detectDefects(backdrop, 64, 64)).toEqual([]);
  });
});

describe("model router", () => {
  const spec = (id: string, over: Partial<ModelSpec>): ModelSpec => ({ id, label: id, ops: ["generate"], tier: "final", maxReferences: 0, goodAt: ["photo"], costUsd: 0.04, latency: "seconds", restrictions: [], ...over });
  const specs = [
    spec("draft", { tier: "draft", costUsd: 0.003 }),
    spec("t2i", {}),
    spec("refs", { maxReferences: 14, ops: ["generate", "edit"] }),
    spec("letters", { goodAt: ["lettering", "illustration"] }),
    spec("fill", { ops: ["inpaint"] }),
  ];
  const need = { op: "generate" as const, quality: "final" as const, references: 0, lettering: false, look: "unknown" as const };
  it("uses the reference-capable model when references are attached, and says why", () => {
    const r = routeModel(specs, { ...need, references: 3 });
    expect(r.model).toBe("refs");
    expect(r.reason).toMatch(/3 reference images/);
  });
  it("uses the text-to-image model without references", () => {
    expect(routeModel(specs, need).model).toBe("t2i");
  });
  it("prefers the lettering model when the prompt asks for words", () => {
    expect(wantsLettering('a poster with the words "Open late"')).toBe(true);
    expect(wantsLettering("a loaf on linen")).toBe(false);
    expect(routeModel(specs, { ...need, lettering: true }).model).toBe("letters");
  });
  it("never leaves the price tier: a draft stays a draft and warns about what it cannot do", () => {
    const r = routeModel(specs, { ...need, quality: "draft", references: 2, lettering: true });
    expect(r.model).toBe("draft");
    expect(r.warnings.join(" ")).toMatch(/cannot use reference images/);
    expect(r.warnings.join(" ")).toMatch(/text layer/);
  });
  it("honours a manual choice only when it is valid for the request", () => {
    expect(routeModel(specs, { ...need, override: "letters" })).toMatchObject({ model: "letters", overridden: true });
    expect(routeModel(specs, { ...need, override: "draft" })).toMatchObject({ model: "t2i", overridden: false });
    expect(routeModel(specs, { ...need, override: "nope" }).overridden).toBe(false);
  });
  it("picks the one model for other operations", () => {
    expect(routeModel(specs, { ...need, op: "inpaint" }).model).toBe("fill");
    expect(lookOf("a watercolour of a fig")).toBe("illustration");
    expect(lookOf("85mm portrait photo")).toBe("photo");
  });
});

describe("creativity slider", () => {
  it("is neutral in the middle", () => {
    expect(creativityPlan(50)).toMatchObject({ level: "balanced", line: null, refine: true });
    expect(creativityPlan(undefined).level).toBe("balanced");
  });
  it("tightens toward the taste at the low end", () => {
    const p = creativityPlan(10);
    expect(p.level).toBe("closer");
    expect(p.line).toMatch(/strictly/);
    expect(p.tasteReferences).toBe(10);
  });
  it("loosens at the high end: fewer references, no corrective retry", () => {
    const p = creativityPlan(90);
    expect(p.level).toBe("surprising");
    expect(p.line).toMatch(/two unexpected choices/);
    expect(p.tasteReferences).toBe(1);
    expect(p.refine).toBe(false);
    expect(creativityPlan(70).tasteReferences).toBe(3);
  });
});

describe("reference roles in the compiled prompt", () => {
  const a = "a", b = "b", c = "c";
  it("names which attached image supplies what, by position", () => {
    const t = referenceRoleText([{ asset_id: a, role: "light", strength: 90 }, { asset_id: b, role: "composition", strength: 20 }], [a, b, c]);
    expect(t).toMatch(/attached image 1 supplies the lighting.*follow it closely/);
    expect(t).toMatch(/attached image 2 supplies the composition.*as a light hint/);
    expect(t).not.toMatch(/image 3/);
  });
  it("shifts the numbering when a source image comes first, and skips references that are not attached", () => {
    expect(referenceRoleText([{ asset_id: b, role: "colour", strength: 50 }, { asset_id: "gone", role: "style", strength: 50 }], [a, b], 1)).toMatch(/^Reference roles: attached image 3 supplies the colour palette \(follow it clearly\) and nothing else\./);
    expect(referenceRoleText([], [a])).toBe("");
  });
});

describe("draft ranking", () => {
  it("ranks by score, best first, and explains from what was measured", () => {
    const ranks = rankDrafts([{ asset_id: "x", score: 0.4 }, { asset_id: "y", score: 0.9 }, { asset_id: "z", score: 0.7 }]);
    expect([ranks.get("y"), ranks.get("z"), ranks.get("x")]).toEqual([1, 2, 3]);
    expect(rankReason({ asset_id: "y", flagged: false, embedding_score: 0.81, palette_score: 0.5 })).toBe("Measured against your taste: overall look 81%, palette 50%.");
    expect(rankReason({ asset_id: "y", flagged: false, critic: { note: "Light is right; crop is tight.", defects: [] } })).toBe("Review: Light is right; crop is tight.");
  });
  it("does not rank a single draft", () => {
    expect(rankDrafts([{ asset_id: "x", score: 0.4 }]).size).toBe(0);
  });
});

describe("Why? fix instruction", () => {
  it("joins the fixes into one edit and keeps the rest of the image", () => {
    expect(buildFix([{ kind: "rule", text: "", fix: "Change the image so it follows this rule: “Soft window light”" }, { kind: "defect", text: "", fix: "Remove the stray text." }]))
      .toBe("Change the image so it follows this rule: “Soft window light”. Remove the stray text. Keep the subject, the composition and everything else as they are.");
    expect(buildFix([])).toBeNull();
  });
});

describe("click to select (colour wand)", () => {
  it("selects the connected area of similar colour and stops at an edge", async () => {
    const { floodSelect, maskCoverage } = await import("@/lib/editor/wand");
    const w = 10, h = 10;
    const px = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const inside = x >= 2 && x < 6 && y >= 2 && y < 6;
      px.set(inside ? [200, 40, 40, 255] : [20, 20, 20, 255], (y * w + x) * 4);
    }
    const m = floodSelect(px, w, h, 3, 3, 30);
    expect(maskCoverage(m)).toBeCloseTo(16 / 100);
    expect(m[3 * w + 3]).toBe(1);
    expect(m[0]).toBe(0);
    expect(maskCoverage(floodSelect(px, w, h, 0, 0, 30))).toBeCloseTo(84 / 100);
    expect(maskCoverage(floodSelect(px, w, h, 99, 99))).toBe(0);
  });
});
