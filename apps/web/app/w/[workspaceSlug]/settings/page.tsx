import { Suspense } from "react";
import { SettingsView } from "@/components/settings/settings-view";
import { Skeleton } from "@/components/ui/primitives";

export const metadata = { title: "Settings · Atelier" };

export default function SettingsPage() {
  return (
    <Suspense fallback={<div className="p-8"><Skeleton className="h-96" /></div>}>
      <SettingsView />
    </Suspense>
  );
}
