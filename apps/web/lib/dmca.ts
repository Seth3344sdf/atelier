import "server-only";
import type { DmcaRequest } from "@atelier/shared";
import { serviceDb } from "./db";
import { storage } from "./storage";
import { sendEmail, escapeHtml } from "./email";
import { audit } from "./audit";
import { env } from "./env";

export const STRIKE_LIMIT = 3;

/** Find assets a notice might refer to: asset id in an Atelier URL, or matching source/hotlink URL. */
export async function candidateAssets(infringingUrl: string) {
  const id = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.exec(infringingUrl)?.[0] ?? null;
  return serviceDb()<{ id: string; workspace_id: string; created_by: string | null; source_url: string | null; source_page_url: string | null; status: string; thumb_path: string | null }[]>`
    select id, workspace_id, created_by, source_url, source_page_url, status, thumb_path from assets
    where (${id}::uuid is not null and id = ${id}::uuid)
       or source_url = ${infringingUrl} or source_page_url = ${infringingUrl} or hotlink_url = ${infringingUrl}
    limit 50`;
}

export async function createTakedownNotice(body: DmcaRequest, ip: string): Promise<{ id: string }> {
  const sql = serviceDb();
  const matches = await candidateAssets(body.infringing_url);
  const first = matches[0];
  const [row] = await sql<{ id: string }[]>`
    insert into takedown_notices (asset_id, workspace_id, saver_id, complainant_name, complainant_email, complainant_address,
      work_description, infringing_url, statement_good_faith, statement_accuracy, signature)
    values (${first?.id ?? null}, ${first?.workspace_id ?? null}, ${first?.created_by ?? null}, ${body.complainant_name},
      ${body.complainant_email}, ${body.complainant_address ?? null}, ${body.work_description}, ${body.infringing_url},
      ${body.statement_good_faith}, ${body.statement_accuracy}, ${body.signature})
    returning id`;
  await audit({ action: "dmca.received", targetType: "takedown_notice", targetId: row!.id, ip, meta: { matches: matches.length } });
  await sendEmail({
    to: body.complainant_email,
    kind: "dmca_receipt",
    subject: "We received your copyright notice",
    html: `<p>Thank you. Your notice (ref ${row!.id}) regarding ${escapeHtml(body.infringing_url)} is under review.</p>`,
  });
  return { id: row!.id };
}

/**
 * Admin action: remove the asset(s), delete stored bytes, email the saver,
 * record a strike, and suspend at the third strike.
 */
export async function actionTakedown(noticeId: string, adminId: string, assetIds: string[], notes?: string): Promise<{ removed: number; strikes: Record<string, number>; suspended: string[] }> {
  const sql = serviceDb();
  const [notice] = await sql<{ id: string; infringing_url: string; work_description: string; status: string }[]>`
    select id, infringing_url, work_description, status from takedown_notices where id = ${noticeId}`;
  if (!notice) throw new Error("notice not found");
  const assets = await sql<{ id: string; workspace_id: string; created_by: string | null; storage_path: string | null; thumb_path: string | null }[]>`
    select id, workspace_id, created_by, storage_path, thumb_path from assets where id = any(${assetIds})`;
  const strikes: Record<string, number> = {};
  const suspended: string[] = [];
  for (const a of assets) {
    await sql`update assets set status = 'removed', removed_reason = ${`dmca:${noticeId}`}, removed_at = now(), embedding = null where id = ${a.id}`;
    await sql`delete from board_items where asset_id = ${a.id}`;
    await storage().remove("assets", [a.storage_path, a.thumb_path].filter((p): p is string => Boolean(p))).catch(() => {});
    await audit({ workspaceId: a.workspace_id, actorId: adminId, action: "dmca.asset_removed", targetType: "asset", targetId: a.id, meta: { noticeId } });
    if (!a.created_by) continue;
    await sql`insert into user_strikes (user_id, notice_id) values (${a.created_by}, ${noticeId}) on conflict do nothing`;
    const [c] = await sql<{ n: number }[]>`select count(*)::int as n from user_strikes where user_id = ${a.created_by}`;
    strikes[a.created_by] = c!.n;
    const [saver] = await sql<{ email: string | null }[]>`select email from profiles where id = ${a.created_by}`;
    const willSuspend = c!.n >= STRIKE_LIMIT;
    if (saver?.email) {
      await sendEmail({
        to: saver.email,
        kind: "dmca_removal",
        subject: "An image in your Atelier workspace was removed",
        html: `<p>We removed an image you saved after receiving a copyright notice (ref ${noticeId}).</p>
          <p>Reported URL: ${escapeHtml(notice.infringing_url)}</p>
          <p>This is strike ${c!.n} of ${STRIKE_LIMIT}. ${willSuspend ? "Your account has been suspended under our repeat-infringer policy." : "Accounts with three strikes are suspended."}</p>
          <p>If you believe this was a mistake, reply with a counter-notice. Policy: ${env().APP_URL}/copyright</p>`,
      });
    }
    if (willSuspend) {
      await sql`update profiles set suspended_at = coalesce(suspended_at, now()) where id = ${a.created_by}`;
      await sql`update extension_tokens set revoked_at = now() where user_id = ${a.created_by} and revoked_at is null`;
      suspended.push(a.created_by);
      await audit({ actorId: adminId, action: "user.suspended_repeat_infringer", targetType: "user", targetId: a.created_by });
    }
  }
  await sql`update takedown_notices set status = 'actioned', resolved_by = ${adminId}, resolved_at = now(),
    admin_notes = ${notes ?? null}, asset_id = coalesce(asset_id, ${assets[0]?.id ?? null}) where id = ${noticeId}`;
  return { removed: assets.length, strikes, suspended: [...new Set(suspended)] };
}

export async function rejectTakedown(noticeId: string, adminId: string, notes?: string) {
  await serviceDb()`update takedown_notices set status = 'rejected', resolved_by = ${adminId}, resolved_at = now(), admin_notes = ${notes ?? null} where id = ${noticeId}`;
  await audit({ actorId: adminId, action: "dmca.rejected", targetType: "takedown_notice", targetId: noticeId });
}
