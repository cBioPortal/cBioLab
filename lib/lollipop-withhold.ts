// A lollipop's counts for an aggregate-only study, with the small ones withheld (lib/aggregate-only.ts).
// The database has already left out each change under the minimum; what is left here is what the rest
// would give away: the changes left out (a gene's pairs less those given), and a codon's rare types.
import { isSmall, tooFew, WithheldError } from "./aggregate-only.ts";
import { canonicalType, impactType } from "./lollipop.ts";
import type { LollipopReport, LollipopType } from "./federation.ts";

const isFusion = (t: LollipopType) => impactType(canonicalType(t.mtype)) === "fusion";
const total = <T>(l: T[], n: (x: T) => number) => l.reduce((s, x) => s + n(x), 0);

/** A codon's types with each rare one counted as its commonest, so the codon's rows still add up. */
function withCommonest(types: LollipopType[], min: number): LollipopType[] {
  const [most, ...rest] = [...types].sort((a, b) => b.rows - a.rows);
  if (!most) return [];
  const rare = rest.filter((t) => isSmall(t.rows, min));
  return [{ ...most, rows: most.rows + total(rare, (t) => t.rows) }, ...rest.filter((t) => !rare.includes(t))];
}

/**
 * Refuses a gene too few patients have mutated or too few have not, or mutated only in the germline, or
 * mutated without one of its changes: the counts drawn beside each other would say how many.
 */
export function withholdLollipop(r: LollipopReport, study: string, min: number): LollipopReport {
  const small = (n: number) => isSmall(n, min);
  for (const t of r.totals)
    if ([t.patients, (r.cohortPatients ?? 0) - t.patients, t.somaticSamples, r.cohortSamples - t.somaticSamples, t.patients - t.somaticSamples,
      ...r.changes.filter((c) => c.gene === t.gene).map((c) => t.patients - c.n)].some(small))
      throw new WithheldError(tooFew(t.gene + " has a group (mutated or not, in the germline alone, or without its commonest change) of", study, min));
  const changes: LollipopReport["changes"] = [], types: LollipopReport["types"] = [];
  for (const gene of new Set([...r.changes, ...r.types].map((x) => x.gene))) {
    const here = r.types.filter((t) => t.gene === gene);
    const typed = (pos: number | null) => here.filter((t) => t.pos === pos);
    // a codon's fusion-typed rows stay apart from its others, so neither part may be small
    const apart = (pos: number | null) => [typed(pos).filter((t) => !isFusion(t)), pos == null ? [] : typed(pos).filter(isFusion)].some((l) => small(total(l, (t) => t.rows)));
    const held = r.changes.filter((c) => c.gene === gene && !small(c.n) && !apart(c.pos));
    const codons = [...new Set(held.map((c) => c.pos))].map((pos) => [pos, held.filter((c) => c.pos === pos)] as const)
      .map(([pos, cs]) => ({ pos, cs, n: total(cs, (c) => c.n) })).sort((a, b) => b.n - a.n);
    const pairs = r.totals.find((t) => t.gene === gene)?.pairs ?? 0;
    while (codons.length && small(pairs - total(codons, (c) => c.n))) codons.pop();
    changes.push(...codons.flatMap((c) => c.cs));
    for (const { pos } of codons) types.push(...withCommonest(here.filter((t) => t.pos === pos && !isFusion(t)), min));
    const kept = new Set(codons.map((c) => c.pos));
    for (const pos of new Set(here.filter(isFusion).map((t) => t.pos)))
      if (pos == null || kept.has(pos)) types.push(...withCommonest(typed(pos).filter(isFusion), min).filter((t) => !small(t.rows)));
  }
  // a germline rate needs its numerator, denominator and their difference; unknown when any is small
  const cohort = r.germlineCohortSamples;
  const totals = r.totals.map(({ germlineSamples: g, ...t }) => g == null || cohort == null || [g, cohort, cohort - g].some(small) ? t : { ...t, germlineSamples: g });
  const { germlineCohortSamples: _g, ...rest } = r;
  return { ...rest, changes, types, totals, ...(cohort != null && !small(cohort) ? { germlineCohortSamples: cohort } : {}) };
}
