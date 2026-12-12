"use client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { Card, ErrorState, Input, Label, Select, Skeleton } from "@/components/ui/primitives";
import { Toggle } from "@/components/ui/choice";
import { toast } from "@/components/ui/toast";
import { apiFetch } from "@/lib/utils";
import { useWorkspace } from "@/components/shell/workspace-context";
import { PrivateModelCard } from "./private-model-card";

interface Policies {
  export_roles: "editors" | "admins";
  export_requires_approval: boolean;
  internal_approvers: string[];
  client_approval_required: boolean;
  link_expiry_max_days: number;
  passcode_required: boolean;
  notify_email: boolean;
  notify_roles: "admins" | "editors";
}
interface Data {
  policies: Policies;
  can_manage: boolean;
  approver_candidates: { id: string; name: string; title: string | null; role: string }[];
  limits: { max_link_days: number; default_link_days: number };
}

/** Settings → Policies: approval rules, who can export, share-link limits and notification settings. */
export function PoliciesTab() {
  const ws = useWorkspace();
  const qc = useQueryClient();
  const key = ["policies", ws.id];
  const q = useQuery({ queryKey: key, queryFn: () => apiFetch<Data>(`/api/agency/policies?workspace_id=${ws.id}`) });
  if (q.isLoading) return <Skeleton className="h-96" />;
  if (q.error || !q.data) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const { policies: p, can_manage, approver_candidates, limits } = q.data;

  async function set(patch: Partial<Policies>) {
    try {
      const r = await apiFetch<{ policies: Policies }>("/api/agency/policies", { method: "PATCH", body: JSON.stringify({ workspace_id: ws.id, ...patch }) });
      qc.setQueryData(key, { ...q.data!, policies: r.policies });
      toast.success("Policy saved");
      void qc.invalidateQueries({ queryKey: ["campaign"] });
    } catch (e) {
      toast.error(e);
    }
  }
  const dis = !can_manage;
  const directors = approver_candidates.filter((c) => c.title === "creative_director");

  return (
    <div className="grid gap-6" data-testid="policies-tab">
      {!can_manage && <p className="text-sm text-muted-foreground" data-testid="policies-readonly">Only an owner or administrator can change these. You can see what applies to you.</p>}
      <Card className="grid gap-4 p-6">
        <div>
          <h2 className="font-serif text-[26px] leading-tight">Campaign approval</h2>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">A campaign moves from draft to internal review to client review to approved, by itself, as the required approvals arrive.</p>
        </div>
        <fieldset disabled={dis}>
          <legend className="mb-2 text-sm font-medium">Who must approve internally</legend>
          <div className="grid gap-2" data-testid="approver-options">
            {approver_candidates.map((c) => {
              const on = p.internal_approvers.includes(c.id);
              return (
                <label key={c.id} className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={on} data-testid="approver-option"
                    onChange={(e) => set({ internal_approvers: e.target.checked ? [...p.internal_approvers, c.id] : p.internal_approvers.filter((x) => x !== c.id) })} />
                  {c.name} <span className="text-xs text-muted-foreground">{c.role === "owner" ? "owner" : (c.title ?? "editor").replace("_", " ")}</span>
                </label>
              );
            })}
          </div>
          <p className="mt-2 text-xs text-muted-foreground">
            {p.internal_approvers.length > 0 ? "Everyone ticked must approve." : directors.length > 0 ? `Nobody is ticked, so your creative director${directors.length === 1 ? "" : "s"} (${directors.map((x) => x.name).join(", ")}) must approve.` : "Nobody is ticked and there is no creative director, so the internal step is skipped."}
          </p>
        </fieldset>
        <div className={dis ? "pointer-events-none grid gap-3 opacity-60" : "grid gap-3"}>
          <Toggle checked={p.client_approval_required} onChange={(v) => set({ client_approval_required: v })} testId="policy-client-required">The client must approve every image on a review link</Toggle>
          <Toggle checked={p.export_requires_approval} onChange={(v) => set({ export_requires_approval: v })} testId="policy-export-waits">Export waits until the campaign is approved</Toggle>
        </div>
      </Card>

      <Card className="grid gap-4 p-6">
        <h2 className="font-serif text-[26px] leading-tight">Export</h2>
        <div className="grid max-w-sm gap-1.5">
          <Label htmlFor="pol-export">Who can export campaigns</Label>
          <Select id="pol-export" value={p.export_roles} disabled={dis} onChange={(e) => set({ export_roles: e.target.value as Policies["export_roles"] })} data-testid="policy-export-roles">
            <option value="editors">Owners, administrators and editors</option>
            <option value="admins">Owners and administrators only</option>
          </Select>
        </div>
      </Card>

      <Card className="grid gap-4 p-6">
        <div>
          <h2 className="font-serif text-[26px] leading-tight">Share links</h2>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">Applies to review links, briefs and presentations. Links expire after {limits.default_link_days} days unless the person making one chooses otherwise.</p>
        </div>
        <div className="grid max-w-sm gap-1.5">
          <Label htmlFor="pol-days">Longest a link may live, in days (1 to {limits.max_link_days})</Label>
          <Input id="pol-days" type="number" min={1} max={limits.max_link_days} defaultValue={p.link_expiry_max_days} disabled={dis} className="w-28" data-testid="policy-max-days"
            onBlur={(e) => { const v = Math.round(Number(e.target.value)); if (v >= 1 && v <= limits.max_link_days && v !== p.link_expiry_max_days) void set({ link_expiry_max_days: v }); else e.target.value = String(p.link_expiry_max_days); }} />
        </div>
        <div className={dis ? "pointer-events-none opacity-60" : ""}><Toggle checked={p.passcode_required} onChange={(v) => set({ passcode_required: v })} testId="policy-passcode">Every share link must have a passcode</Toggle></div>
      </Card>

      <Card className="grid gap-4 p-6">
        <div>
          <h2 className="font-serif text-[26px] leading-tight">Notifications</h2>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">When a client comments or decides, it always appears in the Approvals inbox. Email is at most one per link every ten minutes.</p>
        </div>
        <div className={dis ? "pointer-events-none opacity-60" : ""}><Toggle checked={p.notify_email} onChange={(v) => set({ notify_email: v })} testId="policy-notify-email">Also send an email</Toggle></div>
        <div className="grid max-w-sm gap-1.5">
          <Label htmlFor="pol-notify">Who gets the email</Label>
          <Select id="pol-notify" value={p.notify_roles} disabled={dis || !p.notify_email} onChange={(e) => set({ notify_roles: e.target.value as Policies["notify_roles"] })}>
            <option value="editors">Owners, administrators and editors</option>
            <option value="admins">Owners and administrators only</option>
          </Select>
        </div>
      </Card>

      <Card className="grid gap-2 p-6">
        <h2 className="font-serif text-[26px] leading-tight">Activity log</h2>
        <p className="max-w-2xl text-sm text-muted-foreground">Who did what, and when: uploads, campaigns, approvals, share links, policy and member changes. Owners and administrators can read it and download it as a CSV.</p>
        {can_manage ? <div><Link href={`/w/${ws.slug}/activity`} className="text-sm underline underline-offset-4" data-testid="open-activity">Open the activity log</Link></div> : null}
      </Card>

      <PrivateModelCard />
    </div>
  );
}
