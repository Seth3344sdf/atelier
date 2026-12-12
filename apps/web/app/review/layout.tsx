import type { Metadata } from "next";

/** Share pages are reachable only by their link: never indexed, never cached by crawlers, no referrer sent onward. */
export const metadata: Metadata = {
  title: "Shared review",
  robots: { index: false, follow: false, nocache: true, googleBot: { index: false, follow: false, noimageindex: true } },
  referrer: "no-referrer",
};

export default function ReviewLayout({ children }: { children: React.ReactNode }) {
  return <div className="min-h-screen bg-background text-foreground">{children}</div>;
}
