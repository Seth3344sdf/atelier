"use client";
import { useState } from "react";
import { Check, CircleDot, RotateCcw, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge, Textarea } from "@/components/ui/primitives";
import { toast } from "@/components/ui/toast";
import { apiFetch, cn } from "@/lib/utils";
import { APPROVAL_LABEL, APPROVAL_STATES, type ApprovalState } from "@/lib/agency/workflow";

export interface ApprovalView {
  state: ApprovalState;
  waitingFor: string[];
  submitted: boolean;
  required_approvers: { id: string; name: string; decision: "approved" | "changes_requested" | null; note: string | null }[];
  you_can_approve: boolean;
  client: { link_id: string | null; images: number; approved: number; changes_requested: number; required: boolean };
  export_waits: boolean;
}

const ORDER: ApprovalState[] = ["draft", "internal_review", "client_review", "approved"];

/** The campaign's approval workflow: where it is, what it is waiting for, and the one thing the viewer can do next. */
export function ApprovalBar({ campaignId, approval, editor, canSendToClient, onSendToClient, onChanged }: {
  campaignId: string;
  approval: ApprovalView;
  editor: boolean;
  canSendToClient: boolean;
  onSendToClient: () => void;
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState("");
  const state = approval.state;
  const at = state === "changes_requested" ? -1 : ORDER.indexOf(state);

  async function act(tag: string, body: Record<string, unknown>, ok: string) {
    setBusy(tag);
    try {
      await apiFetch(`/api/campaigns/${campaignId}`, { method: "POST", body: JSON.stringify(body) });
      toast.success(ok);
      setAsking(false);
      setNote("");
      onChanged();
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(null);
    }
  }

  return (
    <section aria-label="Approval" className="mb-8 rounded-lg border border-border bg-white p-5" data-testid="approval-bar">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <ol className="flex flex-wrap items-center gap-x-1 gap-y-2 text-xs" aria-label="Approval steps">
          {ORDER.map((s, i) => (
            <li key={s} className="flex items-center gap-1">
              <span className={cn("flex items-center gap-1.5 rounded-full border px-2.5 py-1", i < at || state === "approved" ? "border-success/40 text-success" : i === at ? "border-ink font-medium text-foreground" : "border-border text-muted-foreground")}>
                {i < at || state === "approved" ? <Check className="size-3" /> : i === at ? <CircleDot className="size-3" /> : null}{APPROVAL_LABEL[s]}
              </span>
              {i < ORDER.length - 1 && <span aria-hidden className="mx-0.5 h-px w-3 bg-border" />}
            </li>
          ))}
        </ol>
        <Badge tone={state === "approved" ? "success" : state === "changes_requested" ? "warning" : "default"} data-testid="approval-state">{APPROVAL_LABEL[state]}</Badge>
      </div>

      <div className="mt-3 text-sm text-muted-foreground" data-testid="approval-waiting">
        {state === "draft" && <p>Not in review yet. Submitting asks {approval.required_approvers.length ? approval.required_approvers.map((p) => p.name).join(", ") : "nobody internally (no approvers are set)"}{approval.client.required ? ", then the client" : ""}.</p>}
        {state === "approved" && <p>Everyone who needed to approve has approved.</p>}
        {approval.waitingFor.length > 0 && <p>Waiting for: {approval.waitingFor.join("; ")}.</p>}
        {approval.export_waits && state !== "approved" && <p className="mt-1">This workspace exports a campaign only after it is approved.</p>}
      </div>

      {approval.submitted && approval.required_approvers.length > 0 && (
        <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs" data-testid="approver-list">
          {approval.required_approvers.map((p) => (
            <li key={p.id} className="flex items-center gap-1.5">
              <span className={cn("size-1.5 rounded-full", p.decision === "approved" ? "bg-success" : p.decision === "changes_requested" ? "bg-warning" : "bg-border")} />
              {p.name}: {p.decision === "approved" ? "approved" : p.decision === "changes_requested" ? `asked for changes${p.note ? ` (“${p.note}”)` : ""}` : "not yet"}
            </li>
          ))}
        </ul>
      )}

      {editor && (
        <div className="mt-4 flex flex-wrap items-center gap-2">
          {(state === "draft" || state === "changes_requested") && (
            <Button size="sm" loading={busy === "submit"} onClick={() => act("submit", { action: "submit" }, "Sent for review")} data-testid="approval-submit"><Send /> {state === "draft" ? "Submit for review" : "Resubmit for review"}</Button>
          )}
          {approval.you_can_approve && state === "internal_review" && !asking && (
            <>
              <Button size="sm" loading={busy === "approve"} onClick={() => act("approve", { action: "approve", decision: "approved" }, "Approved")} data-testid="approval-approve"><Check /> Approve</Button>
              <Button size="sm" variant="outline" onClick={() => setAsking(true)} data-testid="approval-request-changes"><RotateCcw /> Request changes</Button>
            </>
          )}
          {canSendToClient && approval.submitted && state !== "internal_review" && (
            <Button size="sm" variant={approval.client.link_id ? "outline" : "default"} onClick={onSendToClient} data-testid="send-to-client">{approval.client.link_id ? "New client review link" : "Send for client review"}</Button>
          )}
          {approval.submitted && <Button size="sm" variant="ghost" loading={busy === "withdraw"} onClick={() => act("withdraw", { action: "withdraw" }, "Back to draft")} data-testid="approval-withdraw">Back to draft</Button>}
        </div>
      )}
      {asking && (
        <div className="mt-3 grid max-w-xl gap-2">
          <label htmlFor="approval-note" className="text-sm font-medium">What should change?</label>
          <Textarea id="approval-note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} data-testid="approval-note" autoFocus />
          <div className="flex gap-2">
            <Button size="sm" loading={busy === "changes"} disabled={note.trim().length < 3} onClick={() => act("changes", { action: "approve", decision: "changes_requested", note: note.trim() }, "Changes requested")} data-testid="approval-send-changes">Send</Button>
            <Button size="sm" variant="ghost" onClick={() => setAsking(false)}>Cancel</Button>
          </div>
        </div>
      )}
    </section>
  );
}

export { APPROVAL_STATES };
