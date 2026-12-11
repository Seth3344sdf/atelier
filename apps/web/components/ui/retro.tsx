import { cn } from "@/lib/utils";

/** The mark: an orange disc with one thin orbit. */
export function OrbitMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" aria-hidden className={cn("size-6 shrink-0", className)}>
      <circle cx="16" cy="16" r="9" fill="var(--color-signal)" />
      <ellipse cx="16" cy="16" rx="15" ry="5" transform="rotate(-20 16 16)" fill="none" stroke="currentColor" strokeWidth="1.2" />
    </svg>
  );
}

export function Wordmark({ className }: { className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-2.5 text-ink", className)}>
      <OrbitMark />
      <span className="font-[family-name:var(--font-wide)] text-[13px] tracking-[0.22em]">ATELIER</span>
    </span>
  );
}

/**
 * The eclipse: a large orange sun with a single orbit and a small moon.
 * The one ornament in the product; decorative only.
 */
export function Eclipse({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 480 480" aria-hidden className={cn("w-full", className)}>
      <defs>
        <linearGradient id="eclipse-sun" x1="0" y1="0" x2="0.35" y2="1">
          <stop offset="0" stopColor="#ff8a3d" />
          <stop offset="0.55" stopColor="#ff5f1f" />
          <stop offset="1" stopColor="#c2410c" />
        </linearGradient>
        <radialGradient id="eclipse-glow" cx="0.5" cy="0.5" r="0.5">
          <stop offset="0.6" stopColor="#ff5f1f" stopOpacity="0.18" />
          <stop offset="1" stopColor="#ff5f1f" stopOpacity="0" />
        </radialGradient>
      </defs>
      <circle cx="240" cy="240" r="236" fill="url(#eclipse-glow)" />
      <circle cx="240" cy="240" r="150" fill="url(#eclipse-sun)" />
      <ellipse cx="240" cy="240" rx="226" ry="62" transform="rotate(-18 240 240)" fill="none" stroke="var(--color-ink)" strokeOpacity="0.55" strokeWidth="1.25" />
      <circle cx="455" cy="170" r="11" fill="var(--color-ink)" />
    </svg>
  );
}
