import { Suspense } from "react";
import { TasteView } from "@/components/taste/taste-view";
import { Skeleton } from "@/components/ui/primitives";

export const metadata = { title: "Brand · Atelier" };

/** The Brand page. `?track=<id>` selects a taste profile other than the default brand one. */
export default function TastePage() {
  return (
    <Suspense fallback={<div className="p-8"><Skeleton className="mb-6 h-10 w-64" /><Skeleton className="h-64" /></div>}>
      <TasteView />
    </Suspense>
  );
}
