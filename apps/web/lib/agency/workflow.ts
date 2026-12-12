/**
 * Campaign approval workflow. Pure: given who must approve and what has arrived, say which state
 * the campaign is in and what it is waiting for. The database side is ./approvals.
 *
 *   draft → internal review → client review → approved
 *                 ↘ changes requested ↙      (resubmitting starts the round again)
 */
export const APPROVAL_STATES = ["draft", "internal_review", "client_review", "approved", "changes_requested"] as const;
export type ApprovalState = (typeof APPROVAL_STATES)[number];

export const APPROVAL_LABEL: Record<ApprovalState, string> = {
  draft: "Draft",
  internal_review: "Internal review",
  client_review: "Client review",
  approved: "Approved",
  changes_requested: "Changes requested",
};

export interface WorkflowInput {
  /** Has the campaign been submitted for review? False keeps it a draft whatever else is true. */
  submitted: boolean;
  /** Members who must approve internally (already filtered to current members). */
  requiredApprovers: { id: string; name: string }[];
  /** The latest internal decision of each person who answered. */
  approvals: { user_id: string; decision: "approved" | "changes_requested" }[];
  /** Client review: null when no review link is live and policy does not require one. */
  client: null | {
    /** Policy says the client must approve, even before a link exists. */
    required: boolean;
    /** Images on the live review link (0 when there is no link yet). */
    images: number;
    approved: number;
    changesRequested: number;
  };
}

export interface WorkflowResult {
  state: ApprovalState;
  /** Plain sentences: what the campaign is waiting for. Empty when approved or a draft. */
  waitingFor: string[];
}

export function resolveWorkflow(input: WorkflowInput): WorkflowResult {
  if (!input.submitted) return { state: "draft", waitingFor: [] };
  const latest = new Map(input.approvals.map((a) => [a.user_id, a.decision]));
  const asked = input.requiredApprovers.filter((p) => latest.get(p.id) === "changes_requested");
  if (asked.length) return { state: "changes_requested", waitingFor: [`${names(asked)} asked for changes`] };
  const pending = input.requiredApprovers.filter((p) => latest.get(p.id) !== "approved");
  if (pending.length) return { state: "internal_review", waitingFor: [`Approval from ${names(pending)}`] };

  const c = input.client;
  if (!c || (!c.required && c.images === 0)) return { state: "approved", waitingFor: [] };
  if (c.images === 0) return { state: "client_review", waitingFor: ["A review link for the client: create one from this campaign"] };
  if (c.changesRequested > 0) {
    return { state: "changes_requested", waitingFor: [`The client asked for changes on ${c.changesRequested} of ${c.images} image${c.images === 1 ? "" : "s"}`] };
  }
  if (c.approved >= c.images) return { state: "approved", waitingFor: [] };
  return { state: "client_review", waitingFor: [`The client has approved ${c.approved} of ${c.images} image${c.images === 1 ? "" : "s"}`] };
}

function names(people: { name: string }[]): string {
  const n = people.map((p) => p.name);
  return n.length <= 2 ? n.join(" and ") : `${n.slice(0, -1).join(", ")} and ${n[n.length - 1]}`;
}

/** The latest decision per image, given decisions oldest first. */
export function latestPerImage<T extends { asset_id: string; decision: string }>(decisions: T[]): Map<string, T> {
  const out = new Map<string, T>();
  for (const d of decisions) out.set(d.asset_id, d);
  return out;
}
