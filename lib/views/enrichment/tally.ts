// The view's counts from its queries' rows: altered and profiled samples per cohort and gene, summed
// over studies. The runner and the data its script reads (lib/method-data.ts) both build them here, so
// the script tests the genes the view tested.
import { isSmall, minCount } from "../../aggregate-only.ts";

type Rows = { [k: string]: unknown }[];
/** one cohort's answers from one study; `altered` null is a count the study withheld */
export interface EnrichmentAnswer { cohort: string; study: string; altered: Rows; panels: Rows; wes: Rows }
export interface EnrichmentTally {
  genes: string[];
  altered: (cohort: string, gene: string) => number;
  profiled: (cohort: string, gene: string) => number;
  /** genes left out whole: an aggregate-only study has too few altered, unaltered or profiled in a cohort to say */
  withheld: number;
}

export function enrichmentTally(answers: EnrichmentAnswer[], aggregateOnly: ReadonlySet<string>): EnrichmentTally {
  const altered = new Map<string, number>(), profiled = new Map<string, number>();
  const sites = answers.map((a) => ({ ...a, wesSamples: Number(a.wes[0]?.n || 0),
    alteredOf: new Map(a.altered.map((r) => [String(r.gene), r.altered == null ? null : Number(r.altered)])),
    panelOf: new Map(a.panels.map((r) => [String(r.gene), Number(r.profiled)])) }));
  const all = new Set(sites.flatMap((s) => [...s.alteredOf.keys()]));
  const min = minCount(), out = new Set<string>();
  for (const s of sites) for (const g of all) {
    const alt = s.alteredOf.has(g) ? s.alteredOf.get(g)! : 0, prof = (s.panelOf.get(g) || 0) + s.wesSamples;
    if (alt === null || (aggregateOnly.has(s.study) && [alt, prof, prof - alt].some((n) => isSmall(n, min)))) { out.add(g); continue; }
    const k = s.cohort + "\t" + g;
    altered.set(k, (altered.get(k) || 0) + alt); profiled.set(k, (profiled.get(k) || 0) + prof);
  }
  return { genes: [...all].filter((g) => !out.has(g)), withheld: out.size,
    altered: (c, g) => altered.get(c + "\t" + g) || 0, profiled: (c, g) => profiled.get(c + "\t" + g) || 0 };
}
