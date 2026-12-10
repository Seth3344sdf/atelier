"use client";
import { Check } from "lucide-react";
import type { SeedMeter as Meter } from "@atelier/shared";
import { Progress } from "@/components/ui/primitives";
import { cn } from "@/lib/utils";

/** How complete the brand's seed set is (cold-start requirements live in @atelier/shared). */
export function SeedMeter({ meter, compact, highlight }: { meter: Meter; compact?: boolean; highlight?: string }) {
  return (
    <div data-testid="seed-meter" className="grid gap-3">
      <div className="flex items-center justify-between text-sm">
        <span className="font-medium">Seed meter</span>
        <span className="tabular-nums text-muted-foreground">{meter.percent}%</span>
      </div>
      <Progress value={meter.percent} />
      {!compact && (
        <ul className="grid gap-1.5 text-sm">
          {meter.items.map((i) => (
            <li key={i.key} className={cn("flex items-center justify-between gap-2 rounded px-1", highlight === i.key && "bg-accent/10")}>
              <span className="flex items-center gap-2">
                <span className={cn("flex size-4 items-center justify-center rounded-full border", i.done && "border-success bg-success text-white")}>
                  {i.done && <Check className="size-3" />}
                </span>
                {i.label}
              </span>
              <span className="tabular-nums text-muted-foreground">
                {Math.min(i.have, 999)}/{i.need}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
