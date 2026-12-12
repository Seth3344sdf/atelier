"use client";
/**
 * The six dimensions of a taste profile as six readable cards (A4), with rule editing (A9) and
 * locks on a whole dimension or a single rule (A12).
 */
import Link from "next/link";
import { useState } from "react";
import { Check, Lock, LockOpen, Pencil, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, Input } from "@/components/ui/primitives";
import { toast } from "@/components/ui/toast";
import { apiFetch, cn } from "@/lib/utils";
import { useWorkspace } from "@/components/shell/workspace-context";
import { DIMENSIONS, DIMENSION_LABEL, MAX_RULES, MAX_RULE_LENGTH, type DimensionKey, type TasteDimensions, type TasteLocks } from "@/lib/taste/model";
import { isDimensionLocked, isRuleLocked, type LockTarget } from "@/lib/taste/locks";

export interface DimensionExample { id: string; thumb_url: string; caption: string | null }

const ABOUT: Record<DimensionKey, string> = {
  color: "Which colours lead, which support and how much of each.",
  lighting: "Where light comes from and how hard or soft it is.",
  composition: "How the frame is arranged.",
  typography: "Typefaces, weight, case and how type sits on images.",
  texture: "Materials, surfaces and finish.",
  emotion: "How the work should feel.",
};

export function LockButton({ locked, label, onToggle, disabled, testId }: { locked: boolean; label: string; onToggle: () => void; disabled?: boolean; testId?: string }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      disabled={disabled}
      aria-pressed={locked}
      aria-label={locked ? `Unlock ${label}` : `Lock ${label}`}
      title={locked ? "Locked: rebuilds keep this word for word. Click to unlock." : "Lock: rebuilds will keep this word for word."}
      data-testid={testId}
      className={cn("rounded p-1 transition-colors hover:bg-muted disabled:opacity-40", locked ? "text-accent" : "text-muted-foreground/60 hover:text-ink")}
    >
      {locked ? <Lock className="size-3.5" /> : <LockOpen className="size-3.5" />}
    </button>
  );
}

export function DimensionCards({ dimensions, examples, locks, trackId, editable, source, onChanged }: {
  dimensions: TasteDimensions;
  examples: Record<DimensionKey, DimensionExample[]>;
  locks: TasteLocks;
  trackId: string;
  editable: boolean;
  /** claude: written for this version; grammar: taken from an earlier Claude profile; local: image analysis and the brand kit. */
  source: "claude" | "grammar" | "local";
  onChanged: () => void;
}) {
  const ws = useWorkspace();
  const [busy, setBusy] = useState(false);

  async function call(method: "PATCH" | "POST", body: Record<string, unknown>, done?: string): Promise<boolean> {
    setBusy(true);
    try {
      await apiFetch("/api/taste", { method, body: JSON.stringify({ workspace_id: ws.id, track_id: trackId, ...body }) });
      if (done) toast.success(done);
      onChanged();
      return true;
    } catch (e) {
      toast.error(e);
      return false;
    } finally {
      setBusy(false);
    }
  }
  const lock = (target: LockTarget, locked: boolean) => call("POST", { action: "lock", target, locked });

  return (
    <section aria-label="The six dimensions of this taste" data-testid="taste-dimensions">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-serif text-[22px] leading-tight">Six dimensions</h2>
        <p className="text-xs text-muted-foreground" data-testid="dimensions-source">
          {source === "claude" ? "Written by Claude from your images"
            : source === "grammar" ? "From what Claude learned earlier. Rebuild to add typography, texture and emotion in full."
              : "Basic version, from image analysis and the brand kit"}
        </p>
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        {DIMENSIONS.map((d) => (
          <DimensionCard
            key={d}
            dimension={d}
            data={dimensions[d]}
            detail={d === "typography" ? dimensions.typography.detail : undefined}
            examples={examples[d] ?? []}
            locks={locks}
            editable={editable}
            busy={busy}
            slug={ws.slug}
            onRule={(rule, done) => call("PATCH", { rule }, done)}
            onLock={lock}
          />
        ))}
      </div>
    </section>
  );
}

type RuleOp = { op: "add"; dimension: DimensionKey; text: string } | { op: "edit"; dimension: DimensionKey; index: number; text: string } | { op: "remove"; dimension: DimensionKey; index: number };

