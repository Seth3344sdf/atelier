import { PublicReviewPage } from "@/components/reviews/public-review";

export const dynamic = "force-dynamic";

/**
 * A client review, designer brief or presentation, opened with its link. The page itself holds no
 * data: the browser asks the API with the token, so a wrong token learns nothing from the HTML.
 */
export default async function ReviewPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return <PublicReviewPage token={token} />;
}
