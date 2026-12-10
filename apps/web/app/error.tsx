"use client";
import { ErrorState } from "@/components/ui/primitives";
export default function GlobalError({ error, reset }: { error: Error; reset: () => void }) {
  return (
    <main className="mx-auto max-w-lg p-10">
      <ErrorState error={error} onRetry={reset} />
    </main>
  );
}
