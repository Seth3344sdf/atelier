import { Suspense } from "react";
import { DirectorCompareView } from "@/components/director/compare-view";
import { Skeleton } from "@/components/ui/primitives";

export const metadata = { title: "Designer and client · Director · Atelier" };

/** A designer's taste beside a client's, by dimension, with the points to settle first. `?a=<track>&b=<track>` preselects. */
export default function DirectorComparePage() {
  return (
    <Suspense fallback={<div className="p-8"><Skeleton className="mb-6 h-10 w-64" /><Skeleton className="h-64" /></div>}>
      <DirectorCompareView />
    </Suspense>
  );
}