function DimensionCard({ dimension: d, data, detail, examples, locks, editable, busy, slug, onRule, onLock }: {
  dimension: DimensionKey;
  data: { summary: string; rules: string[] };
  detail?: TasteDimensions["typography"]["detail"];
  examples: DimensionExample[];
  locks: TasteLocks;
  editable: boolean;
  busy: boolean;
  slug: string;
  onRule: (rule: RuleOp, done: string) => Promise<boolean>;
  onLock: (target: LockTarget, locked: boolean) => Promise<boolean>;
}) {
  const [editing, setEditing] = useState<number | "new" | null>(null);
  const [text, setText] = useState("");
  const allLocked = isDimensionLocked(locks, d);
  const label = DIMENSION_LABEL[d];
  const details: [string, string][] = detail
    ? [["Class", detail.classification], ["Weight", detail.weight], ["Case", detail.letter_case], ["Pairing", detail.pairing], ["On images", detail.placement]]
        .flatMap(([k, v]) => (k && v ? [[k, v] as [string, string]] : []))
    : [];

  function start(i: number | "new") {
    setEditing(i);
    setText(i === "new" ? "" : data.rules[i] ?? "");
  }
  async function submit() {
    const ok = editing === "new"
      ? await onRule({ op: "add", dimension: d, text }, "Rule added. Saved as a new version.")
      : await onRule({ op: "edit", dimension: d, index: editing as number, text }, "Rule changed. Saved as a new version.");
    if (ok) setEditing(null);
  }
  const form = (
    <form className="flex items-center gap-1.5" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <Input autoFocus value={text} onChange={(e) => setText(e.target.value)} maxLength={MAX_RULE_LENGTH} aria-label={`${label} rule`} placeholder="One short sentence" className="h-8 text-[13px]" data-testid="rule-input" />
      <Button type="submit" size="icon" className="size-8 shrink-0" disabled={busy || text.trim().length < 3} aria-label="Save rule" data-testid="rule-save"><Check /></Button>
      <Button type="button" variant="ghost" size="icon" className="size-8 shrink-0" onClick={() => setEditing(null)} aria-label="Cancel"><X /></Button>
    </form>
  );

  return (
    <Card className="flex flex-col p-4" data-testid={`dimension-${d}`}>
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="eyebrow text-muted-foreground">{label}</p>
          <p className="mt-1 text-xs text-muted-foreground">{ABOUT[d]}</p>
        </div>
        {editable && <LockButton locked={allLocked} label={`all of ${label.toLowerCase()}`} onToggle={() => void onLock({ type: "dimension", dimension: d }, !allLocked)} disabled={busy} testId={`lock-dimension-${d}`} />}
      </div>
      {data.summary && <p className="mt-3 text-sm leading-relaxed">{data.summary}</p>}
      {details.length > 0 && (
        <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
          {details.map(([k, v]) => (<div key={k} className="contents"><dt className="text-muted-foreground">{k}</dt><dd>{v}</dd></div>))}
        </dl>
      )}
      {data.rules.length === 0 && editing !== "new" ? (
        <p className="mt-3 text-xs text-muted-foreground">Not enough to go on yet. Add a rule yourself, or add images that show it.</p>
      ) : (
        <ul className="mt-3 grid gap-1.5 text-sm">
          {data.rules.map((r, i) => {
            const locked = isRuleLocked(locks, d, r);
            return (
              <li key={`${i}-${r}`} className="group/rule flex items-start gap-1" data-testid="rule" data-locked={locked}>
                {editing === i ? <div className="flex-1">{form}</div> : (
                  <>
                    <span className="mt-[9px] size-1 shrink-0 rounded-full bg-ink/40" aria-hidden />
                    <span className="flex-1 pl-1.5 leading-relaxed">{r}</span>
                    {editable && (
                      <span className={cn("flex shrink-0 items-center transition-opacity focus-within:opacity-100 group-hover/rule:opacity-100", !locked && "md:opacity-0")}>
                        <LockButton locked={locked} label={`the rule “${r}”`} onToggle={() => void onLock({ type: "rule", dimension: d, text: r }, !locked)} disabled={busy || allLocked} testId="lock-rule" />
                        <button type="button" onClick={() => start(i)} disabled={busy || locked} aria-label={`Edit the rule “${r}”`} title={locked ? "Unlock to edit" : "Edit"} className="rounded p-1 text-muted-foreground/60 hover:bg-muted hover:text-ink disabled:opacity-30" data-testid="edit-rule"><Pencil className="size-3.5" /></button>
                        <button type="button" onClick={() => void onRule({ op: "remove", dimension: d, index: i }, "Rule removed. Saved as a new version.")} disabled={busy || locked} aria-label={`Remove the rule “${r}”`} title={locked ? "Unlock to remove" : "Remove"} className="rounded p-1 text-muted-foreground/60 hover:bg-muted hover:text-ink disabled:opacity-30" data-testid="remove-rule"><X className="size-3.5" /></button>
                      </span>
                    )}
                  </>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {editable && (editing === "new" ? <div className="mt-2">{form}</div> : data.rules.length < MAX_RULES && !allLocked && (
        <button type="button" onClick={() => start("new")} className="mt-2 flex items-center gap-1 self-start text-xs text-muted-foreground underline-offset-4 hover:text-ink hover:underline" data-testid={`add-rule-${d}`}>
          <Plus className="size-3" /> Add a rule
        </button>
      ))}
      {examples.length > 0 && (
        <div className="mt-auto grid grid-cols-3 gap-1.5 pt-4" data-testid="dimension-examples">
          {examples.map((e) => (
            <Link key={e.id} href={`/w/${slug}/library?asset=${e.id}`} className="block overflow-hidden rounded border border-border">
              <img src={e.thumb_url} alt={e.caption ?? `${label} example`} loading="lazy" className="aspect-[4/3] w-full object-cover" />
            </Link>
          ))}
        </div>
      )}
    </Card>
  );
}
