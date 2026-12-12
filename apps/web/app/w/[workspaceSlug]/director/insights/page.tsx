import { InsightsView } from "@/components/director/insights-view";

export const metadata = { title: "Patterns and rejections · Director · Atelier" };

/** What the workspace's own record shows: repetition, why things were rejected, what is moving in recent saves. */
export default function DirectorInsightsPage() {
  return <InsightsView />;
}
