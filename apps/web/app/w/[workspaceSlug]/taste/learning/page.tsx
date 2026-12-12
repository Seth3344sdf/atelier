import { Suspense } from "react";
import { LearningView } from "@/components/taste/learning-view";
import { Skeleton } from "@/components/ui/primitives";

export const metadata = { title: "Learning · Brand · Atelier" };

/** Taste advanced: Learning. `?track=<id>` selects a taste profile other than the default brand one. */
export default function Page() {
  return (
    <Suspense fallback={<div className="p-8"><Skeleton className="mb-6 h-10 w-64" /><Skeleton className="h-64" /></div>}>
      <LearningView />
    </Suspense>
  );
}
