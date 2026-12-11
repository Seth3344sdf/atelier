"use client";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, ErrorState, PageHeader, Skeleton } from "@/components/ui/primitives";
import { toast } from "@/components/ui/toast";
import { apiFetch, formatDate } from "@/lib/utils";

interface Overview {
  totals: { users: number; workspaces: number; assets: number; boards: number; suspended: number };
  founding: { members: number; slots_left: number; max: number };
  last30: { generations: number; failed_generations: number; images: number; credits_spent: number; exports: number; new_workspaces: number };
  ai_cost_30d: { provider: string; operation: string; calls: number; failures: number; cost_usd: number; avg_ms: number }[];
  takedowns: { received: number; actioned: number; rejected: number };
  feedback: { responses_30d: number; avg_score: number | null };
  recent_audit: { id: string; action: string; actor: string | null; workspace: string | null; created_at: string }[];
}

function Stat({ label, value, hint, href }: { label: string; value: string | number; hint?: string; href?: string }) {
  const body = (
    <Card className="p-4">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="mt-1 font-serif text-[30px] leading-tight tabular-nums">{value}</p>
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </Card>
  );
  return href ? <Link href={href} className="block hover:opacity-80">{body}</Link> : body;
}

export function AdminOverview() {
  const q = useQuery({ queryKey: ["admin-overview"], queryFn: () => apiFetch<Overview>("/api/admin/overview") });
  const [running, setRunning] = useState(false);
  if (q.isLoading) return <Skeleton className="h-96" />;
  if (q.error || !q.data) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const d = q.data;
  const totalCost = d.ai_cost_30d.reduce((s, r) => s + r.cost_usd, 0);

  async function runMonthly() {
    setRunning(true);
    try {
      const r = await apiFetch<{ free: number; founding: number }>("/api/admin/credits", { method: "POST" });
      toast.success(`Monthly credits: ${r.free} free workspaces topped up, ${r.founding} founding brands granted`);
    } catch (e) {
      toast.error(e);
    } finally {
      setRunning(false);
    }
  }

  return (
    <div className="grid gap-6" data-testid="admin-overview">
      <PageHeader title="Overview" description="Usage across all workspaces. Workspace content stays private; admins see counts, not libraries."
        actions={<Button variant="outline" size="sm" loading={running} onClick={runMonthly}>Run monthly credits now</Button>} />
      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        <Stat label="Users" value={d.totals.users} hint={`${d.totals.suspended} suspended`} href="/admin/users" />
        <Stat label="Workspaces" value={d.totals.workspaces} hint={`+${d.last30.new_workspaces} in 30 days`} />
        <Stat label="Founding brands" value={`${d.founding.members} / ${d.founding.max}`} hint={`${d.founding.slots_left} spots left`} href="/admin/concierge" />
        <Stat label="Saved images" value={d.totals.assets.toLocaleString("en-US")} hint={`${d.totals.boards} boards`} />
        <Stat label="Open takedowns" value={d.takedowns.received} hint={`${d.takedowns.actioned} actioned · ${d.takedowns.rejected} rejected`} href="/admin/takedowns" />
      </div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        <Stat label="Generations (30d)" value={d.last30.generations} hint={`${d.last30.failed_generations} failed`} />
        <Stat label="Images generated (30d)" value={d.last30.images} />
        <Stat label="Credits spent (30d)" value={d.last30.credits_spent} />
        <Stat label="Exports (30d)" value={d.last30.exports} />
        <Stat label="Founder feedback (30d)" value={d.feedback.responses_30d} hint={d.feedback.avg_score === null ? "no scores yet" : `avg ${d.feedback.avg_score}/10`} href="/admin/feedback" />
      </div>

      <Card className="p-0">
        <div className="flex items-baseline justify-between px-5 pt-4">
          <h2 className="font-serif text-[26px] leading-tight">AI provider usage (30 days)</h2>
          <span className="text-sm text-muted-foreground">${totalCost.toFixed(2)} estimated</span>
        </div>
        {d.ai_cost_30d.length === 0 ? (
          <p className="p-5 text-sm text-muted-foreground">No provider calls logged yet.</p>
        ) : (
          <table className="mt-2 w-full text-sm" data-testid="ai-cost-table">
            <thead className="text-left text-xs text-muted-foreground">
              <tr><th className="px-5 py-2 font-normal">Provider</th><th className="font-normal">Operation</th><th className="text-right font-normal">Calls</th><th className="text-right font-normal">Failures</th><th className="text-right font-normal">Avg ms</th><th className="px-5 text-right font-normal">Cost</th></tr>
            </thead>
            <tbody className="divide-y">
              {d.ai_cost_30d.map((r) => (
                <tr key={`${r.provider}-${r.operation}`}>
                  <td className="px-5 py-1.5">{r.provider}</td><td>{r.operation}</td>
                  <td className="text-right tabular-nums">{r.calls}</td><td className="text-right tabular-nums">{r.failures}</td>
                  <td className="text-right tabular-nums">{r.avg_ms}</td><td className="px-5 text-right tabular-nums">${r.cost_usd.toFixed(3)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>

      <Card className="p-0">
        <h2 className="px-5 pt-4 font-serif text-[26px] leading-tight">Recent activity</h2>
        <ul className="mt-2 divide-y text-sm">
          {d.recent_audit.map((a) => (
            <li key={a.id} className="flex gap-3 px-5 py-1.5">
              <span className="w-28 shrink-0 text-xs text-muted-foreground">{formatDate(a.created_at)}</span>
              <code className="text-xs">{a.action}</code>
              <span className="truncate text-muted-foreground">{[a.actor, a.workspace].filter(Boolean).join(" · ")}</span>
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}
