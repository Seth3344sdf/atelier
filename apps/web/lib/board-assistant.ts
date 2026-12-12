import "server-only";
/**
 * The board assistant: Claude reads the board (shapes, selection, images on request), the user's
 * message and any images they attached, and edits the board through tools.
 *
 * Server-side tools run here (search the library, find similar images, look at images, start a
 * generation). Board edits are validated here and returned as actions the browser applies to the
 * canvas in one undo step, because the canvas state lives in the browser and autosaves from there.
 */
import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { serviceDb } from "./db";
import { env } from "./env";
import { withUrls, type AssetRow } from "./assets";
import { listAssets, similarAssets } from "./library";
import { startGeneration } from "./generation";
import { aiCall, AiPermanentError, anthropicCost } from "./providers/call";
import { loadClaudeImages } from "./taste/harness";
import { activeTaste } from "./taste/repo";

// ---------------------------------------------------------------------------
// What the browser sends and gets back
// ---------------------------------------------------------------------------
export const boardShapeSchema = z.object({
  id: z.string().max(80),
  type: z.enum(["image", "note", "swatch", "frame", "slot", "other"]),
  x: z.number(),
  y: z.number(),
  w: z.number(),
  h: z.number(),
  parent: z.string().max(80).default(""),
  asset_id: z.string().max(80).default(""),
  caption: z.string().max(200).default(""),
  colors: z.array(z.string().max(9)).max(5).default([]),
  tags: z.array(z.string().max(40)).max(8).default([]),
  text: z.string().max(300).default(""),
});
export type BoardShapeInfo = z.infer<typeof boardShapeSchema>;

export const assistantRequestSchema = z.object({
  messages: z.array(z.object({
    role: z.enum(["user", "assistant"]),
    text: z.string().max(4000),
    attachments: z.array(z.string().uuid()).max(8).default([]),
  })).min(1).max(24),
  board: z.object({
    shapes: z.array(boardShapeSchema).max(400),
    selection: z.array(z.string().max(80)).max(400),
    viewport: z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() }),
  }),
});
export type AssistantRequest = z.infer<typeof assistantRequestSchema>;

export type BoardAction =
  | { kind: "arrange"; shape_ids: string[]; layout: "grid" | "masonry" | "row" | "column" }
  | { kind: "frame"; shape_ids: string[]; name: string }
  | { kind: "note"; text: string; near_shape_id: string }
  | { kind: "swatches"; hexes: string[]; near_shape_id: string }
  | { kind: "add_images"; asset_ids: string[]; near_shape_id: string }
  | { kind: "delete"; shape_ids: string[] }
  | { kind: "select"; shape_ids: string[] }
  | { kind: "zoom_to"; shape_ids: string[] }
  | { kind: "place_generation"; generation_id: string; width: number; height: number; count: number; prompt: string; near_shape_id: string };

export interface AssistantAsset {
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
}

export interface AssistantResponse {
  reply: string;
  actions: BoardAction[];
  /** Library images the actions place, so the browser can render them straight away. */
  assets: AssistantAsset[];
  credits_used: number;
}

