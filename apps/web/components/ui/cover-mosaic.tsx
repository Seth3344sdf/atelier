import { cn } from "@/lib/utils";

/** Board/template cover: fills the tile with however many images exist (0–4), never an empty quadrant. */
export function CoverMosaic({ urls, className }: { urls: string[]; className?: string }) {
  const covers = urls.filter(Boolean).slice(0, 4);
  const n = covers.length;
  const layout =
    n <= 1 ? "grid-cols-1 grid-rows-1" : n === 2 ? "grid-cols-2 grid-rows-1" : "grid-cols-2 grid-rows-2";
  return (
    <div className={cn("grid aspect-[4/3] w-full gap-px bg-muted", layout, className)}>
      {n === 0 ? (
        <div className="flex items-center justify-center text-xs text-muted-foreground">No images yet</div>
      ) : (
        covers.map((src, i) => (
          <img key={i} src={src} alt="" className={cn("h-full w-full object-cover", n === 3 && i === 0 && "row-span-2")} />
        ))
      )}
    </div>
  );
}
