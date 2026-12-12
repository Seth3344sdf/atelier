"use client";
import { useQuery } from "@tanstack/react-query";
import { Badge, Card, ErrorState, PageHeader, Progress, Skeleton } from "@/components/ui/primitives";
import { apiFetch } from "@/lib/utils";

interface Brand { brand: string; sector: string; steps_completed: number; feedback: string; hours_before: number | null; hours_now: number | null; sessions_last_30_days: number; approvals: number; decisions: number; willing_to_pay: "yes" | "maybe" | "no" | "not_asked" }
interface Data {
  fixture: boolean;
  steps: string[];
  brands: Brand[];
  summary: { brands: number; target: number; completed_all_steps: number; time_saved: { median_percent: number | null; reported: number }; repeat_use: number; approval_rate: { percent: number | null; approvals: number; decisions: number }; willing_to_pay: Record<string, number> };
}
const PAY_LABEL = { yes: "Yes", maybe: "Maybe", no: "No", not_asked: "Not asked" } as const;

/**
 * First-50-brands onboarding tracker for admins. The rows are example data, and the page says so:
 * mount it at /admin/pilot (`<PilotTracker />`).
 */
export function PilotTracker() {
  const q = useQuery({ queryKey: ["pilot"], queryFn: () => apiFetch<Data>("/api/agency/pilot") });
  if (q.isLoading) return <div className="p-8"><Skeleton className="h-96" /></div>;
  if (q.error || !q.data) return <div className="p-8"><ErrorState error={q.error} onRetry={() => q.refetch()} /></div>;
  const { summary: s, brands, steps } = q.data;
  return (
    <div className="mx-auto max-w-6xl px-5 py-8 md:px-8" data-testid="pilot-tracker">
      <PageHeader title="First 50 brands" description="How the first brands get through onboarding and whether they stay." />
      {q.data.fixture && <p className="mb-6 rounded-md border border-warning/30 bg-warning/5 p-3 text-sm" data-testid="pilot-fixture-note"><Badge tone="warning">Example data</Badge> These {brands.length} rows are fixtures that show the shape of the tracker. They are not real brands and the numbers below are not measurements.</p>}
      <div className="mb-8 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <Stat label="Brands" value={`${s.brands} of ${s.target}`}><Progress value={(s.brands / s.target) * 100} className="mt-2" /></Stat>
        <Stat label="Finished every step" value={`${s.completed_all_steps} of ${s.brands}`} />
        <Stat label="Time saved (median)" value={s.time_saved.median_percent === null ? "Not reported" : `${s.time_saved.median_percent}%`} note={`from ${s.time_saved.reported} brand${s.time_saved.reported === 1 ? "" : "s"} that gave both numbers`} />
        <Stat label="Repeat use" value={`${s.repeat_use} of ${s.brands}`} note="8 or more sessions in 30 days" />
        <Stat label="Approval rate" value={s.approval_rate.percent === null ? "No decisions" : `${s.approval_rate.percent}%`} note={`${s.approval_rate.approvals} of ${s.approval_rate.decisions} decisions`} />
      </div>
      <Card className="overflow-x-auto p-0">
        <table className="w-full min-w-[860px] text-left text-sm">
          <thead className="text-xs text-muted-foreground"><tr>{["Brand", "Steps", "Feedback", "Time per campaign", "Sessions (30 days)", "Approvals", "Would pay"].map((h) => <th key={h} className="px-4 py-2.5 font-normal">{h}</th>)}</tr></thead>
          <tbody>
            {brands.map((b) => (
              <tr key={b.brand} className="border-t border-border align-top" data-testid="pilot-row">
                <td className="px-4 py-3"><span className="font-medium">{b.brand}</span><span className="block text-xs text-muted-foreground">{b.sector}</span></td>
                <td className="px-4 py-3"><span className="font-mono text-[13px]">{b.steps_completed}/{steps.length}</span><span className="block text-xs text-muted-foreground">{steps[Math.min(b.steps_completed, steps.length) - 1] ?? "Not started"}</span></td>
                <td className="max-w-64 px-4 py-3 text-muted-foreground">{b.feedback}</td>
                <td className="px-4 py-3">{b.hours_before && b.hours_now !== null ? `${b.hours_before}h → ${b.hours_now}h` : <span className="text-muted-foreground">Not reported</span>}</td>
                <td className="px-4 py-3 font-mono text-[13px]">{b.sessions_last_30_days}</td>
                <td className="px-4 py-3">{b.decisions ? `${b.approvals} of ${b.decisions}` : <span className="text-muted-foreground">None yet</span>}</td>
                <td className="px-4 py-3"><Badge tone={b.willing_to_pay === "yes" ? "success" : b.willing_to_pay === "no" ? "danger" : "default"}>{PAY_LABEL[b.willing_to_pay]}</Badge></td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      <p className="mt-3 text-xs text-muted-foreground">Would pay: {s.willing_to_pay.yes ?? 0} yes, {s.willing_to_pay.maybe ?? 0} maybe, {s.willing_to_pay.no ?? 0} no, {s.willing_to_pay.not_asked ?? 0} not asked.</p>
    </div>
  );
}

function Stat({ label, value, note, children }: { label: string; value: string; note?: string; children?: React.ReactNode }) {
  return (
    <div className="rounded-lg border border-border bg-white p-4">
      <p className="eyebrow text-muted-foreground">{label}</p>
      <p className="mt-2 font-serif text-[26px] leading-tight">{value}</p>
      {note && <p className="mt-1 text-xs text-muted-foreground">{note}</p>}
      {children}
    </div>
  );
}
