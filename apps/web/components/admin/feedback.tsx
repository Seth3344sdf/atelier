"use client";
import { useQuery } from "@tanstack/react-query";
import { MessageSquare } from "lucide-react";
import { Card, EmptyState, ErrorState, PageHeader, Skeleton } from "@/components/ui/primitives";
import { apiFetch, formatDate } from "@/lib/utils";

interface Response { id: string; workspace: string; email: string | null; week_start: string; score: number | null; message: string | null; created_at: string }

export function FeedbackList() {
  const q = useQuery({ queryKey: ["admin-feedback"], queryFn: () => apiFetch<{ responses: Response[] }>("/api/admin/feedback") });
  return (
    <div className="grid gap-6">
      <PageHeader title="Founder feedback" description="Weekly check-ins from founding brands (asked in-app once a week, skippable)." />
      {q.isLoading ? <Skeleton className="h-64" /> : q.error || !q.data ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> :
        q.data.responses.length === 0 ? <EmptyState icon={<MessageSquare />} title="No feedback yet" description="Founding brands are asked once a week, from their fourth day." /> : (
          <Card className="p-0">
            <ul className="divide-y" data-testid="feedback-list">
              {q.data.responses.map((r) => (
                <li key={r.id} className="grid gap-1 px-5 py-3 text-sm">
                  <div className="flex items-baseline gap-3">
                    <span className="font-medium">{r.workspace}</span>
                    <span className="text-xs text-muted-foreground">{r.email} · week of {formatDate(r.week_start)}</span>
                    <span className="ml-auto tabular-nums">{r.score === null ? "—" : `${r.score}/10`}</span>
                  </div>
                  {r.message && <p className="whitespace-pre-wrap text-muted-foreground">{r.message}</p>}
                </li>
              ))}
            </ul>
          </Card>
        )}
    </div>
  );
}
