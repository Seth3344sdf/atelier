import { Suspense } from "react";
import { DirectorView } from "@/components/director/director-view";
import { Skeleton } from "@/components/ui/primitives";

export const metadata = { title: "Director · Atelier" };

/** The creative director: a short brief in, three directions out. `?brief=<id>` opens a saved brief. */
export default function DirectorPage() {
  return (
    <Suspense fallback={<div className="p-8"><Skeleton className="mb-6 h-10 w-64" /><Skeleton className="h-64" /></div>}>
      <DirectorView />
    </Suspense>
  );
}
