"use client";
// The query page's line under the gene box, as cBioPortal's (GeneSymbolValidatorMessage): what
// lib/gene-validation.ts makes of the genes typed, with a bubble per symbol it would not take — a
// symbol not found is removed by a click, an alias replaced by its official symbol, an ambiguous one
// by the symbol picked from its menu — and, for invalid OQL, a way to the entry at fault.
import { Check, ChevronDown, CircleAlert, CircleHelp, CircleX } from "lucide-react";
import { Button } from "../_ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../_ui/dropdown-menu";
import { suggestionTip, type GeneValidation } from "../../lib/gene-validation.ts";

const BUBBLE = "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-sm";

export function LegacyGeneValidator({ v, onHighlight, onReplace, onRemove }: {
  v: GeneValidation;
  /** select the first invalid entry in the box */
  onHighlight: () => void;
  onReplace: (alias: string, symbol: string) => void;
  onRemove: (alias: string) => void;
}) {
  if (v.state === "empty") return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-sm" data-test="geneValidator" aria-live="polite">
      {v.state === "oql" && <>
        <span className="text-destructive">{v.message}</span>
        <Button variant="link" size="inline" onMouseDown={(e) => { e.preventDefault(); onHighlight(); }}>Click to highlight error</Button>
      </>}
      {(v.state === "validating" || v.state === "failed") && <span className="text-muted-foreground">{v.message}</span>}
      {v.state === "valid" && <span className={BUBBLE + " border-primary/40 text-primary"} data-tip={v.tip}><Check className="size-3.5" aria-hidden="true" />{v.message}</span>}
      {v.state === "invalid" && <>
        <span className={BUBBLE + " border-destructive/40 bg-destructive-soft text-destructive"} data-tip={v.tip}><CircleAlert className="size-3.5" aria-hidden="true" />{v.message}</span>
        {v.suggestions.map((s) => s.genes.length === 0
          ? <button key={s.alias} type="button" className={BUBBLE + " bg-card hover:bg-accent"} data-tip={suggestionTip(s)} onClick={() => onRemove(s.alias)}>
              <CircleX className="size-3.5 text-destructive" aria-hidden="true" /><span className="font-mono line-through">{s.alias}</span>
            </button>
          : s.genes.length === 1
          ? <button key={s.alias} type="button" className={BUBBLE + " bg-card hover:bg-accent"} data-tip={suggestionTip(s)} onClick={() => onReplace(s.alias, s.genes[0])}>
              <CircleHelp className="size-3.5 text-mark" aria-hidden="true" /><span className="font-mono">{s.alias}: {s.genes[0]}</span>
            </button>
          : <span key={s.alias} className={BUBBLE + " bg-card"} data-tip={suggestionTip(s)}>
              <CircleHelp className="size-3.5 text-mark" aria-hidden="true" /><span className="font-mono">{s.alias}:</span>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" size="xs" aria-label={"Select symbol for " + s.alias}>Select symbol<ChevronDown /></Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start">
                  {s.genes.map((g) => <DropdownMenuItem key={g} className="font-mono" onSelect={() => onReplace(s.alias, g)}>{g}</DropdownMenuItem>)}
                </DropdownMenuContent>
              </DropdownMenu>
            </span>)}
      </>}
    </div>
  );
}
