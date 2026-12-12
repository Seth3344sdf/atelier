import "server-only";
/**
 * Shareable documents: a brief for an external designer, and a white-label presentation of a
 * campaign. Each is frozen when it is made (a snapshot of derived text and numbers in
 * `review_links.payload`) and shared under the same rules as a review link: unguessable token,
 * expiry, optional passcode, revocable, `noindex`. Images are only ever ones the workspace may show
 * to other people; saved web images and hotlinked stock are left out.
 */
import { z } from "zod";
import { CHANNELS, getPreset, presetsForChannels, resolveSize, safeArea, type ChannelId } from "@atelier/shared";
import { serviceDb } from "../db";
import { badRequest, notFound } from "../http";
import { claudeJsonOr } from "../ai/claude";
import { activeTaste } from "../taste/repo";
import { DIMENSIONS, DIMENSION_LABEL } from "../taste/model";
import { assertShareable, createLink, onlyShareable, type CreatedLink } from "../reviews/links";

export interface DocSize {
  id: string;
  label: string;
  width: number;
  height: number;
  safe: { top: number; right: number; bottom: number; left: number; note: string };
}
export interface Branding {
  agency_name: string;
  accent: string | null;
  logo_asset_id: string | null;
}
export interface BriefPayload extends Branding {
  doc: "brief";
  brand_name: string;
  overview: string;
  overview_source: "claude" | "local";
  style_brief: string;
  avoid: string;
  rules: { level: "mandatory" | "preferred" | "prohibited"; category: string; text: string; hex: string | null }[];
  do: string[];
  dont: string[];
  palette: { hex: string; name: string; role: string }[];
  fonts: { family: string; role: string }[];
  dimensions: { label: string; rules: string[] }[];
  deliverables: DocSize[];
  campaign: { name: string; brief: string | null } | null;
  notes: string | null;
  generated_at: string;
}
export interface PresentationPayload extends Branding {
  doc: "presentation";
  client_name: string;
  title: string;
  idea: string;
  intro: string | null;
  sizes: DocSize[];
  next_steps: string[];
  generated_at: string;
}

export function docSizes(presetIds: string[]): DocSize[] {
  const out: DocSize[] = [];
  for (const id of presetIds) {
    try {
      const r = resolveSize(id);
      const { note, ...s } = safeArea(r.id);
      out.push({ id: r.id, label: getPreset(r.id)?.label ?? `Custom ${r.width}×${r.height}`, width: r.width, height: r.height, safe: { ...s, note } });
    } catch {
      // An unknown preset is left out rather than failing the document.
    }
  }
  return out;
}

/** The custom sizes a campaign carries in `meta.custom_sizes` ("custom:1200x400"), validated. */
export function customSizes(meta: unknown): string[] {
  const raw = meta && typeof meta === "object" ? (meta as { custom_sizes?: unknown }).custom_sizes : null;
  return Array.isArray(raw) ? raw.filter((s): s is string => typeof s === "string" && /^custom:\d{2,4}x\d{2,4}$/.test(s)).slice(0, 6) : [];
}

export function campaignPresets(channels: readonly string[], meta: unknown): string[] {
  return [...presetsForChannels(channels), ...customSizes(meta)];
}

/** Whose name, colour and logo a document carries: the agency's for a client workspace, else the workspace's own. */
export async function brandingFor(workspaceId: string): Promise<Branding & { brand_name: string; workspace_ids: string[] }> {
  const sql = serviceDb();
  const [w] = await sql<{ name: string; brand_accent: string | null; agency_workspace_id: string | null; client_name: string | null }[]>`
    select name, brand_accent, agency_workspace_id, client_name from workspaces where id = ${workspaceId}`;
  if (!w) throw notFound("Workspace not found");
  const brandingWs = w.agency_workspace_id ?? workspaceId;
  const [a] = await sql<{ name: string; brand_accent: string | null }[]>`select name, brand_accent from workspaces where id = ${brandingWs}`;
  const [kit] = await sql<{ logo_asset_id: string | null; colors: { hex: string; role?: string }[] }[]>`select logo_asset_id, colors from brand_kits where workspace_id = ${brandingWs}`;
  const [own] = await sql<{ brand_name: string | null }[]>`select brand_name from brand_kits where workspace_id = ${workspaceId}`;
  const logo = kit?.logo_asset_id ? (await onlyShareable([brandingWs], [kit.logo_asset_id]))[0] ?? null : null;
  const accent = a?.brand_accent ?? kit?.colors?.find((c) => c.role === "primary")?.hex ?? kit?.colors?.[0]?.hex ?? null;
  return {
    agency_name: a?.name ?? w.name, accent, logo_asset_id: logo,
    brand_name: own?.brand_name?.trim() || w.client_name || w.name,
    workspace_ids: [...new Set([workspaceId, brandingWs])],
  };
}

