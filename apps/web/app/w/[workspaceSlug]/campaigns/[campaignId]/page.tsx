import { CampaignDetail } from "@/components/campaigns/campaign-detail";

export const metadata = { title: "Campaign · Atelier" };

export default async function CampaignPage({ params }: { params: Promise<{ campaignId: string }> }) {
  const { campaignId } = await params;
  return <CampaignDetail id={campaignId} />;
}
