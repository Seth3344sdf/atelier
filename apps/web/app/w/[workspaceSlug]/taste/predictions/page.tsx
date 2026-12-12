import { Suspense } from "react";
import { PredictionsView } from "@/components/taste/predictions-view";
import { Skeleton } from "@/components/ui/primitives";

export const metadata = { title: "Predictions · Brand · Atelier" };

/** Taste advanced: Predictions. `?track=<id>` selects a taste profile other than the default brand one. */
export default function Page() {
  return (
    <Suspense fallback={<div className="p-8"><Skeleton className="mb-6 h-10 w-64" /><Skeleton className="h-64" /></div>}>
      <PredictionsView />
    </Suspense>
  );
}
