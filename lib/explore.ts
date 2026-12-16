// Faceted study explorer: what exists, in what numbers — optionally conditioned on a
// draft cohort so every count narrows as clauses are added (study-view-style feedback).
// Everything returned is designed to be clickable into a DSL clause.
import { chQuery, PRIMARY, ensureChContext, inChContext, registerChExternal, studiesChangeWhileRunning, type ChConn } from "./ch.ts";
import { sq, genomicStudySql } from "./compiler.ts";
import { derivedMetricSql, basePatientsSql, discreteCnaProfileSql, type DerivedMetric } from "./cohort2.ts";
import { CNA_LEVELS, DISCRETE_CNA_PROFILE, geneStateLabel, isMutationTypeLeafFor, mutationTypeLabel } from "./gene-state-clauses.ts";
import { SAMPLE_TIME_EVENTS, TREATMENT_EVENT } from "./treatment-tables.ts";
import { compileCohortDef } from "./cohort2.ts";
import { driverEventSql } from "./oql.ts";

import type { ExploreResult, ClinicalFacet, CohortDef, ChRow, StudyBreakdownRow, GeneTableRow, GeneStateFacet, DerivedFacet, DerivedRequest, AssayFacet, MutationTypeFacet, TreatmentFacets, AssayFreqTable, ViolinFacet } from "./types.ts";
import { assayEntitySearchSql, isCategoricalAssay, ASSAY_MISSING_VALUES } from "./generic-assay.ts";
import { ASSAY_FREQ_TABLE_LIMIT, freqTableKeeps } from "./assay-frequency-table.ts";
import { clinicalValueFold, clinicalValueFoldSql, keptSpelling } from "./event-names.ts";
import { dataBins, recountBins, type BinInput, type BinSettings } from "./data-binner.ts";
import { clinicalTable, clinicalMetaTable, ATTR_NAME_RE, customAttributesFor, withSampleLevel } from "./custom-data.ts";
import { fmtInt } from "./chart/format.ts";
import { VIOLIN_CHART_LIMIT } from "./study-view-violin.ts";

/** values returned per categorical facet (a pie shows a few; a ranked list more) */
/**
 * Safety bound on values per facet, NOT a display choice: the list scrolls (virtualised), and a
 * chart carries every value in practice, as the portal's does, so its Summary Data is whole. The
 * largest categorical list in the warehouse is 5,033 values (pancan_mimsi_msk_2024
 * SAMPLE_DISPLAY_NAME: 450KB, +130KB, against 320KB at the old 200); the bound exists so one
 * pathological free-text attribute cannot blow up the payload, and a facet that hits it says so.
 */
export const FACET_VALUE_LIMIT = 20_000;

/**
 * Above this many samples a resolved cohort is not worth shipping with every query, and the
 * compiled predicate goes back inline. The ceiling is about payload, not correctness: both
 * forms select the same samples, and the fallback is what this code always did.
 *
 * 50,000 (patient, sample) rows is about twice the ~500KB of TSV that 50,000 patient ids were. Measured against ClickHouse Cloud, an external table
 * of 244KB (the whole of MSK-CHORD) costs no more wall clock than one of 18KB, so the bound is
 * deliberately generous; what it exists to stop is a loose filter over a 240k-patient study
 * turning every facet query into a multi-megabyte upload.
 */
const COHORT_EXTERNAL_LIMIT = Number(process.env.EXPLORE_COHORT_EXTERNAL_LIMIT || 50000);

/** ClickHouse external-table name holding one study's resolved draft cohort. */
const cohortTable = (study: string) => "_cohort_" + study.replace(/[^A-Za-z0-9_]/g, "_");

/** The studies as a WHERE term: equality for one (what the pinned denominators were measured against), else IN. */
const studyIn = (studies: string[]) => studies.length === 1
  ? "cancer_study_identifier = " + sq(studies[0])
  : "cancer_study_identifier IN (" + studies.map(sq).join(",") + ")";

/**
 * A draft as conditions: its samples and their owners, each a parenthesised subquery of
 * study-qualified ids (`sample_unique_id` / `patient_unique_id` are the study prefix and the
 * stable id). Every draft condition below is made from one; empty strings mean no draft.
 * Sample-keyed rows are tested against `samples`, patient-keyed rows against `patients` — the
 * owners of the cohort's samples, never every sample of those owners.
 */
type CohortSet = { samples: string; patients: string };
const NO_SET: CohortSet = { samples: "", patients: "" };
/** One study's compiled rows (pid, sid) — a table, or a parenthesised definition — as such a set. */
const studySet = (study: string, src: string): CohortSet => ({
  samples: "(SELECT concat(" + sq(study + "_") + ", sid) FROM " + src + ")",
  patients: "(SELECT concat(" + sq(study + "_") + ", pid) FROM " + src + ")",
});
/** Rows of the cohort's samples; nothing when there is no set. */
const inSamples = (set: CohortSet) => set.samples ? "\n  AND sample_unique_id IN " + set.samples : "";
/** Rows of the cohort's patients (owners of its samples); nothing when there is no set. */
const inPatients = (set: CohortSet) => set.patients ? "\n  AND patient_unique_id IN " + set.patients : "";
/** The patients of these studies that own a sample: a study's patients as the portal counts them, without its sampleless records. */
const ownersIn = (db: string, studies: string[]) => "(SELECT patient_unique_id FROM " + db + ".sample_derived WHERE " + studyIn(studies) + ")";
/**
 * clinical_data_derived, both levels at once: sample rows by the cohort's samples, patient rows by
 * their owners; with no set, every sample row and the rows of patients who own a sample (`owners`).
 */
const inClinical = (set: CohortSet, owners: string) => set.samples
  ? "\n  AND if(type = 'sample', sample_unique_id IN " + set.samples + ", patient_unique_id IN " + set.patients + ")"
  : "\n  AND (type = 'sample' OR patient_unique_id IN " + owners + ")";
/** A definition's samples in these studies, each study's compiled on its own: NO_SET for no clauses. */
type DefCtx = { oncokbPin?: string | null; profilesByStudy?: Map<string, { profiles?: string[]; gaProfiles?: string[] }> };
function cohortSet(studies: string[], db: string, def: CohortDef | null | undefined, ctx: DefCtx): CohortSet {
  if (!def || !Array.isArray(def.all) || !def.all.length) return NO_SET;
  const parts = studies.map((s) => studySet(s, "(" + compileCohortDef(def, { oncokbPin: ctx.oncokbPin, ...(ctx.profilesByStudy?.get(s) || {}), study: s, db }) + ")"));
  const union = (k: keyof CohortSet) => "(" + parts.map((x) => x[k].slice(1, -1)).join("\n    UNION ALL ") + ")";
  return { samples: union("samples"), patients: union("patients") };
}
/** One study's DefCtx, for a caller holding that study's oncokbPin and profiles. */
const oneStudyCtx = (study: string, c: { oncokbPin?: string | null; profiles?: string[]; gaProfiles?: string[] } = {}): DefCtx =>
  ({ oncokbPin: c.oncokbPin, profilesByStudy: new Map([[study, { profiles: c.profiles, gaProfiles: c.gaProfiles }]]) });
/** The draft without the clauses `own` picks out — what a facet is counted against when it is itself filtered on. */
const draftWithout = (draft: CohortDef, own: (c: NonNullable<CohortDef["all"]>[number]) => boolean): CohortDef =>
  ({ ...draft, all: (draft.all || []).filter((c) => !own(c)) });
/** Rows split by their `s` (study) column, each list in row order. */
function groupByStudy(rows: ChRow[]): Map<string, ChRow[]> {
  const m = new Map<string, ChRow[]>();
  for (const r of rows) { const k = String(r.s); const l = m.get(k); if (l) l.push(r); else m.set(k, [r]); }
  return m;
}

/**
 * The draft cohort, resolved ONCE per study per request.
 *
 * The compiled definition is a set expression over sample ids, and it used to be spliced into
 * every facet query — so a four-clause draft was re-evaluated ~30 times to answer one screen,
 * measured at 2x the cost of the same query unfiltered. Here it is evaluated once and the
 * resulting (pid, sid) rows ride along as an external table, which also sidesteps the 256KB
 * `max_query_size` wall that an inlined id list hits (docs/PERFORMANCE.md).
 *
 * Returns the cohort as a CohortSet (inSamples / inPatients / inClinical make its conditions),
 * its size in patients (`count`, the owners of its samples) and in samples, and the rows it
 * uploaded, which the multi-study path pools into one table per connection.
 */
async function resolveCohort(
  study: string, db: string, dsql: string, conn: ChConn
): Promise<{ set: CohortSet; count: number; sampleCount: number; rows?: [string, string][] }> {
  const table = cohortTable(study);
  // One extra row tells us the cohort is over the bound without a second counting pass.
  const r = await chQuery<ChRow>(
    "SELECT DISTINCT pid, sid FROM (" + dsql + ") LIMIT " + (COHORT_EXTERNAL_LIMIT + 1), conn);
  const rows = r.data.map((x): [string, string] => [String(x.pid), String(x.sid)]);

  if (rows.length > COHORT_EXTERNAL_LIMIT || !registerChExternal(
    { name: table, structure: "pid String, sid String", data: rows.length ? rows.map((x) => x.join("\t")).join("\n") + "\n" : "" }
  )) {
    // Too large to ship, or no request context to hold it (MCP, scripts, tests): read the
    // definition itself, and pay one counting query for the size we did not learn.
    const c = await chQuery<ChRow>("SELECT uniqExact(pid) AS n, uniqExact(sid) AS ns FROM (" + dsql + ")", conn);
    return { set: studySet(study, "(" + dsql + ")"), count: Number(c.data[0].n), sampleCount: Number(c.data[0].ns) };
  }
  return { set: studySet(study, table), rows, count: new Set(rows.map((x) => x[0])).size, sampleCount: rows.length };
}

/** how many genes may carry their own alteration facet at once */
const GENE_FACET_LIMIT = 6;
import { isClinicalLeaf } from "./types.ts";
import { finiteSql } from "./sql-number.ts";
import { isAggregateOnly } from "./aggregate-only.ts";
import { assertExploredAlone, withholdExplore } from "./explore-withhold.ts";
import { chartBinSettings, chartOrder, chartPriority } from "./study-view-config.ts";
import { gisticQValues, withQValues } from "./study-view-gene-tables.ts";


export interface ExploreArgs {
  study: string; draft?: CohortDef | null; oncokbPin?: string | null; profiles?: string[];
  gaProfiles?: string[]; conn?: ChConn; geneSearch?: string; skipBins?: boolean; skipGenes?: boolean;
  attributes?: string[]; geneCharts?: string[];
  /** the derived facets to compute; none when omitted */
  derived?: DerivedRequest[];
  /** count only OncoKB drivers (at `oncokbPin`) in the gene tables and gene charts */
  drivers?: boolean;
  /** each numeric chart's bins as its menu sets them, by attribute (lib/data-binner.ts) */
  bins?: Record<string, BinSettings>;
  /** the draft's cohort, already resolved by a caller that needed it first (the pooled gene pass) */
  resolved?: Awaited<ReturnType<typeof resolveCohort>>;
  /** this study's rows of the facet queries, fetched for every study on its connection at once */
  prefetched?: Prefetched;
  /**
   * Only what describes the selection: the clinical attributes with their kind, coverage and
   * metadata, the totals and the data types, computed exactly as for the full facets. No value
   * lists, histograms, gene tables, gene charts, derived facets, events or case lists: a page that
   * lays itself out from these need not wait for the facets it does not draw. A numeric facet
   * carries no `naCount` (the histogram pass counts it), and its min/max/median are the
   * selection's own: for an attribute the draft filters on, the full facets give them without that
   * attribute's own clauses instead.
   */
  attributesOnly?: boolean;
}

/**
 * A request boundary, so the resolved cohort (and the reader's abort signal, when the caller
 * supplied one) is visible to every query this produces. Inherited when there already is one,
 * which is how a federated request keeps all its studies in a single context.
 */
export function buildExplore(args: ExploreArgs): Promise<ExploreResult> {
  return ensureChContext(async () => withholdExplore(await buildExploreOne(args), [{ study: args.study, db: (args.conn || PRIMARY).db }]));
}

async function buildExploreOne(args: ExploreArgs): Promise<ExploreResult> {
  const only = !!args.attributesOnly;
  const { study, draft, oncokbPin, profiles, gaProfiles, conn = PRIMARY, geneSearch, attributes, drivers, bins: binSettings, resolved, prefetched } = args;
  const skipBins = args.skipBins || only, skipGenes = args.skipGenes || only;
  const geneCharts = only ? undefined : args.geneCharts, derivedReq = only ? undefined : args.derived;
  const db = conn.db;
  const driverPin = driversPin(drivers, oncokbPin);
  const t0 = Date.now();
  let draftSet = NO_SET, draftCount: number | null = null, draftSamples: number | null = null;
  const sctx = oneStudyCtx(study, { oncokbPin, profiles, gaProfiles });
  // A study alone, filtered: the single scan counts every chart, and its bit m is the cohort.
  // A study read as part of several is scanned by the federated pass.
  const scan = draft?.all?.length && !prefetched && !only ? await scanDraft({ conn, studies: [study] }, draft, sctx) : null;
  if (draft && Array.isArray(draft.all) && draft.all.length) {
    const dsql = compileCohortDef(draft, { oncokbPin, profiles, gaProfiles, study, db });
    // Resolved once here; every facet query below then reads the cohort rather than
    // recomputing it.
    const c = resolved ?? (scan && resolvedFromRows(study, scan.cohort.get(study) || [])) ?? await resolveCohort(study, db, dsql, conn);
    draftSet = c.set;
    draftCount = c.count;
    draftSamples = c.sampleCount;
  }
  // What each filtered attribute is counted against without its own clauses: started now, beside
  // everything else. A study read as part of several gets these from the federated pass instead.
  const basesP = prefetched || only ? Promise.resolve(new Map<string, DraftedBase>())
    : scan ? scan.bases() : draftedBases(draftedClinical(draft), [{ conn, studies: [study] }], sctx);
  // Derived facets are independent of everything below, so start them here and
  // collect at the end — serially they cost ~400ms on a ~600ms page, overlapped
  // they cost almost nothing.
  const derivedP = buildDerivedFacets(db, study, conn, draftSet, draft,
    { oncokbPin, profiles, gaProfiles }, derivedReq);
  // The facet queries, shared with the federated path, which fetches them for every study on a
  // connection at once and hands each study its rows; a study alone is the list of length one.
  const pre = prefetched ?? (await prefetchFacets({ studies: [study], db, conn, attributes,
    set: draftSet, scan, drafted: draftedClinical(draft).map((d) => d.attr), attributesOnly: only })).get(study)!;

  // how many samples this study contributes under the current draft (or in total), as the portal's
  // Cancer Studies chart counts them (STS-STM-19)
  const studyBreakdown: StudyBreakdownRow[] = [
    { study, n: Number(pre.totals.smp), instance: conn.id, instanceLabel: conn.label }
  ];
  // both units, as the portal's study-view header reports them: facets are
  // counted in their natural unit, so the header anchors what each one means
  const totalsRow = pre.totals;
  const totals = { patients: Number(totalsRow.pts), samples: Number(totalsRow.smp) };

  // ---- attribute metadata: the portal's own declarations -----------------
  // datatype here is DECLARED, not sniffed from values, which is what the study
  // view uses to decide pie-vs-histogram. priority drives chart ordering, and

  // priority 0 means "available but hidden by default" in the portal.
  const metaRows = { data: pre.meta };
  const meta = new Map(metaRows.data.map((r) => [r.a, r]));

  // ---- clinical attributes: classify categorical vs numeric --------------
  const cls = { data: pre.cls };
  // Declared datatype wins; the old value-sniffing survives only as a fallback
  // for attributes with no metadata row, so nothing is silently discarded.
  const declaredNumeric = (r: ChRow): boolean => isNumericAttr(r, meta);
  const numAttrs = cls.data.filter(declaredNumeric);
  const catAttrs = cls.data.filter((r) => !declaredNumeric(r));

  const catValues = pre.catValues;
  // Disjunctive faceting (draftedClinical): the multi-study path counts these for every study at
  // once and hands each study its rows; a study alone counts its own.
  // A drafted attribute is keyed by name alone (a clinical clause matches it at whatever level
  // each study stores it), and its rows come back per level, so they land as "type|attr".
  // Only a categorical facet draws these rows; a numeric attribute's bars are counted without its
  // clauses by fillHistograms. The counts run side by side.
  const drawsValues = (attr: string): boolean => catAttrs.some((r) => r.a === attr) ||
    (!cls.data.some((r) => r.a === attr) && String(meta.get(attr)?.datatype ?? "").toUpperCase() !== "NUMBER");
  const disjValues = new Map<string, { v: string; n: number }[]>(); // "type|attr" -> [{v,n}]
  const drafted = only ? [] : draftedClinical(draft).filter(({ attr }) => drawsValues(attr));
  const disjRows = await Promise.all(drafted.map(async ({ attr, rest }) => pre.disjunctive?.get(attr) ??
    (await valueCounts({ studies: [study], db, conn, attrs: [attr],
      set: cohortSet([study], db, rest, oneStudyCtx(study, { oncokbPin, profiles, gaProfiles })) })).get(study) ?? []));
  drafted.forEach(({ attr }, i) => {
    for (const lvl of ["patient", "sample"]) disjValues.set(lvl + "|" + attr, []);
    for (const x of disjRows[i]) disjValues.get(x.type + "|" + attr)!.push({ v: x.v, n: Number(x.n) });
  });

  // each attribute's values, grouped once ("type|attribute"), in the order the query returned them
  const valuesOf = new Map<string, { v: string; n: number }[]>();
  for (const x of catValues) {
    const k = x.type + "|" + x.a, l = valuesOf.get(k), row = { v: x.v, n: Number(x.n) };
    if (l) l.push(row); else valuesOf.set(k, [row]);
  }
  const bases = await basesP;
  // a patient-level attribute's queried samples with a value (0 when its patients hold none of them)
  const samplesOf = new Map<string, number>((pre.patientSamples || []).map((r) => [String(r.a), Number(r.n)]));
  if (pre.patientSamples) for (const r of cls.data) if (r.type === "patient" && !samplesOf.has(String(r.a))) samplesOf.set(String(r.a), 0);
  const withData = (r: ChRow) => r.type === "sample" ? Number(r.np) : samplesOf.get(String(r.a));
  const clinical: ClinicalFacet[] = [
    ...catAttrs.map((r): ClinicalFacet => ({
      attribute: r.a, per: r.type as "patient" | "sample", kind: "cat", patients: Number(r.np), samples: withData(r),
      distinct: Number(r.nv),
      values: disjValues.get(r.type + "|" + r.a) || valuesOf.get(r.type + "|" + r.a) || [],
      disjunctive: disjValues.has(r.type + "|" + r.a) || undefined,
      na: disjValues.has(r.type + "|" + r.a) ? baseNa(bases.get(r.a), r.type as "patient" | "sample")
        : Math.max(0, (r.type === "sample" ? totals.samples : totals.patients) - Number(r.np)),
    })),
    // A drafted attribute keeps its facet when the draft leaves no member with a value — its own NA
    // filter, or a study whose values all lie outside the other studies' pick — with its values
    // counted without its own clauses, as the portal draws it; otherwise that study's values would
    // vanish from the merged facet.
    ...[...disjValues].filter(([k, vals]) => vals.length && !cls.data.some((r) => r.type + "|" + r.a === k) &&
        String(meta.get(k.slice(k.indexOf("|") + 1))?.datatype ?? "").toUpperCase() !== "NUMBER")
      .map(([k, vals]): ClinicalFacet => ({
        attribute: k.slice(k.indexOf("|") + 1), per: k.slice(0, k.indexOf("|")) as "patient" | "sample", kind: "cat",
        patients: 0, samples: 0, distinct: vals.length, values: vals, disjunctive: true,
        na: baseNa(bases.get(k.slice(k.indexOf("|") + 1)), k.slice(0, k.indexOf("|")) as "patient" | "sample"),
      })),
    ...numAttrs.map((r): ClinicalFacet => ({
      attribute: r.a, per: r.type as "patient" | "sample", kind: "num", patients: Number(r.np), samples: withData(r), distinct: Number(r.nv),
      min: Number(r.mn), max: Number(r.mx), median: Number(r.md), ...(only ? {} : { naCount: Number(r.na) })
    }))
  ].map((f) => {
    const m = meta.get(f.attribute);
    return m ? {
      ...f,
      displayName: m.display_name || undefined,
      description: m.description || undefined,
      priority: chartPriority(f.attribute, Number(m.priority) || 0)
    } : f;
  }).sort(chartOrder);

  // ---- numeric histograms (cBioPortal study-view bins) --------------------
  if (!skipBins) {
    const numFacets = clinical.filter((c): c is Extract<ClinicalFacet, { kind: "num" }> => c.kind === "num");
    await fillHistograms({ facets: numFacets, groups: [{ conn, studies: [study], set: draftSet, scan }], cohort: totals,
      draft, ctx: sctx, bases, settings: binSettings });
  }

  // ---- timeline event types ----------------------------------------------
  const ev = { data: pre.events };

  // ---- gene tables: built for this ONE study by the shared builder ---------
  // The federated path calls the same builder once for every study on a
  // connection instead of once per study; `skipGenes` is how it tells this
  // pass not to duplicate that work. See geneTables() below.
  const { mutatedGenes, cnaGenes, svGenes, geneTotals } = skipGenes
    ? { mutatedGenes: [], cnaGenes: [], svGenes: [],
        geneTotals: { mutated: 0, cna: 0, sv: 0 } }
    : await geneTables({ studies: [study], db, conn, geneSearch, set: draftSet, driverPin });

  // ---- molecular data types (portal: molecular-profile sample counts) -----
  // Samples with data of each type. The three that our DSL can filter on
  // (mutation / CNA / SV) become `profiled` clauses when clicked.
  const dt = { data: pre.dataTypes };
  const dataTypes = dt.data.map((r) => ({
    profile: r.profile, label: r.label, alterationType: r.atype, n: Number(r.n)
  }));

  // ---- case lists (draft-conditioned, like every other facet) ------------
  const lists = { data: pre.lists };

  // ---- derived facets ------------------------------------------------------
  // Only the ones the caller asked for. Computed from dates and gene symbols, never from a study's event-type names
  // or attribute keys, which vary study to study (this database spells the same
  // concept "Treatment" in 87 studies and "TREATMENT" in 10). A study without
  // the underlying table simply yields no buckets and the facet is omitted.
  const derived = await derivedP;
  // Per-gene alteration facets for whatever genes the reader has asked to chart.
  // Their base is this study's cohort size in SAMPLES, which is what the
  // notProfiled slice is measured against.
  const geneFacets = await geneStateFacets({
    genes: geneCharts || [], study, db, conn, set: draftSet, total: draftSamples ?? Number(pre.totals.smp),
    draft, ctx: { oncokbPin, profiles, gaProfiles }, driverPin
  });

  // the draft's clinical attributes this study does not declare (a filter on one selects nobody here)
  const declared = new Set<string>([...meta.keys(), ...cls.data.map((r) => r.a), ...customAttributesFor(study).map((c) => c.attribute)].map(String));
  const unknownAttributes = meta.size ? clinicalAttrsOf(draft).filter((a) => !declared.has(a)) : [];

  const declaredAttributes = metaRows.data.map((r) => ({ attribute: String(r.a), per: ["1", "true"].includes(String(r.patient_attribute).toLowerCase()) ? "patient" as const : "sample" as const,
    ...(r.display_name ? { displayName: String(r.display_name) } : {}), priority: Number(r.priority) || 0,
    counted: pre.counted ? pre.counted(String(r.a)) : true }));

  return {
    study, draftCount, studyBreakdown,
    clinical, derived, declaredAttributes,
    ...(unknownAttributes.length ? { unknownAttributes } : {}),
    events: ev.data.map((r) => ({ type: r.t, n: Number(r.n) })),
    caseLists: byCount(lists.data.map((r) => ({ id: r.id.replace(study + "_", ""), name: r.name, n: Number(r.n) }))),
    mutatedGenes, cnaGenes, svGenes, geneTotals, geneFacets, totals, dataTypes,
    profiles: profiles || [], gaProfiles: gaProfiles || [],
    ...(driverPin ? { drivers: driverPin } : {}),
    stats: { ms: Date.now() - t0 }
  };
}

