import { Suspense } from "react";
import { LibraryView } from "@/components/library/library-view";
import { Spinner } from "@/components/ui/primitives";

export const metadata = { title: "Library · Atelier" };

export default function LibraryPage() {
  return (
    <Suspense fallback={<div className="p-8"><Spinner /></div>}>
      <LibraryView />
    </Suspense>
  );
}