export const briefRequestSchema = z.object({
  workspace_id: z.string().uuid(),
  campaign_id: z.string().uuid().nullable().optional(),
  /** Size presets for the deliverables when there is no campaign (or to override its channels). */
  presets: z.array(z.string().max(40)).max(20).optional(),
  notes: z.string().trim().max(1500).optional(),
  passcode: z.string().min(4).max(64).optional(),
  expires_in_days: z.number().int().min(1).max(90).optional(),
});

const overviewSchema = z.object({ overview: z.string().min(40).max(900) });

export function localOverview(p: { brand: string; style: string; campaign: string | null; deliverables: number; mandatory: number }): string {
  const first = p.style.split(/(?<=[.!?])\s+/).slice(0, 2).join(" ").trim();
  return [
    `This brief sets out how ${p.brand} looks so that new work sits beside what already exists.`,
    first || "The brand profile below describes the palette, light and composition to match.",
    p.campaign ? `The work is for “${p.campaign}”.` : "",
    `${p.deliverables} format${p.deliverables === 1 ? "" : "s"} ${p.deliverables === 1 ? "is" : "are"} listed with pixel sizes and safe areas.`,
    p.mandatory ? `${p.mandatory} rule${p.mandatory === 1 ? " is" : "s are"} mandatory; the rest are preferences.` : "Rules marked preferred are guidance, not limits.",
  ].filter(Boolean).join(" ");
}

export async function createBrief(userId: string, raw: unknown): Promise<CreatedLink> {
  const input = briefRequestSchema.parse(raw);
  const ws = input.workspace_id;
  const sql = serviceDb();
  const branding = await brandingFor(ws);
  const [kit] = await sql<{ colors: { hex: string; name?: string; role?: string }[]; fonts: { family: string; role?: string }[]; do_list: string[]; dont_list: string[] }[]>`
    select colors, fonts, do_list, dont_list from brand_kits where workspace_id = ${ws}`;
  const taste = await activeTaste(ws);
  let campaign: { name: string; brief: string | null; channels: string[]; meta: unknown } | null = null;
  if (input.campaign_id) {
    const [c] = await sql<{ name: string; brief: string | null; channels: string[]; meta: unknown }[]>`select name, brief, channels, meta from campaigns where id = ${input.campaign_id} and workspace_id = ${ws}`;
    if (!c) throw notFound("Campaign not found");
    campaign = c;
  }
  const presetIds = input.presets?.length ? input.presets : campaign ? campaignPresets(campaign.channels, campaign.meta) : presetsForChannels(["instagram"]);
  const deliverables = docSizes(presetIds);
  if (deliverables.length === 0) throw badRequest("Choose at least one format for the deliverables");
  const rules = await sql<{ level: "mandatory" | "preferred" | "prohibited"; category: string; text: string; value: { hex?: string } }[]>`
    select level, category, text, value from brand_rules where workspace_id = ${ws} and level <> 'experimental'
    order by case level when 'mandatory' then 0 when 'preferred' then 1 else 2 end, created_at`;

  // References: the images the taste profile was built from, then brand-owned work. Only ones the workspace may share.
  const candidates = await sql<{ id: string }[]>`
    select id from assets where workspace_id = ${ws} and status = 'active' and (id = any(${taste?.reference_asset_ids ?? []}::uuid[]) or is_past_work or is_product_photo)
    order by (id = any(${taste?.reference_asset_ids ?? []}::uuid[])) desc, created_at desc limit 40`;
  const references = (await onlyShareable([ws], candidates.map((c) => c.id))).slice(0, 8);

  const style = taste?.style_brief ?? "";
  const mandatory = rules.filter((r) => r.level === "mandatory").length;
  const { value, source } = await claudeJsonOr(
    {
      operation: "designer_brief_overview",
      workspaceId: ws,
      system:
        "You write the opening paragraph of a creative brief that a brand sends to an external designer. 70 to 110 words, plain and specific, second person, no hype, no headings. " +
        "Say what the brand looks like and what matters most to get right, using only the facts given. Do not invent facts, products, dates or budgets.",
      content: JSON.stringify({
        brand: branding.brand_name, look: style.slice(0, 1500), avoid: (taste?.negative_brief ?? "").slice(0, 600),
        campaign: campaign ? { name: campaign.name, brief: campaign.brief?.slice(0, 800) } : null,
        mandatory_rules: rules.filter((r) => r.level === "mandatory").map((r) => r.text).slice(0, 10),
        formats: deliverables.map((d) => d.label), notes: input.notes ?? null,
      }),
      jsonSchema: { type: "object", additionalProperties: false, required: ["overview"], properties: { overview: { type: "string" } } },
      zod: overviewSchema,
      effort: "low",
      maxTokens: 600,
    },
    () => ({ overview: localOverview({ brand: branding.brand_name, style, campaign: campaign?.name ?? null, deliverables: deliverables.length, mandatory }) }),
  );

  const payload: BriefPayload = {
    doc: "brief",
    agency_name: branding.agency_name, accent: branding.accent, logo_asset_id: branding.logo_asset_id,
    brand_name: branding.brand_name,
    overview: value.overview, overview_source: source,
    style_brief: style, avoid: taste?.negative_brief ?? "",
    rules: rules.map((r) => ({ level: r.level, category: r.category, text: r.text, hex: r.value?.hex ?? null })),
    do: kit?.do_list ?? [], dont: kit?.dont_list ?? [],
    palette: (taste?.palette?.length ? taste.palette.map((p) => ({ hex: p.hex, name: "", role: p.role })) : (kit?.colors ?? []).map((c) => ({ hex: c.hex, name: c.name ?? "", role: c.role ?? "" }))).slice(0, 8),
    fonts: (kit?.fonts ?? []).map((f) => ({ family: f.family, role: f.role ?? "" })),
    dimensions: taste?.dimensions ? DIMENSIONS.map((k) => ({ label: DIMENSION_LABEL[k], rules: taste.dimensions![k].rules.slice(0, 4) })).filter((d) => d.rules.length) : [],
    deliverables,
    campaign: campaign ? { name: campaign.name, brief: campaign.brief } : null,
    notes: input.notes || null,
    generated_at: new Date().toISOString(),
  };
  return createLink(
    userId,
    { workspace_id: ws, campaign_id: input.campaign_id ?? null, title: `Brief: ${campaign?.name ?? branding.brand_name}`.slice(0, 120), asset_ids: references,
      passcode: input.passcode, expires_in_days: input.expires_in_days, allow_comments: false, allow_decisions: false, allow_download: false },
    { kind: "brief", payload: payload as unknown as Record<string, unknown>, extraAssetIds: branding.logo_asset_id ? [branding.logo_asset_id] : [] },
  );
}

