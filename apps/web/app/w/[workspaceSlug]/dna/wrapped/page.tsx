import { recapPage } from "@/lib/dna/recap-page";

export const metadata = { title: "Wrapped · Atelier" };
export const dynamic = "force-dynamic";

/** `/w/<slug>/dna/wrapped?year=YYYY`: the same recap over a year, as six story cards. */
export default async function WrappedPage({ params, searchParams }: { params: Promise<{ workspaceSlug: string }>; searchParams: Promise<{ year?: string }> }) {
  return recapPage((await params).workspaceSlug, "year", (await searchParams).year);
}
