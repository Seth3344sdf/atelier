"use client";
import { ErrorState } from "@/components/ui/primitives";

export default function WorkspaceError({ error, reset }: { error: Error; reset: () => void }) {
  return (
    <div className="p-8">
      <ErrorState error={error} onRetry={reset} />
    </div>
  );
}
