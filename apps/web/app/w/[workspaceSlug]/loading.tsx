import { Skeleton } from "@/components/ui/primitives";

export default function Loading() {
  return (
    <div className="space-y-4 p-8" aria-busy="true">
      <Skeleton className="h-8 w-48" />
      <Skeleton className="h-4 w-96" />
      <div className="grid grid-cols-4 gap-4">
        {Array.from({ length: 8 }, (_, i) => <Skeleton key={i} className="h-48" />)}
      </div>
    </div>
  );
}
