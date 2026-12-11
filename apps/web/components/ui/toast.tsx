"use client";
import { create } from "zustand";
import { cn } from "@/lib/utils";

interface Toast {
  id: number;
  message: string;
  tone: "default" | "success" | "error";
}

interface ToastStore {
  toasts: Toast[];
  push: (message: string, tone?: Toast["tone"]) => void;
  dismiss: (id: number) => void;
}

let n = 0;
export const useToasts = create<ToastStore>((set) => ({
  toasts: [],
  push: (message, tone = "default") => {
    const id = ++n;
    set((s) => ({ toasts: [...s.toasts, { id, message, tone }] }));
    setTimeout(() => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), 4500);
  },
  dismiss: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
}));

export const toast = {
  info: (m: string) => useToasts.getState().push(m),
  success: (m: string) => useToasts.getState().push(m, "success"),
  error: (m: unknown) => useToasts.getState().push(m instanceof Error ? m.message : String(m), "error"),
};

export function Toaster() {
  const { toasts, dismiss } = useToasts();
  return (
    <div className="pointer-events-none fixed bottom-4 right-4 z-[100] flex flex-col gap-2" aria-live="polite">
      {toasts.map((t) => (
        <button
          key={t.id}
          onClick={() => dismiss(t.id)}
          className={cn(
            "pointer-events-auto flex max-w-sm items-start gap-3 rounded-md border border-ink/15 bg-muted px-4 py-3 text-left text-sm text-foreground shadow-float",
          )}
        >
          <span aria-hidden className={cn("mt-1.5 size-2 shrink-0 rounded-full", t.tone === "error" ? "bg-danger" : t.tone === "success" ? "bg-success" : "bg-holo")} />
          <span>{t.message}</span>
        </button>
      ))}
    </div>
  );
}
