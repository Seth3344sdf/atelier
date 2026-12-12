"use client";
import { cn } from "@/lib/utils";

/**
 * The Studio layout: history and layers (or references) on the left, the canvas in the centre with
 * drafts and versions along its bottom edge, the assistant and settings on the right. It is dark
 * whatever the app theme is (`data-theme="dark"`).
 *  - from 1280 px: three fixed columns that fill the window, each scrolling on its own;
 *  - 1024 to 1279 px: canvas and panel side by side, the left rail underneath, the page scrolls;
 *  - below that: one column. `first` says what comes first there: the panel when composing
 *    (you start by saying what to make), the canvas when editing.
 */
export function StudioFrame({ left, center, bottom, right, first = "center", className }: { left?: React.ReactNode; center: React.ReactNode; bottom?: React.ReactNode; right: React.ReactNode; first?: "center" | "right"; className?: string }) {
  return (
    <div data-theme="dark" data-testid="studio"
      className={cn("studio grid min-h-full bg-background text-foreground lg:grid-cols-[minmax(0,1fr)_352px] xl:h-screen xl:min-h-0", left ? "xl:grid-cols-[216px_minmax(0,1fr)_368px]" : "xl:grid-cols-[minmax(0,1fr)_368px]", className)}>
      {left && <aside aria-label="History, layers and references" className="order-3 min-w-0 border-t border-border lg:col-span-2 xl:order-1 xl:col-span-1 xl:overflow-y-auto xl:border-r xl:border-t-0">{left}</aside>}
      <section aria-label="Canvas" className={cn("flex min-w-0 flex-col lg:order-1 xl:order-2 xl:min-h-0 xl:overflow-y-auto", first === "center" ? "order-1" : "order-2")}>
        <div className="flex min-h-0 flex-1 flex-col">{center}</div>
        {bottom}
      </section>
      <aside aria-label="Assistant and settings" className={cn("flex min-h-0 min-w-0 flex-col border-border lg:order-2 lg:border-l xl:order-3", first === "center" ? "order-2 border-t lg:border-t-0" : "order-1 border-b lg:border-b-0")}>{right}</aside>
    </div>
  );
}
