"use client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/primitives";
import { apiFetch } from "@/lib/utils";
import { useWorkspace } from "./workspace-context";

/** Weekly in-app feedback prompt for founding brands. */
export function FeedbackPrompt() {
  const ws = useWorkspace();
  const qc = useQueryClient();
  const [score, setScore] = useState<number | null>(null);
  const [message, setMessage] = useState("");
  const [hidden, setHidden] = useState(false);
  const { data } = useQuery({ queryKey: ["weekly-feedback", ws.id], queryFn: () => apiFetch<{ due: boolean }>(`/api/feedback-prompt?workspace_id=${ws.id}`) });
  if (!data?.due || hidden) return null;
  async function submit() {
    await apiFetch("/api/feedback-prompt", { method: "POST", body: JSON.stringify({ workspace_id: ws.id, score, message }) });
    setHidden(true);
    void qc.invalidateQueries({ queryKey: ["weekly-feedback", ws.id] });
  }
  return (
    <div className="fixed bottom-4 left-60 z-40 w-80 rounded-lg border bg-white p-4 shadow-lg" role="dialog" aria-label="Weekly feedback">
      <p className="text-sm font-medium">Founding brand check-in</p>
      <p className="mt-1 text-xs text-muted-foreground">How likely are you to recommend Atelier this week?</p>
      <div className="mt-2 flex flex-wrap gap-1">
        {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => (
          <button key={n} onClick={() => setScore(n)} className={`size-7 rounded border text-xs ${score === n ? "bg-primary text-primary-foreground" : ""}`}>{n}</button>
        ))}
      </div>
      <Textarea className="mt-2 min-h-14 text-xs" placeholder="What should we fix or build next?" value={message} onChange={(e) => setMessage(e.target.value)} />
      <div className="mt-2 flex justify-end gap-2">
        <Button size="sm" variant="ghost" onClick={() => setHidden(true)}>Later</Button>
        <Button size="sm" disabled={!score} onClick={submit}>Send</Button>
      </div>
    </div>
  );
}
