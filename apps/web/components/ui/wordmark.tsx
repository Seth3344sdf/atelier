import { cn } from "@/lib/utils";

/** The name, set in the display serif and cut from chrome. No mark. */
export function Wordmark({ className }: { className?: string }) {
  return <span className={cn("text-chrome inline-block font-serif text-[28px] leading-none tracking-[-0.01em]", className)}>Atelier</span>;
}