// ---------------------------------------------------------------------------
// Tools (strict schemas: every field required, empty values when unused)
// ---------------------------------------------------------------------------
const ids = { type: "array", items: { type: "string" } } as const;
export const ASSISTANT_TOOLS = [
  {
    name: "search_library",
    description: "Search the workspace's private image library by words (captions, tags, subjects). Returns asset ids with captions, tags and main colours. Use it to find images to add to the board or to use as references.",
    input_schema: { type: "object", additionalProperties: false, required: ["query", "limit"], properties: { query: { type: "string" }, limit: { type: "integer" } } },
  },
  {
    name: "find_similar",
    description: "Find library images that look like the given images (visual similarity). Returns asset ids with captions and colours.",
    input_schema: { type: "object", additionalProperties: false, required: ["asset_ids", "limit"], properties: { asset_ids: ids, limit: { type: "integer" } } },
  },
  {
    name: "look_at",
    description: "See up to 6 images (by asset id) when captions and colours are not enough to decide, e.g. to judge mood, composition or which belong together.",
    input_schema: { type: "object", additionalProperties: false, required: ["asset_ids"], properties: { asset_ids: ids } },
  },
  {
    name: "edit_board",
    description: [
      "Change the board. Actions are applied in order, as one undo step for the user. Every field is required; pass \"\" or [] where a field does not apply.",
      "kinds: arrange (shape_ids in the order you want them; layout grid, masonry, row or column) · frame (wrap shape_ids in a named frame; name) · note (sticky note with text, placed near near_shape_id or in free space) ·",
      "swatches (colour chips from hexes, near near_shape_id) · add_images (place library asset_ids on the board near near_shape_id or in free space) · delete (shape_ids; only when the user asked to remove things) ·",
      "select (shape_ids) · zoom_to (shape_ids, to show the user the result).",
    ].join(" "),
    input_schema: {
      type: "object",
      additionalProperties: false,
      required: ["actions"],
      properties: {
        actions: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["kind", "shape_ids", "asset_ids", "layout", "name", "text", "hexes", "near_shape_id"],
            properties: {
              kind: { type: "string", enum: ["arrange", "frame", "note", "swatches", "add_images", "delete", "select", "zoom_to"] },
              shape_ids: ids,
              asset_ids: ids,
              layout: { type: "string", enum: ["grid", "masonry", "row", "column", ""] },
              name: { type: "string" },
              text: { type: "string" },
              hexes: ids,
              near_shape_id: { type: "string" },
            },
          },
        },
      },
    },
  },
  {
    name: "check_board",
    description: "Measure the board as last saved (a second or two behind the canvas). duplicates: images placed twice, near-identical files and clusters of images that repeat one idea, as asset ids. gaps: what a moodboard usually covers that this one does not (subjects, shot scale, light, palette range, texture, type), each with search words to use with search_library. contrast: the board's strongest colour axes and library asset ids that oppose them. Results are measured, not opinions; say so when you report them.",
    input_schema: { type: "object", additionalProperties: false, required: ["check"], properties: { check: { type: "string", enum: ["duplicates", "gaps", "contrast"] } } },
  },
  {
    name: "generate_images",
    description: "Make 1-4 new images in the brand's style and put them on the board. Costs the user 1 credit per image, so only when they ask for new images. reference_asset_ids (max 8) steer the look; format is post (4:5), square, story (9:16) or landscape.",
    input_schema: {
      type: "object",
      additionalProperties: false,
      required: ["prompt", "count", "format", "reference_asset_ids", "near_shape_id"],
      properties: {
        prompt: { type: "string" },
        count: { type: "integer" },
        format: { type: "string", enum: ["post", "square", "story", "landscape"] },
        reference_asset_ids: ids,
        near_shape_id: { type: "string" },
      },
    },
  },
] as const;

export const editSchema = z.object({
  actions: z.array(z.object({
    kind: z.enum(["arrange", "frame", "note", "swatches", "add_images", "delete", "select", "zoom_to"]),
    shape_ids: z.array(z.string()).default([]),
    asset_ids: z.array(z.string()).default([]),
    layout: z.enum(["grid", "masonry", "row", "column", ""]).default(""),
    name: z.string().default(""),
    text: z.string().default(""),
    hexes: z.array(z.string()).default([]),
    near_shape_id: z.string().default(""),
  })).max(40),
});
/** Claude sometimes drops tldraw's "shape:" prefix; accept either form, nothing else. */
export function resolveShapeId(shapeIds: Set<string>, id: string): string | null {
  if (!id) return null;
  return shapeIds.has(id) ? id : shapeIds.has(`shape:${id}`) ? `shape:${id}` : null;
}

/**
 * Turn Claude's edit_board call into actions the canvas can apply: only ids that are on this board
 * (shapes) or in this workspace (assets), sane hexes, bounded text. Unknown ids are counted so Claude
 * can be told, rather than claiming a change that did not happen.
 */
