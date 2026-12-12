import { Suspense } from "react";
import { ApprovalsView } from "@/components/reviews/approvals-view";

export const metadata = { title: "Approvals · Atelier" };

export default function ApprovalsPage() {
  return <Suspense><ApprovalsView /></Suspense>;
}
