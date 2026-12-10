import "server-only";
import { seedMeter, SEED_REQUIREMENTS, FOUNDING, monthlyCreditsFor, type SeedCounts } from "@atelier/shared";
import { serviceDb } from "./db";
import { rebuildTaste } from "./taste/rebuild";
import { adjustCredits } from "./credits";
import { startGeneration } from "./generation";
import { generateRequestSchema } from "@atelier/shared";
import { hashToken, randomToken } from "./crypto";
import { sendEmail, escapeHtml } from "./email";
import { env } from "./env";
import { audit } from "./audit";
import { HttpError } from "./http";

export const STARTER_PACK_SIZE = 8;

export async function seedCounts(workspaceId: string): Promise<SeedCounts> {
  const sql = serviceDb();
  const [r] = await sql<{ inspiration: number; past: number; product: number; logo: number; colors: number; fonts: number; never: number }[]>`
    select
      (select count(*)::int from assets where workspace_id = ${workspaceId} and status = 'active' and not is_brand_owned and not is_past_work
         and not is_product_photo and not is_logo and origin not in ('generated','edited')
         and id <> all(coalesce((select never_example_asset_ids from brand_kits where workspace_id = ${workspaceId}), '{}'::uuid[]))) as inspiration,
      (select count(*)::int from assets where workspace_id = ${workspaceId} and status = 'active' and is_past_work) as past,
      (select count(*)::int from assets where workspace_id = ${workspaceId} and status = 'active' and is_product_photo) as product,
      (select case when logo_asset_id is not null then 1 else 0 end from brand_kits where workspace_id = ${workspaceId}) as logo,
      (select jsonb_array_length(colors) from brand_kits where workspace_id = ${workspaceId}) as colors,
      (select jsonb_array_length(fonts) from brand_kits where workspace_id = ${workspaceId}) as fonts,
      (select coalesce(array_length(never_example_asset_ids, 1), 0) from brand_kits where workspace_id = ${workspaceId}) as never`;
  return {
    inspiration: r?.inspiration ?? 0,
    pastWork: r?.past ?? 0,
    productPhotos: r?.product ?? 0,
    logo: r?.logo ?? 0,
    colors: r?.colors ?? 0,
    fonts: r?.fonts ?? 0,
    neverExamples: r?.never ?? 0,
  };
}

export async function workspaceSeedMeter(workspaceId: string) {
  return seedMeter(await seedCounts(workspaceId));
}

/** Concierge "build": taste profile (forced) + starter ad pack of 8 on-brand ads. */
export async function runConciergeBuild(workspaceId: string, adminId: string): Promise<void> {
  const profileId = await rebuildTaste(workspaceId, { force: true });
  if (!profileId) throw new Error("taste build produced no profile (no analysed assets)");
  await generateStarterPack(workspaceId, adminId, "starter_pack:concierge");
}

/**
 * Generates the first pack of on-brand ads. The credits for it are granted,
 * not charged, exactly once per workspace (row lock + ledger check), and an
 * existing starter pack is returned instead of generating a second one.
 */
export async function generateStarterPack(workspaceId: string, userId: string, reason: string): Promise<string> {
  const sql = serviceDb();
  const existing = await starterGenerationId(workspaceId);
  if (existing) return existing;
  await sql.begin(async (tx) => {
    await tx`select id from workspaces where id = ${workspaceId} for update`;
    const [g] = await tx`select 1 from credit_ledger where workspace_id = ${workspaceId} and reason like 'grant:starter_pack:%' limit 1`;
    if (!g) await adjustCredits(workspaceId, STARTER_PACK_SIZE, `grant:${reason}`, { tx });
  });
  const [kit] = await sql<{ brand_name: string | null; industry: string | null }[]>`select brand_name, industry from brand_kits where workspace_id = ${workspaceId}`;
  const req = generateRequestSchema.parse({
    workspace_id: workspaceId,
    mode: "generate",
    prompt: `A scroll-stopping social ad for ${kit?.brand_name || "the brand"}${kit?.industry ? ` (${kit.industry})` : ""}, hero product moment with space for a headline`,
    size_preset: "ig_post",
    num_outputs: STARTER_PACK_SIZE,
    quality: "final",
  });
  const { generationId } = await startGeneration(userId, req);
  await sql`update generations set params = params || '{"starter_pack": true}'::jsonb where id = ${generationId}`;
  return generationId;
}

export async function starterGenerationId(workspaceId: string): Promise<string | null> {
  const [g] = await serviceDb()<{ id: string }[]>`
    select id from generations where workspace_id = ${workspaceId} and params ? 'starter_pack' and status <> 'failed'
    order by created_at desc limit 1`;
  return g?.id ?? null;
}