export function planEdits(edits: z.infer<typeof editSchema>["actions"], shapeIds: Set<string>, assetOk: Set<string>) {
  const actions: BoardAction[] = [];
  const placeAssetIds: string[] = [];
  const done: string[] = [];
  let unknown = 0;
  for (const a of edits) {
    const shapes = a.shape_ids.flatMap((id) => {
      const s = resolveShapeId(shapeIds, id);
      if (!s) unknown++;
      return s ? [s] : [];
    });
    const near = resolveShapeId(shapeIds, a.near_shape_id) ?? "";
    switch (a.kind) {
      case "arrange":
        if (shapes.length > 1) actions.push({ kind: "arrange", shape_ids: shapes, layout: a.layout || "grid" });
        break;
      case "frame":
        if (shapes.length) actions.push({ kind: "frame", shape_ids: shapes, name: a.name.slice(0, 60) || "Group" });
        break;
      case "note":
        if (a.text.trim()) actions.push({ kind: "note", text: a.text.slice(0, 2000), near_shape_id: near });
        break;
      case "swatches": {
        const hexes = a.hexes.filter((h) => /^#[0-9a-f]{6}$/i.test(h)).slice(0, 8);
        if (hexes.length) actions.push({ kind: "swatches", hexes, near_shape_id: near });
        break;
      }
      case "add_images": {
        const ok = a.asset_ids.filter((id) => assetOk.has(id)).slice(0, 24);
        placeAssetIds.push(...ok);
        if (ok.length) actions.push({ kind: "add_images", asset_ids: ok, near_shape_id: near });
        break;
      }
      case "delete":
        if (shapes.length) actions.push({ kind: "delete", shape_ids: shapes });
        break;
      case "select":
      case "zoom_to":
        if (shapes.length) actions.push({ kind: a.kind, shape_ids: shapes });
        break;
    }
    done.push(a.kind);
  }
  return { actions, placeAssetIds, done, unknown };
}

const generateSchema = z.object({
  prompt: z.string().min(3).max(2000),
  count: z.number().int().min(1).max(4),
  format: z.enum(["post", "square", "story", "landscape"]),
  reference_asset_ids: z.array(z.string()).max(8).default([]),
  near_shape_id: z.string().default(""),
});
const FORMATS = { post: "ig_post", square: "ig_square", story: "story", landscape: "fb_ig_landscape" } as const;

export const ASSISTANT_SYSTEM = `You are the assistant inside Atelier's moodboard, working alongside a brand's creative team. You can see the board as data (every shape with its id, position, size, the image's caption, tags and main colours; notes' text; frames' names) and the current selection. You change it with tools.

How to work:
- When the user asks for a change, make it with edit_board instead of describing it. Do several related actions in one call.
- Use only shape ids and asset ids that appear in the board data or in tool results. Never invent ids.
- "These", "this" or "the selection" mean the selected shapes; if nothing is selected, the images in view.
- To sort or group (by colour, mood, subject), decide the order yourself from captions and colours, use look_at when you need to see, then arrange with shape_ids in that order, and frame groups with short names.
- Images the user attached have just been saved to their library; use them as references, or place them with add_images when they want them on the board.
- generate_images spends the user's credits: use it only when they ask for new images, at most 4 at a time, and say how many credits it used.
- Delete only when the user clearly asks to remove something.
- Reply in one to three short sentences: what you changed, or the one question you need answered. No lists, no headings.`;

// ---------------------------------------------------------------------------
// Context
// ---------------------------------------------------------------------------
/** The board as compact text: what Claude needs to act, nothing it doesn't. */
export function describeBoard(b: AssistantRequest["board"]): string {
  const sel = new Set(b.selection);
  const lines = b.shapes.slice(0, 300).map((s) => {
    const parts = [`${s.id}`, s.type, `at ${Math.round(s.x)},${Math.round(s.y)}`, `${Math.round(s.w)}×${Math.round(s.h)}`];
    if (sel.has(s.id)) parts.push("SELECTED");
    if (s.parent) parts.push(`in ${s.parent}`);
    if (s.asset_id) parts.push(`asset ${s.asset_id}`);
    if (s.caption) parts.push(`“${s.caption.slice(0, 100)}”`);
    if (s.colors.length) parts.push(`colours ${s.colors.join(" ")}`);
    if (s.tags.length) parts.push(`tags ${s.tags.join(", ")}`);
    if (s.text) parts.push(`text “${s.text.slice(0, 160)}”`);
    return parts.join(" · ");
  });
  const v = b.viewport;
  return [
    `Board: ${b.shapes.length} shapes, ${b.selection.length} selected. The user is looking at x ${Math.round(v.x)}..${Math.round(v.x + v.w)}, y ${Math.round(v.y)}..${Math.round(v.y + v.h)}.`,
    ...lines,
  ].join("\n");
}

const libLine = (a: { id: string; caption: string | null; tags: string[]; palette: { hex: string }[] | null }) =>
  `${a.id} · “${(a.caption ?? "").slice(0, 100)}” · colours ${(a.palette ?? []).slice(0, 3).map((p) => p.hex).join(" ")} · tags ${a.tags.slice(0, 5).join(", ")}`;

// ---------------------------------------------------------------------------
// The loop
// ---------------------------------------------------------------------------
type Block = Anthropic.Beta.BetaContentBlockParam;

export async function runAssistant(opts: {
  userId: string;
  workspaceId: string;
  boardId: string;
  request: AssistantRequest;
  client?: Anthropic;
}): Promise<AssistantResponse> {
  const e = env();
  if (!opts.client && (e.llmProvider !== "anthropic" || !e.ANTHROPIC_API_KEY)) {
    return { reply: "The assistant needs a Claude API key on the server (ANTHROPIC_API_KEY). The quick actions below work without it.", actions: [], assets: [], credits_used: 0 };
  }
  const client = opts.client ?? new Anthropic({ apiKey: e.ANTHROPIC_API_KEY, maxRetries: 0 });
  const sql = serviceDb();
  const { request } = opts;
  const shapeIds = new Set(request.board.shapes.map((s) => s.id));
  const inWorkspace = async (assetIds: string[]) => {
    if (!assetIds.length) return new Set<string>();
    const rows = await sql<{ id: string }[]>`select id from assets where id = any(${assetIds.filter((x) => /^[0-9a-f-]{36}$/i.test(x))}::uuid[]) and workspace_id = ${opts.workspaceId} and status = 'active'`;
    return new Set(rows.map((r) => r.id));
  };

  // Conversation: earlier turns as text; the latest user turn carries the board and attached images.
  const history = request.messages.slice(-12);
  const last = history.at(-1)!;
  const taste = await activeTaste(opts.workspaceId);
  const attached = [...(await inWorkspace(last.attachments))];
  const attachedImages = await loadClaudeImages(attached, 512);
  const latest: Block[] = [
    { type: "text", text: describeBoard(request.board) },
    ...(taste?.grammar ? [{ type: "text" as const, text: `The brand's learned look: ${taste.grammar.essence}` }] : []),
    ...attached.flatMap((id): Block[] => {
      const img = attachedImages.get(id);
      return img ? [{ type: "text", text: `Attached image, asset ${id}:` }, { type: "image", source: { type: "base64", media_type: img.media_type, data: img.data } }] : [];
    }),
    { type: "text", text: last.text.trim() || "(no message; look at the attached images)" },
  ];
  const messages: Anthropic.Beta.BetaMessageParam[] = [
    ...history.slice(0, -1).map((m): Anthropic.Beta.BetaMessageParam => ({
      role: m.role,
      content: m.text + (m.attachments.length ? `\n(attached images: ${m.attachments.join(", ")})` : ""),
    })),
    { role: "user", content: latest },
  ];
  // The API needs alternating turns starting with the user.
  while (messages.length > 1 && messages[0]!.role !== "user") messages.shift();

  const actions: BoardAction[] = [];
  const placeAssetIds = new Set<string>();
  let credits = 0;
  let reply = "";
  for (let turn = 0; turn < 8; turn++) {
    const res = await aiCall(
      { provider: "anthropic", model: e.ANTHROPIC_MODEL, operation: "board_assistant", workspaceId: opts.workspaceId, timeoutMs: 120_000, retries: 1 },
      async (signal) => {
        const r = await client.beta.messages.create(
          {
            model: e.ANTHROPIC_MODEL,
            max_tokens: 8000,
            betas: ["server-side-fallback-2026-07-01"],
            fallbacks: "default",
            system: ASSISTANT_SYSTEM,
            output_config: { effort: "low" },
            tools: ASSISTANT_TOOLS.map((t) => ({ ...t, strict: true })) as unknown as Anthropic.Beta.BetaToolUnion[],
            messages,
          },
          { signal },
        );
        return { result: r, costUsd: anthropicCost(r.model, r.usage.input_tokens, r.usage.output_tokens) };
      },
    );
    if (res.stop_reason === "refusal") throw new AiPermanentError("The assistant declined that request.");
    const text = res.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("\n").trim();
    if (text) reply = text;
    const calls = res.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use");
    if (res.stop_reason !== "tool_use" || calls.length === 0) break;
    messages.push({ role: "assistant", content: res.content as Block[] });
    const results: Block[] = [];
    for (const call of calls) {
      let content: string | Block[] = "";
      let isError = false;
      try {
        content = await runTool(call.name, call.input);
      } catch (err) {
        isError = true;
        content = err instanceof Error ? err.message : String(err);
      }
      results.push({ type: "tool_result", tool_use_id: call.id, content: content as never, is_error: isError });
    }
    messages.push({ role: "user", content: results });
  }

  async function runTool(name: string, input: unknown): Promise<string | Block[]> {
    switch (name) {
      case "check_board": {
        const { check } = z.object({ check: z.enum(["duplicates", "gaps", "contrast"]) }).parse(input);
        // Imported here so the assistant module does not load the insight code until it is asked for.
        if (check === "duplicates") return JSON.stringify(await (await import("./board/ideas")).boardDuplicates(opts.userId, opts.boardId));
        if (check === "gaps") {
          const { coverage } = await import("./board/insight");
          const r = coverage((await (await import("./board/data")).loadBoardData(opts.userId, opts.boardId)).images);
          return JSON.stringify(r.enough ? { sample: r.sample, gaps: r.gaps } : { sample: r.sample, note: "Not enough images to judge coverage (4 needed)." });
        }
        const c = await (await import("./board/discover")).boardContrast(opts.userId, opts.boardId);
        return JSON.stringify({ sample: c.sample, axes: c.axes.map((a) => ({ board_is: a.board_is, try: a.opposite, asset_ids: a.library.map((x) => x.id) })) });
      }
      case "search_library": {
        const q = z.object({ query: z.string(), limit: z.number().int() }).parse(input);
        const { items } = await listAssets(opts.userId, { workspaceId: opts.workspaceId, q: q.query, limit: Math.min(Math.max(q.limit, 1), 24) });
        return items.length ? items.map(libLine).join("\n") : "No library images match those words.";
      }
      case "find_similar": {
        const q = z.object({ asset_ids: z.array(z.string()), limit: z.number().int() }).parse(input);
        const ok = [...(await inWorkspace(q.asset_ids))].slice(0, 3);
        if (!ok.length) return "None of those asset ids are in this library.";
        const seen = new Set(ok);
        const out: string[] = [];
        for (const id of ok) {
          for (const a of await similarAssets(opts.userId, opts.workspaceId, { assetId: id, k: Math.min(Math.max(q.limit, 1), 24) })) {
            if (!seen.has(a.id)) {
              seen.add(a.id);
              out.push(libLine(a));
            }
          }
        }
        return out.length ? out.slice(0, 24).join("\n") : "No similar images found.";
      }
      case "look_at": {
        const q = z.object({ asset_ids: z.array(z.string()) }).parse(input);
        const ok = [...(await inWorkspace(q.asset_ids))].slice(0, 6);
        const imgs = await loadClaudeImages(ok, 512);
        const blocks: Block[] = [];
        for (const id of ok) {
          const img = imgs.get(id);
          if (img) blocks.push({ type: "text", text: `asset ${id}:` }, { type: "image", source: { type: "base64", media_type: img.media_type, data: img.data } });
        }
        return blocks.length ? blocks : "Those images could not be loaded.";
      }
      case "edit_board": {
        const q = editSchema.parse(input);
        const assetOk = await inWorkspace(q.actions.flatMap((a) => a.asset_ids));
        const plan = planEdits(q.actions, shapeIds, assetOk);
        actions.push(...plan.actions);
        plan.placeAssetIds.forEach((id) => placeAssetIds.add(id));
        const skipped = plan.unknown ? ` ${plan.unknown} shape id${plan.unknown > 1 ? "s were" : " was"} not on the board and ignored; copy ids exactly from the board data.` : "";
        return `Queued: ${plan.done.join(", ") || "nothing"}.${skipped} The user sees the changes when you finish.`;
      }
      case "generate_images": {
        const q = generateSchema.parse(input);
        const refs = [...(await inWorkspace(q.reference_asset_ids))];
        const g = await startGeneration(opts.userId, {
          workspace_id: opts.workspaceId, board_id: opts.boardId, campaign_id: null, mode: refs.length ? "references" : "generate",
          prompt: q.prompt, size_preset: FORMATS[q.format], num_outputs: q.count, quality: "final", reference_asset_ids: refs,
          source_asset_id: null, use_taste: true, upscale_factor: 2,
        });
        credits += g.credits;
        actions.push({ kind: "place_generation", generation_id: g.generationId, width: g.width, height: g.height, count: q.count, prompt: q.prompt, near_shape_id: resolveShapeId(shapeIds, q.near_shape_id) ?? "" });
        return `Started ${q.count} image${q.count > 1 ? "s" : ""} (${g.credits} credit${g.credits > 1 ? "s" : ""}). They appear on the board as they finish, in about half a minute.`;
      }
      default:
        throw new Error(`unknown tool ${name}`);
    }
  }

  const assets = placeAssetIds.size
    ? (await withUrls(await sql<(Pick<AssetRow, "id" | "storage_path" | "thumb_path" | "hotlink_url" | "width" | "height" | "palette" | "tags" | "caption" | "license"> & { source_page_url: string | null })[]>`
        select id, storage_path, thumb_path, hotlink_url, width, height, palette, tags, caption, license, source_page_url from assets where id = any(${[...placeAssetIds]}::uuid[])`))
        .map(({ storage_path: _s, thumb_path: _t, hotlink_url: _h, ...a }) => a as AssistantAsset)
    : [];
  return { reply: reply || (actions.length ? "Done." : "I wasn't sure what to change. Could you say a bit more?"), actions, assets, credits_used: credits };
}