/** the pin the drivers-only counts are made at; asking for drivers with no OncoKB store is refused */
function driversPin(drivers: boolean | undefined, oncokbPin: string | null | undefined): string | null {
  if (!drivers) return null;
  if (!oncokbPin) throw new Error("drivers only needs the OncoKB annotation store, which this deployment does not have; count every alteration instead");
  return oncokbPin;
}

/** Bucket edges are ours, not the study's — stated in each facet's note. */
type DerivedSpec = {
  metric: DerivedMetric;
  label: string; unit: string; note: string;
  cuts: { label: string; gte?: number; lt?: number }[];
  /** "lines" and "treatmentSpan" only — see DerivedMetricParams */
  eventType?: string; lineGap?: number;
};
const DERIVED_SPECS: DerivedSpec[] = [
  { metric: "followupMonths", label: "Follow-up after day 0", unit: "months",
    note: "how far the timeline runs past its own day 0 — the observability an outcome or absence question depends on",
    cuts: [{ label: "< 6mo", lt: 6 }, { label: "6–12mo", gte: 6, lt: 12 }, { label: "1–2y", gte: 12, lt: 24 },
           { label: "2–5y", gte: 24, lt: 60 }, { label: "> 5y", gte: 60 }] },
  { metric: "historyMonths", label: "History before day 0", unit: "months",
    note: "how much of the disease course predates the study's own clock — large values mean much of the patient's course is unobserved here",
    cuts: [{ label: "none", lt: 0.5 }, { label: "< 6mo", gte: 0.5, lt: 6 }, { label: "6–24mo", gte: 6, lt: 24 },
           { label: "2–5y", gte: 24, lt: 60 }, { label: "> 5y", gte: 60 }] },
  { metric: "alteredGenes", label: "Distinct altered genes", unit: "genes",
    note: "genes with a mutation, high-level CNA or fusion in this patient; panel size bounds it, so it is not comparable across studies with different panels",
    cuts: [{ label: "1", lt: 2 }, { label: "2", gte: 2, lt: 3 }, { label: "3–5", gte: 3, lt: 6 },
           { label: "6–10", gte: 6, lt: 11 }, { label: "> 10", gte: 11 }] }
];

/**
 * A requested facet filled out to a full spec. "lines" and "treatmentSpan" need
 * an eventType supplied by the caller, because there is no study-independent way
 * to know which timeline event stands for "a therapy" here; the other three are
 * the same everywhere (DERIVED_SPECS).
 */
function derivedSpec(req: DerivedRequest): DerivedSpec | null {
  const fixed = DERIVED_SPECS.find((s) => s.metric === req.metric);
  if (fixed) return fixed;
  const et = String(req.eventType || "").trim();
  if (!et || (req.metric !== "lines" && req.metric !== "treatmentSpan")) return null;
  if (req.metric === "treatmentSpan") return {
    metric: "treatmentSpan", eventType: et,
    label: "Time in '" + et + "' records", unit: "months",
    note: "span from the first to the last '" + et + "' record — the study's own clock for treatment, not a claim about continuous exposure",
    cuts: [{ label: "< 3mo", lt: 3 }, { label: "3–12mo", gte: 3, lt: 12 }, { label: "1–2y", gte: 12, lt: 24 },
           { label: "> 2y", gte: 24 }]
  };
  const gap = Math.max(1, Math.min(3650, Math.floor(Number(req.lineGap) || 90)));
  return {
    metric: "lines", eventType: et, lineGap: gap,
    label: "Lines of '" + et + "'", unit: "lines",
    note: "'" + et + "' records grouped into lines by a " + gap + "-day gap — the same scheme the treatment-sequence view uses; changing the gap changes the count",
    cuts: [{ label: "1", lt: 2 }, { label: "2", gte: 2, lt: 3 }, { label: "3", gte: 3, lt: 4 }, { label: "4+", gte: 4 }]
  };
}

/**
 * Does this top-level clause constrain the given derived metric — either as a
 * bare leaf, or as an `any` group of buckets of that one metric?
 *
 * The group form matters: clicking two buckets of one metric ORs them into
 * `{any:[...]}`, and a check that only recognised the bare leaf treated that as
 * somebody else's clause, applied it, and collapsed the facet to the two chosen
 * buckets — the disappearing-options bug, back again by another route.
 *
 * eventType must match too, for "lines"/"treatmentSpan": a clause naming a
 * different event type is a different metric that happens to share a name.
 */
function isDerivedClauseFor(c: unknown, metric: string, eventType?: string): boolean {
  const l = c as { kind?: string; metric?: string; eventType?: string; any?: unknown[] };
  const matches = (y: { kind?: string; metric?: string; eventType?: string } | null | undefined) =>
    !!y && y.kind === "derived" && y.metric === metric && (y.eventType || "") === (eventType || "");
  if (!l) return false;
  if (matches(l)) return true;
  return Array.isArray(l.any) && l.any.length > 0 && l.any.every((x) => matches(x as never));
}

async function buildDerivedFacets(
  db: string, study: string, conn: ChConn, set: CohortSet,
  draft?: CohortDef | null,
  ctx?: { oncokbPin?: string | null; profiles?: string[]; gaProfiles?: string[] },
  requested?: DerivedRequest[]
): Promise<DerivedFacet[]> {
  const specs = (requested || []).map(derivedSpec).filter((s): s is DerivedSpec => !!s);
  const out: DerivedFacet[] = [];
  await Promise.all(specs.map(async (spec) => {
    // a derived metric is a patient's (alteredGenes counts genes over all of its samples), as its clause is patient-level
    const per = derivedMetricSql(spec.metric, study, db, { eventType: spec.eventType, lineGap: spec.lineGap });
    const cases = spec.cuts.map((c, i) => {
      const t: string[] = [];
      if (c.gte != null) t.push("v >= " + c.gte);
      if (c.lt != null) t.push("v < " + c.lt);
      return "    " + (t.length ? t.join(" AND ") : "1") + ", " + i;
    }).join(",\n");
    // Disjunctive faceting, as the clinical facets get: a metric already
    // constrained in the draft is counted against the draft MINUS its own
    // clauses. Without this, selecting "2y+ follow-up" re-counts every bucket
    // under that very filter, the other four come back empty, and the zero-count
    // filter below then deletes them — so the options vanish and the selection
    // cannot be widened or changed without clearing it.
    const ownClauses = (draft && Array.isArray(draft.all))
      ? draft.all.filter((c) => isDerivedClauseFor(c, spec.metric, spec.eventType)) : [];
    let gateSet = set, disjunctive = false;
    if (ownClauses.length) {
      disjunctive = true;
      gateSet = cohortSet([study], db, draftWithout(draft!, (c) => isDerivedClauseFor(c, spec.metric, spec.eventType)), oneStudyCtx(study, ctx));
    }
    // a per-patient metric: gated on the owners of the cohort's samples
    const gateCond = inPatients(gateSet);
    const gate = gateCond
      ? "  WHERE pid IN (SELECT pid FROM (" + basePatientsSql(study, db) + gateCond + "))\n"
      : "";
    const sql =
      "SELECT b, count() AS n FROM (\n" +
      "  SELECT pid, multiIf(\n" + cases + ",\n    " + spec.cuts.length + ") AS b\n" +
      "  FROM (\n" + per + "\n  )\n" + gate +
      ")\nGROUP BY b ORDER BY b";
    try {
      const r = await chQuery<ChRow>(sql, conn);
      const byIdx = new Map(r.data.map((x) => [Number(x.b), Number(x.n)]));
      const buckets = spec.cuts.map((c, i) => ({ label: c.label, n: byIdx.get(i) || 0,
        ...(c.gte != null ? { gte: c.gte } : {}), ...(c.lt != null ? { lt: c.lt } : {}) }))
        .filter((b) => b.n > 0);
      const covered = buckets.reduce((s2, b) => s2 + b.n, 0);
      if (covered > 0) out.push({ metric: spec.metric, label: spec.label, unit: spec.unit, note: spec.note,
        covered, buckets, ...(disjunctive ? { disjunctive: true as const } : {}),
        ...(spec.eventType ? { eventType: spec.eventType } : {}), ...(spec.lineGap != null ? { lineGap: spec.lineGap } : {}) });
    } catch { /* a study without the underlying table contributes no facet */ }
  }));
  return specs.map((s2) => out.find((o) => o.metric === s2.metric && (o.eventType || "") === (s2.eventType || "")))
    .filter((x): x is DerivedFacet => !!x);
}

// ---- gene tables ----------------------------------------------------------
/**
 * The Mutated / CNA / SV tables, and the legacy combined gene list, for one or
 * more studies **on a single connection**.
 *
 * WHY A LIST OF STUDIES. Explore over 546 studies ran this block once per
 * study: 13 of its ~17 round trips, ~7,100 queries for one page load, and 137s
 * of wall clock. Both the numerator and the denominator are additive over
 * samples (docs/PERFORMANCE.md §1), so putting the studies in one IN list
 * returns exactly the arithmetic that merging per-study results produces — at
 * ~2.3s of query time for all 546 rather than ~7,100 round trips.
 *
 * Pooled, every selected study contributes its profiled samples to a gene's
 * denominator whether or not the gene is altered in it: a per-study merge would
 * add a study's profiled count only where that study has a row for the gene, and
 * the frequency would come out biased high. Every gene is returned, with no cap
 * on the rows. Pinned by test/denominator.test.ts and npm run check:denominators.
 *
 * Safe because `sample_unique_id` is unique across studies — measured 408,055
 * rows and 408,055 distinct values in sample_derived — so `uniqExact` over a
 * pooled scan still counts each sample exactly once.
 *
 * One study is just the list of length one, which is the ONLY implementation of
 * the panel-aware denominator: there is no second copy to drift.
 */
