import { recapPage } from "@/lib/dna/recap-page";

export const metadata = { title: "Monthly recap · Atelier" };
export const dynamic = "force-dynamic";

/** `/w/<slug>/dna/recap?month=YYYY-MM`: what this workspace saved, approved and made that month. */
export default async function RecapPage({ params, searchParams }: { params: Promise<{ workspaceSlug: string }>; searchParams: Promise<{ month?: string }> }) {
  return recapPage((await params).workspaceSlug, "month", (await searchParams).month);
}
