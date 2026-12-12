"use client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Check, Plus, Sparkles, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge, Card, ErrorState, Input, Label, Select, Skeleton } from "@/components/ui/primitives";
import { toast } from "@/components/ui/toast";
import { apiFetch } from "@/lib/utils";
import { canEdit, useWorkspace } from "@/components/shell/workspace-context";

type Level = "mandatory" | "preferred" | "experimental" | "prohibited";
type Category = "color" | "font" | "imagery" | "logo" | "copy" | "other";
interface Rule {
  id: string;
  category: Category;
  level: Level;
  text: string;
  value: { hex?: string; tolerance?: number; family?: string };
  source: "manual" | "inferred" | "document";
  confirmed_at: string | null;
}
interface Data { rules: Rule[]; defaults: { tolerance: number; pass: number; review: number } }

const LEVELS: { id: Level; label: string; hint: string }[] = [
  { id: "mandatory", label: "Mandatory", hint: "Must hold. A missing mandatory colour always needs a look." },
  { id: "preferred", label: "Preferred", hint: "The default. Guides the check without failing an image alone." },
  { id: "experimental", label: "Experimental", hint: "Being tried. Not used by checks." },
  { id: "prohibited", label: "Prohibited", hint: "Must not appear. A prohibited colour makes an image off brand." },
];
const CATEGORY_LABEL: Record<Category, string> = { color: "Colour", font: "Font", imagery: "Imagery", logo: "Logo", copy: "Copy", other: "Other" };

