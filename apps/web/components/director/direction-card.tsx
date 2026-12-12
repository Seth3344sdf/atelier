"use client";
import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { CONFIDENCE_LABEL, KIND_LABEL, KIND_NOTE, MIN_RULES_FOR_SCORE, REC_GROUPS, REC_GROUP_LABEL, type DirectionView } from "@/lib/director/model";
import { SourceNote } from "./director-nav";

/** The score, or an honest "no score yet". */
export function FitScore({ d, profile, large }: { d: Pick<DirectionView, "fit_score" | "fit">; profile: string; large?: boolean }) {
  if (d.fit_score === null) {
    return <p className="text-sm text-muted-foreground" data-testid="fit-none">No score yet: {profile} has {d.fit.basis.rules} rule{d.fit.basis.rules === 1 ? "" : "s"}, a score needs {MIN_RULES_FOR_SCORE}.</p>;
  }
  return (
    <p className="flex items-baseline gap-2" data-testid="fit-score">
      <span className={cn("font-serif leading-none tabular-nums", large ? "text-[56px]" : "text-[28px]")}>{d.fit_score}</span>
      <span className="text-xs text-muted-foreground">fit with {profile}, out of 100 · {CONFIDENCE_LABEL[d.fit.confidence].toLowerCase()}</span>
    </p>
  );
}

