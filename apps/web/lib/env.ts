import "server-only";
import { z } from "zod";

/**
 * Server environment, validated once. Every external integration is optional:
 * when its keys are missing the app falls back to a local driver and the UI
 * says so (see DECISIONS.md "Local drivers").
 */
const bool = z
  .enum(["true", "false", "1", "0"])
  .optional()
  .transform((v) => v === "true" || v === "1");

const schema = z.object({
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  APP_URL: z.string().url().default("http://localhost:3000"),
  DATABASE_URL: z.string().min(1).default("postgres://postgres:postgres@localhost:5432/atelier"),
  AUTH_SECRET: z.string().min(32).default("dev-only-secret-change-me-dev-only-secret"),

  NEXT_PUBLIC_SUPABASE_URL: z.string().url().optional(),
  NEXT_PUBLIC_SUPABASE_ANON_KEY: z.string().optional(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().optional(),

  STORAGE_DRIVER: z.enum(["supabase", "local"]).optional(),
  LOCAL_STORAGE_DIR: z.string().default(".local-storage"),

  JOBS_DRIVER: z.enum(["inngest", "inline"]).optional(),
  INNGEST_EVENT_KEY: z.string().optional(),
  INNGEST_SIGNING_KEY: z.string().optional(),

  EMBEDDING_PROVIDER: z.enum(["replicate", "fal", "local"]).optional(),
  LLM_PROVIDER: z.enum(["anthropic", "local"]).optional(),
  IMAGE_PROVIDER: z.enum(["fal", "local"]).optional(),
  AI_TIMEOUT_MS: z.coerce.number().int().positive().default(120_000),

  ANTHROPIC_API_KEY: z.string().optional(),
  ANTHROPIC_MODEL: z.string().default("claude-opus-5-5"),
  ANTHROPIC_FALLBACK_MODEL: z.string().default("claude-opus-4-8"),
  FAL_KEY: z.string().optional(),
  REPLICATE_API_TOKEN: z.string().optional(),
  REPLICATE_CLIP_VERSION: z
    .string()
    .default("75b33f253f7714a281ad3e9b28f63e3232d583716ef6718f2e46641077ea040a"),
  FAL_EMBED_MODEL: z.string().default("fal-ai/clip/embeddings"),
  FAL_MODEL_FINAL: z.string().default("fal-ai/nano-banana/edit"),
  FAL_MODEL_FINAL_T2I: z.string().default("fal-ai/nano-banana"),
  FAL_MODEL_DRAFT: z.string().default("fal-ai/flux/schnell"),
  FAL_MODEL_INPAINT: z.string().default("fal-ai/flux-pro/v1/fill"),
  FAL_MODEL_EXPAND: z.string().default("fal-ai/bria/expand"),
  FAL_MODEL_REMOVE_BG: z.string().default("fal-ai/birefnet"),
  FAL_MODEL_UPSCALE: z.string().default("fal-ai/clarity-upscaler"),
  /** Optional extra generation models the editor's router may pick: one that sets lettering well, one for illustration. Empty = not offered. */
  FAL_MODEL_LETTERING: z.string().default(""),
  FAL_MODEL_ILLUSTRATION: z.string().default(""),
  /** "Make it more me" renders this many candidates and keeps the valid ones, ranked. The person pays 1 credit either way. */
  MORE_ME_CANDIDATES: z.coerce.number().int().min(1).max(4).default(2),

  STRIPE_SECRET_KEY: z.string().optional(),
  STRIPE_WEBHOOK_SECRET: z.string().optional(),
  STRIPE_PRICE_CREATOR: z.string().optional(),
  STRIPE_PRICE_PRO: z.string().optional(),
  STRIPE_PRICE_TEAM: z.string().optional(),
  STRIPE_PRICE_TOPUP_100: z.string().optional(),
  STRIPE_PRICE_TOPUP_500: z.string().optional(),
  STRIPE_COUPON_FOUNDING: z.string().optional(),

  RESEND_API_KEY: z.string().optional(),
  EMAIL_FROM: z.string().default("Atelier <hello@atelier.local>"),

  ARENA_CLIENT_ID: z.string().optional(),
  ARENA_CLIENT_SECRET: z.string().optional(),
  UNSPLASH_ACCESS_KEY: z.string().optional(),
  NEXT_PUBLIC_GOOGLE_CLIENT_ID: z.string().optional(),
  NEXT_PUBLIC_GOOGLE_API_KEY: z.string().optional(),
  NEXT_PUBLIC_GOOGLE_APP_ID: z.string().optional(),
  NEXT_PUBLIC_DROPBOX_APP_KEY: z.string().optional(),
  OPENVERSE_API_URL: z.string().url().default("https://api.openverse.org/v1"),

  /** Ad platform integrations (performance area). All optional: without them the cards say "Not configured" and CSV import still works. */
  META_APP_ID: z.string().optional(),
  META_APP_SECRET: z.string().optional(),
  TIKTOK_APP_ID: z.string().optional(),
  TIKTOK_APP_SECRET: z.string().optional(),
  GOOGLE_ADS_DEVELOPER_TOKEN: z.string().optional(),
  GOOGLE_ADS_CLIENT_ID: z.string().optional(),
  GOOGLE_ADS_CLIENT_SECRET: z.string().optional(),
  SHOPIFY_CLIENT_ID: z.string().optional(),
  SHOPIFY_CLIENT_SECRET: z.string().optional(),

  /** Dev/test only: hosts that may resolve to private IPs for server-side image fetches (ignored in production). */
  REMOTE_FETCH_ALLOW_HOSTS: z.string().default(""),
  ADMIN_EMAILS: z.string().default(""),
  FEATURE_LORA_TRAINING: bool,
  BRAND_MATCH_THRESHOLD: z.coerce.number().min(0).max(1).default(0.6),
  /** Taste harness v2 (Claude learns, directs and judges). Runs only with the Claude provider and a real image provider. */
  TASTE_HARNESS: z.enum(["on", "off"]).default("on"),
  /** Rounds in which images Claude scores below the threshold are regenerated from its revised prompt (0 = never). */
  TASTE_REFINE_ROUNDS: z.coerce.number().int().min(0).max(2).default(1),
});

export type Env = z.infer<typeof schema> & {
  authMode: "supabase" | "local";
  storageDriver: "supabase" | "local";
  jobsDriver: "inngest" | "inline";
  embeddingProvider: "replicate" | "fal" | "local";
  llmProvider: "anthropic" | "local";
  imageProvider: "fal" | "local";
};

let cached: Env | null = null;

export function env(): Env {
  if (cached) return cached;
  const parsed = schema.safeParse(process.env);
  if (!parsed.success) {
    throw new Error(`Invalid environment: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  }
  const e = parsed.data;
  const hasSupabase = Boolean(e.NEXT_PUBLIC_SUPABASE_URL && e.NEXT_PUBLIC_SUPABASE_ANON_KEY);
  if (e.NODE_ENV === "production" && e.AUTH_SECRET.startsWith("dev-only")) {
    throw new Error("AUTH_SECRET must be set in production");
  }
  cached = {
    ...e,
    authMode: hasSupabase ? "supabase" : "local",
    storageDriver: e.STORAGE_DRIVER ?? (hasSupabase && e.SUPABASE_SERVICE_ROLE_KEY ? "supabase" : "local"),
    jobsDriver: e.JOBS_DRIVER ?? (e.INNGEST_EVENT_KEY ? "inngest" : "inline"),
    embeddingProvider: e.EMBEDDING_PROVIDER ?? (e.REPLICATE_API_TOKEN ? "replicate" : e.FAL_KEY ? "fal" : "local"),
    llmProvider: e.LLM_PROVIDER ?? (e.ANTHROPIC_API_KEY ? "anthropic" : "local"),
    imageProvider: e.IMAGE_PROVIDER ?? (e.FAL_KEY ? "fal" : "local"),
  };
  return cached;
}

/** For tests only. */
export function resetEnvCache() {
  cached = null;
}