export async function geneTables({ studies, db, conn, geneSearch, set = NO_SET, driverPin = null }: {
  studies: string[]; db: string; conn: ChConn; geneSearch?: string;
  /** the draft: both tables read here are keyed by sample, so only its samples count */
  set?: CohortSet;
  /** count only the calls OncoKB makes drivers at this pin; the denominator (profiled) is the same either way */
  driverPin?: string | null;
}): Promise<Pick<ExploreResult, "mutatedGenes" | "cnaGenes" | "svGenes" | "geneTotals">> {

  // ---- gene tables: Mutated / CNA / SV, cBioPortal study-view semantics ----
  // Counts are SAMPLES. The denominator is samples profiled for THAT gene in the
  // relevant alteration type:
  //   profiled(gene) = panel-profiled(gene)  +  whole-exome sample count  -  surplus(gene)
  // The WES panel is excluded from the join on purpose: it enumerates ~45k genes,
  // so joining it multiplies every WES sample by that many rows (47.8M for one
  // TCGA study). The portal splits it into a scalar for exactly this reason.
  const geneTable = async (
    variantType: "mutation" | "cna" | "structural_variant",
    alterationType: "MUTATION_EXTENDED" | "COPY_NUMBER_ALTERATION" | "STRUCTURAL_VARIANT"
  ): Promise<{ rows: GeneTableRow[]; total: number }> => {
    const isCna = variantType === "cna";
    const where =
      "WHERE " + genomicStudySql(studies) + "\n" +
      "  AND variant_type = " + sq(variantType) +
      // the portal excludes uncalled mutations: they exist only to show read support
      (variantType === "mutation" ? "\n  AND mutation_status != 'UNCALLED'" : "") +
      (geneSearch ? "\n  AND positionCaseInsensitive(hugo_gene_symbol, " + sq(geneSearch) + ") > 0" : "") +
      (driverPin ? "\n  AND " + driverEventSql(driverPin, "", { db, studies }) : "") +
      inSamples(set);

    const [altered, panelProfiled, wes, distinct, surplus, panelsOf] = await Promise.all([
      chQuery<ChRow>(
        "SELECT hugo_gene_symbol AS g," + (isCna ? " cna_alteration AS cna, any(cna_cytoband) AS cytoband," : "") + "\n" +
        "       uniqExact(sample_unique_id) AS altered, uniqExactIf(sample_unique_id, NOT off_panel) AS on_panel, count() AS events\n" +
        "FROM " + db + ".genomic_event_derived\n" + where + "\n" +
        "GROUP BY g" + (isCna ? ", cna" : "") + "\n" +
        "ORDER BY events DESC, g ASC", conn),
      // Aggregate samples PER PANEL first, then join panels to their genes. The
      // naive sample-level join costs 13s on a 290k-sample study; collapsing to
      // ~100 panel rows first gives the identical answer in ~250ms.
      //
      // DISTINCT SAMPLES, never rows. This table carries one row per (sample,
      // panel, genetic_profile), and a study that publishes two profiles of the
      // same alteration type — a discrete AND a linear CNA profile, which every
      // TCGA study does — lists each sample twice. Counting rows doubled the
      // denominator and so HALVED every CNA frequency: brca_tcga reported MYC
      // amplification at 229/2160 = 10.6% where the truth is 229/1080 = 21.2%.
      // Measured across the database: 101 of 353 studies with CNA panels are
      // affected, 0 of 540 for mutations and 0 of 221 for structural variants.
      chQuery<ChRow>(
        "WITH pc AS (\n" +
        "  SELECT gene_panel_id, uniqExact(sample_unique_id) AS n\n" +
        "  FROM " + db + ".sample_to_gene_panel_derived\n" +
        "  WHERE " + studyIn(studies) + "\n" +
        "    AND alteration_type = " + sq(alterationType) + " AND gene_panel_id != 'WES'" +
        inSamples(set) + "\n" +
        "  GROUP BY gene_panel_id\n" +
        ")\n" +
        // Summing across the panels that carry the gene counts a sample on two
        // DIFFERENT panels (or a panel and whole-exome) once per panel; `surplus`
        // below takes the extra off.
        "SELECT gptg.gene AS g, sum(pc.n) AS n\n" +
        "FROM " + db + ".gene_panel_to_gene_derived gptg\n" +
        "INNER JOIN pc ON pc.gene_panel_id = gptg.gene_panel_id\n" +
        "WHERE gptg.gene_panel_id IN (SELECT gene_panel_id FROM pc)\n" +
        "GROUP BY g", conn),
      // distinct samples for the same reason as the panel counts above
      chQuery<ChRow>(
        "SELECT uniqExact(sample_unique_id) AS n\n" +
        "FROM " + db + ".sample_to_gene_panel_derived\n" +
        "WHERE " + studyIn(studies) + "\n" +
        "  AND alteration_type = " + sq(alterationType) + " AND gene_panel_id = 'WES'" +
        inSamples(set), conn),
      chQuery<ChRow>(
        "SELECT uniqExact(hugo_gene_symbol) AS n FROM " + db + ".genomic_event_derived\n" + where, conn),
      // A sample on several panels for this alteration type is profiled once, as the views count
      // it, never once per panel as the sums above (and cBioPortal's study view) would: per gene,
      // the extra counts of the samples with more than one panel, joined at the sample level over
      // those samples only (nsclc_ctdx_msk_2022: 219 of 2,621, whole-exome beside a panel).
      chQuery<ChRow>(
        "WITH multi AS (\n" +
        "  SELECT sample_unique_id AS s, groupUniqArray(gene_panel_id) AS panels\n" +
        "  FROM " + db + ".sample_to_gene_panel_derived\n" +
        "  WHERE " + studyIn(studies) + "\n" +
        "    AND alteration_type = " + sq(alterationType) + inSamples(set) + "\n" +
        "  GROUP BY s HAVING length(panels) > 1\n" +
        ")\n" +
        "SELECT g, sum(extra) AS n FROM (\n" +
        "  SELECT m.s AS s, gptg.gene AS g, count() + any(m.wes) - 1 AS extra\n" +
        "  FROM (SELECT s, toInt64(has(panels, 'WES')) AS wes, arrayJoin(arrayFilter((x) -> x != 'WES', panels)) AS panel FROM multi) m\n" +
        "  INNER JOIN " + db + ".gene_panel_to_gene_derived gptg ON gptg.gene_panel_id = m.panel\n" +
        "  GROUP BY s, g\n" +
        ") WHERE extra > 0 GROUP BY g", conn),
      // the panels a selected sample holds for this alteration type, by the genes altered here
      chQuery<ChRow>(
        "SELECT gptg.gene AS g, arraySort(groupUniqArray(gptg.gene_panel_id)) AS panels\n" +
        "FROM " + db + ".gene_panel_to_gene_derived gptg\n" +
        "WHERE gptg.gene_panel_id IN (\n" +
        "  SELECT DISTINCT gene_panel_id FROM " + db + ".sample_to_gene_panel_derived\n" +
        "  WHERE " + studyIn(studies) + " AND alteration_type = " + sq(alterationType) + inSamples(set) + "\n" +
        ")\n" +
        "  AND gptg.gene IN (SELECT hugo_gene_symbol FROM " + db + ".genomic_event_derived\n" + where + ")\n" +
        "GROUP BY g", conn),
    ]);

    const panelMap = new Map<string, number>(panelProfiled.data.map((r) => [r.g, Number(r.n)]));
    const wesN = Number(wes.data[0]?.n || 0);
    const surplusOf = new Map<string, number>(surplus.data.map((r) => [r.g, Number(r.n)]));
    const panelsByGene = new Map<string, string[]>(panelsOf.data.map((r) => [r.g, (r.panels as unknown as unknown[]).map(String)]));
    const rows = altered.data.map((r): GeneTableRow => {
      const profiled = (panelMap.get(r.g) || 0) + wesN - (surplusOf.get(r.g) || 0);
      const alt = Number(r.altered), onPanel = Number(r.on_panel);
      return {
        gene: r.g, altered: alt, alteredOnPanel: onPanel, events: Number(r.events), profiled, panels: panelsByGene.get(r.g) || [],
        freqPct: profiled ? Math.round(1000 * onPanel / profiled) / 10 : null,
        ...(isCna ? { cna: Number(r.cna), cytoband: r.cytoband } : {})
      };
    });
  return { rows, total: Number(distinct.data[0]?.n || 0) };
};

const significant = significantGenes(studies, db, conn);
const [mut, cna, sv] = await Promise.all([
  geneTable("mutation", "MUTATION_EXTENDED"),
  geneTable("cna", "COPY_NUMBER_ALTERATION"),
  geneTable("structural_variant", "STRUCTURAL_VARIANT")
]);
const q = await significant;
const mutatedGenes = withQValues("mutated", mut.rows, q.mutsig, q.gistic), cnaGenes = withQValues("cna", cna.rows, q.mutsig, q.gistic), svGenes = sv.rows;
const geneTotals = { mutated: mut.total, cna: cna.total, sv: sv.total };

  return { mutatedGenes, cnaGenes, svGenes, geneTotals };
}

type QValues = { mutsig: Map<string, number>; gistic: Map<string, number> };
const NO_Q: QValues = { mutsig: new Map(), gistic: new Map() };
/** each study's q-values by its import: read once per import (they do not depend on the selection) */
const qValuesByStudy = new Map<string, Promise<QValues>>();

/**
 * One study's MutSig q-values by gene and GISTIC's by gene and call (gene-tables-cases.md QV1-QV4);
 * empty for several studies, as the portal gives none. The tables are optional: an instance
 * without them has none, read from its table list; a lookup that fails is an error, never an empty
 * answer. Kept per study and its import date, so a re-imported study is read again.
 */
async function significantGenes(studies: string[], db: string, conn: ChConn): Promise<QValues> {
  if (studies.length !== 1) return NO_Q;
  const imported = (await chQuery<ChRow>("SELECT toString(import_date) AS d FROM " + db + ".cancer_study WHERE cancer_study_identifier = " + sq(studies[0]), conn)).data[0]?.d;
  const key = conn.id + "|" + db + "|" + studies[0] + "|" + String(imported ?? "");
  const held = studiesChangeWhileRunning() ? undefined : qValuesByStudy.get(key);
  if (held) return held;
  for (const k of qValuesByStudy.keys()) if (k.startsWith(conn.id + "|" + db + "|" + studies[0] + "|")) qValuesByStudy.delete(k);
  const p = readQValues(studies[0], db, conn);
  qValuesByStudy.set(key, p);
  p.catch(() => qValuesByStudy.delete(key));
  return p;
}

async function readQValues(studyId: string, db: string, conn: ChConn): Promise<QValues> {
  const tables = new Set((await chQuery<ChRow>("SELECT name FROM system.tables WHERE database = " + sq(db) +
    " AND name IN ('mut_sig', 'gistic', 'gistic_to_gene')", conn)).data.map((r) => String(r.name)));
  const study = "cs.cancer_study_identifier = " + sq(studyId);
  const [m, g] = await Promise.all([
    tables.has("mut_sig") ? chQuery<ChRow>("SELECT g.hugo_gene_symbol AS g, m.q_value AS q FROM " + db + ".mut_sig m\n" +
      "JOIN " + db + ".gene g ON g.entrez_gene_id = m.entrez_gene_id\n" +
      "JOIN " + db + ".cancer_study cs ON cs.cancer_study_id = m.cancer_study_id WHERE " + study, conn) : { data: [] as ChRow[] },
    tables.has("gistic") && tables.has("gistic_to_gene") ? chQuery<ChRow>("SELECT g.hugo_gene_symbol AS g, gi.amp AS amp, gi.q_value AS q FROM " + db + ".gistic gi\n" +
      "JOIN " + db + ".gistic_to_gene gg ON gg.gistic_roi_id = gi.gistic_roi_id\n" +
      "JOIN " + db + ".gene g ON g.entrez_gene_id = gg.entrez_gene_id\n" +
      "JOIN " + db + ".cancer_study cs ON cs.cancer_study_id = gi.cancer_study_id WHERE " + study, conn) : { data: [] as ChRow[] },
  ]);
  return {
    mutsig: new Map(m.data.map((r) => [String(r.g), Number(r.q)])),
    gistic: gisticQValues(g.data.map((r) => ({ gene: String(r.g), amp: Number(r.amp) === 1, q: Number(r.q) }))),
  };
}

// ---- per-gene alteration facets ------------------------------------------
/**
 * The portal's per-gene charts — "EGFR: Somatic mutations: Mutated vs Not
 * Mutated" and "EGFR: Copy-number alterations" — as facets you can filter on.
 *
 * WHY THEY EARN THEIR PLACE. Every other view of a gene here reports a ratio:
 * altered over profiled. A ratio cannot show what it left out. These name the
 * three states a sample can actually be in, and the third one is the point:
 *
 *   altered       the gene is called in it, by an assay covering the gene
 *   unaltered     profiled for this gene, and not called
 *   not profiled  never run on a panel covering it
 *
 * The last is not wild-type and must never be pooled with it. In genie_public,
 * thousands of samples sit on panels that omit EGFR and tens of thousands on
 * panels that omit FAT1 — a "wild-type" slice that swallowed them would be wrong
 * by that much.
 *
 * COUNTED IN SAMPLES, as the gene tables on the same page are, because that is
 * the unit a click filters in: the `profiled` and OQL clauses a state adds select
 * samples, so each state's number is what its click selects.
 *
 * `profiled` resolves through the same panel tables as the gene-table
 * denominator, WES as a separate term for the same reason (it enumerates ~45k
 * genes; joining it multiplied one TCGA study to 47.8M rows).
 */
/** OQL calls that are copy-number levels; any other call is read as a mutation's */
const OQL_CNA_CALL = /^(AMP|HOMDEL|GAIN|HETLOSS)(_DRIVER)?$/i;

/**
 * Does this top-level clause constrain the given gene's chart of this type, as that chart itself
 * would have added it? A chart is counted without its own filter, and only its own: a click on the
 * copy-number chart still narrows the gene's mutation chart.
 *
 * Matched narrowly on purpose: a `profiled` leaf naming the gene (of this data type, or naming a
 * profile, which is either chart's), a `genomicData` leaf on the discrete copy-number profile listing
 * levels (the copy-number chart's own; one with a range was typed, not clicked), or an OQL leaf whose
 * query is exactly that one gene — its calls all copy-number levels for the copy-number chart, all
 * other calls for the mutation chart, a mix or none for both — either of them possibly negated. A
 * merged multi-gene OQL clause ("EGFR: MUT; KRAS: MUT") does NOT match and stays applied — dropping
 * it would quietly relax somebody else's constraint.
 */
function isGeneClauseFor(c: unknown, gene: string, type: "MUTATION" | "CNA"): boolean {
  const leaf = (x: unknown): boolean => {
    const l = x as { kind?: string; gene?: string; q?: string; type?: string; profileType?: string; range?: unknown };
    if (!l) return false;
    const ofGene = String(l.gene || "").toUpperCase() === gene;
    if (l.kind === "profiled") return ofGene && (l.type == null || String(l.type).toUpperCase() === type);
    if (l.kind === "genomicData") return ofGene && type === "CNA" && l.profileType === DISCRETE_CNA_PROFILE && l.range == null;
    if (l.kind === "oql") {
      const m = /^\s*([A-Za-z0-9.-]+)\s*:([^;]*)$/.exec(String(l.q || ""));
      if (!m || m[1].toUpperCase() !== gene) return false;
      const calls = m[2].trim().split(/\s+/).filter(Boolean);
      const cna = calls.filter((t) => OQL_CNA_CALL.test(t)).length;
      if (!calls.length || (cna > 0 && cna < calls.length)) return true;
      return (cna === calls.length) === (type === "CNA");
    }
    return false;
  };
  const c2 = c as { not?: unknown };
  return leaf(c) || (!!c2 && leaf(c2.not));
}

async function geneStateFacets(opts: {
  genes: string[]; study: string; db: string; conn: ChConn;
  /** the draft; `total` is its size in samples */
  set: CohortSet; total: number;
  draft?: CohortDef | null;
  ctx?: { oncokbPin?: string | null; profiles?: string[]; gaProfiles?: string[] };
  /** count only OncoKB drivers at this pin: the altered states are driver calls, and the unaltered state holds every profiled sample without one */
  driverPin?: string | null;
}): Promise<GeneStateFacet[]> {
  const { study, db, conn, total, draft } = opts;
  const driver = opts.driverPin ? " AND " + driverEventSql(opts.driverPin, "", { db, studies: [study] }) : "";
  const genes = [...new Set(opts.genes.map((g) => String(g).toUpperCase().trim()))]
    .filter((g) => /^[A-Z0-9][A-Z0-9.-]{0,19}$/.test(g)).slice(0, GENE_FACET_LIMIT);
  if (!genes.length) return [];

  /**
   * "Was this sample run on an assay covering this gene?" — as a predicate to
   * embed, not a subquery that projects ids.
   *
   * Two reasons for that shape. It is the idiom the gene tables' panel counts
   * use, and a standalone `SELECT DISTINCT
   * sample_unique_id` trips test/boundary.test.ts, which forbids any explore
   * query from projecting a bare identifier outside an aggregate. That guard
   * cannot tell a subquery from a result set, and loosening it to admit this one
   * would be how it stops catching the thing it exists for.
   *
   * An earlier version aliased the panel join and textually rewrote the draft
   * predicate to match, which produced `sd.sd.patient_unique_id` and a 400 on
   * every drafted request. Nothing is rewritten here.
   */
  /**
   * DISJUNCTIVE FACETING, the same rule the clinical and derived facets follow.
   * A gene already constrained in the draft is counted against the draft MINUS
   * its own clauses — otherwise clicking "Mutated" leaves the facet reading
   * 100% mutated and 0 everywhere else, and there is no way to see the
   * alternatives or widen the choice. That is the disappearing-options bug, and
   * it arrives by default unless this is done.
   */
  const condFor = (gene: string, type: "MUTATION" | "CNA"): string | null => {
    if (!draft || !Array.isArray(draft.all) || !draft.all.length) return null;
    const rest = draftWithout(draft, (c) => isGeneClauseFor(c, gene, type));
    if (rest.all!.length === draft.all.length) return null;       // nothing of this gene's: use opts.set
    return inSamples(cohortSet([study], db, rest, oneStudyCtx(study, opts.ctx)));   // "" when only this gene's
  };

  /**
   * The cohort size under a given predicate. `notProfiled` is total minus
   * profiled, so the two MUST be counted under the same one — a base carried
   * over from the full draft while the states were counted without this gene's
   * clauses would make the slice a difference of two different cohorts.
   */
  const baseTotal = async (c: string): Promise<number> => Number((await chQuery<ChRow>(
    "SELECT uniqExact(sample_unique_id) AS n FROM " + db + ".sample_derived\n" +
    "WHERE cancer_study_identifier = " + sq(study) + c, conn)).data[0]?.n || 0);

  const panelPred = (gene: string, alterationType: string) =>
    "\n  AND sample_unique_id IN (SELECT sample_unique_id FROM " + db + ".sample_to_gene_panel_derived\n" +
    "    WHERE cancer_study_identifier = " + sq(study) + " AND alteration_type = " + sq(alterationType) + "\n" +
    "      AND (gene_panel_id = 'WES' OR gene_panel_id IN (\n" +
    "        SELECT gene_panel_id FROM " + db + ".gene_panel_to_gene_derived WHERE gene = " + sq(gene) + ")))";

  /** samples profiled for this gene, under `c` */
  const profiledOf = (gene: string, alterationType: string, c: string) =>
    "SELECT uniqExact(sample_unique_id) AS n\n" +
    "FROM " + db + ".sample_derived\n" +
    "WHERE cancer_study_identifier = " + sq(study) + panelPred(gene, alterationType) + c;

  /** a chart's cohort: the draft without the chart's own clauses, and its size */
  const baseOf = async (gene: string, type: "MUTATION" | "CNA") => {
    const own = condFor(gene, type);
    if (own === null) return { cond: inSamples(opts.set), total };
    return { cond: own, total: await baseTotal(own) };
  };
  const resolved = await Promise.all(genes.map(async (gene) => {
    const [mut, cna] = await Promise.all([baseOf(gene, "MUTATION"), baseOf(gene, "CNA")]);
    return { gene, mut, cna };
  }));

  const out = await Promise.all(resolved.flatMap(({ gene, mut, cna }) => [
    // mutations: altered / unaltered / not profiled
    (async (): Promise<GeneStateFacet> => {
      const { cond, total } = mut;
      const [prof, alt] = await Promise.all([
        chQuery<ChRow>(profiledOf(gene, "MUTATION_EXTENDED", cond), conn),
        chQuery<ChRow>(
          // The call must come from a sample the assay actually covered.
          // Counting altered cases independently and clamping to the profiled
          // total put EGFR-mutant cases on no EGFR-covering panel into both
          // the mutated and the not-profiled slice: the states still summed to
          // the cohort, and were still wrong. `all_altered` is kept only to
          // report that contradiction rather than bury it.
          "SELECT uniqExact(sample_unique_id) AS all_altered,\n" +
          "       uniqExactIf(sample_unique_id, sample_unique_id IN (\n" +
          "         SELECT sample_unique_id FROM " + db + ".sample_to_gene_panel_derived\n" +
          "         WHERE cancer_study_identifier = " + sq(study) + " AND alteration_type = 'MUTATION_EXTENDED'\n" +
          "           AND (gene_panel_id = 'WES' OR gene_panel_id IN (\n" +
          "             SELECT gene_panel_id FROM " + db + ".gene_panel_to_gene_derived WHERE gene = " + sq(gene) + ")))) AS in_panel\n" +
          "FROM " + db + ".genomic_event_derived\n" +
          "WHERE " + genomicStudySql(study) + " AND variant_type = 'mutation'\n" +
          "  AND mutation_status != 'UNCALLED' AND hugo_gene_symbol = " + sq(gene) + driver + cond, conn)
      ]);
      const profiled = Number(prof.data[0]?.n || 0);
      const altered = Number(alt.data[0]?.in_panel || 0);
      const orphan = Math.max(0, Number(alt.data[0]?.all_altered || 0) - altered);
      return {
        gene, type: "MUTATION", per: "sample", total, profiled,
        ...(orphan ? { alteredUnprofiled: orphan } : {}),
        states: [
          { state: "altered", label: geneStateLabel("MUTATION", "altered", !!driver), n: altered },
          { state: "unaltered", label: geneStateLabel("MUTATION", "unaltered", !!driver), n: Math.max(0, profiled - altered) },
          { state: "notProfiled", label: geneStateLabel("MUTATION", "notProfiled", !!driver), n: Math.max(0, total - profiled) }
        ]
      };
    })(),
    // CNA, every alteration: the levels of the discrete profile, as the portal's chart counts them
    !driver ? (async (): Promise<GeneStateFacet> => {
      const { cond, total } = cna;
      const from = "FROM " + db + ".genetic_alteration_derived\n" +
        "WHERE cancer_study_identifier = " + sq(study) + " AND hugo_gene_symbol = " + sq(gene) + "\n" +
        "  AND profile_type = " + discreteCnaProfileSql(study, db) + "\n" +
        "  AND alteration_value IN (" + CNA_LEVELS.map((l) => sq(String(l.value))).join(", ") + ")" + cond;
      const levels = await chQuery<ChRow>("SELECT alteration_value AS v, uniqExact(sample_unique_id) AS n\n" + from + "\nGROUP BY v", conn);
      const counts = CNA_LEVELS.map((l) => Number(levels.data.find((r) => String(r.v) === String(l.value))?.n || 0));
      // a sample holds one value per gene in the profile, so the levels partition the samples with one
      const profiled = counts.reduce((a, n) => a + n, 0);
      return {
        gene, type: "CNA", per: "sample", total, profiled,
        states: [
          ...CNA_LEVELS.map((l, i) => ({ state: l.state, label: l.label, n: counts[i] })),
          { state: "notProfiled" as const, label: geneStateLabel("CNA", "notProfiled", false), n: Math.max(0, total - profiled) }
        ]
      };
    })() :
    // CNA, OncoKB drivers only: amplified / deleted / no driver call / not profiled
    (async (): Promise<GeneStateFacet> => {
      const { cond, total } = cna;
      const [prof, calls, anyCall] = await Promise.all([
        chQuery<ChRow>(profiledOf(gene, "COPY_NUMBER_ALTERATION", cond), conn),
        chQuery<ChRow>(
          "SELECT cna_alteration AS c, uniqExact(sample_unique_id) AS n\n" +
          "FROM " + db + ".genomic_event_derived\n" +
          "WHERE " + genomicStudySql(study) + " AND variant_type = 'cna'\n" +
          "  AND abs(cna_alteration) >= 2 AND hugo_gene_symbol = " + sq(gene) + driver +
          panelPred(gene, "COPY_NUMBER_ALTERATION") + cond + "\n" +
          "GROUP BY c", conn),
        // The UNION of the two calls, asked for directly. Diploid cannot be
        // profiled minus amp minus del: a case called both amplified and
        // deleted is in both counts, and subtracting both removes it twice.
        // EGFR in genie_public had exactly one such patient, which is how this
        // was caught — the facet said 152,241 and the click selected 152,242.
        chQuery<ChRow>(
          "SELECT uniqExact(sample_unique_id) AS n FROM " + db + ".genomic_event_derived\n" +
          "WHERE " + genomicStudySql(study) + " AND variant_type = 'cna'\n" +
          "  AND abs(cna_alteration) >= 2 AND hugo_gene_symbol = " + sq(gene) + driver +
          panelPred(gene, "COPY_NUMBER_ALTERATION") + cond, conn)
      ]);
      const profiled = Number(prof.data[0]?.n || 0);
      const amp = Number(calls.data.find((r) => Number(r.c) === 2)?.n || 0);
      const del = Number(calls.data.find((r) => Number(r.c) === -2)?.n || 0);
      const anyAltered = Number(anyCall.data[0]?.n || 0);
      // Amplified and Deleted can OVERLAP (a sample with both calls for the gene),
      // so these four states are a list of selectable conditions and not a
      // partition — the counts can sum past the cohort by the overlap. Reported
      // rather than hidden, since a reader adding them up deserves to know why
      // they do not reconcile.
      const overlap = Math.max(0, amp + del - anyAltered);
      return {
        gene, type: "CNA", per: "sample", total, profiled,
        ...(overlap ? { overlap } : {}),
        states: [
          { state: "amp", label: geneStateLabel("CNA", "amp", true), n: amp },
          { state: "del", label: geneStateLabel("CNA", "del", true), n: del },
          { state: "unaltered", label: geneStateLabel("CNA", "unaltered", true), n: Math.max(0, profiled - anyAltered) },
          { state: "notProfiled", label: geneStateLabel("CNA", "notProfiled", true), n: Math.max(0, total - profiled) }
        ]
      };
    })()
  ]));
  return out.filter((f) => f.profiled > 0 || f.total > 0);
}