export function DirectionCard({ d, profile, referenceUrls, canEdit, busy, onPush, onShootBrief, onStrategy, onConcept }: {
  d: DirectionView;
  profile: string;
  referenceUrls: Record<string, string>;
  canEdit: boolean;
  busy: string | null;
  onPush: () => void;
  onShootBrief: () => void;
  onStrategy: () => void;
  onConcept: () => void;
}) {
  const [open, setOpen] = useState(d.recommended);
  const c = d.content;
  const b = d.fit.basis;
  return (
    <article id={`direction-${d.id}`} className="scroll-mt-6 border-t border-border pt-8" data-testid="direction" data-kind={d.kind} data-recommended={d.recommended ? "true" : "false"} data-source={d.source}>
      <div className="grid gap-x-12 gap-y-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
        <div>
          <p className="eyebrow flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground">
            <span>{KIND_LABEL[d.kind]}</span>
            {d.origin === "push" && <span>Pushed further</span>}
            {d.recommended && <span className="text-accent" data-testid="recommended-mark">Recommended for {profile}</span>}
          </p>
          <h2 className="mt-2 font-serif text-[34px] leading-[1.1]" data-testid="direction-name">{c.name}</h2>
          <p className="mt-3 max-w-2xl text-[15px] leading-relaxed">{c.idea}</p>
          <dl className="mt-6 grid max-w-2xl gap-5 text-sm leading-relaxed">
            <div><dt className="eyebrow text-muted-foreground">Look</dt><dd className="mt-1">{c.look}</dd></div>
            <div>
              <dt className="eyebrow text-muted-foreground">Palette</dt>
              <dd className="mt-1">
                {c.palette_hexes.length > 0 && (
                  <span className="mb-1.5 flex flex-wrap gap-1.5" data-testid="direction-palette">
                    {c.palette_hexes.map((h) => <span key={h} className="size-5 rounded-sm border border-border" style={{ background: h }} title={h} />)}
                  </span>
                )}
                {c.palette_use}
              </dd>
            </div>
            <div><dt className="eyebrow text-muted-foreground">Risk</dt><dd className="mt-1" data-testid="direction-risk">{c.risk}</dd></div>
          </dl>
          <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="mt-8 flex items-center gap-1.5 text-sm font-medium underline-offset-4 hover:underline" data-testid="direction-toggle">
        <ChevronDown className={cn("size-4 transition-transform", open && "rotate-180")} /> {open ? "Hide" : "Show"} shots and recommendations
          </button>

        </div>

        <aside aria-label={`Why ${c.name} scores as it does`} data-testid="direction-why">
          <FitScore d={d} profile={profile} large />
          <p className="mt-1 text-xs text-muted-foreground" data-testid="fit-basis">
            Based on {b.rules} rule{b.rules === 1 ? "" : "s"} ({b.followed} kept, {b.departed} stepped away from), {b.approvals} approval{b.approvals === 1 ? "" : "s"} and {b.rejections} rejection{b.rejections === 1 ? "" : "s"}. {KIND_NOTE[d.kind]}
          </p>
          <ul className="mt-4 grid gap-2.5 text-sm leading-relaxed">
            {d.fit.reasons.map((r, i) => (
              <li key={i} className="flex gap-2.5" data-testid="fit-reason" data-kind={r.kind}>
                <span aria-hidden className={cn("mt-[7px] size-1.5 shrink-0 rounded-full", r.kind === "departs" ? "bg-warning" : r.kind === "history" ? "bg-muted-foreground" : "bg-success")} />
                <span>{r.text}</span>
              </li>
            ))}
            {d.fit.reasons.length === 0 && <li className="text-muted-foreground">Nothing in the profile to measure this against yet.</li>}
          </ul>
          {d.fit.would_change.length > 0 && (
            <div className="mt-5" data-testid="would-change">
              <p className="eyebrow text-muted-foreground">What would change this</p>
              <ul className="mt-1.5 grid gap-1.5 text-sm leading-relaxed text-muted-foreground">{d.fit.would_change.map((w) => <li key={w}>{w}</li>)}</ul>
            </div>
          )}
        </aside>
      </div>

      {open && (
        <div className="mt-6 grid gap-10" data-testid="direction-detail">
          <section aria-label="Example shots">
            <ol className="grid gap-x-8 gap-y-6 md:grid-cols-3">
              {c.shots.map((s, i) => (
                <li key={i} data-testid="shot">
                  <p className="eyebrow text-muted-foreground">Shot {i + 1}</p>
                  <h3 className="mt-1 font-serif text-[20px] leading-tight">{s.title}</h3>
                  <p className="mt-1.5 text-sm leading-relaxed">{s.description}</p>
                  <dl className="mt-3 grid grid-cols-[5.5rem_1fr] gap-x-3 gap-y-1 text-[13px] leading-snug" data-testid="shot-settings">
                    <dt className="text-muted-foreground">Lens</dt><dd>{s.lens}</dd>
                    <dt className="text-muted-foreground">Aperture</dt><dd>{s.aperture}</dd>
                    <dt className="text-muted-foreground">Light</dt><dd>{s.light_setup}</dd>
                    <dt className="text-muted-foreground">Time of day</dt><dd>{s.time_of_day}</dd>
                    <dt className="text-muted-foreground">Styling</dt><dd>{s.styling}</dd>
                  </dl>
                </li>
              ))}
            </ol>
            <p className="mt-3 text-xs text-muted-foreground" data-testid="settings-note">Photography settings are starting points to adjust on set, not measurements.</p>
          </section>

          <section aria-label="Recommendations" className="grid gap-x-8 gap-y-6 sm:grid-cols-2 xl:grid-cols-4">
            {REC_GROUPS.map((g) => (
              <div key={g} data-testid="rec-group" data-group={g}>
                <h3 className="border-b border-border pb-1.5 font-serif text-[20px] leading-tight">{REC_GROUP_LABEL[g]}</h3>
                {c.recommendations[g].length === 0 ? (
                  <p className="mt-3 text-sm text-muted-foreground">Nothing in the profile speaks to this yet.</p>
                ) : (
                  <ul className="mt-3 grid gap-3 text-sm leading-relaxed">
                    {c.recommendations[g].map((r, i) => (
                      <li key={i} data-testid="rec">
                        <p>{r.text}</p>
                        {r.rule ? (
                          <p className="mt-0.5 text-xs text-muted-foreground" data-testid="rec-basis">From your rule: “{r.rule}”</p>
                        ) : r.asset_id && referenceUrls[r.asset_id] ? (
                          <p className="mt-1 flex items-center gap-2 text-xs text-muted-foreground" data-testid="rec-basis">
                            <img src={referenceUrls[r.asset_id]} alt="" className="size-9 rounded-sm object-cover" /> From this reference image
                          </p>
                        ) : r.asset_id ? (
                          <p className="mt-0.5 text-xs text-muted-foreground" data-testid="rec-basis">From a reference image of the profile</p>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ))}
          </section>
        </div>
      )}

      <div className="mt-7 flex flex-wrap items-center gap-2">
        {canEdit && <Button variant="outline" size="sm" onClick={onPush} loading={busy === `push:${d.id}`} disabled={Boolean(busy)} data-testid="push-direction">Push this one further</Button>}
        {canEdit && <Button variant="outline" size="sm" onClick={onShootBrief} loading={busy === `shoot:${d.id}`} disabled={Boolean(busy)} data-testid="make-shoot-brief">Photoshoot brief</Button>}
        {canEdit && <Button variant="outline" size="sm" onClick={onStrategy} disabled={Boolean(busy)} data-testid="make-strategy">Strategy for a campaign</Button>}
        {canEdit && <Button variant="outline" size="sm" onClick={onConcept} disabled={Boolean(busy)} data-testid="make-concept">Make it a campaign</Button>}
        <span className="ml-auto"><SourceNote source={d.source} basic="templated from your rules, without Claude" /></span>
      </div>
    </article>
  );
}
