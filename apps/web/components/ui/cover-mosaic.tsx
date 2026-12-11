import { cn } from "@/lib/utils";

/** Board/template cover: fills the tile with however many images exist (0–4), never an empty quadrant. */
export function CoverMosaic({ urls, className }: { urls: string[]; className?: string }) {
  const covers = urls.filter(Boolean).slice(0, 4);
  const n = covers.length;
  const layout =
    n <= 1 ? "grid-cols-1 grid-rows-1" : n === 2 ? "grid-cols-2 grid-rows-1" : "grid-cols-2 grid-rows-2";
  return (
    <div className={cn("grid aspect-[4/3] w-full gap-0.5 bg-muted", layout, className)}>
      {n === 0 ? (
        <div aria-hidden className="flex items-center justify-center">
          <svg viewBox="0 0 40 40" className="h-10 w-10 text-ink/25">
            <circle cx="20" cy="20" r="7" fill="currentColor" />
            <ellipse cx="20" cy="20" rx="17" ry="6" fill="none" stroke="currentColor" strokeWidth="1" transform="rotate(-18 20 20)" />
          </svg>
        </div>
      ) : (
        covers.map((src, i) => (
          <img key={i} src={src} alt="" className={cn("h-full w-full object-cover", n === 3 && i === 0 && "row-span-2")} />
        ))
      )}
    </div>
  );
}
