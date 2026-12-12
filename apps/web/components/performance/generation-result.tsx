"use client";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { Spinner } from "@/components/ui/primitives";
import { apiFetch } from "@/lib/utils";
import { useWorkspace } from "@/components/shell/workspace-context";

interface Gen { id: string; status: "queued" | "running" | "done" | "failed"; error: string | null; outputs: { id: string; thumb_url: string }[] }

/** Follows one generation until it finishes and shows its images (they are also in the library and in Create). */
export function GenerationResult({ id }: { id: string }) {
  const ws = useWorkspace();
  const q = useQuery({
    queryKey: ["generation", id],
    queryFn: () => apiFetch<Gen>(`/api/generations/${id}`),
    refetchInterval: (s) => (s.state.data && ["done", "failed"].includes(s.state.data.status) ? false : 2000),
  });
  const g = q.data;
  if (q.error) return <p role="alert" className="text-xs text-danger">Could not load the result.</p>;
  if (!g || g.status === "queued" || g.status === "running") return <p className="flex items-center gap-2 text-xs text-muted-foreground" data-testid="generation-pending"><Spinner className="size-3.5" /> Generating. This can take a minute.</p>;
  if (g.status === "failed") return <p role="alert" className="text-xs text-danger" data-testid="generation-failed">Generation failed{g.error ? `: ${g.error}` : ""}. Credits were refunded.</p>;
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="generation-done">
      {g.outputs.map((o) => (
        <Link key={o.id} href={`/w/${ws.slug}/library?asset=${o.id}`} className="block overflow-hidden rounded-md border border-border"><img src={o.thumb_url} alt="Generated variation" className="size-20 object-cover" /></Link>
      ))}
      <Link href={`/w/${ws.slug}/studio`} className="text-xs underline underline-offset-4">Open in Create</Link>
    </div>
  );
}
