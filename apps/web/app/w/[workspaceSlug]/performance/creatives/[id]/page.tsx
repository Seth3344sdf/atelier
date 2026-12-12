import { CreativeView } from "@/components/performance/creative-view";

export const metadata = { title: "Creative · Atelier" };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  return <CreativeView id={(await params).id} />;
}
