import { describe, expect, it } from "vitest";
import {
  ASSISTANT_TOOLS,
  assistantRequestSchema,
  describeBoard,
  editSchema,
  planEdits,
  resolveShapeId,
  type AssistantRequest,
} from "@/lib/board-assistant";

const shape = (id: string, extra: Partial<AssistantRequest["board"]["shapes"][number]> = {}) => ({
  id, type: "image" as const, x: 0, y: 0, w: 240, h: 300, parent: "", asset_id: "", caption: "", colors: [], tags: [], text: "", ...extra,
});

const board: AssistantRequest["board"] = {
  shapes: [
    shape("shape:aaa", { asset_id: "11111111-1111-4111-8111-111111111111", caption: "Gilded angel wing on black", colors: ["#c6a757", "#1b286b"], tags: ["gold", "angel"] }),
    shape("shape:bbb", { x: 260, caption: "Lapis Madonna" }),
    shape("shape:fr1", { type: "frame", text: "Angels", w: 600, h: 400 }),
    shape("shape:nt1", { type: "note", text: "Gold is the ground, blue is the accent.", parent: "shape:fr1" }),
  ],
  selection: ["shape:bbb"],
  viewport: { x: -100, y: -50, w: 1200, h: 800 },
};

const edit = (e: Partial<ReturnType<typeof editSchema.parse>["actions"][number]>) =>
  editSchema.parse({ actions: [{ shape_ids: [], asset_ids: [], layout: "", name: "", text: "", hexes: [], near_shape_id: "", ...e }] }).actions;

describe("describeBoard", () => {
  it("lists every shape with what Claude needs to act on it", () => {
    const text = describeBoard(board);
    expect(text).toContain("Board: 4 shapes, 1 selected");
    expect(text).toContain("x -100..1100, y -50..750");
    expect(text).toContain("shape:aaa · image · at 0,0 · 240×300 · asset 11111111-1111-4111-8111-111111111111 · “Gilded angel wing on black” · colours #c6a757 #1b286b · tags gold, angel");
    expect(text).toMatch(/shape:bbb · image .* SELECTED/);
    expect(text).toContain("shape:nt1 · note");
    expect(text).toContain("in shape:fr1");
  });

  it("stays compact on very large boards", () => {
    const big = { ...board, shapes: Array.from({ length: 400 }, (_, i) => shape(`shape:s${i}`)) };
    expect(describeBoard(big).split("\n")).toHaveLength(301);
  });
});

describe("resolveShapeId", () => {
  const ids = new Set(["shape:aaa", "shape:-P1Z_x"]);
  it("accepts ids with or without tldraw's prefix", () => {
    expect(resolveShapeId(ids, "shape:aaa")).toBe("shape:aaa");
    expect(resolveShapeId(ids, "aaa")).toBe("shape:aaa");
    expect(resolveShapeId(ids, "-P1Z_x")).toBe("shape:-P1Z_x");
  });
  it("rejects anything not on the board", () => {
    expect(resolveShapeId(ids, "")).toBeNull();
    expect(resolveShapeId(ids, "shape:zzz")).toBeNull();
    expect(resolveShapeId(ids, "page:aaa")).toBeNull();
  });
});

describe("planEdits", () => {
  const shapeIds = new Set(board.shapes.map((s) => s.id));
  const assets = new Set(["11111111-1111-4111-8111-111111111111"]);

  it("keeps Claude's order, restores dropped prefixes and counts unknown ids", () => {
    const plan = planEdits(edit({ kind: "arrange", shape_ids: ["bbb", "shape:aaa", "shape:ghost"], layout: "row" }), shapeIds, assets);
    expect(plan.actions).toEqual([{ kind: "arrange", shape_ids: ["shape:bbb", "shape:aaa"], layout: "row" }]);
    expect(plan.unknown).toBe(1);
    expect(plan.done).toEqual(["arrange"]);
  });

  it("skips arranging a single shape and defaults the layout to a grid", () => {
    expect(planEdits(edit({ kind: "arrange", shape_ids: ["aaa"] }), shapeIds, assets).actions).toEqual([]);
    expect(planEdits(edit({ kind: "arrange", shape_ids: ["aaa", "bbb"] }), shapeIds, assets).actions[0]).toMatchObject({ layout: "grid" });
  });

  it("only places library images from this workspace", () => {
    const plan = planEdits(edit({ kind: "add_images", asset_ids: ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"], near_shape_id: "aaa" }), shapeIds, assets);
    expect(plan.actions).toEqual([{ kind: "add_images", asset_ids: ["11111111-1111-4111-8111-111111111111"], near_shape_id: "shape:aaa" }]);
    expect(plan.placeAssetIds).toEqual(["11111111-1111-4111-8111-111111111111"]);
  });

  it("cleans swatches, notes and frame names", () => {
    const swatch = planEdits(edit({ kind: "swatches", hexes: ["#C6A757", "gold", "#12345", "#1b286b"], near_shape_id: "nope" }), shapeIds, assets);
    expect(swatch.actions).toEqual([{ kind: "swatches", hexes: ["#C6A757", "#1b286b"], near_shape_id: "" }]);
    expect(planEdits(edit({ kind: "note", text: "   " }), shapeIds, assets).actions).toEqual([]);
    const frame = planEdits(edit({ kind: "frame", shape_ids: ["aaa"], name: "" }), shapeIds, assets);
    expect(frame.actions).toEqual([{ kind: "frame", shape_ids: ["shape:aaa"], name: "Group" }]);
  });

  it("never deletes, selects or zooms to shapes that are not on the board", () => {
    for (const kind of ["delete", "select", "zoom_to"] as const) {
      const plan = planEdits(edit({ kind, shape_ids: ["shape:ghost"] }), shapeIds, assets);
      expect(plan.actions).toEqual([]);
      expect(plan.unknown).toBe(1);
    }
  });
});

describe("assistant tools", () => {
  // Strict tool use needs every property required and no extra keys, at every level.
  const check = (schema: Record<string, unknown>, path: string) => {
    if (schema.type === "object") {
      const props = Object.keys(schema.properties as object);
      expect(schema.additionalProperties, path).toBe(false);
      expect([...(schema.required as string[])].sort(), path).toEqual([...props].sort());
      for (const [k, v] of Object.entries(schema.properties as Record<string, Record<string, unknown>>)) check(v, `${path}.${k}`);
    }
    if (schema.type === "array") check(schema.items as Record<string, unknown>, `${path}[]`);
  };
  it("are valid for strict tool use", () => {
    expect(ASSISTANT_TOOLS.map((t) => t.name)).toEqual(["search_library", "find_similar", "look_at", "edit_board", "check_board", "generate_images"]);
    for (const t of ASSISTANT_TOOLS) check(t.input_schema as unknown as Record<string, unknown>, t.name);
  });
});

describe("assistantRequestSchema", () => {
  it("accepts what the panel sends and rejects oversize boards", () => {
    const ok = { messages: [{ role: "user", text: "Sort by colour", attachments: [] }], board };
    expect(assistantRequestSchema.safeParse(ok).success).toBe(true);
    const tooBig = { ...ok, board: { ...board, shapes: Array.from({ length: 401 }, (_, i) => shape(`shape:${i}`)) } };
    expect(assistantRequestSchema.safeParse(tooBig).success).toBe(false);
    expect(assistantRequestSchema.safeParse({ ...ok, messages: [] }).success).toBe(false);
  });
});