export const presentationRequestSchema = z.object({
  workspace_id: z.string().uuid(),
  campaign_id: z.string().uuid(),
  /** Defaults to the campaign's favourites. */
  asset_ids: z.array(z.string().uuid()).max(40).optional(),
  intro: z.string().trim().max(800).optional(),
  next_steps: z.array(z.string().trim().min(1).max(200)).max(8).optional(),
  passcode: z.string().min(4).max(64).optional(),
  expires_in_days: z.number().int().min(1).max(90).optional(),
});

export const DEFAULT_NEXT_STEPS = ["Tell us which images to take forward", "We prepare every size listed here", "Final files arrive as a ZIP"];

export async function createPresentation(userId: string, raw: unknown): Promise<CreatedLink> {
  const input = presentationRequestSchema.parse(raw);
  const ws = input.workspace_id;
  const sql = serviceDb();
  const [c] = await sql<{ id: string; name: string; brief: string | null; channels: string[]; meta: unknown }[]>`
    select id, name, brief, channels, meta from campaigns where id = ${input.campaign_id} and workspace_id = ${ws}`;
  if (!c) throw notFound("Campaign not found");
  let assetIds = input.asset_ids ?? [];
  if (assetIds.length === 0) {
    const favs = await sql<{ asset_id: string }[]>`select asset_id from campaign_items where campaign_id = ${c.id} and approved and size_preset = 'source'`;
    assetIds = favs.map((f) => f.asset_id);
  }
  if (assetIds.length === 0) throw badRequest("Pick at least one favourite first: a presentation needs images");
  const shareable = await assertShareable(ws, assetIds);
  const branding = await brandingFor(ws);
  const payload: PresentationPayload = {
    doc: "presentation",
    agency_name: branding.agency_name, accent: branding.accent, logo_asset_id: branding.logo_asset_id,
    client_name: branding.brand_name,
    title: c.name,
    idea: c.brief ?? "",
    intro: input.intro || null,
    sizes: docSizes(campaignPresets(c.channels, c.meta)),
    next_steps: input.next_steps?.length ? input.next_steps : DEFAULT_NEXT_STEPS,
    generated_at: new Date().toISOString(),
  };
  return createLink(
    userId,
    { workspace_id: ws, campaign_id: c.id, title: c.name.slice(0, 120), asset_ids: shareable, passcode: input.passcode, expires_in_days: input.expires_in_days,
      allow_comments: false, allow_decisions: false, allow_download: false },
    { kind: "presentation", payload: payload as unknown as Record<string, unknown>, extraAssetIds: branding.logo_asset_id ? [branding.logo_asset_id] : [] },
  );
}

export const channelLabels = (channels: readonly string[]) => channels.map((c) => CHANNELS[c as ChannelId]?.label ?? c);