// ---- federated explore: several studies at once ---------------------------
// Runs buildExplore per study and merges by name — counts are summed with the
// project-wide policy: patient overlap across studies is NOT deduplicated and
// clinical vocabularies are NOT harmonized (merging by attribute name is the
// whole harmonization). Numeric medians are patient-weighted approximations;
// min/max are exact. An attribute classified differently across studies takes
// the kind of the study with the most patients for it.
export interface ExploreFederatedArgs {
  studies: string[]; draft?: CohortDef | null; oncokbPin?: string | null;
  profilesByStudy: Map<string, { profiles: string[]; gaProfiles: string[] }>;
  connByStudy?: Map<string, ChConn>; geneSearch?: string; attributes?: string[]; geneCharts?: string[];
  derived?: DerivedRequest[];
  /** count only OncoKB drivers in the gene tables and gene charts */
  drivers?: boolean;
  /** each numeric chart's bins as its menu sets them, by attribute */
  bins?: Record<string, BinSettings>;
}

/** One context for the whole federated request, so pass 2 can still see pass 1's cohorts. */
export function buildExploreFederated(args: ExploreFederatedArgs): Promise<ExploreResult> {
  const held = args.studies.map((s) => ({ study: s, db: (args.connByStudy?.get(s) || PRIMARY).db }));
  return ensureChContext(async () => {
    assertExploredAlone(held);
    return withSampleLevel(await conflictingLevels(args.studies, args.connByStudy), async () => withholdExplore(await buildExploreFederatedInner(args), held));
  });
}

/**
 * The attributes stored per patient in some of these studies and per sample in others: the portal
 * charts such an attribute once, counted per sample, a patient's value for each of its samples
 * (STS-MD-5). Read from every connection's attribute metadata.
 */
export async function conflictingLevels(studies: string[], connByStudy?: Map<string, ChConn>): Promise<string[]> {
  if (studies.length < 2) return [];
  const levels = new Map<string, Set<string>>();
  await Promise.all(byConnection(studies, connByStudy).map(async (g) => {
    const r = await chQuery<ChRow>("SELECT cam.attr_id AS a, groupUniqArray(lower(toString(cam.patient_attribute))) AS lv\n" +
      "FROM " + clinicalMetaTable(g.conn.db) + " cam\n" +
      "JOIN " + g.conn.db + ".cancer_study cs ON cs.cancer_study_id = cam.cancer_study_id\n" +
      "WHERE cs.cancer_study_identifier IN (" + g.studies.map(sq).join(", ") + ")\nGROUP BY a", g.conn);
    for (const x of r.data) {
      const set = levels.get(String(x.a)) || new Set<string>();
      for (const v of (x.lv as unknown as string[] | undefined) || []) set.add(["1", "true"].includes(v) ? "patient" : "sample");
      levels.set(String(x.a), set);
    }
  }));
  return [...levels].filter(([, l]) => l.size > 1).map(([a]) => a).sort();
}

async function buildExploreFederatedInner({ studies, draft, oncokbPin, profilesByStudy, connByStudy, geneSearch, attributes, geneCharts, derived, drivers, bins: binSettings }: ExploreFederatedArgs): Promise<ExploreResult> {
  const driverPin = driversPin(drivers, oncokbPin);
  // Every query below runs once per CONNECTION over all its studies, not once per study
  // (docs/PERFORMANCE.md §3b): the counts are additive over study-qualified ids, so a pooled count
  // is the per-study sum — and, for the gene tables, a better one, since no study's denominator is
  // lost to its own top-N cut. Studies on another instance get their own pass; a remote peer is
  // asked separately by the route.
  const groups = byConnection(studies, connByStudy);
  // A draft is resolved once per study up front: the pooled passes read every study's cohort, and
  // each study's own pass (disjunctive values, derived facets) reuses it.
  const resolvedByStudy = new Map<string, Awaited<ReturnType<typeof resolveCohort>>>();
  // Filtered: one scan per connection counts every chart, and its bit m is each study's cohort.
  const scans = new Map<ConnGroup, Scan | null>();
  const filtered = !!(draft && Array.isArray(draft.all) && draft.all.length);
  if (filtered) await Promise.all(groups.map(async (g) => { scans.set(g, await scanDraft(g, draft!, { oncokbPin, profilesByStudy })); }));
  const scanOf = (s: string) => scans.get(groups.find((g) => g.studies.includes(s))!) ?? null;
  if (filtered) await Promise.all(studies.map(async (s) => {
    const conn = connByStudy?.get(s) || PRIMARY;
    const fromScan = scanOf(s) && resolvedFromRows(s, scanOf(s)!.cohort.get(s) || []);
    if (fromScan) { resolvedByStudy.set(s, fromScan); return; }
    const dsql = compileCohortDef(draft!, { oncokbPin, ...(profilesByStudy.get(s) || {}), study: s, db: conn.db });
    resolvedByStudy.set(s, await resolveCohort(s, conn.db, dsql, conn));
  }));
  // The pooled queries read the draft as ONE uploaded table per connection of study-qualified
  // ids, not a UNION over every study's own table: at 551 studies that union, and the 551 tables
  // uploaded with each statement, made every pooled query 2-5x slower than without a draft.
  const setOf = new Map<ConnGroup, CohortSet>(groups.map((g) => [g, pooledCohortSet(g, resolvedByStudy, draft, { oncokbPin, profilesByStudy })]));

  // Pass 1: each study's facets from the pooled facet queries, WITHOUT histograms — each study's
  // own quartiles would give it different bin edges, and bars over different ranges cannot be
  // summed — beside the pooled gene tables.
  const prefetched = new Map<string, Prefetched>();
  const prefetchP = Promise.all(groups.map(async (g) => {
    const m = await prefetchFacets({ studies: g.studies, db: g.conn.db, conn: g.conn, attributes, set: setOf.get(g)!,
      scan: scans.get(g), drafted: draftedClinical(draft).map((d) => d.attr),
      // Pooled only where the rest of the draft is empty — the common case, a single clicked
      // attribute. Otherwise the rest is each study's compiled definition, and one statement
      // evaluating all of them measured slower than a query per study in parallel (§3c).
      disjunctive: draftedClinical(draft).filter((d) => !d.rest.all?.length).map(({ attr }) => ({ attr, set: NO_SET })) });
    for (const [st, p] of m) prefetched.set(st, p);
  }));
  const basesP = filtered && groups.every((g) => scans.get(g)) ? mergedBases(groups.map((g) => scans.get(g)!))
    : draftedBases(draftedClinical(draft), groups, { oncokbPin, profilesByStudy });
  const partsP = prefetchP.then(() => Promise.all(studies.map(s =>
    buildExplore({ study: s, draft, oncokbPin, geneSearch, skipBins: true, skipGenes: true, attributes, geneCharts, derived, drivers,
      conn: connByStudy?.get(s) || PRIMARY, ...(profilesByStudy.get(s) || {}), resolved: resolvedByStudy.get(s), prefetched: prefetched.get(s) }))));
  // Pass 2: every numeric facet binned once over the values of every study, pooled, as the
  // portal bins a multi-study selection. It needs the studies' facets, not the gene tables, so it
  // runs beside them rather than after.
  const binsP = partsP.then(async (parts) => {
    const facets = mergeExplore(parts, !!draft);
    const numFacets = facets.clinical.filter((c): c is Extract<ClinicalFacet, { kind: "num" }> => c.kind === "num");
    await fillHistograms({ facets: numFacets, cohort: facets.totals || { patients: 0, samples: 0 },
      groups: groups.map((g) => ({ ...g, set: setOf.get(g)!, scan: scans.get(g) })), draft, ctx: { oncokbPin, profilesByStudy }, bases: await basesP,
      settings: binSettings });
    return new Map(numFacets.filter((f) => f.bins).map((f) => [f.per + "|" + f.attribute, { bins: f.bins!, naCount: f.naCount, disjunctive: f.disjunctive }]));
  });
  const [parts, geneParts, bins] = await Promise.all([
    partsP,
    Promise.all(groups.map(async (grp) => {
      const { conn, studies: ss } = grp;
      const g = await geneTables({ studies: ss, db: conn.db, conn, geneSearch, set: setOf.get(grp)!, driverPin });
      // A gene-only participant. It names no study and holds no patients or
      // facets, so every other field merges as a zero and it adds nothing to
      // the study breakdown. Feeding it through the SAME mergeExplore as the
      // per-study parts is the point: the rule for summing altered and profiled
      // before dividing then has exactly one implementation, whether the parts
      // came from studies, from connections, or from a remote peer.
      return { study: "", studies: [], draftCount: null, clinical: [], events: [],
        caseLists: [], profiles: [], gaProfiles: [], stats: { ms: 0 }, ...g } as ExploreResult;
    })),
    binsP,
  ]);
  const merged = mergeExplore([...parts, ...geneParts], !!draft);
  if (driverPin) merged.drivers = driverPin;
  const bases = await basesP;
  for (const f of merged.clinical) if (f.kind === "cat" && f.disjunctive) f.na = baseNa(bases.get(f.attribute), f.per);
  for (const f of merged.clinical) {
    const b = f.kind === "num" ? bins.get(f.per + "|" + f.attribute) : undefined;
    if (b && f.kind === "num") { f.bins = b.bins; f.naCount = b.naCount; if (b.disjunctive) f.disjunctive = true; }
  }
  return merged;
}

type ConnGroup = { conn: ChConn; studies: string[] };
/** The studies grouped by the connection (and database) that holds them, in first-seen order. */
function byConnection(studies: string[], connByStudy?: Map<string, ChConn>): ConnGroup[] {
  const groups = new Map<string, ConnGroup>();
  for (const s of studies) {
    const conn = connByStudy?.get(s) || PRIMARY;
    const k = conn.id + "|" + conn.db;
    if (!groups.has(k)) groups.set(k, { conn, studies: [] });
    groups.get(k)!.studies.push(s);
  }
  return [...groups.values()];
}

/**
 * Histograms for `facets`, laid out by cBioPortal's binner (lib/data-binner.ts) over every value the
 * cohort holds in every group's studies, pooled as the portal pools a multi-study selection: one
 * query per connection returns each recorded value with how many samples (or patients) hold it.
 * `cohort` is everyone the counts are drawn from, so a facet's NA bar is the rest of it.
 *
 * A facet the draft filters on is drawn without its own clauses (draftedClinical, the portal's
 * own-filter exclusion, STS-STM-2): its values are counted over the rest of the draft, and its NA
 * against that cohort's size, so its other bars stay on screen to be added to the selection.
 */
async function fillHistograms(opts: {
  facets: Extract<ClinicalFacet, { kind: "num" }>[];
  groups: (ConnGroup & { set: CohortSet; scan?: Scan | null })[];
  cohort: { patients: number; samples: number };
  draft?: CohortDef | null;
  ctx?: DefCtx;
  /** each filtered attribute's cohort without its own clauses (draftedBases) */
  bases?: Map<string, DraftedBase>;
  settings?: Record<string, BinSettings>;
}): Promise<void> {
  const { facets, groups, cohort } = opts;
  if (!facets.length) return;
  const set = (f: { attribute: string }) => chartBinSettings(opts.settings, f.attribute);
  if (opts.draft?.all?.length && groups.length && groups.every((g) => g.scan)) return fillFromScans(opts as Parameters<typeof fillFromScans>[0]);
  const filtered = !!opts.draft?.all?.length;
  const own = new Map(draftedClinical(opts.draft).map((d) => [d.attr, d.rest]));
  const free = facets.filter((f) => !own.has(f.attribute));
  const key = (f: { per: string; attribute: string }) => f.per + "|" + f.attribute;
  // The bars are laid out over the whole study, unfiltered, and only counted over the selection
  // (the portal's STATIC bins): a filter elsewhere never moves them. Unfiltered, the two are one.
  const layoutP = filtered
    ? Promise.all(groups.map((g) => numericValueCounts({ facets, studies: g.studies, db: g.conn.db, conn: g.conn, set: NO_SET })))
    : null;
  const bin = async (fs: typeof facets, lists: Map<string, BinInput[]>[], base: (f: (typeof facets)[number]) => number) => {
    const layout = await layoutP;
    for (const f of fs) {
      const values = lists.flatMap((m) => m.get(key(f)) || []);
      f.bins = layout ? recountBins(dataBins(layout.flatMap((m) => m.get(key(f)) || []), f.attribute, set(f)), values) : dataBins(values, f.attribute, set(f));
      const counted = values.reduce((n, v) => n + v.count, 0);
      f.naCount = Math.max(0, base(f) - counted);
    }
  };
  await Promise.all([
    free.length ? Promise.all(groups.map((g) => numericValueCounts({ facets: free, studies: g.studies, db: g.conn.db, conn: g.conn, set: g.set })))
      .then((lists) => bin(free, lists, (f) => f.per === "sample" ? cohort.samples : cohort.patients)) : null,
    ...[...own].map(async ([attr, rest]) => {
      const mine = facets.filter((f) => f.attribute === attr);
      if (!mine.length) return;
      const lists = await Promise.all(groups.map((g) => numericValueCounts({ facets: mine, studies: g.studies, db: g.conn.db, conn: g.conn,
        set: cohortSet(g.studies, g.conn.db, rest, opts.ctx || {}) })));
      const b = opts.bases?.get(attr) ?? await draftedBase(attr, rest, groups, opts.ctx || {});
      await bin(mine, lists, (f) => f.per === "sample" ? b.samples : b.patients);
      for (const f of mine) {
        f.disjunctive = true;
        const s = valueSummary(lists.flatMap((m) => m.get(key(f)) || []));
        if (s) Object.assign(f, s);
      }
    }),
  ]);
}

