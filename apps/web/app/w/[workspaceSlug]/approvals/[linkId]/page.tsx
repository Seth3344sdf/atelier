import { LinkDetail } from "@/components/reviews/link-detail";

export const metadata = { title: "Review · Atelier" };

export default async function ReviewLinkPage({ params }: { params: Promise<{ linkId: string }> }) {
  return <LinkDetail id={(await params).linkId} />;
}
