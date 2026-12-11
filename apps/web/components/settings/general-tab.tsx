"use client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { PLANS, type PlanId } from "@atelier/shared";
import { Button } from "@/components/ui/button";
import { Card, ErrorState, Input, Label, Progress, Skeleton } from "@/components/ui/primitives";
import { toast } from "@/components/ui/toast";
import { apiFetch } from "@/lib/utils";
import { useWorkspace } from "@/components/shell/workspace-context";

interface WsSettings {
  id: string;
  name: string;
  slug: string;
  role: "owner" | "editor" | "viewer";
  plan: PlanId;
  effective_plan: PlanId;
  opt_in_showcase: boolean;
  usage: { assets: number; boards: number; seats: number };
  limits: { assets: number | null; boards: number | null; seats: number | null };
}

function Meter({ label, used, limit, testId }: { label: string; used: number; limit: number | null; testId: string }) {
  return (
    <div className="grid gap-1" data-testid={testId}>
      <div className="flex justify-between text-sm">
        <span>{label}</span>
        <span className="text-muted-foreground">
          {used.toLocaleString("en-US")} / {limit === null ? "unlimited" : limit.toLocaleString("en-US")}
        </span>
      </div>
      {limit !== null && <Progress value={Math.min(100, (used / Math.max(1, limit)) * 100)} />}
    </div>
  );
}

export function GeneralTab() {
  const ws = useWorkspace();
  const qc = useQueryClient();
  const router = useRouter();
  const q = useQuery({ queryKey: ["ws-settings", ws.id], queryFn: () => apiFetch<WsSettings>(`/api/workspaces/${ws.id}`) });
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [showcase, setShowcase] = useState<boolean | null>(null);
  useEffect(() => {
    if (q.data) setName(q.data.name);
  }, [q.data]);

  if (q.isLoading) return <Skeleton className="h-64" />;
  if (q.error || !q.data) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const d = q.data;
  const owner = d.role === "owner";

  async function patch(body: Record<string, unknown>, ok: string, onError?: () => void) {
    setBusy(true);
    try {
      await apiFetch(`/api/workspaces/${ws.id}`, { method: "PATCH", body: JSON.stringify(body) });
      toast.success(ok);
      await qc.invalidateQueries({ queryKey: ["ws-settings", ws.id] });
      router.refresh();
    } catch (e) {
      onError?.();
      toast.error(e);
    } finally {
      setBusy(false);
    }
  }

  async function leave() {
    if (!confirm(`Leave ${d.name}? You'll lose access to its library and boards.`)) return;
    try {
      await apiFetch(`/api/workspaces/${ws.id}/members?user_id=${ws.userId}`, { method: "DELETE" });
      window.location.href = "/app";
    } catch (e) {
      toast.error(e);
    }
  }

  return (
    <div className="grid gap-6">
      <Card className="grid gap-4 p-6">
        <h2 className="font-serif text-[26px] leading-tight">Workspace</h2>
        <div className="grid gap-1.5">
          <Label htmlFor="ws-name">Name</Label>
          <div className="flex gap-2">
            <Input id="ws-name" value={name} maxLength={80} disabled={!owner} onChange={(e) => setName(e.target.value)} className="max-w-sm" />
            {owner && (
              <Button disabled={busy || !name.trim() || name.trim() === d.name} onClick={() => patch({ name: name.trim() }, "Workspace renamed")}>
                Save
              </Button>
            )}
          </div>
          {!owner && <p className="text-xs text-muted-foreground">Only the owner can rename the workspace.</p>}
        </div>
      </Card>

      <Card className="grid gap-4 p-6" data-testid="plan-usage">
        <div className="flex items-baseline justify-between">
          <h2 className="font-serif text-[26px] leading-tight">Usage</h2>
          <span className="text-sm text-muted-foreground">
            {PLANS[d.effective_plan].name} limits{d.effective_plan !== d.plan ? " (founding brand)" : ""}
          </span>
        </div>
        <Meter label="Saved images" used={d.usage.assets} limit={d.limits.assets} testId="usage-assets" />
        <Meter label="Boards" used={d.usage.boards} limit={d.limits.boards} testId="usage-boards" />
        <Meter label="Members and pending invites" used={d.usage.seats} limit={d.limits.seats} testId="usage-seats" />
        <p className="text-xs text-muted-foreground">Generated images don&apos;t count toward the saved-image limit.</p>
      </Card>

      <Card className="grid gap-3 p-6">
        <h2 className="font-serif text-[26px] leading-tight">Template gallery</h2>
        <label className="flex items-start gap-3 text-sm">
          <input
            type="checkbox"
            className="mt-1"
            data-testid="showcase-toggle"
            checked={showcase ?? d.opt_in_showcase}
            disabled={!owner || busy}
            onChange={(e) => {
              const on = e.target.checked;
              setShowcase(on);
              void patch({ opt_in_showcase: on }, on ? "Showcase enabled" : "Showcase disabled", () => setShowcase(!on));
            }}
          />
          <span>
            Share boards I mark as templates in the public template gallery.
            <span className="block text-muted-foreground">
              Off by default. Only CC0, generated and brand-owned images on those template boards are shown; saved web images never are.
            </span>
          </span>
        </label>
      </Card>

      {!owner && (
        <Card className="flex items-center justify-between p-6">
          <div>
            <h2 className="font-serif text-[26px] leading-tight">Leave workspace</h2>
            <p className="text-sm text-muted-foreground">You can be invited back by the owner.</p>
          </div>
          <Button variant="outline" onClick={leave} data-testid="leave-workspace">Leave</Button>
        </Card>
      )}
    </div>
  );
}