/** fillHistograms from the single scan: every chart's values at its own bit, laid out over the unfiltered ones, in one statement per connection */
async function fillFromScans(opts: {
  facets: Extract<ClinicalFacet, { kind: "num" }>[];
  groups: (ConnGroup & { scan: Scan })[];
  cohort: { patients: number; samples: number };
  draft: CohortDef;
  bases?: Map<string, DraftedBase>;
  settings?: Record<string, BinSettings>;
}): Promise<void> {
  const { facets, groups, cohort } = opts;
  const own = new Set(draftedClinical(opts.draft).map((d) => d.attr));
  const scans = await Promise.all(groups.map((g) => g.scan.numeric(facets)));
  const bases = opts.bases ?? await mergedBases(groups.map((g) => g.scan));
  const key = (f: { per: string; attribute: string }) => f.per + "|" + f.attribute;
  for (const f of facets) {
    const values = scans.flatMap((x) => x.sel.get(key(f)) || []);
    f.bins = recountBins(dataBins(scans.flatMap((x) => x.all.get(key(f)) || []), f.attribute, chartBinSettings(opts.settings, f.attribute)), values);
    const counted = values.reduce((n, v) => n + v.count, 0);
    const b = own.has(f.attribute) ? bases.get(f.attribute) : undefined;
    f.naCount = Math.max(0, (f.per === "sample" ? (b ?? cohort).samples : (b ?? cohort).patients) - counted);
    if (own.has(f.attribute)) {
      f.disjunctive = true;
      const s = valueSummary(values);
      if (s) Object.assign(f, s);
    }
  }
}

/** every connection's scan bases, summed */
async function mergedBases(scans: Scan[]): Promise<Map<string, DraftedBase>> {
  const out = new Map<string, DraftedBase>();
  for (const m of await Promise.all(scans.map((x) => x.bases()))) for (const [a, b] of m) {
    const c = out.get(a);
    out.set(a, c ? { patients: c.patients + b.patients, samples: c.samples + b.samples,
      covered: { patient: c.covered.patient + b.covered.patient, sample: c.covered.sample + b.covered.sample } } : b);
  }
  return out;
}

/**
 * A filtered attribute's cohort without its own clauses: how many patients and samples it holds,
 * and how many of each level have a value of the attribute. The NA of a chart freed of its own
 * filter is the difference (STS-STM-1: cases in a study without the attribute are NA too).
 */
type DraftedBase = { patients: number; samples: number; covered: { patient: number; sample: number } };
/** a chart's NA at its level, from its attribute's base; undefined without one */
const baseNa = (b: DraftedBase | undefined, per: "patient" | "sample"): number | undefined =>
  b ? Math.max(0, (per === "sample" ? b.samples : b.patients) - b.covered[per]) : undefined;

/** every filtered attribute's DraftedBase over these connections' studies, side by side */
async function draftedBases(drafted: { attr: string; rest: CohortDef }[], groups: ConnGroup[], ctx: DefCtx): Promise<Map<string, DraftedBase>> {
  const out = await Promise.all(drafted.map(async ({ attr, rest }) => [attr, await draftedBase(attr, rest, groups, ctx)] as const));
  return new Map(out);
}

async function draftedBase(attr: string, rest: CohortDef, groups: ConnGroup[], ctx: DefCtx): Promise<DraftedBase> {
  const parts = await Promise.all(groups.map(async (g) => {
    const set = cohortSet(g.studies, g.conn.db, rest, ctx);
    const [size, cov] = await Promise.all([
      cohortSize(g.studies, g.conn.db, g.conn, set),
      chQuery<ChRow>(
        "SELECT type, uniqExact(if(type = 'sample', sample_unique_id, patient_unique_id)) AS n\n" +
        "FROM " + clinicalTable(g.conn.db, [attr]) + "\n" +
        "WHERE " + studyIn(g.studies) + " AND attribute_name = " + sq(attr) + " AND attribute_value != ''" +
        inClinical(set, ownersIn(g.conn.db, g.studies)) + "\nGROUP BY type", g.conn),
    ]);
    const covered = { patient: 0, sample: 0 };
    for (const r of cov.data) if (r.type === "patient" || r.type === "sample") covered[r.type as "patient" | "sample"] = Number(r.n);
    return { ...size, covered };
  }));
  return parts.reduce((a, b) => ({ patients: a.patients + b.patients, samples: a.samples + b.samples,
    covered: { patient: a.covered.patient + b.covered.patient, sample: a.covered.sample + b.covered.sample } }),
  { patients: 0, samples: 0, covered: { patient: 0, sample: 0 } });
}

/**
 * The range and median of counted values, as the facet query takes them (`quantileExact(0.5)`:
 * the value at position ⌊n/2⌋ of the sorted values); null with no number among them.
 */
function valueSummary(values: BinInput[]): { min: number; max: number; median: number } | null {
  const nums = values.filter((v) => v.value.trim() !== "" && Number.isFinite(Number(v.value)) && v.count > 0)
    .map((v) => ({ x: Number(v.value), n: v.count })).sort((a, b) => a.x - b.x);
  const n = nums.reduce((t, v) => t + v.n, 0);
  if (!n) return null;
  let at = Math.floor(n / 2), median = nums[nums.length - 1].x;
  for (const v of nums) { if (at < v.n) { median = v.x; break; } at -= v.n; }
  return { min: nums[0].x, max: nums[nums.length - 1].x, median };
}

/**
 * The single scan (docs/spikes/explore-filter-parity.md, variant C3): what every chart of a filtered
 * page is counted against, from one pass over the draft per connection instead of a query per
 * filtered chart.
 *
 * Each filtered clinical attribute j owns its top-level clauses F_j (draftedClinical); the rest of
 * the draft is B. One statement gives every sample a mask: bit j set when it passes B and every F
 * but F_j (the cohort chart j is counted against), bit m when it passes them all (the draft). Only
 * samples with some bit set come back. A patient's mask is the OR of its samples' (a patient row
 * counts for a cohort holding one of its samples), and both go up as one external table, which
 * every count then joins: a chart's values at its own bit (`uniqExactIf`), a numeric chart's
 * values at its bit and unfiltered, each filtered attribute's cohort size and coverage. Exact
 * (each bit is the cohort the per-chart query would compile); null past the external-table bound
 * or with no request context, and the caller counts chart by chart as before.
 */
interface Scan {
  /** the draft's (pid, sid) rows per study: the samples with bit m */
  cohort: Map<string, [string, string][]>;
  /** value lists as valueCounts returns them (by study), each attribute counted at its own bit */
  values(attrs: string[]): Promise<Map<string, ChRow[]>>;
  /** numeric facets' values at their own bit (`sel`) and unfiltered (`all`), keyed "per|attribute" */
  numeric(facets: { per: string; attribute: string }[]): Promise<{ sel: Map<string, BinInput[]>; all: Map<string, BinInput[]> }>;
  /** each filtered attribute's cohort without its own clauses (DraftedBase) */
  bases(): Promise<Map<string, DraftedBase>>;
}
/** at most this many filtered attributes get a bit of their own (a mask is a UInt64) */
const SCAN_MAX_ATTRS = 60;
/**
 * The scan is used from this many filter groups (each filtered attribute, plus the rest of the
 * draft when there is any). Below it, most of the study passes all filters but one, so the masks
 * shipped are nearly the whole study and counting chart by chart is quicker. Measured in process,
 * medians of 5 (msk_chord_2024 / coadread, ms, chart by chart → scan): 1 group 716 → 1,060 /
 * 197 → 234; 2 groups 709 → 835 / 226 → 194; 3 groups 1,163 → 844 / 314 → 216; 4 groups
 * 1,016 → 739 / 334 → 255.
 */
const SCAN_MIN_GROUPS = 3;

async function scanDraft(g: ConnGroup, draft: CohortDef, ctx: DefCtx): Promise<Scan | null> {
  const drafted = draftedClinical(draft);
  // EXPLORE_SCAN=off counts chart by chart, for comparing the two (docs/ENVIRONMENT.md)
  // an aggregate-only study's draft is counted as one compiled cohort, which carries its minimum: the scan combines smaller parts itself
  if (g.studies.some((s) => isAggregateOnly(s, g.conn.db))) return null;
  if (process.env.EXPLORE_SCAN === "off" || drafted.length > SCAN_MAX_ATTRS || !inChContext()) return null;
  const { conn, studies } = g, db = conn.db;
  const m = drafted.length;
  const own = new Set(drafted.map((d) => d.attr));
  const base = draftWithout(draft, (c) => { const a = clinicalClauseAttr(c); return !!a && own.has(a); });
  if (m + (base.all?.length ? 1 : 0) < SCAN_MIN_GROUPS && process.env.EXPLORE_SCAN !== "always") return null;
  const inSet = (def: CohortDef) => { const st = cohortSet(studies, db, def, ctx); return st.samples ? "sample_unique_id IN " + st.samples : "1"; };
  const terms = ["b", ...drafted.map((_, j) => "f" + j)];
  const bit = (k: number) => "toUInt64(" + terms.filter((t) => t !== "f" + k).join(" AND ") + ") * " + (1n << BigInt(k)).toString();
  const r = await chQuery<ChRow>(
    "SELECT st, s, p, pm FROM (\n" +
    "  SELECT cancer_study_identifier AS st, sample_unique_id AS s, patient_unique_id AS p, " +
    [...drafted.map((_, j) => bit(j)), bit(m)].join(" + ") + " AS pm\n" +
    "  FROM (SELECT cancer_study_identifier, sample_unique_id, patient_unique_id, " + inSet(base) + " AS b" +
    drafted.map((d, j) => ", " + inSet({ ...draft, all: (draft.all || []).filter((c) => clinicalClauseAttr(c) === d.attr) }) + " AS f" + j).join("") + "\n" +
    "    FROM " + db + ".sample_derived WHERE " + studyIn(studies) + "))\n" +
    "WHERE pm > 0\nLIMIT " + (COHORT_EXTERNAL_LIMIT + 1), conn);
  if (r.data.length > COHORT_EXTERNAL_LIMIT) return null;
  // masks as BigInt: a UInt64 arrives as a string, and JavaScript's | is 32-bit
  const ALL = 1n << BigInt(m);
  const patients = new Map<string, bigint>();
  const cohort = new Map<string, [string, string][]>(studies.map((st) => [st, []]));
  const lines: string[] = [];
  for (const x of r.data) {
    const pm = BigInt(String(x.pm)), st = String(x.st), sid = String(x.s), pid = String(x.p);
    lines.push("sample\t" + sid + "\t" + pm);
    patients.set(pid, (patients.get(pid) ?? 0n) | pm);
    if (pm & ALL) cohort.get(st)?.push([pid.slice(st.length + 1), sid.slice(st.length + 1)]);
  }
  for (const [pid, pm] of patients) lines.push("patient\t" + pid + "\t" + pm);
  const E = "_scan_" + (conn.id + "_" + db).replace(/[^A-Za-z0-9_]/g, "_");
  if (!registerChExternal({ name: E, structure: "lvl String, id String, pm UInt64", data: lines.length ? lines.join("\n") + "\n" : "" })) return null;
  const bitOf = drafted.length
    ? "transform(attribute_name, [" + drafted.map((d) => sq(d.attr)).join(",") + "], [" + drafted.map((_, j) => j).join(",") + "], " + m + ")"
    : String(m);
  const rows = (attrs: string[], where: string) =>
    "(SELECT cancer_study_identifier AS s, type, attribute_name AS a, attribute_value AS val,\n" +
    "    if(type = 'sample', sample_unique_id, patient_unique_id) AS id, toUInt8(" + bitOf + ") AS bit\n" +
    "  FROM " + clinicalTable(db, attrs) + "\n  WHERE " + studyIn(studies) + " AND " + where + ") c";
  const join = (kind: string) => kind + " JOIN " + E + " e ON e.lvl = c.type AND e.id = c.id";
  return {
    cohort,
    async values(attrs) {
      if (!attrs.length) return new Map();
      return groupByStudy((await chQuery<ChRow>(
        "SELECT s, type, a, v, vkey, n FROM (\n" +
        "SELECT c.s AS s, c.type AS type, c.a AS a, " + clinicalValueFoldSql("c.val") + " AS vkey,\n" +
        "  maxIf(c.val, bitTest(e.pm, c.bit)) AS v, uniqExactIf(c.id, bitTest(e.pm, c.bit)) AS n\n" +
        "FROM " + rows(attrs, "attribute_value != '' AND attribute_name IN (" + attrs.map(sq).join(",") + ")") + "\n" + join("INNER") + "\n" +
        "GROUP BY s, type, a, vkey)\nWHERE n > 0 ORDER BY n DESC, vkey LIMIT " + FACET_VALUE_LIMIT + " BY s, type, a", conn)).data);
    },
    async numeric(facets) {
      const sel = new Map<string, BinInput[]>(), all = new Map<string, BinInput[]>();
      if (!facets.length) return { sel, all };
      const attrs = [...new Set(facets.map((f) => f.attribute))];
      const q = await chQuery<ChRow>(
        "SELECT c.type AS type, c.a AS a, c.val AS v, uniqExactIf(c.id, bitTest(e.pm, c.bit)) AS n, uniqExact(c.id) AS n_all\n" +
        "FROM " + rows(attrs, "(type, attribute_name) IN (" + facets.map((f) => "(" + sq(f.per) + ", " + sq(f.attribute) + ")").join(", ") + ")" +
          inClinical(NO_SET, ownersIn(db, studies))) + "\n" + join("LEFT ANY") + "\n" +
        "GROUP BY type, a, v", conn);
      const push = (mp: Map<string, BinInput[]>, k: string, value: string, count: number) => {
        if (!(count > 0)) return;
        const l = mp.get(k); if (l) l.push({ value, count }); else mp.set(k, [{ value, count }]);
      };
      for (const x of q.data) {
        const k = x.type + "|" + x.a;
        push(sel, k, String(x.v), Number(x.n));
        push(all, k, String(x.v), Number(x.n_all));
      }
      return { sel, all };
    },
    async bases() {
      const out = new Map<string, DraftedBase>();
      if (!m) return out;
      const [sizes, cov] = await Promise.all([
        chQuery<ChRow>("SELECT lvl, k, uniqExactIf(id, bitTest(pm, k)) AS n FROM " + E + " ARRAY JOIN range(" + m + ") AS k GROUP BY lvl, k", conn),
        chQuery<ChRow>(
          "SELECT c.type AS type, c.a AS a, uniqExactIf(c.id, bitTest(e.pm, c.bit)) AS n\n" +
          "FROM " + rows(drafted.map((d) => d.attr), "attribute_value != '' AND attribute_name IN (" + drafted.map((d) => sq(d.attr)).join(",") + ")") + "\n" +
          join("INNER") + "\nGROUP BY type, a", conn),
      ]);
      drafted.forEach((d, j) => {
        const size = (lvl: string) => Number(sizes.data.find((x) => x.lvl === lvl && Number(x.k) === j)?.n ?? 0);
        const covered = (lvl: string) => Number(cov.data.find((x) => x.type === lvl && x.a === d.attr)?.n ?? 0);
        out.set(d.attr, { patients: size("patient"), samples: size("sample"), covered: { patient: covered("patient"), sample: covered("sample") } });
      });
      return out;
    },
  };
}

/** a study's cohort rows as resolveCohort's answer, shipped as its external table; null when it can't be */
function resolvedFromRows(study: string, rows: [string, string][]): Awaited<ReturnType<typeof resolveCohort>> | null {
  if (!registerChExternal({ name: cohortTable(study), structure: "pid String, sid String", data: rows.length ? rows.map((x) => x.join("\t")).join("\n") + "\n" : "" }))
    return null;
  return { set: studySet(study, cohortTable(study)), rows, count: new Set(rows.map((x) => x[0])).size, sampleCount: rows.length };
}

/** case lists in the Case Lists chart's order: the most samples first, ties by the list's id */
const byCount = <T extends { id: string; n: number }>(lists: T[]): T[] =>
  lists.sort((x, y) => y.n - x.n || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));

/** How many patients (owners of a sample) and samples these studies hold within `set`. */
async function cohortSize(studies: string[], db: string, conn: ChConn, set: CohortSet): Promise<{ patients: number; samples: number }> {
  const r = await chQuery<ChRow>(
    "SELECT uniqExact(patient_unique_id) AS pts, uniqExact(sample_unique_id) AS smp\n" +
    "FROM " + db + ".sample_derived\nWHERE " + studyIn(studies) + inSamples(set), conn);
  return { patients: Number(r.data[0]?.pts ?? 0), samples: Number(r.data[0]?.smp ?? 0) };
}

/** Declared datatype wins; value-sniffing is the fallback for an attribute with no metadata row. */
function isNumericAttr(r: ChRow, meta: Map<unknown, ChRow>): boolean {
  const m = meta.get(r.a);
  if (m) return String(m.datatype).toUpperCase() === "NUMBER";
  return Number(r.numratio) >= 0.9 && Number(r.nv) > 10;
}

/** One study's rows of Explore's facet queries, as buildExploreOne would have fetched them. */
/** the most clinical attributes the facet query returns per study (the rest are not counted) */
const FACET_ATTR_LIMIT = 250;

interface Prefetched { totals: ChRow; meta: ChRow[]; cls: ChRow[]; catValues: ChRow[]; events: ChRow[]; dataTypes: ChRow[]; lists: ChRow[];
  /** each patient-level attribute's queried samples whose patient has a value (a, n) */
  patientSamples?: ChRow[];
  /** a drafted attribute's values (rows of both levels) without its own clauses, keyed by attribute (draftedClinical) */
  disjunctive?: Map<string, ChRow[]>;
  /** whether the clinical query counted this attribute: asked for it, and the study's rows were not cut at the limit */
  counted?: (attribute: string) => boolean }

/**
 * Disjunctive faceting: an attribute the draft constrains has its values counted against the
 * draft MINUS its own clauses — otherwise a selected attribute collapses to its chosen value and
 * can never be OR-extended. Each such attribute, and the draft without it. Keyed by name alone: a
 * clinical clause matches the attribute at whatever level each study stores it, so it constrains
 * the sample-level and the patient-level facet of that name alike. A negated clause on the
 * attribute (`{not: {kind:"clinical", …}}`, its NA filter among them) is its own clause too.
 */
function draftedClinical(draft: CohortDef | null | undefined): { attr: string; rest: CohortDef }[] {
  if (!draft || !Array.isArray(draft.all)) return [];
  const attrs = new Set<string>();
  for (const c of draft.all) { const a = clinicalClauseAttr(c); if (a) attrs.add(a); }
  return [...attrs].map((attr) => ({ attr, rest: draftWithout(draft, (c) => clinicalClauseAttr(c) === attr) }));
}

