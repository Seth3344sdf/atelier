import { Suspense } from "react";
import { Studio } from "@/components/studio/studio";

export const metadata = { title: "Studio · Atelier" };

export default function StudioPage() {
  return (
    <Suspense>
      <Studio />
    </Suspense>
  );
}