/** Approved colour and typography rules (and written rules), grouped by how binding they are. The consistency check uses them. */
export function BrandRules() {
  const ws = useWorkspace();
  const qc = useQueryClient();
  const editor = canEdit(ws);
  const key = ["brand-rules", ws.id];
  const q = useQuery({ queryKey: key, queryFn: () => apiFetch<Data>(`/api/agency/rules?workspace_id=${ws.id}`) });
  const [category, setCategory] = useState<Category>("color");
  const [level, setLevel] = useState<Level>("preferred");
  const [text, setText] = useState("");
  const [hex, setHex] = useState("#c8a45c");
  const [tolerance, setTolerance] = useState(14);
  const [busy, setBusy] = useState<string | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: key });

  async function call(tag: string, fn: () => Promise<unknown>, ok?: string) {
    setBusy(tag);
    try {
      await fn();
      if (ok) toast.success(ok);
      void refresh();
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(null);
    }
  }
  const add = (e: React.FormEvent) => {
    e.preventDefault();
    void call("add", async () => {
      await apiFetch("/api/agency/rules", { method: "POST", body: JSON.stringify({
        workspace_id: ws.id, category, level, text: text.trim() || (category === "color" ? hex.toUpperCase() : ""),
        ...(category === "color" ? { hex, tolerance } : category === "font" ? { family: text.trim() } : {}),
      }) });
      setText("");
    });
  };
  const patch = (id: string, body: Record<string, unknown>, ok?: string) => call(id, () => apiFetch(`/api/agency/rules/${id}`, { method: "PATCH", body: JSON.stringify({ workspace_id: ws.id, ...body }) }), ok);
  const suggest = () => call("suggest", async () => {
    const r = await apiFetch<{ added: number }>("/api/agency/rules/suggest", { method: "POST", body: JSON.stringify({ workspace_id: ws.id }) });
    toast.success(r.added ? `${r.added} suggestion${r.added === 1 ? "" : "s"} added. Confirm the ones that are right.` : "Nothing new to suggest. Add colours and fonts to the brand kit first.");
  });

  const rules = q.data?.rules ?? [];
  const pending = rules.filter((r) => !r.confirmed_at && r.source !== "manual");
  return (
    <Card className="grid gap-5 p-6" data-testid="brand-rules">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-serif text-[26px] leading-tight">Brand rules</h2>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">Approved colours, fonts and written rules. “Check consistency” measures images against the colours here, within each colour&apos;s tolerance, and gives the written rules to the reviewer.</p>
        </div>
        {editor && <Button variant="outline" size="sm" onClick={suggest} loading={busy === "suggest"} data-testid="suggest-rules"><Sparkles /> Suggest from the brand kit</Button>}
      </div>

      {q.isLoading ? <Skeleton className="h-32" /> : q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : (
        <>
          {pending.length > 0 && (
            <div className="rounded-md border border-warning/30 bg-warning/5 p-4" data-testid="pending-rules">
              <p className="text-sm font-medium">{pending.length} suggested rule{pending.length === 1 ? "" : "s"} waiting for you</p>
              <p className="mt-0.5 text-xs text-muted-foreground">Atelier inferred these. They do nothing until a person confirms them; confirm the ones that are right and remove the rest.</p>
              <ul className="mt-3 grid gap-2">
                {pending.map((r) => (
                  <li key={r.id} className="flex flex-wrap items-center gap-2 text-sm" data-testid="pending-rule">
                    {r.value.hex && <span className="size-4 shrink-0 rounded-full border border-border" style={{ background: r.value.hex }} />}
                    <span className="min-w-0 flex-1 break-words">{r.text}</span>
                    <Badge>{CATEGORY_LABEL[r.category]}</Badge>
                    <Badge>{r.source === "document" ? "From a guideline" : "From the kit"}</Badge>
                    {editor && <Button size="sm" variant="outline" loading={busy === r.id} onClick={() => patch(r.id, { confirm: true, level: "preferred" }, "Confirmed as preferred")} data-testid="confirm-rule"><Check /> Confirm</Button>}
                    {editor && <Button size="icon" variant="ghost" aria-label={`Remove ${r.text}`} onClick={() => call(r.id, () => apiFetch(`/api/agency/rules/${r.id}?workspace_id=${ws.id}`, { method: "DELETE" }))}><Trash2 /></Button>}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {rules.length === pending.length && <p className="rounded-md border border-dashed border-border p-5 text-sm text-muted-foreground" data-testid="rules-empty">No confirmed rules yet. Until there are, checks compare images with the taste profile&apos;s palette.</p>}
          <div className="grid gap-5 md:grid-cols-2">
            {LEVELS.map((l) => {
              const mine = rules.filter((r) => r.level === l.id && (r.confirmed_at || r.source === "manual"));
              if (mine.length === 0) return null;
              return (
                <section key={l.id} aria-label={l.label} data-testid={`rules-${l.id}`}>
                  <h3 className="eyebrow text-muted-foreground">{l.label}</h3>
                  <p className="mb-2 text-xs text-muted-foreground">{l.hint}</p>
                  <ul className="grid gap-2">
                    {mine.map((r) => (
                      <li key={r.id} className="flex flex-wrap items-center gap-2 rounded-md border border-border p-2.5 text-sm" data-testid="rule-row">
                        {r.value.hex && <span className="size-5 shrink-0 rounded-full border border-border" style={{ background: r.value.hex }} title={r.value.hex} />}
                        <span className="min-w-0 flex-1 break-words">{r.text}{r.value.hex && <span className="ml-2 font-mono text-[12px] text-muted-foreground">{r.value.hex.toUpperCase()} ±{r.value.tolerance ?? q.data!.defaults.tolerance}</span>}</span>
                        {editor ? (
                          <>
                            {r.value.hex && (
                              <input type="number" min={2} max={40} aria-label={`Tolerance for ${r.text}`} defaultValue={r.value.tolerance ?? q.data!.defaults.tolerance} data-testid="rule-tolerance"
                                onBlur={(e) => { const v = Number(e.target.value); if (v >= 2 && v <= 40 && v !== r.value.tolerance) void patch(r.id, { tolerance: v }, "Tolerance saved"); }}
                                className="h-8 w-16 rounded-md border border-border bg-white px-2 text-[13px]" />
                            )}
                            <Select aria-label={`Level for ${r.text}`} value={r.level} className="h-8 text-[13px]" data-testid="rule-level" onChange={(e) => patch(r.id, { level: e.target.value })}>
                              {LEVELS.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
                            </Select>
                            <Button size="icon" variant="ghost" aria-label={`Remove ${r.text}`} onClick={() => call(r.id, () => apiFetch(`/api/agency/rules/${r.id}?workspace_id=${ws.id}`, { method: "DELETE" }))}><Trash2 /></Button>
                          </>
                        ) : <Badge>{CATEGORY_LABEL[r.category]}</Badge>}
                      </li>
                    ))}
                  </ul>
                </section>
              );
            })}
          </div>
          {editor && (
            <form onSubmit={add} className="flex flex-wrap items-end gap-2 border-t border-border pt-5" data-testid="add-rule">
              <div className="grid gap-1.5"><Label htmlFor="rule-cat">Kind</Label>
                <Select id="rule-cat" value={category} onChange={(e) => setCategory(e.target.value as Category)} data-testid="rule-category">{(Object.keys(CATEGORY_LABEL) as Category[]).map((c) => <option key={c} value={c}>{CATEGORY_LABEL[c]}</option>)}</Select></div>
              {category === "color" && (
                <>
                  <div className="grid gap-1.5"><Label htmlFor="rule-hex">Colour</Label><input id="rule-hex" type="color" value={hex} onChange={(e) => setHex(e.target.value)} className="h-9 w-14 cursor-pointer rounded-md border border-border bg-transparent" data-testid="rule-hex" /></div>
                  <div className="grid gap-1.5"><Label htmlFor="rule-tol" title="How far a colour in an image may sit from this one and still count (ΔE). 14 is clearly the same colour in a photograph.">Tolerance</Label><Input id="rule-tol" type="number" min={2} max={40} value={tolerance} onChange={(e) => setTolerance(Number(e.target.value))} className="w-20" /></div>
                </>
              )}
              <div className="grid min-w-48 flex-1 gap-1.5"><Label htmlFor="rule-text">{category === "color" ? "Name" : category === "font" ? "Font family" : "Rule"}</Label>
                <Input id="rule-text" value={text} onChange={(e) => setText(e.target.value)} maxLength={300} placeholder={category === "color" ? "Brass" : category === "font" ? "Canela" : "Product always sits in the lower third"} data-testid="rule-text" /></div>
              <div className="grid gap-1.5"><Label htmlFor="rule-level-new">Level</Label>
                <Select id="rule-level-new" value={level} onChange={(e) => setLevel(e.target.value as Level)} data-testid="rule-level-new">{LEVELS.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}</Select></div>
              <Button type="submit" loading={busy === "add"} disabled={category !== "color" && text.trim().length === 0} data-testid="rule-add"><Plus /> Add rule</Button>
            </form>
          )}
        </>
      )}
    </Card>
  );
}