/** every clinical attribute a draft names, at any depth (all, any, not) */
function clinicalAttrsOf(draft: CohortDef | null | undefined): string[] {
  const out = new Set<string>();
  const walk = (c: unknown): void => {
    if (!c || typeof c !== "object") return;
    if (isClinicalLeaf(c as NonNullable<CohortDef["all"]>[number])) out.add((c as { attribute: string }).attribute);
    const o = c as { any?: unknown[]; not?: unknown };
    if (Array.isArray(o.any)) o.any.forEach(walk);
    if (o.not) walk(o.not);
  };
  (draft?.all || []).forEach(walk);
  return [...out];
}

/**
 * The attribute a top-level clause constrains: a clinical leaf's, a negated clinical leaf's, or
 * that of an `any` whose leaves are all clinical on one attribute (a chart's several bars).
 */
function clinicalClauseAttr(c: NonNullable<CohortDef["all"]>[number]): string | null {
  if (isClinicalLeaf(c)) return c.attribute;
  const n = (c as { not?: unknown }).not;
  if (n) return isClinicalLeaf(n as NonNullable<CohortDef["all"]>[number]) ? (n as { attribute: string }).attribute : null;
  const any = (c as { any?: unknown }).any;
  if (!Array.isArray(any) || !any.length || !any.every((l) => isClinicalLeaf(l))) return null;
  const attr = (any[0] as { attribute: string }).attribute;
  return any.every((l) => (l as { attribute: string }).attribute === attr) ? attr : null;
}

/**
 * Explore's per-study facet queries for every study on one connection at once: each the same
 * statement as buildExploreOne's, with the study added to its GROUP BY and its per-study LIMIT
 * written as LIMIT … BY study, then split back into one Prefetched per study so every later step
 * (classification, disjunctive values, the merge) is unchanged.
 */
/** an answer of no rows, for a facet query a request does not need */
const NO_ROWS = Promise.resolve({ data: [] as ChRow[] });

async function prefetchFacets(opts: {
  studies: string[]; db: string; conn: ChConn; attributes?: string[];
  /** the draft (resolveCohort, pooledCohortSet), or NO_SET */
  set: CohortSet;
  /** drafted attributes to count without their own clauses, each with the rest of the draft as such a set */
  disjunctive?: { attr: string; set: CohortSet }[];
  /** the draft's single scan (scanDraft): every value list counted from it, the drafted attributes' at their own bits */
  scan?: Scan | null;
  /** with a scan: the drafted attributes, whose values it counts without their own clauses */
  drafted?: string[];
  /** the attribute, totals and data-type queries only (ExploreArgs.attributesOnly): no value lists, events or case lists */
  attributesOnly?: boolean;
}): Promise<Map<string, Prefetched>> {
  const { studies, db, conn, set } = opts;
  const IN = "(" + studies.map(sq).join(",") + ")";
  const attrAllow = [...new Set((opts.attributes || []).map(String).filter((a) => ATTR_NAME_RE.test(a)))].slice(0, 60);
  if (attrAllow.length) for (const s of studies) for (const c of customAttributesFor(s)) if (!attrAllow.includes(c.attribute)) attrAllow.push(c.attribute);
  const [totals, meta, cls, events, dataTypes, lists, patientSamples] = await Promise.all([
    chQuery<ChRow>(
      "SELECT cancer_study_identifier AS s, uniqExact(patient_unique_id) AS pts, uniqExact(sample_unique_id) AS smp\n" +
      "FROM " + db + ".sample_derived\nWHERE cancer_study_identifier IN " + IN + inSamples(set) + "\nGROUP BY s", conn),
    chQuery<ChRow>(
      "SELECT cs.cancer_study_identifier AS s, cam.attr_id AS a, cam.datatype AS datatype, cam.display_name AS display_name,\n" +
      "       cam.description AS description, cam.priority AS priority, cam.patient_attribute AS patient_attribute\n" +
      "FROM " + clinicalMetaTable(db) + " cam\n" +
      "JOIN " + db + ".cancer_study cs ON cs.cancer_study_id = cam.cancer_study_id\n" +
      "WHERE cs.cancer_study_identifier IN " + IN, conn).catch(() => ({ data: [] as ChRow[] })),
    chQuery<ChRow>(
      "SELECT cancer_study_identifier AS s, type, attribute_name AS a, uniqExact(" + clinicalValueFoldSql("attribute_value") + ") AS nv,\n" +
      "  countIf(" + finiteSql("attribute_value") + " IS NOT NULL) / count() AS numratio,\n" +
      "  uniqExact(if(type = 'sample', sample_unique_id, patient_unique_id)) AS np,\n" +
      "  min(" + finiteSql("attribute_value") + ") AS mn, max(" + finiteSql("attribute_value") + ") AS mx,\n" +
      "  quantileExact(0.5)(" + finiteSql("attribute_value") + ") AS md,\n" +
      "  quantileExact(0.25)(" + finiteSql("attribute_value") + ") AS q1,\n" +
      "  quantileExact(0.75)(" + finiteSql("attribute_value") + ") AS q3,\n" +
      "  countIf(" + finiteSql("attribute_value") + " IS NULL) AS na,\n" +
      "  countIf(" + finiteSql("attribute_value") + " = round(" + finiteSql("attribute_value") + ")) = countIf(" + finiteSql("attribute_value") + " IS NOT NULL) AS allints\n" +
      "FROM " + clinicalTable(db, attrAllow.length ? attrAllow : "all") + "\n" +
      "WHERE cancer_study_identifier IN " + IN + " AND attribute_value != ''" + inClinical(set, ownersIn(db, studies)) +
      (attrAllow.length ? "\n  AND attribute_name IN (" + attrAllow.map(sq).join(",") + ")" : "") + "\n" +
      "GROUP BY s, type, a ORDER BY np DESC LIMIT " + FACET_ATTR_LIMIT + " BY s", conn),
    opts.attributesOnly ? NO_ROWS : chQuery<ChRow>(studies.length === 1
      // one study: pick its patients first and filter the events by id, with no join over the
      // whole event table — half the CPU of the join below
      ? "SELECT " + sq(studies[0]) + " AS s, ce.event_type AS t, uniqExact(ce.patient_id) AS n\n" +
        "FROM " + db + ".clinical_event ce\n" +
        "WHERE ce.patient_id IN (SELECT p.internal_id FROM " + db + ".patient p\n" +
        "  JOIN " + db + ".cancer_study cs ON cs.cancer_study_id = p.cancer_study_id\n" +
        "  WHERE cs.cancer_study_identifier = " + sq(studies[0]) +
        (set.patients ? "\n    AND concat(cs.cancer_study_identifier, '_', p.stable_id) IN " + set.patients : "") + ")\n" +
        "GROUP BY t ORDER BY n DESC"
      : "SELECT cs.cancer_study_identifier AS s, ce.event_type AS t, uniqExact(ce.patient_id) AS n\n" +
        "FROM " + db + ".clinical_event ce\n" +
        "JOIN " + db + ".patient p ON p.internal_id = ce.patient_id\n" +
        "JOIN " + db + ".cancer_study cs ON cs.cancer_study_id = p.cancer_study_id\n" +
        "WHERE cs.cancer_study_identifier IN " + IN +
        (set.patients ? "\n  AND concat(cs.cancer_study_identifier, '_', p.stable_id) IN " + set.patients : "") + "\n" +
        "GROUP BY s, t ORDER BY n DESC", conn),
    chQuery<ChRow>(
      "SELECT sd.cancer_study_identifier AS s, replaceOne(gp.stable_id, concat(sd.cancer_study_identifier, '_'), '') AS profile,\n" +
      "       any(gp.name) AS label, gp.genetic_alteration_type AS atype, uniqExact(sp.sample_id) AS n\n" +
      "FROM " + db + ".sample_profile sp\n" +
      "JOIN " + db + ".sample_derived sd ON sp.sample_id = sd.internal_id\n" +
      "JOIN " + db + ".genetic_profile gp ON sp.genetic_profile_id = gp.genetic_profile_id\n" +
      "WHERE sd.cancer_study_identifier IN " + IN +
      (set.samples ? "\n  AND sd.sample_unique_id IN " + set.samples : "") + "\n" +
      "GROUP BY gp.stable_id, sd.cancer_study_identifier, atype ORDER BY n DESC", conn),
    opts.attributesOnly ? NO_ROWS : chQuery<ChRow>(
      "SELECT cs.cancer_study_identifier AS s, sl.stable_id AS id, any(sl.name) AS name, uniqExact(s.internal_id) AS n\n" +
      "FROM " + db + ".sample_list sl\n" +
      "JOIN " + db + ".cancer_study cs ON cs.cancer_study_id = sl.cancer_study_id\n" +
      "JOIN " + db + ".sample_list_list sll ON sll.list_id = sl.list_id\n" +
      "JOIN " + db + ".sample s ON s.internal_id = sll.sample_id\n" +
      "WHERE cs.cancer_study_identifier IN " + IN +
      // a list's members are samples, counted as samples: only the cohort's own
      (set.samples ? "\n  AND concat(cs.cancer_study_identifier, '_', s.stable_id) IN " + set.samples : "") + "\n" +
      "GROUP BY s, id", conn),
    // a patient-level attribute counted in the queried samples of the patients with a value, as the
    // portal's clinical-attributes/counts does (ClinicalAttributeMapper): the Tracks menu's Freq
    chQuery<ChRow>(
      "SELECT cd.cancer_study_identifier AS s, cd.attribute_name AS a, uniqExact(sd.sample_unique_id) AS n\n" +
      "FROM " + clinicalTable(db, attrAllow.length ? attrAllow : "all") + " cd\n" +
      "JOIN (SELECT sample_unique_id, patient_unique_id FROM " + db + ".sample_derived WHERE cancer_study_identifier IN " + IN +
      (set.samples ? " AND sample_unique_id IN " + set.samples : "") + ") sd ON sd.patient_unique_id = cd.patient_unique_id\n" +
      "WHERE cd.cancer_study_identifier IN " + IN + " AND cd.type = 'patient' AND cd.attribute_value != ''" +
      (attrAllow.length ? "\n  AND cd.attribute_name IN (" + attrAllow.map(sq).join(",") + ")" : "") + "\n" +
      "GROUP BY s, a", conn),
  ]);
  const metaRows = groupByStudy(meta.data);
  const metaOf = new Map(studies.map((st) => [st, new Map((metaRows.get(st) || []).map((r) => [r.a, r]))]));
  // the value lists read each study's categorical attributes, so they wait for the classification
  const catKeys = new Set<string>();
  for (const r of cls.data) if (!isNumericAttr(r, metaOf.get(String(r.s))!)) catKeys.add(r.s + "|" + r.type + "|" + r.a);
  const catNames = [...new Set(cls.data.filter((r) => catKeys.has(r.s + "|" + r.type + "|" + r.a)).map((r) => String(r.a)))];
  const scanned = opts.scan ? [...(await opts.scan.values([...new Set([...catNames, ...(opts.drafted || [])])])).values()].flat() : null;
  const values = opts.attributesOnly ? [] : (scanned ?? [...(await valueCounts({ studies, db, conn, attrs: catNames, set })).values()].flat())
    .filter((r) => catKeys.has(r.s + "|" + r.type + "|" + r.a));
  const disj = opts.attributesOnly ? [] : scanned
    ? (opts.drafted || []).map((attr) => [attr, groupByStudy(scanned.filter((r) => r.a === attr))] as const)
    : await Promise.all((opts.disjunctive || []).map(async (d) =>
      [d.attr, await valueCounts({ studies, db, conn, attrs: [d.attr], set: d.set })] as const));
  const [tot, cl, vals, ev, dt, li, ps] = [totals.data, cls.data, values, events.data, dataTypes.data, lists.data, patientSamples.data].map(groupByStudy);
  return new Map(studies.map((st) => [st, {
    totals: tot.get(st)?.[0] || { pts: "0", smp: "0" },
    meta: metaRows.get(st) || [], cls: cl.get(st) || [], catValues: vals.get(st) || [],
    events: ev.get(st) || [], dataTypes: dt.get(st) || [], lists: li.get(st) || [], patientSamples: ps.get(st) || [],
    counted: (a: string) => (!attrAllow.length || attrAllow.includes(a)) && (cl.get(st) || []).length < FACET_ATTR_LIMIT,
    // every study gets each key, empty where it has no such values, as its own query would give
    ...(disj.length ? { disjunctive: new Map(disj.map(([k, m]) => [k, m.get(st) || []])) } : {}),
  }]));
}


/**
 * The value lists of `attrs` for these studies, by study: each value folded (Female / FEMALE are
 * one row, counted with uniqExact at the folded level, so a patient with one sample spelled each
 * way counts once) under its greatest spelling, as the portal keeps it (keptSpelling), counted in its own unit, the
 * FACET_VALUE_LIMIT most frequent per (study, type, attribute), sample rows of the cohort's samples
 * and patient rows of their owners. Serves every value list: the facets', and a drafted
 * attribute's counted without its own clauses.
 */
async function valueCounts(o: { studies: string[]; db: string; conn: ChConn; attrs: string[]; set: CohortSet }): Promise<Map<string, ChRow[]>> {
  if (!o.attrs.length) return new Map();
  return groupByStudy((await chQuery<ChRow>(
    "SELECT cancer_study_identifier AS s, type, attribute_name AS a,\n" +
    "       max(attribute_value) AS v,\n" +
    "       " + clinicalValueFoldSql("attribute_value") + " AS vkey,\n" +
    "       uniqExact(if(type = 'sample', sample_unique_id, patient_unique_id)) AS n\n" +
    "FROM " + clinicalTable(o.db, o.attrs) + "\n" +
    "WHERE " + studyIn(o.studies) + " AND attribute_value != ''\n" +
    "  AND attribute_name IN (" + o.attrs.map(sq).join(",") + ")" + inClinical(o.set, ownersIn(o.db, o.studies)) + "\n" +
    "GROUP BY s, type, a, vkey ORDER BY n DESC, vkey LIMIT " + FACET_VALUE_LIMIT + " BY s, type, a", o.conn)).data);
}

/**
 * A connection's studies' resolved cohorts as one uploaded table of study-qualified
 * (patient, sample) ids, and the subqueries that read it — plus, for a study whose cohort was past
 * the external-table bound, its compiled definition beside it. NO_SET with no draft.
 */
function pooledCohortSet(g: ConnGroup, resolved: Map<string, { rows?: [string, string][] }>, draft: CohortDef | null | undefined, ctx: DefCtx): CohortSet {
  if (!draft || !Array.isArray(draft.all) || !draft.all.length) return NO_SET;
  const uploaded = g.studies.filter((s) => resolved.get(s)?.rows);
  const table = "_cohorts_" + (g.conn.id + "_" + g.conn.db).replace(/[^A-Za-z0-9_]/g, "_");
  const data = uploaded.flatMap((s) => resolved.get(s)!.rows!.map(([p, x]) => s + "_" + p + "\t" + s + "_" + x)).join("\n");
  if (!uploaded.length || !registerChExternal({ name: table, structure: "puid String, suid String", data: data ? data + "\n" : "" }))
    return cohortSet(g.studies, g.conn.db, draft, ctx);
  const restStudies = g.studies.filter((s) => !resolved.get(s)?.rows);
  const rest = restStudies.length ? cohortSet(restStudies, g.conn.db, draft, ctx) : null;
  const read = (col: string, k: keyof CohortSet) =>
    "(SELECT " + col + " FROM " + table + (rest ? "\n    UNION ALL " + rest[k].slice(1, -1) : "") + ")";
  return { samples: read("suid", "samples"), patients: read("puid", "patients") };
}


/**
 * Each numeric facet's recorded values in these studies (the cohort's samples, or the patients who
 * own them), each with how many hold it — what lib/data-binner.ts draws the bars from. Keyed
 * "per|attribute". Values, never ids: a value is held by a count.
 */
async function numericValueCounts(opts: {
  facets: Extract<ClinicalFacet, { kind: "num" }>[]; studies: string[]; db: string; conn: ChConn; set: CohortSet;
}): Promise<Map<string, BinInput[]>> {
  const { facets, studies, db, conn, set } = opts;
  const attrs = [...new Set(facets.map((f) => f.attribute))];
  const r = await chQuery<ChRow>(
    "SELECT type, attribute_name AS a, attribute_value AS v, uniqExact(if(type = 'sample', sample_unique_id, patient_unique_id)) AS n\n" +
    "FROM " + clinicalTable(db, attrs) + "\n" +
    "WHERE " + studyIn(studies) + " AND (type, attribute_name) IN (" + facets.map((f) => "(" + sq(f.per) + ", " + sq(f.attribute) + ")").join(", ") + ")" +
    inClinical(set, ownersIn(db, studies)) + "\n" +
    "GROUP BY type, a, v", conn);
  const out = new Map<string, BinInput[]>();
  for (const x of r.data) {
    const k = x.type + "|" + x.a, l = out.get(k), row = { value: String(x.v), count: Number(x.n) };
    if (l) l.push(row); else out.set(k, [row]);
  }
  return out;
}


/**
 * Merge faceted catalogs from several participants. Every input is already
 * aggregate, and the merge is pure arithmetic — which is exactly why it does
 * not matter whether a part was computed over a local connection or fetched
 * from a remote peer through its federation API.
 */
