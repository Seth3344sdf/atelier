import "server-only";
/**
 * Campaign approvals against the database. `advanceCampaign` recomputes the state from what has
 * arrived (internal approvals, client decisions on the live review link) and stores it; call it
 * after anything that could move the campaign.
 */
import { asUser, serviceDb } from "../db";
import { audit } from "../audit";
import { badRequest, forbidden, notFound } from "../http";
import { getPolicies } from "./policies";
import { latestPerImage, resolveWorkflow, type ApprovalState, type WorkflowResult } from "./workflow";

export interface CampaignApprovalView extends WorkflowResult {
  submitted: boolean;
  required_approvers: { id: string; name: string; decision: "approved" | "changes_requested" | null; note: string | null }[];
  /** May the caller record an internal approval right now? */
  you_can_approve: boolean;
  client: { link_id: string | null; images: number; approved: number; changes_requested: number; required: boolean };
  export_waits: boolean;
}

interface Loaded {
  campaign: { id: string; workspace_id: string; approval_state: ApprovalState; meta: Record<string, unknown> };
  result: WorkflowResult;
  view: Omit<CampaignApprovalView, "you_can_approve">;
  approverIds: string[];
}

async function load(campaignId: string): Promise<Loaded> {
  const sql = serviceDb();
  const [campaign] = await sql<Loaded["campaign"][]>`select id, workspace_id, approval_state, meta from campaigns where id = ${campaignId}`;
  if (!campaign) throw notFound("Campaign not found");
  const policies = await getPolicies(campaign.workspace_id);
  // Required approvers: the policy's list when set, else the workspace's creative directors, else nobody
  // (the internal step is then skipped). Only people who are still editors or owners count.
  const named = policies.internal_approvers.length > 0;
  const people = await sql<{ id: string; name: string }[]>`
    select m.user_id as id, coalesce(nullif(p.full_name, ''), p.email, 'A member') as name
    from workspace_members m left join profiles p on p.id = m.user_id
    where m.workspace_id = ${campaign.workspace_id} and m.role in ('owner','editor')
      and ${named ? sql`m.user_id = any(${policies.internal_approvers}::uuid[])` : sql`m.title = 'creative_director'`}
    order by m.created_at`;
  const approvals = await sql<{ user_id: string; decision: "approved" | "changes_requested"; note: string | null }[]>`
    select user_id, decision, note from campaign_approvals where campaign_id = ${campaignId}`;
  const [link] = await sql<{ id: string; asset_ids: string[] }[]>`
    select id, asset_ids from review_links where campaign_id = ${campaignId} and kind = 'review' and revoked_at is null and expires_at > now()
    order by created_at desc limit 1`;
  let approved = 0;
  let changes = 0;
  if (link) {
    const decisions = await sql<{ asset_id: string; decision: string }[]>`
      select asset_id, decision from creative_decisions where link_id = ${link.id} and actor_kind = 'client' order by created_at`;
    for (const [assetId, d] of latestPerImage(decisions)) {
      if (!link.asset_ids.includes(assetId)) continue;
      if (d.decision === "approved") approved++;
      else changes++;
    }
  }
  const submitted = campaign.approval_state !== "draft";
  const images = link?.asset_ids.length ?? 0;
  const result = resolveWorkflow({
    submitted,
    requiredApprovers: people,
    approvals,
    client: link || policies.client_approval_required ? { required: policies.client_approval_required, images, approved, changesRequested: changes } : null,
  });
  const byUser = new Map(approvals.map((a) => [a.user_id, a]));
  return {
    campaign,
    result,
    approverIds: people.map((p) => p.id),
    view: {
      ...result,
      submitted,
      required_approvers: people.map((p) => ({ ...p, decision: byUser.get(p.id)?.decision ?? null, note: byUser.get(p.id)?.note ?? null })),
      client: { link_id: link?.id ?? null, images, approved, changes_requested: changes, required: policies.client_approval_required },
      export_waits: policies.export_requires_approval,
    },
  };
}

/** Recompute and store the campaign's approval state. Returns the new state. */
export async function advanceCampaign(campaignId: string): Promise<ApprovalState> {
  const { campaign, result } = await load(campaignId);
  if (result.state !== campaign.approval_state) {
    await serviceDb()`update campaigns set approval_state = ${result.state} where id = ${campaignId}`;
    await audit({ workspaceId: campaign.workspace_id, action: "campaign.approval_state", targetType: "campaign", targetId: campaignId, meta: { from: campaign.approval_state, to: result.state } });
  }
  return result.state;
}

export async function campaignApproval(campaignId: string, userId: string): Promise<CampaignApprovalView> {
  const { view, approverIds } = await load(campaignId);
  return { ...view, you_can_approve: view.submitted && approverIds.includes(userId) };
}

/** Send a draft (or a campaign with changes requested) into review. A new round clears the earlier internal answers. */
export async function submitCampaign(campaignId: string, userId: string): Promise<ApprovalState> {
  const { campaign } = await load(campaignId);
  if (campaign.approval_state !== "draft" && campaign.approval_state !== "changes_requested") throw badRequest("This campaign is already in review");
  const sql = serviceDb();
  await sql`delete from campaign_approvals where campaign_id = ${campaignId}`;
  await sql`update campaigns set approval_state = 'internal_review' where id = ${campaignId}`;
  await audit({ workspaceId: campaign.workspace_id, actorId: userId, action: "campaign.submitted", targetType: "campaign", targetId: campaignId });
  return advanceCampaign(campaignId);
}

/** Back to draft: withdraws the campaign from review and clears the internal answers. */
export async function withdrawCampaign(campaignId: string, userId: string): Promise<void> {
  const { campaign } = await load(campaignId);
  const sql = serviceDb();
  await sql`delete from campaign_approvals where campaign_id = ${campaignId}`;
  await sql`update campaigns set approval_state = 'draft' where id = ${campaignId}`;
  await audit({ workspaceId: campaign.workspace_id, actorId: userId, action: "campaign.withdrawn", targetType: "campaign", targetId: campaignId });
}

export async function recordApproval(campaignId: string, userId: string, decision: "approved" | "changes_requested", note?: string | null): Promise<ApprovalState> {
  const view = await campaignApproval(campaignId, userId);
  const { campaign } = await load(campaignId);
  if (!view.submitted) throw badRequest("Submit the campaign for review first");
  if (!view.you_can_approve) throw forbidden("You are not an approver for this campaign");
  if (decision === "changes_requested" && !(note && note.trim().length >= 3)) throw badRequest("Say what should change");
  // Written as the user so Row Level Security confirms they are a member recording their own answer.
  await asUser(userId, (tx) => tx`
    insert into campaign_approvals (campaign_id, workspace_id, user_id, decision, note)
    values (${campaignId}, ${campaign.workspace_id}, ${userId}, ${decision}, ${note?.trim() || null})
    on conflict (campaign_id, user_id) do update set decision = excluded.decision, note = excluded.note, created_at = now()`);
  await audit({ workspaceId: campaign.workspace_id, actorId: userId, action: `campaign.${decision}`, targetType: "campaign", targetId: campaignId, meta: note ? { note: note.slice(0, 200) } : {} });
  return advanceCampaign(campaignId);
}