/** Admin creates a brand workspace for a recruited founder (consent recorded). */
export async function createConciergeWorkspace(opts: {
  adminId: string;
  brandName: string;
  founderEmail: string;
  slug: string;
  consent: string;
  founding: boolean;
}): Promise<{ workspaceId: string; slug: string }> {
  const sql = serviceDb();
  const id = await sql.begin(async (tx) => {
    if (opts.founding) {
      // Serialise founding grants so the cap holds under concurrent creates.
      await tx`select pg_advisory_xact_lock(hashtext('atelier:founding'))`;
      const [c] = await tx<{ n: number }[]>`select count(*)::int as n from workspaces where founding_member`;
      if ((c?.n ?? 0) >= FOUNDING.maxBrands) throw new HttpError(409, "founding_full", `All ${FOUNDING.maxBrands} founding spots are taken`);
    }
    const [taken] = await tx<{ n: number }[]>`select count(*)::int as n from workspaces where slug = ${opts.slug}`;
    if (taken && taken.n > 0) throw new HttpError(409, "slug_taken", "That workspace URL is taken");
    const [ws] = await tx<{ id: string }[]>`
      insert into workspaces (slug, name, owner_id, founding_member, founding_expires_at, concierge_consent, concierge_consent_at)
      values (${opts.slug}, ${opts.brandName}, ${opts.adminId}, ${opts.founding},
        ${opts.founding ? new Date(Date.now() + 183 * 86400_000) : null}, ${opts.consent}, now())
      returning id`;
    await tx`insert into workspace_members (workspace_id, user_id, role) values (${ws!.id}, ${opts.adminId}, 'owner')`;
    await tx`insert into brand_kits (workspace_id, brand_name) values (${ws!.id}, ${opts.brandName})`;
    return ws!.id;
  });
  await adjustCredits(id, 10, "signup_free_credits");
  // Founding brands get Pro credits from day one; the daily grant job repeats this every 30 days.
  if (opts.founding) await adjustCredits(id, monthlyCreditsFor("pro", 1), "grant:monthly:pro");
  await audit({ workspaceId: id, actorId: opts.adminId, action: "concierge.create_workspace", meta: { founderEmail: opts.founderEmail, founding: opts.founding } });
  return { workspaceId: id, slug: opts.slug };
}

/** Invite link (Resend). Accepting transfers ownership to the founder. */
export async function sendInvite(opts: { workspaceId: string; email: string; role: "owner" | "editor" | "viewer"; invitedBy: string; kind?: "concierge" | "member" }): Promise<string> {
  const sql = serviceDb();
  const token = randomToken();
  await sql`insert into workspace_invites (workspace_id, email, role, token_hash, created_by)
    values (${opts.workspaceId}, ${opts.email.toLowerCase()}, ${opts.role}, ${hashToken(token)}, ${opts.invitedBy})`;
  const [ws] = await sql<{ name: string }[]>`select name from workspaces where id = ${opts.workspaceId}`;
  const url = `${env().APP_URL}/invite/${token}`;
  await sendEmail({
    to: opts.email,
    kind: "invite",
    subject: `You're invited to ${ws?.name ?? "a workspace"} on Atelier`,
    html: opts.kind === "member"
      ? `<p>You've been invited to join <strong>${escapeHtml(ws?.name ?? "")}</strong> on Atelier as ${opts.role === "viewer" ? "a viewer" : "an editor"}.</p>
      <p><a href="${url}">Accept invite</a> (valid 14 days)</p>`
      : `<p>Your Atelier workspace <strong>${escapeHtml(ws?.name ?? "")}</strong> is ready — taste profile and a starter ad pack included.</p>
      <p><a href="${url}">Accept invite</a> (valid 14 days)</p>`,
  });
  await audit({ workspaceId: opts.workspaceId, actorId: opts.invitedBy, action: "invite.sent", meta: { email: opts.email, role: opts.role } });
  return url;
}

export async function acceptInvite(token: string, user: { id: string; email: string }): Promise<{ slug: string; workspaceId: string } | null> {
  const sql = serviceDb();
  return sql.begin(async (tx) => {
    const [inv] = await tx<{ id: string; workspace_id: string; email: string; role: "owner" | "editor" | "viewer" }[]>`
      update workspace_invites set accepted_at = now()
      where token_hash = ${hashToken(token)} and accepted_at is null and expires_at > now()
      returning id, workspace_id, email, role`;
    if (!inv) return null;
    if (inv.email !== user.email.toLowerCase()) throw new Error("This invite was sent to a different email address");
    await tx`insert into workspace_members (workspace_id, user_id, role) values (${inv.workspace_id}, ${user.id}, ${inv.role})
      on conflict (workspace_id, user_id) do update set role = excluded.role`;
    if (inv.role === "owner") {
      // Concierge hand-off: the founder becomes the owner and the admin who set
      // the workspace up leaves it, so brand data stays private to the brand.
      const [prev] = await tx<{ owner_id: string }[]>`select owner_id from workspaces where id = ${inv.workspace_id} for update`;
      await tx`update workspaces set owner_id = ${user.id} where id = ${inv.workspace_id}`;
      if (prev && prev.owner_id !== user.id) {
        await tx`delete from workspace_members where workspace_id = ${inv.workspace_id} and user_id = ${prev.owner_id}`;
        await tx`insert into audit_logs (workspace_id, actor_id, action, target_type, target_id)
          values (${inv.workspace_id}, ${user.id}, 'concierge.handoff', 'user', ${prev.owner_id})`;
      }
      // The concierge already did onboarding; skip the wizard once a taste profile exists.
      await tx`update workspaces set onboarding_completed_at = coalesce(onboarding_completed_at, now()), onboarding_step = 7
        where id = ${inv.workspace_id} and concierge_consent is not null
          and exists (select 1 from taste_profiles where workspace_id = ${inv.workspace_id})`;
      // Signing up to accept created an empty personal workspace; remove it if it's untouched.
      await tx`delete from workspaces w where w.owner_id = ${user.id} and w.id <> ${inv.workspace_id}
        and w.onboarding_completed_at is null and w.created_at > now() - interval '1 day' and w.concierge_consent is null
        and not exists (select 1 from assets a where a.workspace_id = w.id)
        and not exists (select 1 from boards b where b.workspace_id = w.id)
        and (select count(*) from workspace_members m where m.workspace_id = w.id) = 1`;
    }
    const [ws] = await tx<{ slug: string }[]>`select slug from workspaces where id = ${inv.workspace_id}`;
    return { slug: ws!.slug, workspaceId: inv.workspace_id };
  });
}

export { SEED_REQUIREMENTS };