export function mergeExplore(parts: ExploreResult[], hasDraft?: boolean): ExploreResult {
  const t0 = Date.now();
  if (parts.length === 1) return parts[0];
  const draft = hasDraft ?? parts.some((p) => p.draftCount != null);
  const studies = parts.flatMap((p) => p.studies || [p.study]);

  const mergedTotals = {
    patients: parts.reduce((n, p) => n + (p.totals?.patients || 0), 0),
    samples: parts.reduce((n, p) => n + (p.totals?.samples || 0), 0),
  };
  const clin = new Map<string, ClinicalFacet[]>(); // per|attribute -> list of items
  for (const p of parts) for (const a of p.clinical) {
    const k = a.per + "|" + a.attribute;
    if (!clin.has(k)) clin.set(k, []);
    clin.get(k)!.push(a);
  }
  const clinical: ClinicalFacet[] = [...clin.values()].map((items): ClinicalFacet => {
    const kind = items.slice().sort((x, y) => y.patients - x.patients)[0].kind;
    const same = items.filter((i) => i.kind === kind);
    const nums = same.filter((i): i is Extract<ClinicalFacet, { kind: "num" }> => i.kind === "num");
    const cats = same.filter((i): i is Extract<ClinicalFacet, { kind: "cat" }> => i.kind === "cat");
    const patients = same.reduce((s: number, i) => s + i.patients, 0);
    // the selected samples with a value, summed over every study (whatever kind each drew it as), when every study counted them
    const samples = items.every((i) => i.samples != null) ? items.reduce((s: number, i) => s + i.samples!, 0) : undefined;
    const withMeta = same.find((i) => i.displayName || i.priority != null) || same[0];
    const base = {
      attribute: same[0].attribute, per: same[0].per, patients, ...(samples != null ? { samples } : {}),
      displayName: withMeta.displayName, description: withMeta.description,
      priority: withMeta.priority, distinct: Math.max(...same.map((i) => i.distinct ?? 0)) || undefined,
      // How many of the participating studies carry this attribute at all. A
      // union across studies reached 1,634 facets, in which the handful every
      // study shares are indistinguishable from one study's private vocabulary.
      studyCount: same.length
    };
    if (kind === "num") {
      return { ...base, kind: "num" as const,
        min: Math.min(...nums.map((i) => i.min)), max: Math.max(...nums.map((i) => i.max)),
        median: Math.round(10 * nums.reduce((s: number, i) => s + i.median * i.patients, 0) / patients) / 10 };
    }
    // one row per folded value across the studies, under its greatest spelling, as the portal merges them
    const vals = new Map<string, { v: string; n: number }>();
    for (const i of cats) for (const v of i.values) {
      const k = clinicalValueFold(String(v.v)), was = vals.get(k);
      vals.set(k, { v: was ? keptSpelling(was.v, String(v.v)) : String(v.v), n: (was?.n || 0) + v.n });
    }
    // preserve the disjunctive marker: if any participant re-queried this
    // attribute without its own clauses, the merged totals are on that basis
    const disjunctive = cats.some((i) => i.disjunctive) || undefined;
    // NA: unfiltered by its own clauses, the parts' (a federated pass sets it again from every study);
    // otherwise everyone the merged selection holds at its level, less those with a value
    const total = (mergedTotals[base.per === "sample" ? "samples" : "patients"]);
    const na = disjunctive ? (cats.some((i) => i.na != null) ? cats.reduce((n, i) => n + (i.na || 0), 0) : undefined) : Math.max(0, total - patients);
    // at least the values the studies' lists hold between them, so a list cut here reads as cut
    const distinct = Math.max(base.distinct ?? 0, vals.size) || undefined;
    return { ...base, distinct, kind: "cat" as const, ...(disjunctive ? { disjunctive } : {}), ...(na != null ? { na } : {}),
      values: [...vals.values()].sort((x, y) => y.n - x.n || x.v.localeCompare(y.v)).slice(0, FACET_VALUE_LIMIT) };
  }).sort(chartOrder);

  const sumBy = (arrs: any[][], key: string): Map<string, number> => {
    const m = new Map<string, number>();
    for (const r of arrs.flat()) m.set(r[key], (m.get(r[key]) || 0) + r.n);
    return m;
  };
  // derived facets merge by summing bucket counts — the metric means the same
  // thing in every study, which is the point of deriving it from shape.
  // Keyed by (metric, eventType) rather than iterated from the
  // DERIVED_SPECS list: "lines"/"treatmentSpan" name a caller-chosen event
  // type, so their full spec (label, cuts, ...) isn't known ahead of time —
  // it's read from whichever participant actually computed one instead, and a
  // remote peer that doesn't yet support the request simply contributes none.
  const derivedMerged: DerivedFacet[] = [];
  const derivedKeys = new Set<string>();
  for (const p of parts) for (const d of (p.derived || [])) derivedKeys.add(d.metric + "|" + (d.eventType || ""));
  for (const key of derivedKeys) {
    const sep = key.indexOf("|");
    const metric = key.slice(0, sep), eventType = key.slice(sep + 1);
    const mine = parts.map((p) => (p.derived || []).find((d) => d.metric === metric && (d.eventType || "") === eventType))
      .filter((d): d is DerivedFacet => !!d);
    if (!mine.length) continue;
    const first = mine[0];
    const counts = new Map<string, number>();
    for (const d of mine) for (const b of d.buckets) counts.set(b.label, (counts.get(b.label) || 0) + b.n);
    // The bucket SHAPE (label + edges, in order) is the same across every
    // participant asked for the same spec — take it from whichever one has
    // the most buckets, so a participant that dropped an empty one doesn't
    // truncate the merged shape.
    const shape = mine.slice().sort((a, b) => b.buckets.length - a.buckets.length)[0].buckets;
    const buckets = shape.map((c) => ({ label: c.label, n: counts.get(c.label) || 0,
      ...(c.gte != null ? { gte: c.gte } : {}), ...(c.lt != null ? { lt: c.lt } : {}) })).filter((b) => b.n > 0);
    // Carry the disjunctive marker through the merge, as the clinical facets do:
    // if any participant counted this metric without its own clauses, the merged
    // total is on that basis and the UI has to say so.
    const disjunctive = mine.some((d) => d.disjunctive) || undefined;
    if (buckets.length) derivedMerged.push({ metric: first.metric, label: first.label, unit: first.unit, note: first.note,
      covered: mine.reduce((n, d) => n + d.covered, 0), buckets, ...(disjunctive ? { disjunctive } : {}),
      ...(first.eventType ? { eventType: first.eventType } : {}), ...(first.lineGap != null ? { lineGap: first.lineGap } : {}) });
  }

  const evm = sumBy(parts.map(p => p.events), "type");
  // gene tables: sum altered/events/profiled per (gene, cna) across participants
  // a q-value is one study's: several studies' tables carry none (gene-tables-cases.md QV4)
  const oneStudysQ = (rows: GeneTableRow[]) => parts.length === 1 ? rows : rows.map(({ qValue: _q, ...r }) => r);
  const mergeGeneTable = (pick: (p: ExploreResult) => GeneTableRow[] | undefined): GeneTableRow[] => {
    const m = new Map<string, GeneTableRow>();
    for (const p of parts) for (const r of pick(p) || []) {
      const k = r.gene + "|" + (r.cna ?? "");
      const cur = m.get(k);
      if (!cur) { m.set(k, { ...r, alteredOnPanel: r.alteredOnPanel ?? r.altered }); continue; }
      cur.altered += r.altered; cur.events += r.events; cur.profiled += r.profiled;
      cur.alteredOnPanel = (cur.alteredOnPanel ?? 0) + (r.alteredOnPanel ?? r.altered);
      cur.cytoband = cur.cytoband || r.cytoband;
      if (r.panels?.length) cur.panels = [...new Set([...(cur.panels || []), ...r.panels])].sort();
    }
    return [...m.values()]
      .map((r) => ({ ...r, freqPct: r.profiled ? Math.round(1000 * (r.alteredOnPanel ?? r.altered) / r.profiled) / 10 : null }))
      .sort((a, b) => b.events - a.events || (a.gene < b.gene ? -1 : a.gene > b.gene ? 1 : 0));
  };

  // Per-gene facets sum: total, profiled and every state are sample counts over
  // disjoint studies, so the same additivity that lets the gene tables pool
  // applies here. Cases shared between studies are not deduplicated, which is
  // this project's stated policy for every count on this page.
  const gfKey = (f: { gene: string; type: string }) => f.gene + "|" + f.type;
  const gfMap = new Map<string, GeneStateFacet>();
  for (const p of parts) for (const f of p.geneFacets || []) {
    const cur = gfMap.get(gfKey(f));
    if (!cur) { gfMap.set(gfKey(f), { ...f, states: f.states.map((x) => ({ ...x })) }); continue; }
    cur.total += f.total; cur.profiled += f.profiled;
    for (const st of f.states) {
      const c = cur.states.find((x) => x.state === st.state);
      if (c) c.n += st.n; else cur.states.push({ ...st });
    }
  }

  const lm = new Map<string, { id: string; name: string; n: number }>();
  for (const p of parts) for (const l of p.caseLists) {
    const cur = lm.get(l.id) || { id: l.id, name: l.name, n: 0 };
    cur.n += l.n; lm.set(l.id, cur);
  }
  // unknown only where no participating study declares it (a gene-only part names no study)
  const studyParts = parts.filter((p) => p.study || p.studies?.length);
  const unknownAttributes = studyParts.length ? [...new Set(studyParts.flatMap((p) => p.unknownAttributes || []))]
    .filter((a) => studyParts.every((p) => p.unknownAttributes?.includes(a))) : [];
  return {
    study: studies.join(" + "),
    studies,
    ...(unknownAttributes.length ? { unknownAttributes } : {}),
    draftCount: draft ? parts.reduce((s, p) => s + (p.draftCount || 0), 0) : null,
    studyBreakdown: parts.flatMap((p) => p.studyBreakdown || []).sort((a, b) => b.n - a.n),
    clinical,
    declaredAttributes: [...new Map(parts.flatMap((p) => p.declaredAttributes || []).reverse().map((d) => [d.attribute, d])).values()].reverse()
      .map((d) => ({ ...d, counted: parts.every((p) => (p.declaredAttributes || []).every((e) => e.attribute !== d.attribute || e.counted !== false)) })),
    ...(derivedMerged.length ? { derived: derivedMerged } : {}),
    events: [...evm.entries()].map(([type, n]) => ({ type, n })).sort((x, y) => y.n - x.n),
    caseLists: byCount([...lm.values()]),
    geneFacets: [...gfMap.values()],
    mutatedGenes: oneStudysQ(mergeGeneTable((p) => p.mutatedGenes)),
    cnaGenes: oneStudysQ(mergeGeneTable((p) => p.cnaGenes)),
    svGenes: mergeGeneTable((p) => p.svGenes),
    geneTotals: {
      mutated: Math.max(...parts.map((p) => p.geneTotals?.mutated || 0)),
      cna: Math.max(...parts.map((p) => p.geneTotals?.cna || 0)),
      sv: Math.max(...parts.map((p) => p.geneTotals?.sv || 0))
    },
    totals: {
      patients: parts.reduce((n, p) => n + (p.totals?.patients || 0), 0),
      samples: parts.reduce((n, p) => n + (p.totals?.samples || 0), 0)
    },
    dataTypes: (() => {
      const m = new Map<string, { profile: string; label: string; alterationType: string; n: number }>();
      for (const p of parts) for (const d of p.dataTypes || []) {
        const cur = m.get(d.profile);
        if (cur) cur.n += d.n; else m.set(d.profile, { ...d });
      }
      return [...m.values()].sort((a, b) => b.n - a.n);
    })(),
    profiles: [...new Set(parts.flatMap((p) => p.profiles))],
    gaProfiles: [...new Set(parts.flatMap((p) => p.gaProfiles))],
    // Keyed by each part's OWN study rather than by position: `studies` above is
    // flat-mapped, so any part that is not exactly one study — a pooled
    // gene-only participant, or an already-merged result — slid every
    // subsequent key one place along.
    stats: { ms: Date.now() - t0, perStudy: Object.fromEntries(parts.filter((p) => p.study).map((p) => [p.study, p.draftCount])) }
  };
}

// ---------------------------------------------------------------------------
// Generic-assay charts: one entity of a profile per chart, pooled over every selected study that
// holds the profile, one pass per connection. Edges come from the pooled statistics, exactly as a
// federated clinical histogram's do, so bars over several studies line up and add.

/** how many generic-assay entities may be charted at once */
export const ASSAY_CHART_LIMIT = 6;
/** a categorical entity's values kept, most common first: every one in practice, as a clinical chart's (FACET_VALUE_LIMIT) */
const ASSAY_VALUE_LIMIT = FACET_VALUE_LIMIT;

/**
 * cBioPortal's treatment tables (STS-OT-6) over the selected studies: patients per agent, and
 * samples per agent and time, under every filter, their own included, as the portal counts them
 * (its patientTreatmentFilters narrow the patient table too). Null when no selected study has a
 * treatment. As the portal's `/api/treatments/{patient,sample}-counts/fetch?tier=Agent`: a patient
 * counts once under each agent of its Treatment events; a sample is "Pre" an agent when its time
 * (the start of its Sample Acquisition or Specimen event) is on or before the patient's first
 * treatment with it, else "Post"; a sample without such an event is in neither, and an event naming
 * a sample the study does not hold is ignored.
 *
 * Each statement groups the events by patient and counts from those groups, so none projects a
 * patient or sample id, not even in a subquery. A connection whose studies have no treatment is
 * not asked; one whose do gets its tables even when the selection leaves them empty, as the portal
 * shows them whenever the study has treatment data.
 */
export async function buildTreatmentFacets(o: {
  studies: string[]; draft?: CohortDef | null; oncokbPin?: string | null;
  profilesByStudy: Map<string, { profiles?: string[]; gaProfiles?: string[] }>;
  connByStudy?: Map<string, ChConn>;
  /** selected studies with treatments these tables cannot count (a peer's), named on them */
  leftOut?: string[];
}): Promise<TreatmentFacets | null> {
  const leftOut = o.leftOut && o.leftOut.length ? { leftOut: o.leftOut } : {};
  if (!o.studies.length) return o.leftOut?.length ? { patients: [], samples: [], totalPatients: 0, totalSamples: 0, ...leftOut } : null;
  const ctx: DefCtx = { oncokbPin: o.oncokbPin, profilesByStudy: o.profilesByStudy };
  // an AGENT left empty names no treatment: no row, as no clause could select it
  const treatment = "lower(event_type) = " + sq(TREATMENT_EVENT) + " AND key = 'AGENT' AND value != ''";
  const sampleTime = "lower(event_type) IN (" + SAMPLE_TIME_EVENTS.map(sq).join(",") + ") AND key = 'SAMPLE_ID'";
  const parts = await ensureChContext(() => Promise.all(byConnection(o.studies, o.connByStudy).map(async (g) => {
    const events = g.conn.db + ".clinical_event_data_derived";
    // whether the studies have treatments at all: the tables are shown then, empty or not, and not otherwise
    const any = await chQuery<ChRow>("SELECT count() AS n FROM (SELECT 1 FROM " + events + " WHERE " + studyIn(g.studies) + " AND " + treatment + " LIMIT 1)", g.conn);
    if (!Number(any.data[0]?.n || 0)) return null;
    const set = cohortSet(g.studies, g.conn.db, o.draft, ctx);
    // only the study's own samples: an event may name one it does not hold, which the portal leaves out
    const heldSamples = " AND concat(cancer_study_identifier, '_', value) IN " +
      (set.samples || "(SELECT sample_unique_id FROM " + g.conn.db + ".sample_derived WHERE " + studyIn(g.studies) + ")");
    return Promise.all([
      chQuery<ChRow>("SELECT value AS agent, uniqExact(patient_unique_id) AS n FROM " + events + "\n" +
        "WHERE " + studyIn(g.studies) + " AND " + treatment + inPatients(set) + "\nGROUP BY agent WITH TOTALS", g.conn),
      // per patient: each agent's first start, each sample's time; then every (agent, sample) pair
      chQuery<ChRow>("SELECT tx.1 AS agent, if(sa.2 <= tx.2, 'Pre', 'Post') AS time, uniqExact(sa.1) AS n\n" +
        "FROM (SELECT arrayMap(a -> (a, arrayMin(arrayMap(x -> x.2, arrayFilter(x -> x.1 = a, t)))), arrayDistinct(arrayMap(x -> x.1, t))) AS txs,\n" +
        "             arrayMap(i -> (i, arrayMin(arrayMap(x -> x.2, arrayFilter(x -> x.1 = i, s)))), arrayDistinct(arrayMap(x -> x.1, s))) AS sas\n" +
        "      FROM (SELECT groupArrayIf((value, start_date), " + treatment + ") AS t,\n" +
        "                   groupArrayIf((concat(cancer_study_identifier, '_', value), start_date), " + sampleTime + heldSamples + ") AS s\n" +
        "            FROM " + events + " WHERE " + studyIn(g.studies) + " AND ((" + treatment + ") OR (" + sampleTime + "))\n" +
        "            GROUP BY patient_unique_id)\n" +
        "      WHERE length(t) > 0 AND length(s) > 0)\n" +
        "ARRAY JOIN txs AS tx\nARRAY JOIN sas AS sa\n" +
        "GROUP BY agent, time WITH TOTALS", g.conn),
    ]);
  })));
  const held = parts.filter((x): x is NonNullable<typeof x> => x != null);
  if (!held.length && !o.leftOut?.length) return null;
  const patients = new Map<string, number>(), samples = new Map<string, { agent: string; time: "Pre" | "Post"; n: number }>();
  let totalPatients = 0, totalSamples = 0;
  // the studies' patients and samples are disjoint, so the counts add
  for (const [p, sm] of held) {
    for (const r of p.data) patients.set(String(r.agent), (patients.get(String(r.agent)) || 0) + Number(r.n));
    for (const r of sm.data) {
      const key = String(r.agent) + "::" + String(r.time), was = samples.get(key);
      samples.set(key, { agent: String(r.agent), time: r.time === "Pre" ? "Pre" : "Post", n: (was?.n || 0) + Number(r.n) });
    }
    totalPatients += Number(p.totals?.n || 0);
    totalSamples += Number(sm.totals?.n || 0);
  }
  return {
    // the portal's default order: # descending
    patients: [...patients].map(([agent, n]) => ({ agent, n })).sort((a, b) => b.n - a.n || (a.agent < b.agent ? -1 : 1)),
    samples: [...samples.values()],
    totalPatients, totalSamples, ...leftOut,
  };
}


/**
 * cBioPortal's generic-assay frequency tables (STS-OT-5), shown by default, one per binary or
 * categorical generic-assay profile the selected studies hold: each (entity, value) with its cases in
 * the profile's unit, every selected case of that unit the denominator, the values freqTableKeeps
 * passes, counted without the table's own filter (any genericAssay clause on the profile).
 */
