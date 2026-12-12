/** Request bodies for /api/performance/*. */
import { z } from "zod";
import { FIELDS, PLATFORMS } from "./detect";
import { AB_VARIABLES } from "./variations";
import { INDUSTRIES } from "./benchmarks";

const uuid = z.string().uuid();
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const MAX_CSV_CHARS = 8_000_000;
export const MAX_CSV_ROWS = 60_000;

const mapping = z.object(Object.fromEntries(FIELDS.map((f) => [f, z.string().max(200).optional()])) as Record<(typeof FIELDS)[number], z.ZodOptional<z.ZodString>>).strict();

export const importSchema = z.object({
  workspace_id: uuid,
  file_name: z.string().max(300).optional(),
  csv: z.string().min(1).max(MAX_CSV_CHARS),
  /** Omit both to use what was detected. */
  platform: z.enum(PLATFORMS).optional(),
  mapping: mapping.optional(),
});
export type ImportRequest = z.infer<typeof importSchema>;

export const linkSchema = z.object({ workspace_id: uuid, asset_id: uuid.nullable() });
export const workspaceOnly = z.object({ workspace_id: uuid });

export const variationStartSchema = z.object({
  workspace_id: uuid,
  prompt: z.string().min(3).max(1500),
  title: z.string().max(200).optional(),
});

export const testSetSchema = z.object({
  workspace_id: uuid,
  creative_id: uuid,
  variable: z.enum(AB_VARIABLES),
  /** Indexes into AB_OPTIONS[variable]; each becomes one generated variant next to the control. */
  options: z.array(z.number().int().min(0).max(2)).min(1).max(3).refine((xs) => new Set(xs).size === xs.length, "duplicate option"),
});

export const audienceSchema = z.object({
  workspace_id: uuid,
  name: z.string().trim().min(1).max(120),
  notes: z.string().max(1000).default(""),
});
export const audienceUpdateSchema = z.object({ workspace_id: uuid, notes: z.string().max(1000) });
export const audienceVersionSchema = z.object({ workspace_id: uuid, creative_id: uuid });

export const planSchema = z.object({
  workspace_id: uuid,
  name: z.string().trim().min(2).max(120),
  platform: z.enum(["meta", "tiktok", "google"]),
  test_set_id: uuid.nullable().optional(),
  variants: z.array(z.object({ label: z.string().trim().min(1).max(200), asset_id: uuid.nullable().optional(), note: z.string().max(300).optional() })).min(2).max(6),
  currency: z.string().regex(/^[A-Z]{3}$/).default("USD"),
  daily_cap: z.number().positive().max(1_000_000),
  total_cap: z.number().positive().max(10_000_000),
  end_date: day,
  stop_rules: z.object({
    max_cost_per_conversion: z.number().positive().nullable().optional(),
    min_ctr: z.number().gt(0).lt(1).nullable().optional(),
    min_impressions: z.number().int().min(0).max(10_000_000).default(1000),
  }),
});
export type PlanRequest = z.infer<typeof planSchema>;

export const launchSchema = z.object({ workspace_id: uuid, typed_cap: z.string().max(40) });

export const benchmarkSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("opt_in"), workspace_id: uuid, industry: z.enum(INDUSTRIES), confirm: z.literal(true) }),
  z.object({ action: z.literal("opt_out"), workspace_id: uuid }),
]);

export const rangeFromParams = (p: URLSearchParams) => {
  const d = (k: string) => {
    const v = p.get(k);
    return v && day.safeParse(v).success ? v : null;
  };
  const audience = p.get("audience");
  return { from: d("from"), to: d("to"), audience: audience === null || audience === "" ? null : audience === "__none__" ? "" : audience.slice(0, 120) };
};
