"use client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiFetch } from "@/lib/utils";
import { toast } from "@/components/ui/toast";

export interface BoardComment {
  id: string;
  asset_id: string | null;
  parent_id: string | null;
  author_id: string;
  author_name: string;
  body: string;
  mentions: string[];
  resolved_at: string | null;
  created_at: string;
}
export interface Social {
  members: { user_id: string; name: string }[];
  comments: BoardComment[];
  votes: Record<string, { count: number; mine: boolean }>;
}

/** Comments and votes of a board. Not realtime: refreshed when the window regains focus and after each change. */
export function useBoardSocial(boardId: string) {
  const qc = useQueryClient();
  const key = ["board-social", boardId];
  const q = useQuery({ queryKey: key, queryFn: () => apiFetch<Social>(`/api/boards/${boardId}/social`), refetchOnWindowFocus: true, staleTime: 15_000 });
  const refresh = () => qc.invalidateQueries({ queryKey: key });
  async function vote(assetId: string) {
    // Optimistic: the heart answers at once and is corrected by the server's count.
    qc.setQueryData<Social>(key, (s) => {
      if (!s) return s;
      const v = s.votes[assetId] ?? { count: 0, mine: false };
      return { ...s, votes: { ...s.votes, [assetId]: { count: v.count + (v.mine ? -1 : 1), mine: !v.mine } } };
    });
    try {
      const r = await apiFetch<{ voted: boolean; count: number }>(`/api/boards/${boardId}/votes`, { method: "POST", body: JSON.stringify({ asset_id: assetId }) });
      qc.setQueryData<Social>(key, (s) => (s ? { ...s, votes: { ...s.votes, [assetId]: { count: r.count, mine: r.voted } } } : s));
    } catch (e) {
      toast.error(e);
      void refresh();
    }
  }
  return { ...q, social: q.data, refresh, vote };
}

/** Open (unresolved) top-level threads per image; "" is the board itself. */
export function openThreads(social: Social | undefined): Record<string, number> {
  const out: Record<string, number> = {};
  for (const c of social?.comments ?? []) if (!c.parent_id && !c.resolved_at) out[c.asset_id ?? ""] = (out[c.asset_id ?? ""] ?? 0) + 1;
  return out;
}