export async function buildAssayFreqTables(o: {
  studies: string[]; draft?: CohortDef | null; oncokbPin?: string | null;
  profilesByStudy: Map<string, { profiles?: string[]; gaProfiles?: string[] }>;
  connByStudy?: Map<string, ChConn>;
  catalog: { profile: string; type: string; datatype: string; name: string; assayType?: string; patientLevel?: boolean }[];
  /** selected studies a peer holds: named on every table, never counted (its federation API has no such counts) */
  peers?: string[];
}): Promise<{ tables: AssayFreqTable[]; notShown: string[] }> {
  const ctx: DefCtx = { oncokbPin: o.oncokbPin, profilesByStudy: o.profilesByStudy };
  const holding = (studies: string[] | undefined, profile: string) => (studies || []).filter((s) => (o.profilesByStudy.get(s)?.gaProfiles || []).includes(profile));
  // a table per binary or categorical profile some selected study holds, the limit counted over those
  const held = [...new Map(o.catalog.filter((p) => p.type === "GENERIC_ASSAY" && isCategoricalAssay(p.datatype)).map((p) => [p.profile, p] as const)).values()]
    .filter((p) => holding(o.studies, p.profile).length || holding(o.peers, p.profile).length);
  const profiles = held.slice(0, ASSAY_FREQ_TABLE_LIMIT), notShown = held.slice(ASSAY_FREQ_TABLE_LIMIT).map((p) => p.name);
  const tables = await ensureChContext(() => Promise.all(profiles.map(async (p): Promise<AssayFreqTable> => {
    const holders = holding(o.studies, p.profile);
    // every selected peer study, holding the profile or not: none is in Freq's denominator
    const leftOut = o.peers && o.peers.length ? { leftOut: o.peers } : {};
    // the table's own filter: one leaf per entity, or an any of them for several (freqTableClause)
    const leaf = (c: unknown): boolean => { const l = c as { kind?: string; profileType?: string; not?: unknown } | null;
      return !!l && ((l.kind === "genericAssay" && l.profileType === p.profile) || (!!l.not && leaf(l.not))); };
    const own = (c: unknown): boolean => { const any = (c as { any?: unknown[] } | null)?.any;
      return leaf(c) || (Array.isArray(any) && any.length > 0 && any.every(leaf)); };
    const mine = !!o.draft && Array.isArray(o.draft.all) && o.draft.all.some(own);
    const def = mine ? draftWithout(o.draft!, own) : o.draft;
    const unit = p.patientLevel ? "patient" as const : "sample" as const;
    const id = unit === "patient" ? "patient_unique_id" : "sample_unique_id";
    const binary = /^BINARY$/i.test(p.datatype);
    // Freq divides by every selected case, as the portal's, a study without the profile included
    const totals = await Promise.all(byConnection(o.studies, o.connByStudy).map((g) => chQuery<ChRow>("SELECT uniqExact(" + id + ") AS n FROM " + g.conn.db +
      ".sample_derived WHERE " + studyIn(g.studies) + inSamples(cohortSet(g.studies, g.conn.db, def, ctx)), g.conn)));
    const total = totals.reduce((n, r) => n + Number(r.data[0]?.n || 0), 0);
    const base = { profileType: p.profile, name: p.name, ...(p.assayType ? { assayType: p.assayType } : {}), unit, binary, studies: holders, total,
      ...(mine ? { disjunctive: true as const } : {}), ...leftOut };
    if (!holders.length) return { ...base, rows: [] };
    const groups = byConnection(holders, o.connByStudy).map((g) => ({ ...g, set: cohortSet(g.studies, g.conn.db, def, ctx) }));
    const parts = await Promise.all(groups.map((g) =>
      chQuery<ChRow>("SELECT entity_stable_id AS e, trimBoth(value) AS v, uniqExact(" + id + ") AS n FROM " + g.conn.db + ".generic_assay_data_derived\n" +
        "WHERE profile_type = " + sq(p.profile) + " AND profile_stable_id IN (" + g.studies.map((s) => sq(s + "_" + p.profile)).join(",") + ")" +
        (g.set.samples ? "\n  AND if(ifNull(patient_level, 0) = 1, patient_unique_id IN " + g.set.patients + ", sample_unique_id IN " + g.set.samples + ")" : "") + "\n" +
        "GROUP BY e, v", g.conn)));
    const names = new Map((await chQuery<ChRow>(assayEntitySearchSql(holders[0], groups[0].conn.db, p.profile, "", 200), groups[0].conn)).data
      .map((r) => [String(r.entity), String(r.name || "")] as const));
    const counts = new Map<string, { entity: string; value: string; n: number }>();
    for (const r of parts) for (const x of r.data) {
      const value = String(x.v), entity = String(x.e);
      if (!freqTableKeeps(value, binary)) continue;
      const k = entity + "\u0000" + value, was = counts.get(k);
      // the studies' cases are disjoint, so their counts add
      counts.set(k, { entity, value, n: (was?.n || 0) + Number(x.n) });
    }
    return { ...base, rows: [...counts.values()].filter((r) => r.n > 0).map((r) => ({ ...r, name: names.get(r.entity) || r.entity })) };
  })));
  return { tables, notShown };
}

/** a genericAssay clause on this entity, possibly negated: what the chart itself adds */
function isAssayClauseFor(c: unknown, profileType: string, entity: string): boolean {
  const leaf = (x: unknown) => { const l = x as { kind?: string; profileType?: string; entity?: string };
    return !!l && l.kind === "genericAssay" && l.profileType === profileType && l.entity === entity; };
  return leaf(c) || (!!c && leaf((c as { not?: unknown }).not));
}

export async function buildAssayFacets(o: {
  studies: string[]; draft?: CohortDef | null; oncokbPin?: string | null;
  profilesByStudy: Map<string, { profiles?: string[]; gaProfiles?: string[] }>;
  connByStudy?: Map<string, ChConn>;
  charts: { profileType: string; entity: string }[];
}): Promise<AssayFacet[]> {
  const ctx: DefCtx = { oncokbPin: o.oncokbPin, profilesByStudy: o.profilesByStudy };
  return ensureChContext(() => Promise.all(o.charts.slice(0, ASSAY_CHART_LIMIT).map(async ({ profileType, entity }): Promise<AssayFacet> => {
    const holders = o.studies.filter((s) => (o.profilesByStudy.get(s)?.gaProfiles || []).includes(profileType));
    const none = { profileType, entity, kind: "num" as const, total: 0, measured: 0, studies: holders };
    if (!holders.length) return { ...none, error: "no selected study has the generic-assay profile '" + profileType + "'" };
    const own = !!o.draft && Array.isArray(o.draft.all) && o.draft.all.some((c) => isAssayClauseFor(c, profileType, entity));
    const def = own ? draftWithout(o.draft!, (c) => isAssayClauseFor(c, profileType, entity)) : o.draft;
    const groups = byConnection(holders, o.connByStudy).map((g) => ({ ...g, set: cohortSet(g.studies, g.conn.db, def, ctx) }));
    // a value is measured per sample or (patient_level = 1) per patient: each row is tested at its own level
    const assayCond = (set: CohortSet) => set.samples
      ? "\n    AND if(ifNull(patient_level, 0) = 1, patient_unique_id IN " + set.patients + ", sample_unique_id IN " + set.samples + ")" : "";
    // every statement aggregates straight off the table: none projects a patient id, even inside
    // a subquery (the boundary suite's rule for this module)
    // these charts count samples, as the portal's do, or patients for a patient-level profile
    const from = (g: (typeof groups)[number]) => " FROM " + g.conn.db + ".generic_assay_data_derived\n" +
      "  WHERE profile_type = " + sq(profileType) + " AND profile_stable_id IN (" + g.studies.map((s) => sq(s + "_" + profileType)).join(",") + ")\n" +
      "    AND entity_stable_id = " + sq(entity) + assayCond(g.set);
    const num = "WITH " + finiteSql("value") + " AS v\n";
    const notMissing = " AND trimBoth(value) NOT IN (" + ASSAY_MISSING_VALUES.map(sq).join(",") + ")";
    const [first, ...stats] = await Promise.all([
      chQuery<ChRow>(assayEntitySearchSql(holders[0], groups[0].conn.db, profileType, entity, 3), groups[0].conn),
      ...groups.map((g) => chQuery<ChRow>(num +
        "SELECT (SELECT uniqExact(patient_unique_id) FROM " + g.conn.db + ".sample_derived WHERE " + studyIn(g.studies) + inSamples(g.set) + ") AS total_p,\n" +
        "       (SELECT uniqExact(sample_unique_id) FROM " + g.conn.db + ".sample_derived WHERE " + studyIn(g.studies) + inSamples(g.set) + ") AS total_s,\n" +
        "       (SELECT any(datatype)" + from(g) + ") AS dt,\n" +
        "       (SELECT max(ifNull(patient_level, 0))" + from(g) + ") AS pl,\n" +
        "       uniqExact(patient_unique_id) AS nnum_p, uniqExact(sample_unique_id) AS nnum_s, min(v) AS mn, max(v) AS mx,\n" +
        "       quantile(0.5)(v) AS q2, count() AS nv\n" +
        from(g) + " AND v IS NOT NULL", g.conn)),
    ]);
    const st = stats.map((r) => r.data[0] || {});
    const name = String(first.data.find((r) => String(r.entity) === entity)?.name || "");
    // the portal's rule (GenericAssayMapper getGenericAssayDataCounts): patients when the profile is patient-level, else samples
    const unit = st.some((r) => Number(r.pl) === 1) ? "patient" as const : "sample" as const;
    const id = unit === "patient" ? "patient_unique_id" : "sample_unique_id", sfx = unit === "patient" ? "_p" : "_s";
    const total = st.reduce((n, r) => n + Number(r["total" + sfx] || 0), 0);
    const base = { ...none, unit, ...(name && name !== entity ? { name } : {}), total, ...(own ? { disjunctive: true as const } : {}) };
    if (isCategoricalAssay(String(st.find((r) => r.dt)?.dt || ""))) {
      const counts = new Map<string, number>();
      const measured = await Promise.all(groups.map(async (g) => {
        const [r, m] = await Promise.all([
          chQuery<ChRow>("SELECT trimBoth(value) AS v, uniqExact(" + id + ") AS n" + from(g) + notMissing + "\nGROUP BY v", g.conn),
          chQuery<ChRow>("SELECT uniqExact(" + id + ") AS n" + from(g) + notMissing, g.conn),
        ]);
        for (const x of r.data) counts.set(String(x.v), (counts.get(String(x.v)) || 0) + Number(x.n));
        return Number(m.data[0]?.n || 0);
      }));
      const values = [...counts].map(([v, n]) => ({ v, n })).sort((a, b) => b.n - a.n || (a.v < b.v ? -1 : 1)).slice(0, ASSAY_VALUE_LIMIT);
      return { ...base, kind: "cat", measured: measured.reduce((a, b) => a + b, 0), values, distinct: counts.size };
    }
    const measured = st.reduce((n, r) => n + Number(r["nnum" + sfx] || 0), 0);
    const live = st.filter((r) => Number(r.nv) > 0);
    if (!live.length) return { ...base, measured };
    // min and max pool exactly; the median does not, so it is weighted by size
    const nv = live.reduce((n, r) => n + Number(r.nv), 0);
    const wavg = (k: string) => live.reduce((a, r) => a + Number(r[k]) * Number(r.nv), 0) / nv;
    const min = Math.min(...live.map((r) => Number(r.mn))), max = Math.max(...live.map((r) => Number(r.mx)));
    const out = { ...base, measured, min, max, median: wavg("q2") };
    // the bars as the portal draws them: its DataBinner over the entity's values (STS-BAR-1)
    const counted = await Promise.all(groups.map((g) => chQuery<ChRow>(num +
      "SELECT trimBoth(value) AS raw, uniqExact(" + id + ") AS n" + from(g) + " AND v IS NOT NULL\nGROUP BY raw", g.conn)));
    const bins = dataBins(counted.flatMap((r) => r.data.map((x) => ({ value: String(x.raw), count: Number(x.n) }))));
    if (bins.length < 2) return out;
    return { ...out, bins };
  })));
}

/** a gene's mutation-type tables at most, as its other charts */
export const MUTATION_TYPE_CHART_LIMIT = 6;

export async function buildMutationTypeFacets(o: {
  studies: string[]; draft?: CohortDef | null; oncokbPin?: string | null;
  profilesByStudy: Map<string, { profiles?: string[]; gaProfiles?: string[] }>;
  connByStudy?: Map<string, ChConn>;
  genes: string[];
  /** selected studies these tables cannot count (a peer's), named on each */
  leftOut?: string[];
}): Promise<MutationTypeFacet[]> {
  const ctx: DefCtx = { oncokbPin: o.oncokbPin, profilesByStudy: o.profilesByStudy };
  const genes = [...new Set(o.genes.map((g) => String(g).toUpperCase().trim()))]
    .filter((g) => /^[A-Z0-9][A-Z0-9.-]{0,19}$/.test(g)).slice(0, MUTATION_TYPE_CHART_LIMIT);
  const leftOut = o.leftOut && o.leftOut.length ? { leftOut: o.leftOut } : {};
  if (!o.studies.length) return genes.map((gene) => ({ gene, total: 0, rows: [], ...leftOut }));
  const groups = byConnection(o.studies, o.connByStudy);
  /** per connection: the cohort of `def` and its size in samples */
  const base = (def: CohortDef | null | undefined) => Promise.all(groups.map(async (g) => {
    const set = cohortSet(g.studies, g.conn.db, def, ctx);
    const t = await chQuery<ChRow>("SELECT uniqExact(sample_unique_id) AS n FROM " + g.conn.db + ".sample_derived WHERE " + studyIn(g.studies) + inSamples(set), g.conn);
    return { ...g, set, total: Number(t.data[0]?.n || 0) };
  }));
  const own = (gene: string) => (c: unknown) => isMutationTypeLeafFor(c, gene) || isMutationTypeLeafFor((c as { not?: unknown } | null)?.not, gene);
  // the draft as it is, shared by every gene without a filter of its own
  let shared: ReturnType<typeof base> | undefined;
  return ensureChContext(() => Promise.all(genes.map(async (gene): Promise<MutationTypeFacet> => {
    const mine = !!o.draft && Array.isArray(o.draft.all) && o.draft.all.some(own(gene));
    const parts = await (mine ? base(draftWithout(o.draft!, own(gene))) : (shared ??= base(o.draft)));
    const counts = await Promise.all(parts.map((g) => chQuery<ChRow>("SELECT mutation_type AS t, count() AS m, uniqExact(sample_unique_id) AS n\n" +
      "FROM " + g.conn.db + ".genomic_event_derived\n" +
      "WHERE " + genomicStudySql(g.studies) + " AND variant_type = 'mutation' AND hugo_gene_symbol = " + sq(gene) + inSamples(g.set) + "\n" +
      "GROUP BY t", g.conn)));
    const rows = new Map<string, { mutations: number; samples: number }>();
    for (const r of counts) for (const x of r.data) {
      const t = String(x.t), was = rows.get(t) || { mutations: 0, samples: 0 };
      // the studies' samples are disjoint, so their counts add
      rows.set(t, { mutations: was.mutations + Number(x.m), samples: was.samples + Number(x.n) });
    }
    return {
      gene, total: parts.reduce((n, g) => n + g.total, 0),
      // the portal's default order: Freq, then # Mut, descending
      rows: [...rows].map(([type, c]) => ({ type, label: mutationTypeLabel(type), ...c }))
        .sort((a, b) => b.samples - a.samples || b.mutations - a.mutations || (a.type < b.type ? -1 : 1)),
      ...(mine ? { disjunctive: true as const } : {}), ...leftOut,
    };
  })));
}

/** the most (category, value) pairs a violin table may hold */
export const VIOLIN_VALUE_LIMIT = 50_000;

/**
 * The clinical violin tables (STS-VI-1): per sample, the categorical attribute's value and the
 * numeric one's, a patient's value standing for each of its samples, counted by (category, value)
 * over the selection without the numeric attribute's own filter (`n`, what the portal draws the
 * curve and box from) and over the whole selection (`sel`, its # column). Samples with either
 * value missing are not counted, as the portal's.
 */
export async function buildViolinFacets(o: {
  studies: string[]; draft?: CohortDef | null; oncokbPin?: string | null;
  profilesByStudy: Map<string, { profiles?: string[]; gaProfiles?: string[] }>;
  connByStudy?: Map<string, ChConn>;
  charts: { categorical: string; numeric: string }[];
  /** selected studies these tables cannot count (a peer's), named on each */
  leftOut?: string[];
}): Promise<ViolinFacet[]> {
  const ctx: DefCtx = { oncokbPin: o.oncokbPin, profilesByStudy: o.profilesByStudy };
  const leftOut = o.leftOut && o.leftOut.length ? { leftOut: o.leftOut } : {};
  const charts = o.charts.filter((c) => ATTR_NAME_RE.test(c.categorical) && ATTR_NAME_RE.test(c.numeric) && c.categorical !== c.numeric).slice(0, VIOLIN_CHART_LIMIT);
  const groups = byConnection(o.studies, o.connByStudy);
  return ensureChContext(() => Promise.all(charts.map(async ({ categorical, numeric }): Promise<ViolinFacet> => {
    const attrs = [categorical, numeric];
    const parts = await withSampleLevel(attrs, () => Promise.all(groups.map((g) => {
      const full = cohortSet(g.studies, g.conn.db, o.draft, ctx);
      const drawn = o.draft ? cohortSet(g.studies, g.conn.db, draftWithout(o.draft, (c) => clinicalClauseAttr(c) === numeric), ctx) : NO_SET;
      return chQuery<ChRow>(
        "SELECT max(c) AS cat, " + clinicalValueFoldSql("c") + " AS ck, x AS v, count() AS n, countIf(kept) AS sel\n" +
        "FROM (SELECT anyIf(attribute_value, attribute_name = " + sq(categorical) + ") AS c,\n" +
        "             " + finiteSql("anyIf(attribute_value, attribute_name = " + sq(numeric) + ")") + " AS x,\n" +
        "             " + (full.samples ? "sample_unique_id IN " + full.samples : "1") + " AS kept\n" +
        "      FROM " + clinicalTable(g.conn.db, attrs) + "\n" +
        "      WHERE " + studyIn(g.studies) + " AND type = 'sample' AND attribute_name IN (" + attrs.map(sq).join(", ") + ")" +
        (drawn.samples ? "\n        AND sample_unique_id IN " + drawn.samples : "") + "\n" +
        "      GROUP BY sample_unique_id)\n" +
        "WHERE c != '' AND x IS NOT NULL\n" +
        "GROUP BY ck, v LIMIT " + (VIOLIN_VALUE_LIMIT + 1), g.conn);
    })));
    const cats = new Map<string, { spellings: string[]; values: Map<number, { v: number; n: number; sel: number }> }>();
    let pairs = 0;
    for (const r of parts) for (const x of r.data) {
      pairs++;
      const k = String(x.ck), c = cats.get(k) || { spellings: [] as string[], values: new Map<number, { v: number; n: number; sel: number }>() };
      c.spellings.push(String(x.cat));
      const v = Number(x.v), was = c.values.get(v) || { v, n: 0, sel: 0 };
      // the studies' samples are disjoint, so their counts add
      c.values.set(v, { v, n: was.n + Number(x.n), sel: was.sel + Number(x.sel) });
      cats.set(k, c);
    }
    if (pairs > VIOLIN_VALUE_LIMIT) return { categorical, numeric, categories: [], ...leftOut,
      error: "more than " + fmtInt(VIOLIN_VALUE_LIMIT) + " distinct (category, value) pairs; a violin table is drawn over fewer" };
    return {
      categorical, numeric, ...leftOut,
      categories: [...cats.values()].map((c) => ({ category: c.spellings.reduce(keptSpelling, c.spellings[0]), values: [...c.values.values()] })),
    };
  })));
}
