import { Suspense } from "react";
import { CompareView } from "@/components/taste/compare-view";
import { Skeleton } from "@/components/ui/primitives";

export const metadata = { title: "Compare and blend · Brand · Atelier" };

/** Taste advanced: Compare and blend. `?track=<id>` selects a taste profile other than the default brand one. */
export default function Page() {
  return (
    <Suspense fallback={<div className="p-8"><Skeleton className="mb-6 h-10 w-64" /><Skeleton className="h-64" /></div>}>
      <CompareView />
    </Suspense>
  );
}
