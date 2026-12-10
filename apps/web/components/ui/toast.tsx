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
            "pointer-events-auto max-w-sm rounded-md border px-4 py-3 text-left text-sm shadow-lg",
            t.tone === "error" ? "border-danger/30 bg-white text-danger" : t.tone === "success" ? "border-success/30 bg-white text-success" : "bg-white",
          )}
        >
          {t.message}
        </button>
      ))}
    </div>
  );
}
