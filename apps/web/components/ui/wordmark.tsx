import { cn } from "@/lib/utils";

/** The name, set in the display serif. No mark. */
export function Wordmark({ className }: { className?: string }) {
  return <span className={cn("font-serif text-[26px] leading-none tracking-[-0.01em] text-ink", className)}>Atelier</span>;
}
