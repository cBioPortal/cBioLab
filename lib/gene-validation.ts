// The query page's word on the genes typed, as cBioPortal's says it (cbioportal-frontend
// GeneSymbolValidatorMessage.tsx, and QueryStore.submitError for what Submit says): invalid OQL
// first, then nothing to say for an empty box, then "Validating gene symbols...", "Unable to validate
// gene symbols.", "Invalid gene symbols." with a suggestion per symbol (not found: click to remove;
// one official symbol: click to replace; several: pick one), else "All gene symbols are valid.".
// Pure and browser-safe: the symbols' checks come from POST /api/genes (lib/genes.ts).
import type { QueryCheck } from "./gene-query.ts";
import type { GeneCheck } from "./genes.ts";
import { isRefusedOql } from "./oql-parse.ts";

/** a symbol the portal would not take as typed: the official symbols it may stand for (none: not found) */
export interface GeneSuggestion { alias: string; genes: string[] }

export type GeneValidation =
  | { state: "oql"; message: string; entry: number }
  | { state: "empty" }
  | { state: "validating"; message: string }
  | { state: "failed"; message: string }
  | { state: "invalid"; message: string; tip: string; suggestions: GeneSuggestion[] }
  | { state: "valid"; message: string; tip: string };

export const INVALID_OQL = "Cannot validate gene symbols because of invalid OQL.";
export const EDIT_SYMBOLS = "Please edit the gene symbols.";
export const ENTER_SYMBOLS = "Please enter one or more gene symbols.";

/**
 * What the validator says of the query. An entry this engine refuses though the portal reads it
 * (GAIN, HETLOSS, GERMLINE, SOMATIC: oql-parse.ts) is not invalid OQL here; the editor refuses it
 * in its own words. `failed`: the symbols could not be checked.
 */
export function legacyGeneValidation(check: QueryCheck, checks: Map<string, GeneCheck>, pending: boolean, failed: boolean): GeneValidation {
  const bad = check.entries.findIndex((e) => e.error && !isRefusedOql(e.error));
  if (bad >= 0) return { state: "oql", message: INVALID_OQL, entry: bad };
  if (!check.genes.length) return { state: "empty" };
  if (pending) return { state: "validating", message: "Validating gene symbols..." };
  if (failed) return { state: "failed", message: "Unable to validate gene symbols." };
  const suggestions: GeneSuggestion[] = [];
  for (const g of check.genes) {
    const c = checks.get(g);
    if (c?.status === "unknown") suggestions.push({ alias: g, genes: [] });
    else if (c?.status === "alias") suggestions.push({ alias: g, genes: [...(c.hugo || [])] });
  }
  if (suggestions.length) return { state: "invalid", message: "Invalid gene symbols.", tip: EDIT_SYMBOLS, suggestions };
  return { state: "valid", message: "All gene symbols are valid.", tip: "You can now submit the list." };
}

/** what a suggestion's bubble says on hover (RenderSuggestion) */
export function suggestionTip(s: GeneSuggestion): string {
  if (!s.genes.length) return "Could not find gene symbol. Click to remove it from the gene list.";
  if (s.genes.length === 1) return "'" + s.alias + "' is a synonym for '" + s.genes[0] + "'. Click here to replace it with the official symbol.";
  return "Ambiguous gene symbol. Click on one of the alternatives to replace it.";
}

/** what stops Submit, in the portal's words (submitError), or null; a state that is still settling (validating) is the caller's to wait on */
export function legacyGeneProblem(v: GeneValidation): string | null {
  switch (v.state) {
    case "oql": return INVALID_OQL;
    case "empty": return ENTER_SYMBOLS;
    case "invalid": return EDIT_SYMBOLS;
    case "failed": return v.message;
    default: return null;
  }
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\-]/g, "\\$&");

/**
 * The query without `symbol`: each entry naming it, with what follows its ":" up to the next
 * separator, taken out, and the separators left over tidied. (The portal blanks the word alone, which
 * leaves "KRAS: MUT" as ": MUT".)
 */
export function removeSymbol(text: string, symbol: string): string {
  const s = esc(symbol);
  const t = text
    .replace(new RegExp("(^|[\\s,;\\[])" + s + "\\s*:[^;\\n,]*", "gim"), "$1")
    .replace(new RegExp("(^|[\\s,;\\[])" + s + "(?=$|[\\s,;\\]])", "gim"), "$1");
  return t.split("\n")
    .map((l) => l.replace(/[ \t]+/g, " ").replace(/\s*([;,])(?:\s*[;,])+/g, "$1").replace(/^[\s;,]+|[\s;,]+$/g, ""))
    .filter(Boolean).join("\n");
}
