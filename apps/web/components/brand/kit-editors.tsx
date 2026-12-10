"use client";
import { useState } from "react";
import { Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/primitives";
import { contrastText } from "@atelier/shared";

export interface KitColor { hex: string; name: string; role: "primary" | "secondary" | "accent" | "neutral" }
export interface KitFont { family: string; role: "heading" | "body" | "accent"; source: "google" | "custom" | "system" }

const ROLES: KitColor["role"][] = ["primary", "secondary", "accent", "neutral"];

export function ColorsEditor({ value, onChange, suggestions = [] }: { value: KitColor[]; onChange: (c: KitColor[]) => void; suggestions?: string[] }) {
  const unused = suggestions.filter((h) => !value.some((c) => c.hex.toLowerCase() === h.toLowerCase()));
  return (
    <div className="grid gap-3" data-testid="colors-editor">
      <div className="flex flex-wrap gap-3">
        {value.map((c, i) => (
          <div key={i} className="w-36 overflow-hidden rounded-md border bg-white">
            <label className="relative block h-16 cursor-pointer" style={{ background: c.hex, color: contrastText(c.hex) }}>
              <input type="color" value={c.hex} aria-label={`Colour ${i + 1}`} className="absolute inset-0 cursor-pointer opacity-0"
                onChange={(e) => onChange(value.map((x, j) => (j === i ? { ...x, hex: e.target.value } : x)))} />
              <span className="absolute bottom-1 left-2 font-mono text-xs">{c.hex}</span>
              <button type="button" aria-label="Remove colour" className="absolute right-1 top-1 rounded bg-black/30 p-0.5 text-white"
                onClick={(e) => { e.preventDefault(); onChange(value.filter((_, j) => j !== i)); }}>
                <X className="size-3" />
              </button>
            </label>
            <div className="grid gap-1 p-1.5">
              <Input value={c.name} placeholder="Name" className="h-7 text-xs" maxLength={40} onChange={(e) => onChange(value.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
              <Select value={c.role} className="h-7 text-xs" aria-label="Role" onChange={(e) => onChange(value.map((x, j) => (j === i ? { ...x, role: e.target.value as KitColor["role"] } : x)))}>
                {ROLES.map((r) => <option key={r}>{r}</option>)}
              </Select>
            </div>
          </div>
        ))}
        {value.length < 12 && (
          <button type="button" onClick={() => onChange([...value, { hex: "#111111", name: "", role: value.length === 0 ? "primary" : "secondary" }])}
            className="flex h-[124px] w-36 items-center justify-center rounded-md border border-dashed text-sm text-muted-foreground hover:bg-muted">
            <Plus className="mr-1 size-4" /> Add colour
          </button>
        )}
      </div>
      {unused.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-muted-foreground">From your images:</span>
          {unused.map((h) => (
            <button key={h} type="button" title={`Add ${h}`} aria-label={`Add ${h}`} className="size-7 rounded-full border shadow-sm" style={{ background: h }}
              onClick={() => onChange([...value, { hex: h, name: "", role: (value.length === 0 ? "primary" : "secondary") as KitColor["role"] }].slice(0, 12))} />
          ))}
        </div>
      )}
    </div>
  );
}

export function FontsEditor({ value, onChange }: { value: KitFont[]; onChange: (f: KitFont[]) => void }) {
  return (
    <div className="grid gap-2" data-testid="fonts-editor">
      {value.map((f, i) => (
        <div key={i} className="flex flex-wrap items-center gap-2">
          <Input value={f.family} placeholder="Font family, e.g. Inter" className="w-56" aria-label={`Font ${i + 1}`} maxLength={80}
            onChange={(e) => onChange(value.map((x, j) => (j === i ? { ...x, family: e.target.value } : x)))} />
          <Select value={f.role} aria-label="Font role" onChange={(e) => onChange(value.map((x, j) => (j === i ? { ...x, role: e.target.value as KitFont["role"] } : x)))}>
            <option value="heading">Headings</option><option value="body">Body</option><option value="accent">Accent</option>
          </Select>
          <Select value={f.source} aria-label="Font source" onChange={(e) => onChange(value.map((x, j) => (j === i ? { ...x, source: e.target.value as KitFont["source"] } : x)))}>
            <option value="google">Google Fonts</option><option value="custom">Custom / licensed</option><option value="system">System</option>
          </Select>
          <Button type="button" size="icon" variant="ghost" aria-label="Remove font" onClick={() => onChange(value.filter((_, j) => j !== i))}><X /></Button>
        </div>
      ))}
      {value.length < 6 && (
        <Button type="button" variant="outline" size="sm" className="w-fit" onClick={() => onChange([...value, { family: "", role: value.length === 0 ? "heading" : "body", source: "google" }])}>
          <Plus /> Add font
        </Button>
      )}
    </div>
  );
}

/** Chips editor for do/don't word lists. */
export function ListEditor({ value, onChange, placeholder, testId }: { value: string[]; onChange: (v: string[]) => void; placeholder: string; testId?: string }) {
  const [draft, setDraft] = useState("");
  const add = () => {
    const items = draft.split(",").map((s) => s.trim()).filter(Boolean);
    if (items.length) onChange([...new Set([...value, ...items])].slice(0, 20));
    setDraft("");
  };
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap gap-1.5">
        {value.map((v) => (
          <span key={v} className="inline-flex items-center gap-1 rounded-full bg-muted px-2.5 py-1 text-xs">
            {v}
            <button type="button" aria-label={`Remove ${v}`} onClick={() => onChange(value.filter((x) => x !== v))}><X className="size-3" /></button>
          </span>
        ))}
      </div>
      <Input value={draft} placeholder={placeholder} data-testid={testId} maxLength={400}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }}
        onBlur={add} />
    </div>
  );
}
