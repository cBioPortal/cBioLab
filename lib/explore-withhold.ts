// Explore's answer for an aggregate-only study, with its small counts withheld (lib/aggregate-only.ts).
// A list whose entries add up to a total shown beside it also loses the next smallest entry while
// what it has lost is itself small: the total less the rest would otherwise give the count away.
// Lists that need not add up (genes, event types) lose their small entries alone.
import { dropSmall, isAggregateOnly, isSmall, minCount, WithheldError } from "./aggregate-only.ts";
import type { ClinicalFacet, ExploreResult } from "./types.ts";

function clinicalFacet(f: ClinicalFacet, min: number): ClinicalFacet {
  if (f.kind === "cat") {
    const NA = { v: "", n: f.na || 0 };
    const kept = dropSmall(f.na == null ? f.values : [...f.values, NA], (v) => v.n, min);
    const { na: _na, ...rest } = f;
    const size = (l: { n: number }[]) => l.reduce((s, v) => s + v.n, 0), gone = size(f.values) + (f.na || 0) - size(kept);
    return { ...rest, values: kept.filter((v) => v !== NA), ...(gone && !isSmall(gone, min) ? { withheld: gone } : {}), ...(f.na != null && kept.includes(NA) ? { na: f.na } : {}) };
  }
  const { naCount, ...rest } = f;
  return { ...rest, ...(f.bins ? { bins: dropSmall(f.bins, (b) => b.count, min) } : {}), ...(naCount != null && !isSmall(naCount, min) ? { naCount } : {}) };
}

/**
 * Refuses a selection that holds an aggregate-only study and anything beside it. Explore adds its
 * studies' counts up, so the sum less what the others say alone would be the count withheld here.
 */
export function assertExploredAlone(studies: { study: string; db: string }[]): void {
  const held = studies.length > 1 ? studies.find((s) => isAggregateOnly(s.study, s.db)) : undefined;
  if (held) throw new WithheldError(held.study + " is aggregate-only, so it is explored on its own: counts added up over several studies would give its small ones away. Deselect it, or the others");
}

/** The answer as it is when none of `studies` is aggregate-only. */
export function withholdExplore<T extends ExploreResult>(r: T, studies: { study: string; db: string }[]): T {
  if (!studies.some((s) => isAggregateOnly(s.study, s.db))) return r;
  const min = minCount(), ok = (n: unknown) => !isSmall(n, min);
  const genes = (rows: ExploreResult["mutatedGenes"]) => rows?.map((g) => {
    // a few altered off every panel: the gene counts the samples profiled for it alone
    const on = g.alteredOnPanel ?? g.altered;
    return ok(g.altered - on) ? g : { ...g, altered: on };
  }).filter((g) => ok(g.altered) && ok(g.alteredOnPanel ?? g.altered) && ok(g.profiled) && ok(g.profiled - (g.alteredOnPanel ?? g.altered)));
  const breakdown = r.studyBreakdown?.filter((s) => ok(s.n));
  // a selection's size less the studies listed is the study left out
  const sized = ok(r.totals?.patients) && ok(r.totals?.samples) && breakdown?.length === r.studyBreakdown?.length;
  const { totals, treatments, ...rest } = r;
  return {
    ...(rest as T), withheld: min,
    ...(totals && sized ? { totals } : {}), ...(breakdown ? { studyBreakdown: breakdown } : {}),
    clinical: r.clinical.filter((f) => ok(f.patients) && ok(f.samples ?? 0)).map((f) => clinicalFacet(f, min)),
    events: r.events.filter((e) => ok(e.n)),
    caseLists: (r.caseLists || []).filter((c) => ok(c.n)),
    ...(r.dataTypes ? { dataTypes: r.dataTypes.filter((d) => ok(d.n)) } : {}),
    ...(r.derived ? { derived: r.derived.filter((d) => ok(d.covered)).map((d) => ({ ...d, buckets: dropSmall(d.buckets, (b) => b.n, min) })) } : {}),
    ...(r.geneFacets ? { geneFacets: r.geneFacets.filter((g) => ok(g.profiled)).map(({ alteredUnprofiled: _a, overlap: _o, ...g }) => ({ ...g, states: dropSmall(g.states, (s) => s.n, min) })) } : {}),
    ...(r.mutatedGenes ? { mutatedGenes: genes(r.mutatedGenes) } : {}),
    ...(r.cnaGenes ? { cnaGenes: genes(r.cnaGenes) } : {}),
    ...(r.svGenes ? { svGenes: genes(r.svGenes) } : {}),
    ...(r.assayFacets ? { assayFacets: r.assayFacets.map((a) => isSmall(a.measured, min)
      ? { profileType: a.profileType, entity: a.entity, ...(a.name ? { name: a.name } : {}), kind: a.kind, total: a.total, measured: 0, studies: a.studies, error: "measured in fewer than " + min + " cases, which an aggregate-only study does not report" }
      : { ...a, ...(a.bins ? { bins: dropSmall(a.bins, (b) => b.count, min) } : {}), ...(a.values ? { values: dropSmall(a.values, (v) => v.n, min) } : {}) }) } : {}),
    ...(r.assayFreqTables ? { assayFreqTables: r.assayFreqTables.map((t) => ({ ...t, rows: [...new Set(t.rows.map((x) => x.entity))].flatMap((e) => dropSmall(t.rows.filter((x) => x.entity === e), (x) => x.n, min)) })) } : {}),
    ...(treatments && ok(treatments.totalPatients) && ok(treatments.totalSamples) ? { treatments: { ...treatments, patients: treatments.patients.filter((t) => ok(t.n)), samples: treatments.samples.filter((t) => ok(t.n)) } } : {}),
    ...(r.mutationTypeFacets ? { mutationTypeFacets: r.mutationTypeFacets.map((t) => ({ ...t, rows: t.rows.filter((x) => ok(x.samples)) })) } : {}),
    // a violin is drawn from every value with the samples holding it, mostly one each
    ...(r.violinFacets ? { violinFacets: r.violinFacets.map((v) => ({ ...v, categories: [], error: "a violin needs each sample's value, which an aggregate-only study does not report" })) } : {}),
  };
}
