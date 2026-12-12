import "server-only";
import { PLANS, type PlanId } from "@atelier/shared";
import { serviceDb } from "./db";
import { HttpError } from "./http";

/**
 * Plan limits (images, boards, seats). Founding brands get Pro limits while
 * their free period runs, whatever plan row they're on. Generated images
 * don't count toward the saved-image limit.
 */
export class PlanLimitError extends HttpError {
  constructor(message: string) {
    super(402, "plan_limit", message);
  }
}

const RANK: Record<PlanId, number> = { free: 0, creator: 1, pro: 2, team: 3 };

export async function effectivePlan(workspaceId: string): Promise<PlanId> {
  const [w] = await serviceDb()<{ plan: PlanId; founding: boolean }[]>`
    select plan, (founding_member and founding_expires_at > now()) as founding from workspaces where id = ${workspaceId}`;
  if (!w) return "free";
  return w.founding && RANK[w.plan] < RANK.pro ? "pro" : w.plan;
}

export async function usage(workspaceId: string): Promise<{ assets: number; boards: number; seats: number }> {
  const [r] = await serviceDb()<{ assets: number; boards: number; seats: number }[]>`
    select
      (select count(*)::int from assets where workspace_id = ${workspaceId} and status = 'active' and origin <> 'generated') as assets,
      (select count(*)::int from boards where workspace_id = ${workspaceId} and not is_template and deleted_at is null) as boards,
      (select count(*)::int from workspace_members where workspace_id = ${workspaceId})
        + (select count(*)::int from workspace_invites where workspace_id = ${workspaceId} and accepted_at is null and expires_at > now()) as seats`;
  return r ?? { assets: 0, boards: 0, seats: 0 };
}

export async function assertAssetQuota(workspaceId: string, adding = 1): Promise<void> {
  const plan = PLANS[await effectivePlan(workspaceId)];
  if (plan.maxAssets === null) return;
  const u = await usage(workspaceId);
  if (u.assets + adding > plan.maxAssets) {
    throw new PlanLimitError(`The ${plan.name} plan holds ${plan.maxAssets.toLocaleString("en-US")} saved images. Upgrade in Settings → Billing to save more.`);
  }
}

export async function assertBoardQuota(workspaceId: string): Promise<void> {
  const plan = PLANS[await effectivePlan(workspaceId)];
  if (plan.maxBoards === null) return;
  const u = await usage(workspaceId);
  if (u.boards + 1 > plan.maxBoards) {
    throw new PlanLimitError(`The ${plan.name} plan includes ${plan.maxBoards} boards. Upgrade in Settings → Billing for unlimited boards.`);
  }
}

/** Members + pending invites must fit the plan's seat count. */
export async function assertSeatQuota(workspaceId: string): Promise<void> {
  const plan = PLANS[await effectivePlan(workspaceId)];
  if (plan.maxSeats === null) return;
  const u = await usage(workspaceId);
  if (u.seats + 1 > plan.maxSeats) {
    throw new PlanLimitError(
      plan.maxSeats === 1
        ? `The ${plan.name} plan is for one person. Upgrade to Pro or Team to invite teammates.`
        : `The ${plan.name} plan includes ${plan.maxSeats} members. Upgrade to Team for more seats.`,
    );
  }
}
