// Federation: an analysis document fulfilled by several *instances* of differing
// trust level.
//
// Two modes, one interface:
//   - patient-level  — the engine may see member ids. All views work.
//   - aggregate-only — the instance answers with counts only, never ids. Compare
//                      and survival work (their inputs decompose into sums);
//                      oncoprint cannot, because its columns ARE patients.
//
// The distinction is enforced STRUCTURALLY, not by a flag: AggregateResolver has
// no method that returns a patient id, so no code path — buggy or otherwise —
// can leak one. Adding such a method is a type error at every call site that
// expects the aggregate contract.
//
// PROTOTYPE NOTE: both resolvers presently talk to the same ClickHouse
// connection; the aggregate-only instance *declines* to expose patient-level
// data rather than being unable to reach it. That is a faithful test of the
// engine (merge math, capability negotiation, honest degradation) and a stub
// for the transport — a real deployment swaps in a second connection
// (data-level federation) or a federation API client to a remote cbio-lab
// (document-level federation) behind the same interface.
import { survivalCountsSql, anchoredSurvivalSql, coxRowsSql, survivalEndpointsSql } from "./survival-queries.ts";
import { chQuery, DB, PRIMARY, connections, materializedCteSupported, loopbackOnlyConn, isAbortError, LoopbackDirectError, withChContext, registerChExternal, hasChExternal, inChContext, studiesChangeWhileRunning, type ChConn } from "./ch.ts";
import { createHash } from "node:crypto";
import { mutationStudySql, sq, genomicStudySql } from "./compiler.ts";
import { canonicalEventName, nameFoldSql, foldedEqualsSql } from "./event-names.ts";
import { linesCtes, lineGapOf, inLineClassesSql, TREATMENT_EVENT } from "./treatment-lines.ts";
import { compileCohortDef, eventTypeMatchSql, memberSamplesSql, lockDriftSql, inCohortSamples, inCohortPatients, bareSampleId } from "./cohort2.ts";
import { axisKind, axisLabel, axisSelect, axisCategoryColor, corrPValue, fitOf, logRuleOf, plotSelects, plotShape, tukey, validateAxis,
  CATEGORY_CAP, COLOR_CAP, DEFAULT_BINS, POINTS_CAP, VIOLIN_BINS,
  plotBinsSql, plotBoxSql, plotCountSql, plotCoverageSql, plotMomentsSql, plotNegativesSql, plotPointsSql, plotOutlierPointsSql, plotStatsSql, plotTableSql, plotViolinSql,
  highlightCohortSql, plotHighlightCountSql, plotScatterPointsSql, plotRankedPointsSql, OQL_NOT_PROFILED,
  type AxisKind, type HighlightPoint, type PlotAxis, type PlotData, type PlotPoint, type PlotRequest, type PlotShape,
  type PlotXYPoint, type SparseCells, type Whiskers, type PointRank, type ViolinBin, type PlotCell, plotExtent } from "./plot.ts";
// re-exported so test/boundary.test.ts sweeps them with the other aggregate SQL builders
export * from "./federation-views.ts";
export { plotBinsSql, plotBoxSql, plotCountSql, plotCoverageSql, plotHighlightCountSql, plotMomentsSql, plotStatsSql, plotTableSql, plotViolinSql };
export type { PlotData, PlotRequest, PlotGroup, PlotPoint, PlotXYPoint, PlotLayer, HighlightPoint, ViolinBin } from "./plot.ts";
import { impactSql } from "./lollipop.ts";
import type { Moments } from "./stats.ts";
// a table view's row queries return ids: imported for PatientLevelResolver.rowsPage, never re-exported
import { checkQuery, pageSql, countsSql, valuesSql, rankSql, summaryOf, type ColumnSummary, type RowSource, type SummaryAsk, type TableQuery } from "./table-query.ts";

/** the colour key: the commonest categories, capped, each with the colour every renderer uses */
/**
 * Each clinical attribute's type and display name as a study declares them: a row per declaration
 * (a, dt, name), metadata only. The resolver reads a plot's axis kinds and titles from it, and
 * lib/clinical-titles.ts the titles every other view needs.
 */
export function clinicalMetaSql(attrs: string[], study: string, db: string): AggregateSql {
  return aggregateSql("SELECT cam.attr_id AS a, upper(cam.datatype) AS dt, cam.display_name AS name\n" +
    "FROM " + clinicalMetaTable(db) + " cam\n" +
    "JOIN " + db + ".cancer_study cs ON cs.cancer_study_id = cam.cancer_study_id\n" +
    "WHERE cs.cancer_study_identifier = " + sq(study) + " AND cam.attr_id IN (" + attrs.map(sq).join(",") + ")");
}

/** a display name as an axis title: trimmed, cut to the 200 characters a label may hold; null when there is none */
export function displayTitle(name: unknown): string | null {
  const n = name == null ? "" : String(name).trim();
  return !n ? null : n.length > 200 ? n.slice(0, 199) + "…" : n;
}

/** a clinical axis titled by its display name, unless the axis already carries a label */
export function named(a: PlotAxis, names: ReadonlyMap<string, string>): PlotAxis {
  return a.source === "clinical" && !a.label && names.has(a.attribute) ? { ...a, label: names.get(a.attribute)! } : a;
}

export function legendFor(values: string[], ring = false, axis?: PlotAxis): { label: string; color: string; ring?: boolean }[] {
  const counts = new Map<string, number>();
  for (const v of values) if (v) counts.set(v, (counts.get(v) || 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, COLOR_CAP)
    .map(([label], i) => ({ label, color: axisCategoryColor(axis, label, i), ...(ring ? { ring: true } : {}) }));
}

const num = (v: unknown): number | null => { if (v == null || v === "") return null; const x = Number(v); return Number.isFinite(x) ? x : null; };
/** a density cell as plotBinsSql answers it */
const binOf = (b: ChRow): PlotCell => {
  const cell: PlotCell = { bx: Number(b.bx), by: Number(b.by), n: Number(b.n) };
  for (const k of ["minX", "maxX", "minY", "maxY"] as const) { const v = num(b[k]); if (v != null) cell[k] = v; }
  return cell;
};
/** a plot's coverage row: the cohort's cases, each axis's, and (patient mode) the patients with several samples */
const coverageOf = (row: Record<string, unknown>): NonNullable<PlotData["coverage"]> =>
  ({ total: Number(row.total || 0), nx: Number(row.nx || 0), ny: Number(row.ny || 0), ...(row.multi != null ? { multi: Number(row.multi) } : {}) });
import type { CohortDef, CohortSizes, CompileCtx, ChRow, ChResult, PatientTimeline } from "./types.ts";
import type { StudyAccess } from "./view-coverage.ts";
import type { OncoprintPeer } from "./oncoprint.ts";
import { PATIENT_ID, patientEventsSql, patientSamplesSql, toEvents, toSamples } from "./patient-timeline.ts";
import { clinicalTable, clinicalMetaTable, ATTR_NAME_RE } from "./custom-data.ts";
import { isGranted } from "./study-access.ts";
import { aggregateOnlyInstances, aggregateOnlyStudies, assertStatementAllowed, assertWithheld, isAggregateOnly, isPooledLabel, minCount, WithheldError, withholdRows } from "./aggregate-only.ts";
import { withholdLollipop } from "./lollipop-withhold.ts";
import { PATIENT_KINDS, type PatientKind } from "./disclosure.ts";
import { finiteSql } from "./sql-number.ts";
import { PUTATIVE_DRIVER, resolveDrivers, type DriverSettings, type ResolvedDrivers } from "./driver-settings.ts";
import { driverAnnotationJoin, oqlEventsSql, oqlFusionFilterSql, oqlMutationFilterSql, parseOql, type OqlPins, type OqlDriverOpts } from "./oql.ts";
import { aggregateSql, cohortSubquery, patientSql, type AggregateSql, type CohortSql, type PatientSql } from "./sql-kinds.ts";
import { DAYS_PER_MONTH } from "./time-units.ts";
import { onSettingsChange, refreshSettings, setting } from "./settings.ts";
import { ONCOKB_TABLE } from "./annotation-store.ts";
import { hotspotKeysSql } from "./hotspots.ts";
import { MUTATION_COLUMNS, mutationRowKeysSql, rowKeySql } from "./mutation-table.ts";
import type { ClinicalColumn } from "./mutation-clinical.ts";
import { annotatingSql, offeredSources, unannotatedOrSql } from "./driver-sql.ts";
import { entrezOf, fusionProteinChangeSql, siteKey, svCallCtes, svDriverSql, svTypeSql } from "./sv-oncokb.ts";
import { variantPins, type VariantPins } from "./variant-annotation.ts";

export type InstanceMode = "patient-level" | "aggregate-only";

export interface Instance {
  id: string;
  mode: InstanceMode;
  /** human label for captions */
  label: string;
  /** the ClickHouse connection (and database) that answers for this instance */
  conn: ChConn;
  /** patient-level to this request's reader alone, by a group's grant (lib/study-access.ts) */
  granted?: true;
}

/** profiled/altered for one alteration type alone */
export interface TypeCounts {
  /** either is null when an aggregate-only study withholds it (lib/aggregate-only.ts) */
  profiled: number | null;
  altered: number | null;
}
/**
 * per (cohort, gene) alteration tallies — the compare view's atom. `profiled`/`altered`/`driver`
 * combine mutation+CNA+structural-variant, matching the oncoprint's "any alteration" convention;
 * `byType` carries the same profiled/altered split PER type, so a caller can tell "0% altered,
 * fully assayed" apart from "0% altered because this whole type was never assayed here" — a study
 * with zero CNA data (no COPY_NUMBER_ALTERATION panel entries at all) would otherwise report a
 * CNA-only gene as a false 0%, indistinguishable from a real negative result.
 */
export interface GeneCounts {
  gene: string; profiled: number; altered: number; driver: number;
  byType: { mutation: TypeCounts; cna: TypeCounts; structuralVariant: TypeCounts };
}
/** (months, event) multiset — pools exactly across instances, carries no ids */
export interface SurvivalCount {
  months: number; event: number; n: number;
  /** delayed-entry time; absent means observed from time zero */
  entry?: number;
}
/** How to re-anchor survival to a timeline event. */
export interface SurvivalAnchor {
  eventType: string; key?: string; value?: string; occurrence?: "FIRST" | "LAST";
}
/**
 * Explicit (months, status) column names, overriding the `<endpoint>_MONTHS`/`<endpoint>_STATUS`
 * naming convention — for a study whose outcome columns don't follow it (a real, not hypothetical,
 * gap: several MSK papers store e.g. `PFS_MONTHS_FIRST_LINE_TX`/`PROGRESSION_STATUS`, which the
 * convention-based endpoint discovery has no way to find). `endpoint` is then purely a display
 * label, not something the engine derives column names from.
 */
export interface EndpointColumns { months: string; status: string }
/** Additive moments for one gene on a continuous profile. */
export interface ProfileMoments { gene: string; n: number; sum: number; sumsq: number }
/** One protein change and how many patients carry it. */
export interface VariantCount {
  gene: string; variant: string; type: string; pos: number | null; n: number;
}
/** Per-gene mutation totals — the denominator, and how much the cap withheld. */
export interface GeneMutationTotal { gene: string; n: number; distinctVariants: number }
export interface VariantReport { variants: VariantCount[]; totals: GeneMutationTotal[]; minCount: number }
/** One (codon, protein change) of a gene: distinct patients carrying it, and raw mutation rows. */
/** `impact`: the change's protein impact class (lib/lollipop.ts impactSql) — absent from a peer on older code */
export interface LollipopChange { gene: string; pos: number | null; change: string; n: number; rows: number; driver: boolean; impact?: string }
/** Raw mutation rows of one type at one codon — what a lollipop's colour is decided from. */
export interface LollipopType { gene: string; pos: number | null; mtype: string; driver: boolean; rows: number }
/** `germlineSamples`: samples with a germline mutation of the gene (status matching /germline/i), the portal's germline rate's numerator */
export interface LollipopTotal { gene: string; patients: number; pairs: number; somaticSamples: number; germlineSamples?: number }
/**
 * A site's per-codon lollipop counts. `annotated` is false when no OncoKB pin was available, in
 * which case every change reads as a driver — cBioPortal's own rule when driver annotation is off.
 */
export interface LollipopReport {
  changes: LollipopChange[]; types: LollipopType[]; totals: LollipopTotal[];
  cohortSamples: number; minCount: number; annotated: boolean;
  /** the germline rate's denominator: the cohort's samples on the study's germline-consented list, or every one with no list (absent from a site on older code) */
  germlineCohortSamples?: number;
  /** the cohort's distinct patients (the stem tooltip's "of M profiled patients"); a site on older code sends none */
  cohortPatients?: number;
  /** the page's driver settings the split followed, when the caller gave them (lollipopCounts' `drivers`) */
  drivers?: DriverSettings;
}
/** Six sums for one gene pair on a continuous profile. Sufficient for Pearson's r. */
export interface PairMoments {
  a: string; b: string;
  n: number; sx: number; sy: number; sxy: number; sxx: number; syy: number;
}
/** One clinical attribute's distribution in one cohort/study — counts or moments. */
export interface AttrStats {
  attribute: string; per: "patient" | "sample"; kind: "cat" | "num";
  /** categorical: the complete value distribution — or, with the `topValues` option, its most
   *  frequent values only, and `distinct` says how many there were in all */
  values?: { v: string; n: number }[];
  distinct?: number;
  /** numeric: additive moments, from which mean and variance are exact */
  n?: number; sum?: number; sumsq?: number; min?: number; max?: number;
  /**
   * numeric (attributeStats' `histograms` option): the complete (value, count) distribution —
   * enough for an exact median/IQR or a rank-sum test, computed by the caller, or summed across
   * studies for a quantile split's pooled cut (proposePartition). Not requested otherwise.
   */
  valueCounts?: { v: number; n: number }[];
  /** true when histograms were requested but this attribute had more than HISTOGRAM_CAP distinct
   *  values — valueCounts is omitted rather than sent truncated, since a quantile or rank sum
   *  from a partial histogram would be wrong, not merely approximate */
  histogramTruncated?: boolean;
  /** set when THIS site declines to describe it, with the reason */
  skipped?: string;
}

/** true when the answer holds values: only those say which level they were counted at */
const holdsValues = (x: AttrStats | undefined): x is AttrStats =>
  !!x && !x.skipped && (x.kind === "cat" ? !!x.values?.length : !!x.n);

/**
 * Answers about one attribute, one per (cohort, study), counted per patient where a study stores
 * it per patient and per sample where per sample. Pooled, they would add patients to samples, so
 * a disagreement is a refusal: why, or null when the answers holding values share one level.
 * `level` is the first value-holding answer's level, for the row that reports either outcome.
 */
export function attributeLevels(answers: { study: string; stat: AttrStats | undefined }[]): { level: "patient" | "sample" | null; conflict: string | null } {
  const held = answers.filter((a): a is { study: string; stat: AttrStats } => holdsValues(a.stat));
  const at = (lvl: string) => [...new Set(held.filter((a) => a.stat.per === lvl).map((a) => a.study))].sort();
  const patient = at("patient"), sample = at("sample");
  const level = held.length ? held[0].stat.per : null;
  if (!patient.length || !sample.length) return { level, conflict: null };
  const both = patient.filter((s) => sample.includes(s));
  const why = both.length
    ? both.join(", ") + (both.length === 1 ? " stores" : " store") + " it both per patient and per sample"
    : "the participating studies store it at different levels (patient in " + patient.join(", ") + "; sample in " + sample.join(", ") + ")";
  return { level, conflict: why + "; its counts would mix patients with samples" };
}
/** One gene pair's 2x2 among samples profiled for BOTH genes. Counts only. */
export interface PairCounts {
  a: string; b: string;
  both: number; onlyA: number; onlyB: number; neither: number; profiled: number;
}

/**
 * Access policy. Some studies in a portal database are consortium- or
 * institution-restricted (GENIE ships "-consortium" cohorts alongside their
 * "-public" counterparts, plus the private cohort). This deployment is a public
 * demo, so those are excluded — and excluded at the ROUTING layer, so no
 * surface can reach them: not the study picker, not a hand-written ?doc= link,
 * not a federation call. Override with STUDY_ALLOW_RESTRICTED=1 in a deployment
 * entitled to the data; add ids to STUDY_DENY to exclude more. STUDY_ALLOW, when set, routes only
 * the studies it lists; a listed study is still subject to STUDY_DENY and the restricted-name rule.
 */
export function isRestrictedStudy(id: string, name = ""): boolean {
  const allow = (setting("STUDY_ALLOW") || "").split(/[,\s]+/).map((x) => x.trim()).filter(Boolean);
  if (allow.length && !allow.includes(id)) return true;
  const extra = (setting("STUDY_DENY") || "").split(/[,\s]+/).map((x) => x.trim()).filter(Boolean);
  if (extra.includes(id)) return true;
  if (setting("STUDY_ALLOW_RESTRICTED") === "1") return false;
  return restrictedByName(id, name);
}

/**
 * A consortium or private study by its id and name, whatever STUDY_ALLOW_RESTRICTED says: one the
 * public portal does not serve. GENIE's convention is a version SUFFIX: "v3.1-consortium" vs
 * "v2.0-public". Match that, not the bare word — several public studies are named after a
 * consortium (GLASS, A5, Pediatric Preclinical Testing) and must not be hidden.
 */
export function restrictedByName(id: string, name = ""): boolean {
  return /-consortium\b/i.test(name) || /\bprivate\b/i.test(name) || /_private$|^private_/i.test(id);
}

/**
 * study -> owning connection, discovered by asking each configured instance
 * which studies it holds. Cached per process. First instance wins a collision,
 * and the collision is reported rather than silently resolved. Restricted
 * studies are never routed, so they are unreachable rather than merely hidden.
 */
let _routing: Map<string, ChConn> | null = null;
export const routingCollisions: string[] = [];
/** ids withheld by policy — used to explain refusals rather than say "unknown" */
export const restrictedStudies = new Set<string>();
// the routing reads the settings (which studies are withheld, which connection is a simulated peer)
onSettingsChange("study-routing", () => { _routing = null; _routingEpoch++; routingCollisions.length = 0; restrictedStudies.clear(); });
let _routingEpoch = 0;
// where studies change while the process runs (studiesChangeWhileRunning), read again after a few seconds
const LOCAL_ROUTING_MS = 5_000;
let _routingAt = 0;
export async function studyRouting(): Promise<Map<string, ChConn>> {
  await refreshSettings();
  if (_routing && studiesChangeWhileRunning() && Date.now() - _routingAt > LOCAL_ROUTING_MS) _routing = null;
  if (_routing) return _routing;
  // One build at a time, shared by every caller that arrives while it runs: a cold request asks
  // for hundreds of studies' routes at once, and each starting its own build sent hundreds of
  // queries (and, with a simulated peer, hundreds of federation calls) for one answer. The build answers
  // them all, so no one reader's cancellation stops it.
  return _routingBuild ??= withChContext({}, buildRouting).finally(() => { _routingBuild = null; });
}
let _routingBuild: Promise<Map<string, ChConn>> | null = null;

async function buildRouting(): Promise<Map<string, ChConn>> {
  const epoch = _routingEpoch;
  const map = new Map<string, ChConn>();
  let complete = true;
  for (const conn of connections()) {
    try {
      // the simulated peer's studies are learned from it, through the federation API, like a real peer's
      const rows = conn.id === loopbackOnlyConn()?.id
        ? (await (await import("./federation-remote.ts")).loopbackStudies()).map(({ id, name }) => ({ id, name }))
        : (await chQuery<{ id: string; name: string }>(
          "SELECT cancer_study_identifier AS id, name FROM " + conn.db + ".cancer_study", conn)).data;
      for (const { id, name } of rows) {
        if (isRestrictedStudy(id, name)) { restrictedStudies.add(id); continue; }
        if (map.has(id)) { routingCollisions.push(id); continue; } // first instance wins; surfaced, not hidden
        map.set(id, conn);
      }
    } catch (e) {
      // A CANCELLED query says nothing about the instance — the reader simply left. Swallowing
      // it here and memoizing the result below poisoned the process: the map cached empty, every
      // later request answered "unknown study <x>", and only a restart cleared it. Let it out.
      if (isAbortError(e)) throw e;
      // and a query the boundary refused (lib/ch.ts) is a bug to see, not an instance that is down
      if (e instanceof LoopbackDirectError) throw e;
      complete = false; /* an unreachable instance simply contributes no studies */
    }
  }
  // Only a complete answer is worth remembering; a partial one would outlive the outage that
  // produced it, and a transient failure would look permanent.
  // nor is one built under settings that have since changed
  if (epoch !== _routingEpoch) complete = false;
  if (complete) _routing = map;
  _routingAt = Date.now();
  return map;
}

/**
 * The connection that holds `study`. A study that is not routed is refused rather than looked
 * for on PRIMARY: restricted studies are left out of the routing map precisely so that no
 * surface can reach them, and a default connection would reach them anyway.
 */
export async function routeStudy(study: string): Promise<ChConn> {
  const conn = (await studyRouting()).get(study);
  if (conn) return conn;
  if (restrictedStudies.has(study))
    throw new Error("study '" + study.slice(0, 60) + "' is consortium/private-access and is excluded from this deployment");
  throw new Error("unknown study '" + study.slice(0, 60) + "'");
}

/**
 * The connection for a request that returns patient or sample identifiers to the caller (an
 * oncoprint's columns, one column's detail, a selection's patients). Refused for a study this
 * deployment holds only in aggregate, and for one a federation peer holds: that study's data is
 * the peer's to answer, through its federation API.
 */
export async function patientLevelConn(study: string, what = "this request lists patients"): Promise<ChConn> {
  const { peerForStudy } = await import("./federation-remote.ts");
  const peer = await peerForStudy(study);
  if (peer) throw new Error(what + ", and " + study + " is held by " + peer.label + ", a federation peer that does not answer this request");
  const inst = await instanceForStudy(study);
  if (inst.mode !== "patient-level")
    throw new Error(what + ", and " + inst.label + " is not entitled to patient-level data (" + study + ")");
  return inst.conn;
}

export async function instanceForStudy(study: string): Promise<Instance> {
  const conn = await routeStudy(study);
  const held = aggregateOnlyInstances().includes(conn.id) || aggregateOnlyStudies().includes(study) || isAggregateOnly(study, conn.db);
  const agg = held && !isGranted(study);
  return {
    id: conn.id,
    mode: agg ? "aggregate-only" : "patient-level",
    ...(held && !agg ? { granted: true as const } : {}),
    label: conn.label + (agg ? " (aggregate-only)" : held ? " (patient-level by your group's access)" : ""),
    conn
  };
}

// ---------------------------------------------------------------------------
// SQL builders shared by both resolvers. The aggregate resolver needs these
// pushed into ClickHouse (it may not pull rows back and tally in JS); the
// patient-level resolver benefits from the same pushdown.
// ---------------------------------------------------------------------------

/** a `*_unique_id` column of this study as a bare id */
const bareId = (col: string, study: string): string => "replaceOne(" + col + ", " + sq(study + "_") + ", '')";

/**
 * A clinical_data_derived row of the cohort: a sample row by its sample (the cohort's own samples,
 * never a patient's others), a patient row by its patient (the owners of the cohort's samples).
 */
export function inCohortClinical(study: string, alias = ""): string {
  return "((" + alias + "type = 'sample' AND " + inCohortSamples(bareSampleId(alias + "sample_unique_id", study)) + ")" +
    " OR (" + alias + "type = 'patient' AND " + inCohortPatients(bareId(alias + "patient_unique_id", study)) + "))";
}

/**
 * high-level CNA only, matching the oncoprint/compare convention (±2), and only calls a covering panel
 * made: an off-panel call is in neither side of a frequency, as on cBioPortal's study view and OncoPrint
 */
export const ALTERED_COND = "((g.variant_type != 'cna' OR abs(g.cna_alteration) >= 2) AND NOT g.off_panel)";

export function driverJoin(pin: string): string {
  return driverAnnotationJoin(pin, "LEFT");
}

/**
 * Per-gene (profiled, altered, driver) counts of the cohort's SAMPLES in one study, as cBioPortal's
 * gene tables count them, BOTH combined (vtype
 * = 'any', matching the oncoprint's "any alteration" convention) and split per alteration type
 * (vtype = 'mutation' | 'cna' | 'structural_variant') — computed entirely in the database,
 * counts only, no ids.
 *
 * The per-type split exists so a caller can tell "0% altered, fully assayed" apart from "0%
 * altered because this whole type was never assayed here": a study with zero CNA data has no
 * COPY_NUMBER_ALTERATION rows in sample_to_gene_panel_derived, so a CNA-only gene's 'cna' row
 * naturally comes back with profiled=0 — a signal the combined 'any' row alone cannot carry,
 * since it can only ever say "altered" or "not altered", never "never checked".
 */
export function geneCountsSql(cohortSql: string, genes: string[], study: string, pin: string | null, db: string = DB): AggregateSql {
  const sid = bareSampleId("g.sample_unique_id", study);
  const covSid = bareSampleId("sp.sample_unique_id", study);
  const geneList = genes.map(sq).join(",");
  return aggregateSql((
    "WITH cohort AS (" + cohortSql + "),\n" +
    "altered AS (\n" +
    "  SELECT g.hugo_gene_symbol AS gene, " + sid + " AS sid, g.variant_type AS vtype,\n" +
    (pin ? "         max(ann.is_driver) AS is_driver\n" : "         0 AS is_driver\n") +
    "  FROM " + db + ".genomic_event_derived g\n" +
    (pin ? driverJoin(pin) : "") +
    "  WHERE " + genomicStudySql(study, "g") + "\n" +
    "    AND g.hugo_gene_symbol IN (" + geneList + ") AND " + ALTERED_COND + "\n" +
    "    AND " + inCohortSamples(sid) + "\n" +
    "  GROUP BY gene, sid, vtype\n" +
    "),\n" +
    "covered AS (\n" +
    "  SELECT DISTINCT pg.gene AS gene, " + covSid + " AS sid,\n" +
    "         multiIf(sp.alteration_type = 'MUTATION_EXTENDED', 'mutation',\n" +
    "                 sp.alteration_type = 'COPY_NUMBER_ALTERATION', 'cna', 'structural_variant') AS vtype\n" +
    "  FROM " + db + ".sample_to_gene_panel_derived sp\n" +
    "  JOIN " + db + ".gene_panel_to_gene_derived pg ON pg.gene_panel_id = sp.gene_panel_id AND pg.gene IN (" + geneList + ")\n" +
    "  WHERE sp.cancer_study_identifier = " + sq(study) + "\n" +
    "    AND sp.alteration_type IN ('MUTATION_EXTENDED','COPY_NUMBER_ALTERATION','STRUCTURAL_VARIANT')\n" +
    "    AND " + inCohortSamples(covSid) + "\n" +
    "),\n" +
    "raw AS (\n" +
    "  SELECT gene, sid, vtype, max(is_alt) AS is_alt, max(is_drv) AS is_drv\n" +
    "  FROM (\n" +
    "    SELECT gene, sid, vtype, 1 AS is_alt, is_driver > 0 AS is_drv FROM altered\n" +
    "    UNION ALL\n" +
    "    SELECT gene, sid, vtype, 0 AS is_alt, 0 AS is_drv FROM covered\n" +
    "  )\n" +
    "  GROUP BY gene, sid, vtype\n" +
    "),\n" +
    "perSample AS (\n" +
    "  SELECT gene, sid, max(is_alt) AS is_alt, max(is_drv) AS is_drv\n" +
    "  FROM raw GROUP BY gene, sid\n" +
    ")\n" +
    "SELECT gene, vtype,\n" +
    "       uniqExact(sid) AS profiled, uniqExactIf(sid, is_alt = 1) AS altered, uniqExactIf(sid, is_drv = 1) AS driver\n" +
    "FROM raw GROUP BY gene, vtype\n" +
    "UNION ALL\n" +
    "SELECT gene, 'any' AS vtype,\n" +
    "       uniqExact(sid) AS profiled, uniqExactIf(sid, is_alt = 1) AS altered, uniqExactIf(sid, is_drv = 1) AS driver\n" +
    "FROM perSample GROUP BY gene"
  ));
}

/**
 * Per-PAIR 2x2 counts for one cohort in one study: of the cohort's samples profiled for
 * both genes, how many carry both alterations, one, or neither (cBioPortal counts samples).
 *
 * Returns four counts per pair and nothing else — which is the whole privacy
 * argument in one line. The alternative shape (a per-sample alteration bitmask,
 * which would answer every pair at once and be cheaper) is deliberately NOT used:
 * a bitmask row with n=1 is one sample's complete genomic profile.
 *
 * "Profiled for both" is computed here, against this study's own panels, because
 * only this instance knows what its panels cover. That is also why a federated
 * co-occurrence is more correct than one computed from pooled exports.
 */
/**
 * A table's rows per cohort and study: kept by the query (`n`), every one (`all`), and duplicates among
 * every one (`dup`, RowSource.duplicateKey); with RowSource.units, the distinct samples (`ns`) and
 * patients (`np`) among those kept. The Mutations and SV tables page only their own instances' rows (no
 * `remote`), so today a peer's counts never carry `dup`.
 */
export interface RowCounts { cohort: string; study: string; n: number; all: number; dup?: number; ns?: number; np?: number;
  /** the columns a local count was asked to summarise (countsSql `summarize`), over every row of the part */
  sums?: ColumnSummary[] }
/** the query's lines a Mutations tab follows, and how their DRIVER reads */
export interface LollipopOql { lines: string[]; drivers?: DriverSettings }
/**
 * The Mutations tab's table query for one gene (its search over the shown columns, its column filters),
 * which the portal's lollipop and badges follow (MUT-FM-1); the table's Alteration and Protein Position
 * filters, the grid's and the plot's own selection, are not applied to them.
 */
export interface LollipopRows extends Pick<TableQuery, "search" | "filters" | "columns"> { gene: string;
  /** the table's clinical-attribute columns the query may name (MUT-COL-36), as the mutations view read them */
  clinical?: ClinicalColumn[] }
/** each gene's mutation filter under the query's lines, where one applies */
export function mutationFilters(oql: LollipopOql, genes: string[], o: { study: string; db: string; oncokbPin: string | null; hotspotPins: VariantPins | null }): MutationFilters {
  const out: MutationFilters = {};
  for (const g of genes) {
    const f = oqlMutationFilterSql(oql.lines, g, { study: o.study, db: o.db, oncokbPin: o.oncokbPin,
      ...(oql.drivers !== undefined ? { drivers: oql.drivers, hotspotPins: o.hotspotPins ?? undefined } : {}) });
    if (f !== null) out[g] = f;
  }
  return out;
}

/** how a pair's query lines read: the page's driver settings and the profiles its EXP / PROT read */
export interface PairOql { drivers?: DriverSettings; exp?: string; prot?: string; ifHeld?: boolean }

/** what a line's track is matched with: the study's pins and profiles, the page's driver settings and EXP / PROT profiles */
export interface PairOqlSql extends OqlDriverOpts { oncokbPin?: string | null; profiles?: string[]; pins?: OqlPins }

export function pairCountsSql(cohortSql: string, pairs: [string, string][], study: string, db: string = DB, oql?: PairOqlSql): AggregateSql {
  // a pair names two TRACKS: a gene, or (with `oql`) a query line written back, "KRAS: AMP"
  const tracks = [...new Set(pairs.flat())];
  const lineOf = new Map<string, string>();
  if (oql) for (const t of tracks) if (t.includes(":")) lineOf.set(t, parseOql(t)[0].gene);
  const geneOf = (t: string): string => lineOf.get(t) ?? t;
  const genes = [...new Set(tracks.map(geneOf))];
  const bare = tracks.filter((t) => !lineOf.has(t));
  const geneList = genes.map(sq).join(",");
  const sid = bareSampleId("g.sample_unique_id", study);
  const covSid = bareSampleId("sp.sample_unique_id", study);
  const arr = (f: (p: [string, string]) => string) => "[" + pairs.map((p) => sq(f(p))).join(",") + "]";
  const bothCov = "has(cov, gna) AND has(cov, gnb)";
  const altered = [
    ...(bare.length ? ["  SELECT DISTINCT g.hugo_gene_symbol AS gene, " + sid + " AS sid\n" +
      "  FROM " + db + ".genomic_event_derived g\n" +
      "  WHERE " + genomicStudySql(study, "g") + "\n" +
      "    AND g.hugo_gene_symbol IN (" + bare.map(sq).join(",") + ") AND " + ALTERED_COND + "\n" +
      "    AND " + inCohortSamples(sid)] : []),
    // a line's track: the samples its OQL matches (lib/oql.ts), as the portal's OQL-filtered data
    ...[...lineOf.keys()].map((t) => "  SELECT DISTINCT " + sq(t) + " AS gene, e.sid AS sid\n" +
      "  FROM (" + oqlEventsSql(t, { ...oql, study, db }) + ") e\n" +
      "  WHERE " + inCohortSamples("e.sid"))
  ];
  return aggregateSql((
    "WITH cohort AS (" + cohortSql + "),\n" +
    "altered AS (\n" + altered.join("\n  UNION ALL\n") + "\n" +
    "),\n" +
    "covered AS (\n" +
    "  SELECT DISTINCT pg.gene AS gene, " + covSid + " AS sid\n" +
    "  FROM " + db + ".sample_to_gene_panel_derived sp\n" +
    "  JOIN " + db + ".gene_panel_to_gene_derived pg ON pg.gene_panel_id = sp.gene_panel_id AND pg.gene IN (" + geneList + ")\n" +
    "  WHERE sp.cancer_study_identifier = " + sq(study) + " AND sp.alteration_type = 'MUTATION_EXTENDED'\n" +
    "    AND " + inCohortSamples(covSid) + "\n" +
    "),\n" +
    // one row per sample carrying the two gene sets it belongs to
    "pp AS (\n" +
    "  SELECT sid,\n" +
    "         groupUniqArrayIf(gene, k = 1) AS alt,\n" +
    "         groupUniqArrayIf(gene, k = 0) AS cov\n" +
    "  FROM (SELECT gene, sid, 1 AS k FROM altered UNION ALL SELECT gene, sid, 0 AS k FROM covered)\n" +
    "  GROUP BY sid\n" +
    ")\n" +
    "SELECT ga, gb,\n" +
    "       countIf(" + bothCov + ") AS profiled,\n" +
    "       countIf(" + bothCov + " AND has(alt, ga) AND has(alt, gb)) AS both,\n" +
    "       countIf(" + bothCov + " AND has(alt, ga) AND NOT has(alt, gb)) AS only_a,\n" +
    "       countIf(" + bothCov + " AND NOT has(alt, ga) AND has(alt, gb)) AS only_b\n" +
    "FROM pp\n" +
    "ARRAY JOIN " + arr((p) => p[0]) + " AS ga, " + arr((p) => p[1]) + " AS gb, " + arr((p) => geneOf(p[0])) + " AS gna, " + arr((p) => geneOf(p[1])) + " AS gnb\n" +
    "GROUP BY ga, gb"
  ));
}

/**
 * Per-gene (n, sum, sum of squares) on a continuous profile.
 *
 * Used to build a z-score REFERENCE distribution. Note what this enables: an
 * instance that will never disclose a patient — and so can contribute no
 * oncoprint columns — can still contribute three totals per gene, which is
 * enough to define the population the drawn columns are scored against. The
 * reference gets broader without anyone's values moving.
 */
export function profileMomentsSql(cohortSql: string, genes: string[], profileType: string, study: string, db: string = DB): AggregateSql {
  const pid = bareId("sd.patient_unique_id", study);
  // each patient's mean over its in-cohort samples, as the oncoprint's patient-mode heatmap takes them
  return aggregateSql((
    "WITH cohort AS (" + cohortSql + "),\n" +
    "vals AS (\n" +
    "  SELECT " + pid + " AS pid, ga.hugo_gene_symbol AS gene,\n" +
    "         avg(" + finiteSql("ga.alteration_value") + ") AS v\n" +
    "  FROM " + db + ".genetic_alteration_derived ga\n" +
    "  JOIN " + db + ".sample_derived sd ON sd.sample_unique_id = ga.sample_unique_id\n" +
    "  WHERE ga.cancer_study_identifier = " + sq(study) + " AND ga.profile_type = " + sq(profileType) + "\n" +
    "    AND ga.hugo_gene_symbol IN (" + genes.map(sq).join(",") + ")\n" +
    "    AND " + finiteSql("ga.alteration_value") + " IS NOT NULL\n" +
    "    AND " + inCohortSamples(bareSampleId("ga.sample_unique_id", study)) + "\n" +
    "  GROUP BY pid, gene\n" +
    ")\n" +
    "SELECT gene, count() AS n, sum(v) AS sx, sum(v * v) AS sxx FROM vals GROUP BY gene"
  ));
}

/** Display cap on variants per gene; the per-gene total is reported separately. */
export const VARIANT_LIMIT = 100;

/**
 * Per-protein-change patient counts for a gene — the lollipop's data: the patients with the change
 * in one of the cohort's samples (a patient's samples outside the cohort do not count).
 *
 * NOTE that the codon is PARSED from the protein-change string (the schema has
 * no position column), so a variant whose change does not contain a number is
 * counted but not positioned, and says so rather than being dropped or placed
 * at zero.
 *
 * This is the most disclosive aggregate in the system: a private variant seen
 * in one patient is close to an identifier. `minCount` is the floor a site
 * applies BEFORE returning anything, which is where small-cell suppression
 * belongs — at the data holder, not at the coordinator.
 */
export function variantCountsSql(cohortSql: string, genes: string[], study: string, minCount = 1, db: string = DB): AggregateSql {
  const sid = bareSampleId("sample_unique_id", study);
  const floor = Math.max(1, Math.floor(minCount));
  return aggregateSql((
    "WITH cohort AS (" + cohortSql + ")\n" +
    "SELECT hugo_gene_symbol AS gene, mutation_variant AS variant,\n" +
    "       any(mutation_type) AS mtype,\n" +
    "       toUInt32OrNull(extract(mutation_variant, '([0-9]+)')) AS pos,\n" +
    "       uniqExact(patient_unique_id) AS n\n" +
    "FROM " + db + ".genomic_event_derived\n" +
    "WHERE " + genomicStudySql(study) + " AND variant_type = 'mutation'\n" +
    "  AND hugo_gene_symbol IN (" + genes.map(sq).join(",") + ")\n" +
    "  AND mutation_variant != ''\n" +
    "  AND " + inCohortSamples(sid) + "\n" +
    "GROUP BY gene, variant, pos\n" +
    "HAVING n >= " + floor + "\n" +
    "ORDER BY n DESC\n" +
    "LIMIT " + VARIANT_LIMIT + " BY gene"
  ));
}

/**
 * The lollipop's rows, counted the way cBioPortal's results-page mutation tab counts them
 * (react-mutation-mapper): one stem per codon — the stored proteinPosStart, never parsed from
 * the change string — whose height is the number of distinct (patient, protein change) pairs
 * there, from the cohort's own samples only. The four builders below share this CTE. The suppression floor applies to a
 * (codon, change) pair's patient count, at the data holder, before anything leaves.
 *
 * The study's structural variants join as the portal's Mutations tab lists them (ResultsViewPageStore
 * mutationsByGene; `sv` 1): one row under each queried gene that is a partner, its change the
 * protein change the portal builds, type Fusion, no codon, labelled with site 1's gene (`rgene`), a
 * driver by the pair's no-tumour-type OncoKB call (lib/sv-oncokb.ts). They count in the badges and,
 * under site 1's gene, in the somatic frequency, but draw no stem.
 */
/** per gene, the condition on its mutation_derived rows the query's OQL keeps (lib/oql.ts oqlMutationFilterSql) */
export type MutationFilters = Record<string, string>;
const filteredGenesSql = (genes: string[], filters?: MutationFilters): string =>
  !filters || !Object.keys(filters).length ? ""
    : "\n             AND (" + genes.map((g) => "(`GENE.hugoGeneSymbol` = " + sq(g) + (filters[g] ? " AND " + filters[g] : "") + ")").join("\n               OR ") + ")";

/**
 * The mutation table's rows for one gene under its search and column filters (lib/mutation-table.ts
 * mutationRowKeysSql): `keys` selects their (sid, proteinChange, mutationType, rowKeySql).
 */
export interface LollipopRowKeys { gene: string; keys: string }

function lollipopCte(cohortSql: string, genes: string[], study: string, minCount: number, pin: string | null, db: string, hotspotPins: VariantPins | null = null,
  filters?: MutationFilters, fusionLines?: string[], drivers?: ResolvedDrivers, rowKeys?: LollipopRowKeys): string {
  const floor = Math.max(1, Math.floor(minCount));
  const list = genes.map(sq).join(",");
  if (drivers) return lollipopCteWith(cohortSql, genes, study, floor, pin, db, hotspotPins, filters, fusionLines, drivers, list, rowKeys);
  const fusionDriver = pin ? svDriverSql("vn") : "toUInt8(1)";
  // a driver by OncoKB or as a Cancer Hotspot, the portal's default sources. With no pin there is no
  // annotation to split drivers from VUS, and cBioPortal then colours everything as a driver; the
  // report says which happened
  const hotspotKeys = pin && hotspotPins ? hotspotKeysSql(db, [study], genes, hotspotPins) : null;
  const driver = pin
    ? "if((`GENE.hugoGeneSymbol`, proteinChange) IN (SELECT hugo_gene_symbol, alteration FROM " + ONCOKB_TABLE + "\n" +
      "        WHERE oncokb_version = " + sq(pin) + " AND is_driver AND alteration_type = 'MUTATION' AND hugo_gene_symbol IN (" + list + "))" +
      (hotspotKeys ? "\n        OR (`GENE.hugoGeneSymbol`, proteinChange, ifNull(mutationType, '')) IN (" + hotspotKeys + ")" : "") + ", 1, 0)"
    : "1";
  return lollipopCteSql(cohortSql, genes, study, floor, pin, db, filters, fusionLines, list, driver, fusionDriver, rowKeys);
}

/**
 * The CTE under the page's driver settings (lib/driver-settings.ts), as the portal's Mutations tab calls
 * a mutation a putative driver (annotateMutationPutativeDriver): any switched-on source that is offered —
 * the study's own Putative_Driver call, a counted tier, OncoKB at the pin, a Cancer Hotspot. A fusion has
 * only OncoKB's pair call. With no source annotating, every row is filed as a driver, the one class the
 * grid then shows per type.
 */
function lollipopCteWith(cohortSql: string, genes: string[], study: string, floor: number, pin: string | null, db: string, hotspotPins: VariantPins | null,
  filters: MutationFilters | undefined, fusionLines: string[] | undefined, d: ResolvedDrivers, list: string, rowKeys?: LollipopRowKeys): string {
  const src = offeredSources(d, pin, hotspotPins);
  const or: string[] = [];
  if (d.custom) or.push("ifNull(driverFilter, '') = " + sq(PUTATIVE_DRIVER));
  if (d.tiers === null) or.push("ifNull(driverTiersFilter, '') != ''");
  else if (d.tiers.length) or.push("ifNull(driverTiersFilter, '') IN (" + d.tiers.map(sq).join(", ") + ")");
  if (src.oncokb) or.push("(`GENE.hugoGeneSymbol`, proteinChange) IN (SELECT hugo_gene_symbol, alteration FROM " + ONCOKB_TABLE + "\n" +
    "        WHERE oncokb_version = " + sq(pin!) + " AND is_driver AND alteration_type = 'MUTATION' AND hugo_gene_symbol IN (" + list + "))");
  const hotspotKeys = src.hotspots ? hotspotKeysSql(db, [study], genes, hotspotPins!) : null;
  if (hotspotKeys) or.push("(`GENE.hugoGeneSymbol`, proteinChange, ifNull(mutationType, '')) IN (" + hotspotKeys + ")");
  const annotating = annotatingSql(d, src.sure, db, study);
  const driver = unannotatedOrSql(annotating, or.length ? "toUInt8(" + or.join("\n        OR ") + ")" : "toUInt8(0)");
  const fusionDriver = unannotatedOrSql(annotating, src.oncokb ? svDriverSql("vn") : "toUInt8(0)");
  return lollipopCteSql(cohortSql, genes, study, floor, pin, db, filters, fusionLines, list, driver, fusionDriver, rowKeys);
}

function lollipopCteSql(cohortSql: string, genes: string[], study: string, floor: number, pin: string | null, db: string,
  filters: MutationFilters | undefined, fusionLines: string[] | undefined, list: string, driver: string, fusionDriver: string, rowKeys?: LollipopRowKeys): string {
  const fusionFilter = fusionLines ? oqlFusionFilterSql(fusionLines, "v.gene1", "v.gene2", fusionDriver) : null;
  return (
    "WITH cohort AS (" + cohortSql + "),\n" +
    (pin ? svCallCtes(db, genes, pin, { gene: "sva", pair: "svp" }) : "") +
    "     v AS (SELECT pt.stable_id AS pid, smp.stable_id AS sid, ifNull(g1.hugo_gene_symbol, '') AS gene1, ifNull(g2.hugo_gene_symbol, '') AS gene2,\n" +
    "                  sv.class AS class, sv.event_info AS eventInfo, sv.sv_status AS status, sv.site1_chromosome AS chr, sv.site1_position AS start,\n" +
    "                  " + siteKey("sv.site1_entrez_gene_id") + " AS k1, " + siteKey("sv.site2_entrez_gene_id") + " AS k2\n" +
    "           FROM " + db + ".structural_variant sv\n" +
    "           JOIN " + db + ".genetic_profile gp ON gp.genetic_profile_id = sv.genetic_profile_id\n" +
    "           JOIN " + db + ".cancer_study cs ON cs.cancer_study_id = gp.cancer_study_id\n" +
    "           JOIN " + db + ".sample smp ON smp.internal_id = sv.sample_id\n" +
    "           JOIN " + db + ".patient pt ON pt.internal_id = smp.patient_id\n" +
    "           LEFT JOIN " + db + ".gene g1 ON g1.entrez_gene_id = sv.site1_entrez_gene_id\n" +
    "           LEFT JOIN " + db + ".gene g2 ON g2.entrez_gene_id = sv.site2_entrez_gene_id\n" +
    "           WHERE cs.cancer_study_identifier = " + sq(study) + " AND gp.genetic_alteration_type = 'STRUCTURAL_VARIANT'\n" +
    "             AND (sv.site1_entrez_gene_id IN (" + entrezOf(db, genes) + ") OR sv.site2_entrez_gene_id IN (" + entrezOf(db, genes) + "))\n" +
    "             AND " + inCohortSamples("smp.stable_id") + "),\n" +
    "     " + (rowKeys ? "ma" : "m") + " AS (SELECT `GENE.hugoGeneSymbol` AS gene, proteinPosStart AS pos, proteinChange AS change, mutationType AS mtype,\n" +
    "                  patientId AS pid, sampleId AS sid, mutationStatus AS status, " + driver + " AS driver, toUInt8(0) AS sv, gene AS rgene,\n" +
    "                  " + rowKeySql("chr", "startPosition", "endPosition", "referenceAllele", "tumorSeqAllele") + " AS rk\n" +
    "           FROM " + db + ".mutation_derived\n" +
    "           WHERE " + mutationStudySql(study) + " AND `GENE.hugoGeneSymbol` IN (" + list + ")\n" +
    "             AND molecularProfileId NOT LIKE '%uncalled%' AND proteinChange != ''\n" +
    "             AND " + inCohortSamples("sampleId") + filteredGenesSql(genes, filters) + "\n" +
    "           UNION ALL\n" +
    "           SELECT arrayJoin(arrayFilter(x -> x IN (" + list + "), arrayDistinct([v.gene1, v.gene2]))) AS gene, NULL AS pos,\n" +
    "                  " + fusionProteinChangeSql("v.") + " AS change, 'Fusion' AS mtype, v.pid AS pid, v.sid AS sid, v.status AS status,\n" +
    "                  " + fusionDriver + " AS driver, toUInt8(1) AS sv, v.gene1 AS rgene, " + rowKeySql("v.chr", "v.start", "NULL", "NULL", "NULL") + " AS rk\n" +
    "           FROM v" +
    (pin ? "\n           LEFT JOIN sva AS a1 ON a1.gene = v.gene1 AND v.gene1 != '' LEFT JOIN sva AS a2 ON a2.gene = v.gene2 AND v.gene2 != ''\n" +
      "           LEFT JOIN svp AS vn ON vn.site1_entrez = v.k1 AND vn.site2_entrez = v.k2 AND vn.sv_type = " + svTypeSql("v.") + " AND vn.tumor_type = ''" : "") +
    (fusionFilter ? "\n           WHERE " + fusionFilter : "") + "),\n" +
    // the table's search and filters narrow its gene's rows here, as the portal's filtered data does the lollipop's and badges'
    (rowKeys ? "     m AS (SELECT * FROM ma WHERE gene != " + sq(rowKeys.gene) + " OR (sid, change, ifNull(mtype, ''), rk) IN (\n" + rowKeys.keys + ")),\n" : "") +
    "     kept AS (SELECT gene, pos, change FROM m GROUP BY gene, pos, change HAVING uniqExact(pid) >= " + floor + ")\n"
  );
}
/** Per (codon, change): distinct patients (the height), raw rows (the label's ordering), and the change's
 * driver status and protein impact class (its commonest), so the plot can be filtered by class in the browser. */
export function lollipopChangesSql(cohortSql: string, genes: string[], study: string, minCount = 1, pin: string | null = null, db: string = DB, hotspotPins: VariantPins | null = null,
  filters?: MutationFilters, fusionLines?: string[], drivers?: ResolvedDrivers, rowKeys?: LollipopRowKeys): AggregateSql {
  return aggregateSql(lollipopCte(cohortSql, genes, study, minCount, pin, db, hotspotPins, filters, fusionLines, drivers, rowKeys) +
    "SELECT gene, pos, change, uniqExact(pid) AS n, count() AS rows, max(driver) AS driver, topK(1)(" + impactSql("mtype") + ")[1] AS impact\n" +
    "FROM m WHERE sv = 0 GROUP BY gene, pos, change HAVING n >= " + Math.max(1, Math.floor(minCount)));
}
/**
 * Per (codon, mutation type, driver): raw rows — a codon's colour is decided from these, and the
 * gene's Driver/VUS tally by type is their sum. A mutation with no codon has pos NULL and still
 * counts toward the tally (the portal's badges count every mutation row), so the floor's
 * membership test compares pos through ifNull rather than letting NULL fail the tuple match.
 */
export function lollipopTypesSql(cohortSql: string, genes: string[], study: string, minCount = 1, pin: string | null = null, db: string = DB, hotspotPins: VariantPins | null = null,
  filters?: MutationFilters, fusionLines?: string[], drivers?: ResolvedDrivers, rowKeys?: LollipopRowKeys): AggregateSql {
  return aggregateSql(lollipopCte(cohortSql, genes, study, minCount, pin, db, hotspotPins, filters, fusionLines, drivers, rowKeys) +
    "SELECT gene, pos, mtype, driver, count() AS rows\n" +
    "FROM m WHERE (gene, ifNull(pos, -1), change) IN (SELECT gene, ifNull(pos, -1), change FROM kept) GROUP BY gene, pos, mtype, driver");
}
/**
 * Per gene: mutated patients and distinct (patient, change) pairs (mutations only: a fusion has no
 * stem), and samples with a somatic mutation or fusion — a fusion under site 1's gene only, as the
 * portal counts its rows by their gene (MutationUtils somaticMutationRate). A row is germline when its
 * status contains "germline" in any case (/germline/i), somatic otherwise, a missing status included.
 */
/**
 * With `drivers`, the stems' and badges' pins too (`pins`), so a DRIVER line keeps the same rows here as
 * there; `annotating` then says whether the settings tell this study's mutations apart at all.
 */
export function lollipopTotalsSql(cohortSql: string, genes: string[], study: string, db: string = DB, filters?: MutationFilters,
  fusions?: { lines: string[]; pin: string | null }, drivers?: ResolvedDrivers, pins?: { pin: string | null; hotspotPins: VariantPins | null }): AggregateSql {
  const pin = drivers && pins ? pins.pin : fusions?.pin ?? null, hotspotPins = drivers && pins ? pins.hotspotPins : null;
  return aggregateSql(lollipopCte(cohortSql, genes, study, 1, pin, db, hotspotPins, filters, fusions?.lines, drivers) +
    "SELECT gene, uniqExactIf(pid, sv = 0) AS patients, uniqExactIf((pid, change), sv = 0) AS pairs,\n" +
    "       uniqExactIf(sid, (sv = 0 OR rgene = gene) AND positionCaseInsensitive(ifNull(status, ''), 'germline') = 0) AS somatic_samples,\n" +
    "       uniqExactIf(sid, (rgene = gene OR sv = 0) AND positionCaseInsensitive(ifNull(status, ''), 'germline') > 0 AND " + germlineConsentedCond(db, study, "sid") + ") AS germline_samples" +
    (drivers ? ",\n       " + annotatingSql(drivers, offeredSources(drivers, pin, hotspotPins).sure, db, study) + " AS annotating" : "") + "\n" +
    "FROM m GROUP BY gene");
}
/** A compiled cohort's size: its patients (the owners of its samples) and its samples. */
export function cohortSizesSql(cohortSql: string): AggregateSql {
  return aggregateSql("SELECT uniqExact(pid) AS patients, uniqExact(sid) AS samples FROM (" + cohortSql + ")");
}

/** Samples in the cohort — the somatic mutation frequency's denominator. */
export function cohortSampleCountSql(cohortSql: string): AggregateSql {
  return aggregateSql("WITH cohort AS (" + cohortSql + ")\nSELECT uniqExact(sid) AS n FROM cohort");
}

/**
 * A sample (`sid`, its bare id) may count toward the germline rate: it is on the study's germline-consented
 * list (`<study>_germline`), or the study has none — the portal counts only the consented samples' germline
 * mutations (MutationUtils germlineMutationRate, over germlineConsentedSamples).
 */
function germlineConsentedCond(db: string, study: string, sid: string): string {
  const list = sq(study + "_germline");
  return "((SELECT count() FROM " + db + ".sample_list WHERE stable_id = " + list + ") = 0 OR " + sid + " IN (SELECT smp.stable_id FROM " + db + ".sample_list sl " +
    "JOIN " + db + ".sample_list_list sll ON sll.list_id = sl.list_id JOIN " + db + ".sample smp ON smp.internal_id = sll.sample_id WHERE sl.stable_id = " + list + "))";
}

/**
 * The germline rate's denominator: the cohort's samples on the study's germline-consented list
 * (`<study>_germline`) when the study has one (`lists` > 0), else none is said and every cohort sample
 * counts — the portal's germlineConsentedSamples, which only a listed study has (ResultsViewPageStore
 * 3995-4015).
 */
export function germlineConsentedCountSql(cohortSql: string, study: string, db: string = DB): AggregateSql {
  const list = sq(study + "_germline");
  return aggregateSql("WITH cohort AS (" + cohortSql + ")\n" +
    "SELECT (SELECT count() FROM " + db + ".sample_list WHERE stable_id = " + list + ") AS lists,\n" +
    "       uniqExactIf(smp.stable_id, " + inCohortSamples("smp.stable_id") + ") AS n\n" +
    "FROM " + db + ".sample_list sl\n" +
    "JOIN " + db + ".sample_list_list sll ON sll.list_id = sl.list_id\n" +
    "JOIN " + db + ".sample smp ON smp.internal_id = sll.sample_id\n" +
    "WHERE sl.stable_id = " + list);
}

/** Patients carrying ANY mutation in each gene in one of the cohort's samples — the lollipop's denominator. */
export function geneMutationTotalsSql(cohortSql: string, genes: string[], study: string, db: string = DB): AggregateSql {
  const sid = bareSampleId("sample_unique_id", study);
  return aggregateSql((
    "WITH cohort AS (" + cohortSql + ")\n" +
    "SELECT hugo_gene_symbol AS gene, uniqExact(patient_unique_id) AS n,\n" +
    "       uniqExact(mutation_variant) AS distinct_variants\n" +
    "FROM " + db + ".genomic_event_derived\n" +
    "WHERE " + genomicStudySql(study) + " AND variant_type = 'mutation'\n" +
    "  AND hugo_gene_symbol IN (" + genes.map(sq).join(",") + ")\n" +
    "  AND mutation_variant != ''\n" +
    "  AND " + inCohortSamples(sid) + "\n" +
    "GROUP BY gene"
  ));
}

/**
 * Six sums per gene pair from a continuous molecular profile: n, Sx, Sy, Sxy,
 * Sxx, Syy over the cohort's samples that have BOTH values.
 *
 * That is all a correlation depends on, so a site can join a co-expression
 * analysis without transmitting one expression value — and because the six sums
 * add, the federated correlation is exact rather than approximate. Each sample is one
 * observation, as on cBioPortal's co-expression tab (a sample's repeated rows are averaged).
 */
export function momentPairsSql(cohortSql: string, pairs: [string, string][], profileType: string, study: string, db: string = DB): AggregateSql {
  const genes = [...new Set(pairs.flat())];
  const arrA = "[" + pairs.map((p) => sq(p[0])).join(",") + "]";
  const arrB = "[" + pairs.map((p) => sq(p[1])).join(",") + "]";
  const sid = bareSampleId("ga.sample_unique_id", study);
  return aggregateSql((
    "WITH cohort AS (" + cohortSql + "),\n" +
    "vals AS (\n" +
    "  SELECT " + sid + " AS sid, ga.hugo_gene_symbol AS gene,\n" +
    "         avg(" + finiteSql("ga.alteration_value") + ") AS v\n" +
    "  FROM " + db + ".genetic_alteration_derived ga\n" +
    "  WHERE ga.cancer_study_identifier = " + sq(study) + " AND ga.profile_type = " + sq(profileType) + "\n" +
    "    AND ga.hugo_gene_symbol IN (" + genes.map(sq).join(",") + ")\n" +
    "    AND " + finiteSql("ga.alteration_value") + " IS NOT NULL\n" +
    "    AND " + inCohortSamples(sid) + "\n" +
    "  GROUP BY sid, gene\n" +
    "),\n" +
    "pp AS (SELECT sid, groupArray(gene) AS gs, groupArray(v) AS vs FROM vals GROUP BY sid)\n" +
    "SELECT ga, gb, countIf(ok) AS n,\n" +
    "       sumIf(x, ok) AS sx, sumIf(y, ok) AS sy,\n" +
    "       sumIf(x * y, ok) AS sxy, sumIf(x * x, ok) AS sxx, sumIf(y * y, ok) AS syy\n" +
    "FROM (\n" +
    "  SELECT ga, gb, indexOf(gs, ga) AS ia, indexOf(gs, gb) AS ib,\n" +
    "         (ia > 0 AND ib > 0) AS ok,\n" +
    "         if(ok, vs[ia], 0) AS x, if(ok, vs[ib], 0) AS y\n" +
    "  FROM pp\n" +
    "  ARRAY JOIN " + arrA + " AS ga, " + arrB + " AS gb\n" +
    ")\n" +
    "GROUP BY ga, gb"
  ));
}

/** Cap on distinct categorical values before an attribute is refused rather than truncated. */
export const ATTR_VALUE_CAP = 200;

/**
 * Per-value counts for CATEGORICAL clinical attributes in one cohort/study: a sample attribute
 * counts the cohort's samples, a patient attribute its patients.
 *
 * Returns the full value distribution up to ATTR_VALUE_CAP + 1 rows. It must be
 * complete: a chi-squared on a silently truncated contingency table is simply
 * wrong, so the caller refuses an attribute that exceeds the cap instead of
 * testing a partial table.
 */
export function clinicalCountsSql(cohortSql: string, attrs: string[], study: string, db: string = DB): AggregateSql {
  return aggregateSql((
    "WITH cohort AS (" + cohortSql + ")\n" +
    "SELECT attribute_name AS a, type AS per, attribute_value AS v,\n" +
    "       uniqExact(if(type = 'sample', sample_unique_id, patient_unique_id)) AS n\n" +
    "FROM " + clinicalTable(db, attrs) + "\n" +
    "WHERE cancer_study_identifier = " + sq(study) + "\n" +
    "  AND attribute_name IN (" + attrs.map(sq).join(",") + ")\n" +
    "  AND attribute_value != ''\n" +
    "  AND " + inCohortClinical(study) + "\n" +
    "GROUP BY a, per, v\n" +
    "ORDER BY n DESC\n" +
    "LIMIT " + (ATTR_VALUE_CAP + 1) + " BY a, per"
  ));
}

/**
 * (n, sum, sum of squares, min, max) for NUMERIC clinical attributes.
 *
 * These five numbers are additive across sites, so a pooled mean and variance —
 * and therefore Welch's t — are EXACT from per-site totals, never approximated.
 * No individual value is ever transmitted.
 */
export function clinicalMomentsSql(cohortSql: string, attrs: string[], study: string, db: string = DB): AggregateSql {
  return aggregateSql((
    "WITH cohort AS (" + cohortSql + ")\n" +
    "SELECT a, per, count() AS n, sum(x) AS sx, sum(x * x) AS sxx, min(x) AS mn, max(x) AS mx\n" +
    "FROM (\n" +
    "  SELECT attribute_name AS a, type AS per, " + finiteSql("attribute_value") + " AS x\n" +
    "  FROM " + clinicalTable(db, attrs) + "\n" +
    "  WHERE cancer_study_identifier = " + sq(study) + "\n" +
    "    AND attribute_name IN (" + attrs.map(sq).join(",") + ")\n" +
    "    AND attribute_value != ''\n" +
    "    AND " + inCohortClinical(study) + "\n" +
    ")\n" +
    "WHERE x IS NOT NULL AND isFinite(x)\n" +
    "GROUP BY a, per"
  ));
}

/** Cap on distinct numeric values before a rank-sum test is refused rather than run on a truncated
 *  histogram — mirrors ATTR_VALUE_CAP's "refuse, don't truncate" for the categorical case, at a
 *  much larger bound since a real numeric attribute's distinct-value count is legitimately close
 *  to cohort size (ages, scores, lab values), not the small closed vocabulary a category has. */
export const HISTOGRAM_CAP = 20000;

/**
 * The COMPLETE (value, count) distribution for NUMERIC clinical attributes in one cohort/study —
 * every distinct value, not a sample. This is what a median, an IQR, or a rank-based test needs:
 * unlike (n, sum, sumsq), those are not additive across sites, so this is only ever requested for
 * a single-study view, where "the histogram" and "the whole distribution" are the same thing.
 * Capped at HISTOGRAM_CAP + 1 rows per attribute; the caller refuses (attributeStats sets
 * histogramTruncated) rather than compute a quantile or a rank sum from a partial histogram.
 */
export function clinicalHistogramSql(cohortSql: string, attrs: string[], study: string, db: string = DB): AggregateSql {
  return aggregateSql((
    "WITH cohort AS (" + cohortSql + "),\n" +
    "     raw AS (\n" +
    "       SELECT attribute_name AS a, type AS per, " + finiteSql("attribute_value") + " AS x\n" +
    "       FROM " + clinicalTable(db, attrs) + "\n" +
    "       WHERE cancer_study_identifier = " + sq(study) + "\n" +
    "         AND attribute_name IN (" + attrs.map(sq).join(",") + ")\n" +
    "         AND attribute_value != ''\n" +
    "         AND " + inCohortClinical(study) + "\n" +
    "     )\n" +
    "SELECT a, per, x, count() AS n\n" +
    "FROM raw\n" +
    "WHERE x IS NOT NULL AND isFinite(x)\n" +
    "GROUP BY a, per, x\n" +
    "ORDER BY n DESC\n" +
    "LIMIT " + (HISTOGRAM_CAP + 1) + " BY a, per"
  ));
}

/**
 * One number: the exact p-th quantile of a numeric clinical attribute within one cohort, in one
 * study, over its values at the level the study records it (the cohort's samples' values of a
 * sample attribute, its patients' of a patient one) — the reference population for a percentile-based cohort cutoff (item 4 of the CRC/APC
 * roadmap's "features that would have helped", e.g. Samstein's "top 20% TMB per cancer type").
 * A single ClickHouse aggregate; no individual value leaves the database, only the resolved
 * threshold — same shape as every other aggregate here.
 */
export function attributeQuantileSql(cohortSql: string, attribute: string, p: number, study: string, db: string = DB): AggregateSql {
  if (!(p > 0 && p < 1)) throw new Error("attributeQuantileSql: p must be between 0 and 1 (exclusive), got " + p);
  return aggregateSql((
    "WITH cohort AS (" + cohortSql + ")\n" +
    "SELECT quantileExact(" + p + ")(" + finiteSql("attribute_value") + ") AS q\n" +
    "FROM " + clinicalTable(db, [attribute]) + "\n" +
    "WHERE cancer_study_identifier = " + sq(study) + " AND attribute_name = " + sq(attribute) + "\n" +
    "  AND attribute_value != ''\n" +
    "  AND " + inCohortClinical(study)
  ));
}

/**
 * The cut points of equal-count groups of a numeric clinical attribute within one cohort (exact
 * quantiles at `ps`), with the largest value, over its values at the level the study records it —
 * the cohort's quartiles or median for the comparison page. Aggregates only, like
 * attributeQuantileSql.
 */
export function attributeCutsSql(cohortSql: string, attribute: string, ps: number[], study: string, db: string = DB): AggregateSql {
  if (!ps.length || ps.some((p) => !(p > 0 && p < 1))) throw new Error("attributeCutsSql: every p must be between 0 and 1 (exclusive), got " + ps.join(", "));
  return aggregateSql((
    "WITH cohort AS (" + cohortSql + ")\n" +
    "SELECT quantilesExact(" + ps.join(", ") + ")(" + finiteSql("attribute_value") + ") AS qs, max(" + finiteSql("attribute_value") + ") AS hi,\n" +
    "       count(" + finiteSql("attribute_value") + ") AS n\n" +
    "FROM " + clinicalTable(db, [attribute]) + "\n" +
    "WHERE cancer_study_identifier = " + sq(study) + " AND attribute_name = " + sq(attribute) + "\n" +
    "  AND attribute_value != ''\n" +
    "  AND " + inCohortClinical(study)
  ));
}

/** an axis that can answer "Not profiled": a gene's alterations, or a discrete copy-number profile */
function undecidable(a: PlotAxis): boolean {
  return a.source === "alteration" || (a.source === "molecular" && !!a.discrete);
}
/** an axis's rows without its "Not profiled" cases */
function decidedOnly(sel: string): string {
  return "SELECT id, v FROM (\n" + sel + "\n) WHERE v != " + sq(OQL_NOT_PROFILED);
}
/**
 * The SQL counting the rows of a model's query (before "Not profiled" is left out) that are not
 * profiled on an undecidable axis: the patients a fit leaves out for that reason. null when no axis
 * of the model can be undecided.
 */
function notProfiledCountSql(unfiltered: PatientSql, sels: { label: string }[], axes: PlotAxis[]): AggregateSql | null {
  const cols = sels.filter((_, i) => undecidable(axes[i])).map((s) => s.label + " = " + sq(OQL_NOT_PROFILED));
  return cols.length ? aggregateSql("SELECT countIf(" + cols.join(" OR ") + ") AS n FROM (\n" + unfiltered + "\n)") : null;
}

/**
 * Per-patient (outcome, covariate values) rows for a logistic fit — patient-level only, same
 * boundary reason as coxRowsSql (see its comment). Unlike Cox/survival, there is no special
 * `<endpoint>_MONTHS`/`<endpoint>_STATUS` convention here: the outcome is just another
 * axis-selected CTE like any covariate, joined the same way. The caller turns its raw value
 * into 0/1 (an observed level for a categorical outcome, already-validated 0/1 for a numeric
 * one) — this SQL only assembles the rows, one per patient with a value on every axis.
 */
export function logisticRowsSql(
  cohortSql: string, outcome: { label: string; sel: string }, covariates: { label: string; sel: string }[]
): PatientSql {
  const ctes = [outcome, ...covariates].map((c) => c.label + " AS (\n" + c.sel + "\n)").join(",\n");
  const joins = covariates.map((c) => "INNER JOIN " + c.label + " ON " + c.label + ".id = " + outcome.label + ".id").join("\n  ");
  const select = covariates.map((c) => c.label + ".v AS " + c.label).join(", ");
  return patientSql((
    "WITH cohort AS (" + cohortSql + "),\n" + ctes + "\n" +
    "SELECT " + outcome.label + ".v AS y" + (select ? ", " + select : "") + "\n" +
    "FROM " + outcome.label + (joins ? "\n  " + joins : "")
  ));
}

// ---------------------------------------------------------------------------
// Timeline: alignment and the clinical course
// ---------------------------------------------------------------------------

/** Days per month, matching the constant survival already uses. */

/**
 * What a cohort's timeline looks like STRUCTURALLY, per event type: how many
 * patients, how many distinct days it spans, and how many of its events carry a
 * real duration (`stop_date` beyond `start_date`).
 *
 * Two jobs. It powers the degenerate-timeline gate — 17 of the 131 studies with
 * timeline rows put every event on a single day, and without this they render an
 * empty chart instead of an error. And `interval_events` is how the course view
 * decides to draw a band rather than a mark, WITHOUT consulting the event's
 * name: empirically only treatments carry duration, but that is a fact to be
 * read off the data, not hardcoded from a spelling.
 */
export function timelineSpanSql(cohortSql: string, study: string, db: string = DB): AggregateSql {
  const pid = "p.stable_id";
  return aggregateSql((
    "WITH cohort AS (" + cohortSql + ")\n" +
    "SELECT ce.event_type AS et,\n" +
    "       uniqExact(" + pid + ") AS pts,\n" +
    "       count() AS events,\n" +
    "       uniqExact(ce.start_date) AS days,\n" +
    "       min(ce.start_date) AS first_day,\n" +
    "       max(ce.start_date) AS last_day,\n" +
    "       countIf(ce.stop_date IS NOT NULL AND ce.stop_date != ce.start_date) AS interval_events\n" +
    "FROM " + db + ".clinical_event ce\n" +
    "JOIN " + db + ".patient p ON p.internal_id = ce.patient_id\n" +
    "JOIN " + db + ".cancer_study cs ON cs.cancer_study_id = p.cancer_study_id\n" +
    "WHERE cs.cancer_study_identifier = " + sq(study) + "\n" +
    "  AND " + inCohortPatients(pid) + "\n" +
    "GROUP BY et ORDER BY pts DESC"
  ));
}

/** One event type's structural footprint in a cohort's timeline. */
export interface TimelineSpan {
  /** the spelling as stored; fold with canonicalEventName for grouping */
  eventType: string;
  patients: number; events: number;
  /** distinct days — 1 means the study records no temporal information at all */
  days: number;
  firstDay: number; lastDay: number;
  /** events with a real duration; >0 means draw a band, not a mark */
  intervalEvents: number;
}

/** One (bin, state) cell. `eventType: ''` is the at-risk denominator. */
export interface CourseCount { bin: number; eventType: string; n: number }

export interface CourseOpts {
  /** align on this event; null aligns on the study's own day 0 (single study only) */
  anchor: SurvivalAnchor | null;
  /** canonical event names to measure */
  eventTypes: string[];
  /** bin width in months */
  binMonths: number;
  /** inclusive bin index range, relative to the anchor */
  from: number;
  to: number;
}

/**
 * The clinical course: for each time bin relative to the anchor, how many
 * patients were still observable and how many were in each event state.
 *
 * BIN ARITHMETIC. Bins are half-open, `[anchor + b*w, anchor + (b+1)*w)`, and a
 * span `[s, e]` occupies every bin from `floor((s-anchor)/w)` to
 * `floor((e-anchor)/w)`. Half-open matters: with closed bins the anchoring
 * treatment itself spills into the bin *before* the anchor and reports 100% of
 * the cohort already on treatment before their first treatment. Point events
 * (`stop_date` null or equal) fall out of the same formula with s == e, so
 * there is one code path, not two.
 *
 * DENOMINATOR. Not the whole cohort — the patients still under observation in
 * that bin, which is the at-risk logic Kaplan-Meier uses. Without it a curve
 * decays merely because follow-up ran out. Observation runs from the patient's
 * first recorded event (the same left-truncation notion `anchoredSurvivalSql`
 * applies) to their last contact: the later of their last recorded event and
 * their OS follow-up where the study declares one.
 *
 * Rows come back as (bin, et, n); `et = ''` carries the at-risk denominator.
 */
/** Rows of eventCourseSql that are counts about the cohort rather than a (bin, state) cell. */
export const COURSE_ANCHORED = "#anchored", COURSE_OBSERVED = "#observed";

export function eventCourseSql(
  cohortSql: string, study: string, db: string, opts: CourseOpts
): AggregateSql {
  const w = Math.max(1, Number(opts.binMonths) || 3) * DAYS_PER_MONTH;
  const lo = Math.floor(Number(opts.from)), hi = Math.floor(Number(opts.to));
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi < lo) throw new Error("bad course window");
  const types = [...new Set((opts.eventTypes || []).map(canonicalEventName).filter(Boolean))].slice(0, 8);
  if (!types.length) throw new Error("course view needs at least one event type");
  const anchor = opts.anchor;
  const pid = "p.stable_id";
  const studyWhere =
    "  JOIN " + db + ".patient p ON p.internal_id = ce.patient_id\n" +
    "  JOIN " + db + ".cancer_study cs ON cs.cancer_study_id = p.cancer_study_id\n" +
    "  WHERE cs.cancer_study_identifier = " + sq(study) + "\n" +
    "    AND " + inCohortPatients(pid) + "\n";

  // Anchor day per patient. Without an anchor every patient aligns on day 0,
  // which is only meaningful inside one study — the caller enforces that.
  const anchCte = anchor
    ? "anch AS (\n" +
      "  SELECT " + pid + " AS pid, " + (anchor.occurrence === "LAST" ? "max" : "min") + "(ce.start_date) AS day\n" +
      "  FROM " + db + ".clinical_event ce\n" + studyWhere +
      "    AND " + eventTypeMatchSql("ce.event_type", anchor.eventType) + "\n" +
      (anchor.key
        ? "    AND ce.clinical_event_id IN (SELECT clinical_event_id FROM " + db + ".clinical_event_data\n" +
          "        WHERE " + foldedEqualsSql("key", anchor.key) +
          " AND " + foldedEqualsSql("value", String(anchor.value ?? "")) + ")\n"
        : "") +
      "  GROUP BY pid\n" +
      ")"
    : "anch AS (\n" +
      "  SELECT DISTINCT " + pid + " AS pid, CAST(0 AS Int64) AS day\n" +
      "  FROM " + db + ".clinical_event ce\n" + studyWhere +
      ")";

  // Bins a [s,e] span occupies, clamped to the window so an anchor far from
  // day 0 (birth-anchored studies sit ~6000 days out) cannot explode the range.
  const binsOf = (s: string, e: string) =>
    "range(\n" +
    "    toInt32(greatest(floor((" + s + " - a.day) / " + w + "), " + lo + ")),\n" +
    "    toInt32(least(floor((" + e + " - a.day) / " + w + "), " + hi + ")) + 1)";

  return aggregateSql((
    "WITH cohort AS (" + cohortSql + "),\n" + anchCte + ",\n" +
    // Observation window: first recorded event to last contact.
    "os AS (\n" +
    "  SELECT replaceOne(patient_unique_id, " + sq(study + "_") + ", '') AS pid,\n" +
    "         " + finiteSql("anyIf(attribute_value, attribute_name = 'OS_MONTHS')") + " * " + DAYS_PER_MONTH + " AS os_day\n" +
    "  FROM " + clinicalTable(db, ["OS_MONTHS"]) + "\n" +
    "  WHERE cancer_study_identifier = " + sq(study) + " AND type = 'patient'\n" +
    "    AND attribute_name = 'OS_MONTHS'\n" +
    "  GROUP BY pid\n" +
    "),\n" +
    "span AS (\n" +
    "  SELECT " + pid + " AS pid, min(ce.start_date) AS entry,\n" +
    "         max(coalesce(ce.stop_date, ce.start_date)) AS last_ev\n" +
    "  FROM " + db + ".clinical_event ce\n" + studyWhere +
    "  GROUP BY pid\n" +
    "),\n" +
    // last_ev is Int64 and os_day Float64; cast so greatest() has a supertype.
    "obs AS (\n" +
    "  SELECT sp.pid AS pid, toFloat64(sp.entry) AS entry,\n" +
    "         greatest(toFloat64(sp.last_ev), coalesce(os.os_day, toFloat64(sp.last_ev))) AS last_day\n" +
    "  FROM span sp LEFT JOIN os ON os.pid = sp.pid\n" +
    "),\n" +
    // Denominator: one row per (patient, bin) they were observable in.
    "denom AS (\n" +
    "  SELECT arrayJoin(" + binsOf("o.entry", "o.last_day") + ") AS bin, o.pid AS pid, '' AS et\n" +
    "  FROM obs o JOIN anch a ON a.pid = o.pid\n" +
    "),\n" +
    // Numerator: one row per (patient, bin, event type) the patient was in that
    // state. Half-open bins via floor() — see the note above.
    "numer AS (\n" +
    "  SELECT arrayJoin(" + binsOf("ce.start_date", "coalesce(ce.stop_date, ce.start_date)") + ") AS bin,\n" +
    "         " + pid + " AS pid, " + nameFoldSql("ce.event_type") + " AS et\n" +
    "  FROM " + db + ".clinical_event ce\n" +
    "  JOIN " + db + ".patient p ON p.internal_id = ce.patient_id\n" +
    "  JOIN " + db + ".cancer_study cs ON cs.cancer_study_id = p.cancer_study_id\n" +
    "  JOIN anch a ON a.pid = " + pid + "\n" +
    "  WHERE cs.cancer_study_identifier = " + sq(study) + "\n" +
    "    AND " + inCohortPatients(pid) + "\n" +
    "    AND " + nameFoldSql("ce.event_type") + " IN (" + types.map((t) => nameFoldSql(sq(t))).join(", ") + ")\n" +
    ")\n" +
    // plus two counts the method record states: patients with an anchor, and those of them
    // observable in at least one bin of the window
    "SELECT bin, et, n FROM (\n" +
    "  SELECT toInt32(bin) AS bin, et, uniqExact(pid) AS n\n" +
    "  FROM (SELECT bin, pid, et FROM denom UNION ALL SELECT bin, pid, et FROM numer)\n" +
    "  GROUP BY bin, et\n" +
    "  UNION ALL SELECT toInt32(0) AS bin, " + sq(COURSE_ANCHORED) + " AS et, uniqExact(pid) AS n FROM anch\n" +
    "  UNION ALL SELECT toInt32(0) AS bin, " + sq(COURSE_OBSERVED) + " AS et, uniqExact(pid) AS n FROM denom\n" +
    ") ORDER BY bin, et"
  ));
}

export interface SequenceOpts {
  /** canonical event type carrying the therapies */
  eventType: string;
  /** attribute key labelling each therapy (SUBTYPE, TREATMENT_TYPE, AGENT…) */
  labelKey: string;
  /** label values to drop — a DOCUMENT-level choice, see the note below */
  exclude: string[];
  /** days with no therapy that begin a new line */
  lineGap: number;
  /** how many lines to follow */
  maxSteps: number;
  /** which treatment records form lines — lib/treatment-lines.ts (default: the systemic classes) */
  lineClasses?: "systemic" | "all" | string[];
}

/** Flow rows one study may return; at the limit the view says its smallest flows were cut. */
export const SEQUENCE_ROW_LIMIT = 2000;
/** Why a treatment record was set aside before lines were built — the `to` of a step-0 row. */
export const SEQUENCE_NOT_LINE_CLASS = "#not a line class", SEQUENCE_EXCLUDED = "#excluded by the document";

/**
 * One transition. `to: ''` means no further line — and `fate` says whether that
 * is a finding or an artefact: 1 = the study kept watching for at least one line
 * gap and saw no further line; 2 = the record simply ends, so nothing can be
 * concluded. (0 = the patient went on to another line.)
 */
export interface SequenceFlow { step: number; from: string; to: string; n: number; fate: 0 | 1 | 2 }

/**
 * Treatment sequences: what follows what.
 *
 * LINES, NOT RECORDS. A patient has a median of 6 treatment records and 4
 * distinct agents, often overlapping — combination therapy is several records
 * describing ONE decision. So records are first grouped into *lines*: therapies
 * separated by less than `lineGap` days of no treatment belong to the same line,
 * and a line's label is its combination, sorted so `A + B` and `B + A` are one
 * thing. This is the window-function scheme lib/compiler.ts already uses for its
 * derived treatment lines, generalised off MSK's fixed SUBTYPE allowlist.
 *
 * WHY `exclude` IS A PARAMETER AND NOT A RULE. In MSK-CHORD the SUBTYPE value
 * `Prior Medications to MSK` is a data-provenance marker, not a therapy — but it
 * is NOT structurally distinguishable: it carries no duration, and neither do
 * `Radiation Therapy` or `Investigational`, which are real treatments. There is
 * no honest way for the engine to tell them apart, so the choice belongs in the
 * document where a reader can see it, not buried in a hardcoded list here.
 *
 * Rows are (step, from, to, n) with `to = ''` for "no further line", so the
 * flows out of a node sum to that node's size and nobody is silently dropped.
 */
export function sequenceSql(
  cohortSql: string, study: string, db: string, opts: SequenceOpts
): AggregateSql {
  const gap = lineGapOf({ gap: opts.lineGap });
  const steps = Math.max(2, Math.min(8, Math.floor(Number(opts.maxSteps) || 3)));
  if (!String(opts.labelKey || "").trim()) throw new Error("a sequence view needs a labelKey (e.g. SUBTYPE)");
  const pid = "p.stable_id";
  const lineSpec = { gap, eventType: opts.eventType || TREATMENT_EVENT, labelKey: opts.labelKey, exclude: opts.exclude,
    ...(opts.lineClasses ? { classes: opts.lineClasses } : {}) };
  return aggregateSql((
    "WITH cohort AS (" + cohortSql + "),\n" +
    // the one line definition every view and clause shares — lib/treatment-lines.ts
    linesCtes({ db, study, patientFilter: inCohortPatients(pid), spec: lineSpec }).join(",\n") + ",\n" +
    // How long the study kept watching, from ANY event type plus OS follow-up.
    // This is what separates "we saw them not start another line" from "the
    // records simply stop" — see the fate expression below.
    "os AS (\n" +
    "  SELECT replaceOne(patient_unique_id, " + sq(study + "_") + ", '') AS pid,\n" +
    "         " + finiteSql("anyIf(attribute_value, attribute_name = 'OS_MONTHS')") + " * " + DAYS_PER_MONTH + " AS os_day\n" +
    "  FROM " + clinicalTable(db, ["OS_MONTHS"]) + "\n" +
    "  WHERE cancer_study_identifier = " + sq(study) + " AND type = 'patient'\n" +
    "    AND attribute_name = 'OS_MONTHS'\n" +
    "  GROUP BY pid\n" +
    "),\n" +
    "seen AS (\n" +
    "  SELECT " + pid + " AS pid, max(coalesce(ce.stop_date, ce.start_date)) AS max_ev\n" +
    "  FROM " + db + ".clinical_event ce\n" +
    "  JOIN " + db + ".patient p ON p.internal_id = ce.patient_id\n" +
    "  JOIN " + db + ".cancer_study cs ON cs.cancer_study_id = p.cancer_study_id\n" +
    "  WHERE cs.cancer_study_identifier = " + sq(study) + "\n" +
    "    AND " + inCohortPatients(pid) + "\n" +
    "  GROUP BY pid\n" +
    "),\n" +
    "obs AS (\n" +
    "  SELECT sn.pid AS pid,\n" +
    "         greatest(toFloat64(sn.max_ev), coalesce(os.os_day, toFloat64(sn.max_ev))) AS last_seen\n" +
    "  FROM seen sn LEFT JOIN os ON os.pid = sn.pid\n" +
    "),\n" +
    "seq AS (\n  SELECT pid, line_no, combo, le AS line_end,\n" +
    "         leadInFrame(combo) OVER (PARTITION BY pid ORDER BY line_no\n" +
    "           ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING) AS nxt\n" +
    "  FROM lines\n),\n" +
    "fated AS (\n" +
    "  SELECT sq2.line_no AS line_no, sq2.combo AS combo, sq2.pid AS pid,\n" +
    "         coalesce(sq2.nxt, '') AS nxt,\n" +
    // 0 = went on to another line. Otherwise: did the study watch long enough to
    // RULE ONE OUT? A new line needs a gap greater than `gap` days by definition,
    // so ruling one out needs at least that much observation after the line ends.
    // Anything less is censoring, and calling it "stopped treatment" would be a
    // statement about the record-keeping dressed up as one about the patient.
    "         if(coalesce(sq2.nxt, '') != '', 0,\n" +
    "            if(coalesce(o.last_seen, toFloat64(sq2.line_end)) - sq2.line_end >= " + gap + ", 1, 2)) AS fate\n" +
    "  FROM seq sq2 LEFT JOIN obs o ON o.pid = sq2.pid\n" +
    ")\n" +
    "SELECT step, a, b, fate, n FROM (\n" +
    "  SELECT toUInt32(line_no) AS step, toString(combo) AS a, toString(nxt) AS b, toUInt8(fate) AS fate, toUInt64(uniqExact(pid)) AS n\n" +
    "  FROM fated WHERE line_no <= " + steps + "\n" +
    // ties on n broken by the flow itself, so which rows the limit keeps never depends on row order
    "  GROUP BY step, a, b, fate ORDER BY n DESC, step, a, b, fate LIMIT " + SEQUENCE_ROW_LIMIT + "\n" +
    ")\n" +
    // step 0 rows are not flows: they count the treatment records set aside before lines were built,
    // by class, and why — not a line class, or excluded by the document — for the method record
    "UNION ALL\n" +
    "SELECT toUInt32(0) AS step, toString(if(cls = '', '(no class)', any(cls_raw))) AS a,\n" +
    "       toString(if(" + inLineClassesSql(lineSpec, "cls") + ", " + sq(SEQUENCE_EXCLUDED) + ", " + sq(SEQUENCE_NOT_LINE_CLASS) + ")) AS b,\n" +
    "       toUInt8(0) AS fate, toUInt64(count()) AS n\n" +
    "FROM txAll WHERE eid NOT IN (SELECT eid FROM txLabelled)\n" +
    "GROUP BY cls, b"
  ));
}

/** Which label keys a study's therapy events actually carry, and how varied. */
export function sequenceKeysSql(cohortSql: string, study: string, db: string, eventType: string): AggregateSql {
  return aggregateSql((
    "WITH cohort AS (" + cohortSql + ")\n" +
    // the display spelling: the most frequent, ties alphabetical — not whichever row came first
    "SELECT " + nameFoldSql("d.key") + " AS k, arraySort((x) -> (-x.2, x.1), arrayMap((v) -> (v, countEqual(groupArray(trimBoth(d.key)), v)), groupUniqArray(trimBoth(d.key))))[1].1 AS label,\n" +
    "       uniqExact(p.stable_id) AS pts, uniqExact(" + nameFoldSql("d.value") + ") AS values\n" +
    "FROM " + db + ".clinical_event ce\n" +
    "JOIN " + db + ".clinical_event_data d ON d.clinical_event_id = ce.clinical_event_id\n" +
    "JOIN " + db + ".patient p ON p.internal_id = ce.patient_id\n" +
    "JOIN " + db + ".cancer_study cs ON cs.cancer_study_id = p.cancer_study_id\n" +
    "WHERE cs.cancer_study_identifier = " + sq(study) + "\n" +
    "  AND " + eventTypeMatchSql("ce.event_type", eventType) + "\n" +
    "  AND " + inCohortPatients("p.stable_id") + "\n" +
    "GROUP BY k ORDER BY pts DESC, k LIMIT 25"
  ));
}

// ---------------------------------------------------------------------------
// Resolvers
// ---------------------------------------------------------------------------

/**
 * Does this definition carry explicit sample or patient identifiers? A
 * `sampleList`/`patientList` leaf embeds ids directly into the compiled SQL
 * (or, naming a stored set, uploads them beside it),
 * so sending one to an instance that is not entitled to patient-level data
 * would push identifiers across exactly the boundary this design exists to
 * respect — and the ids are study-qualified anyway, so they could never
 * match there. These leaves are refused for federation entirely: they
 * simply never reach an aggregate-only or remote participant.
 *
 * The whole definition is searched, not the clause grammar: a `not` may hold an `any` or another
 * `not`, and whatever nests next must not open a way around this check.
 */
export function carriesPatientIds(def: CohortDef | null | undefined): boolean {
  const seen = new Set<object>();
  const walk = (x: unknown): boolean => {
    if (!x || typeof x !== "object" || seen.has(x)) return false;
    seen.add(x);
    if (Array.isArray(x)) return x.some(walk);
    const o = x as { kind?: unknown; ids?: unknown };
    if ((o.kind === "sampleList" || o.kind === "patientList") && Array.isArray(o.ids) && o.ids.length > 0) return true;
    // a stored set is the same list kept on the server: the instance would be asked for its ids
    if ((o.kind === "sampleList" || o.kind === "patientList") && (o as { set?: unknown }).set !== undefined) return true;
    // a locked cohort is its frozen patients' ids (lib/cohort-lock.ts)
    if ((o as { lock?: unknown }).lock) return true;
    return Object.values(x).some(walk);
  };
  return walk(def);
}

const NO_IDS_MSG =
  "this cohort contains an explicit sample or patient list, which cannot be sent to an instance that is not entitled to patient-level data";

/** What every participant can answer, whatever its trust level. */
export interface AggregateCapable {
  readonly instance: Instance;
  readonly study: string;
  /** cohort size in patients (the owners of its samples) — a count, not a roster */
  count(def: CohortDef | null | undefined): Promise<number>;
  /** cohort size in patients and in samples — counts, not a roster */
  sizes(def: CohortDef | null | undefined): Promise<CohortSizes>;
  geneCounts(def: CohortDef | null | undefined, genes: string[]): Promise<GeneCounts[]>;
  survivalCounts(def: CohortDef | null | undefined, endpoint?: string, anchor?: SurvivalAnchor | null, columns?: EndpointColumns): Promise<SurvivalCount[]>;
  /** endpoints this participant can answer for; [] when it cannot say */
  survivalEndpoints(): Promise<string[]>;
  /** structural shape of this cohort's timeline, per event type */
  timelineSpan(def: CohortDef | null | undefined): Promise<TimelineSpan[]>;
  /** per-bin clinical course; `et: ''` rows carry the at-risk denominator */
  eventCourse(def: CohortDef | null | undefined, opts: CourseOpts): Promise<CourseCount[]>;
  /** line-to-line therapy transitions; `to: ''` means no further line */
  treatmentSequence(def: CohortDef | null | undefined, opts: SequenceOpts): Promise<SequenceFlow[]>;
  /** which attribute keys could label a therapy line here */
  sequenceKeys(def: CohortDef | null | undefined, eventType: string): Promise<{ key: string; label: string; patients: number; values: number }[]>;
  /** pairs of tracks: genes, or with `oql` query lines written back ("KRAS: AMP"), read with the page's settings */
  pairCounts(def: CohortDef | null | undefined, pairs: [string, string][], oql?: PairOql): Promise<PairCounts[]>;
  /** a plot's aggregated contract: bins, groups or cells — never points */
  plot(def: CohortDef | null | undefined, spec: PlotRequest): Promise<PlotData>;
  attributeStats(def: CohortDef | null | undefined, attributes: string[], opts?: { histograms?: boolean; topValues?: number }): Promise<AttrStats[]>;
  /** the p-th quantile of a numeric clinical attribute in this cohort — the reference population
   *  for a percentile-based cohort cutoff. null when the attribute has no values here. */
  attributeQuantile(def: CohortDef | null | undefined, attribute: string, p: number): Promise<number | null>;
  pairMoments(def: CohortDef | null | undefined, pairs: [string, string][], profileType: string): Promise<PairMoments[]>;
  variantCounts(def: CohortDef | null | undefined, genes: string[], minCount?: number): Promise<VariantReport>;
  /** per-codon counts for the lollipop (see lollipopCte) — aggregates only */
  /** `drivers`: the page's driver settings the Driver/VUS split follows; omitted, OncoKB at the pin and Cancer Hotspots.
   *  `rows`: the mutation table's search and filters for one gene, which narrow that gene's stems and badges */
  lollipopCounts(def: CohortDef | null | undefined, genes: string[], minCount?: number, oql?: LollipopOql, drivers?: DriverSettings, rows?: LollipopRows): Promise<LollipopReport>;
  profileMoments(def: CohortDef | null | undefined, genes: string[], profileType: string): Promise<ProfileMoments[]>;
  /** the SQL this participant would run, for provenance */
  cohortSql(def: CohortDef | null | undefined): CohortSql;
  /**
   * Every aggregate query this resolver ran, in order. The document panel shows
   * cohort SQL; this is how each NUMBER was computed, which is the part a reader
   * checking a result actually needs.
   */
  readonly queries: QueryLogEntry[];
}

/** One query a resolver actually ran, for provenance. */
export interface QueryLogEntry { label: string; sql: string; ms?: number; remote?: boolean }

/** Additionally available when the instance permits patient-level access. */
export interface PatientLevelCapable extends AggregateCapable {
  /** the values behind a box plot, with their case ids; null past the cap */
  plotPoints(def: CohortDef | null | undefined, spec: PlotRequest, cap?: number): Promise<PlotPoint[] | null>;
  /** a box's values beyond `whiskers`, the `cap` most extreme with their case ids, and how many there are in all */
  plotOutlierPoints(def: CohortDef | null | undefined, spec: PlotRequest, cap: number, whiskers: Whiskers[]): Promise<{ points: PlotPoint[]; total: number }>;
  /** a scatter's cases (every one, or those in `sparse` cells), with their case ids; null past the cap */
  plotScatterPoints(def: CohortDef | null | undefined, spec: PlotRequest, cap?: number, sparse?: SparseCells): Promise<PlotXYPoint[] | null>;
  /** a ranked layer's points (the extremes on an axis, or the cases furthest from the fit), with their case ids */
  plotRankedPoints(def: CohortDef | null | undefined, spec: PlotRequest, xk: AxisKind, yk: AxisKind, rank: PointRank): Promise<HighlightPoint[]>;
  /** a cohort layer's points over the plot, with their case ids; null past the cap */
  plotHighlightPoints(def: CohortDef | null | undefined, highlight: CohortDef, spec: PlotRequest, xk: AxisKind, yk: AxisKind,
    cap?: number): Promise<HighlightPoint[] | null>;
  readonly instance: Instance & { mode: "patient-level" };
  members(def: CohortDef | null | undefined): Promise<string[]>;
  /** per-patient rows for a Cox fit — see PatientLevelResolver.coxRows for why this is here and not on AggregateCapable */
  coxRows(def: CohortDef | null | undefined, endpoint: string, covariates: PlotAxis[], columns?: EndpointColumns):
    Promise<{ rows: { t: number; event: number; values: (number | string)[] }[]; kinds: AxisKind[]; notProfiled: number }>;
  /** per-patient rows for a logistic fit — same reason as coxRows */
  logisticRows(def: CohortDef | null | undefined, outcome: PlotAxis, covariates: PlotAxis[]):
    Promise<{ rows: { y: number | string; values: (number | string)[] }[]; outcomeKind: AxisKind; kinds: AxisKind[]; notProfiled: number }>;
  /** one row per patient (never an identifier) for a view in lib/views/ (a lab waterfall) — see PatientLevelResolver.viewRows */
  viewRows(label: string, def: CohortDef | null | undefined, build: (cohortSql: string, study: string, db: string) => string): Promise<ChRow[]>;
  /** a table view's rows (lib/table-query.ts) in this instance, with their ids — see PatientLevelResolver.rowsPage */
  rowsPage(label: string, source: (db: string, materialized: boolean) => RowSource, q: TableQuery, defaults: string[], limit: number, offset: number): Promise<{ rows: ChRow[]; total: number }>;
  rowsCounts(label: string, source: (db: string, materialized: boolean) => RowSource, q: TableQuery, defaults: string[], summarize?: SummaryAsk[]): Promise<RowCounts[]>;
  rowsValues(label: string, source: (db: string, materialized: boolean) => RowSource, q: TableQuery, defaults: string[], column: string): Promise<ChRow[]>;
  rowsRank(label: string, source: (db: string, materialized: boolean) => RowSource, q: TableQuery, defaults: string[], study: string, patient: string): Promise<number | null>;
  /** one patient's timeline events and samples — see PatientLevelResolver.patientTimeline */
  patientTimeline(patient: string): Promise<PatientTimeline>;
}

export type Resolver = AggregateCapable | PatientLevelCapable;

/**
 * What the timeline view needs from a participant: one patient's record, and its patient list.
 * A local patient-level resolver has it (rowsPage serves the list); so does a remote peer whose
 * rules allow timelines in the opt-in patient-level federation mode (RemoteTimelineResolver,
 * lib/federation-remote.ts).
 */
export interface PatientTimelineCapable {
  patientTimeline(patient: string): Promise<PatientTimeline>;
}
/**
 * The row tables a peer may page in its own database for a coordinator's view, and the kind of
 * patient-level data (lib/disclosure.ts) each one belongs to: the timeline's patient list, and the
 * alterations view's patient list, one patient's samples and that patient's three tables.
 */
export const PEER_TABLES = {
  "timeline": "timeline",
  "alterations": "alterations",
  "alterations:samples": "alterations",
  "alterations:mutations": "alterations",
  "alterations:cna": "alterations",
  "alterations:sv": "alterations",
} as const satisfies Record<string, PatientKind>;
export type PeerTable = keyof typeof PEER_TABLES;
/**
 * A peer in the opt-in patient-level mode: it serves the row tables of the kinds this instance's
 * rules accept from it (`patientKinds`), paged in its own database from the cohort definitions it
 * is sent. Every other view still treats it as aggregate-only — it has none of
 * PatientLevelCapable's methods, and its instance is not patient-level.
 */
export interface RemotePatientRows {
  readonly peerUrl: string;
  readonly patientKinds: ReadonlySet<PatientKind>;
  patientRows(req: PeerRowsRequest): Promise<PeerRowsAnswer>;
}
export interface PeerRowsRequest {
  table: PeerTable;
  parts: { cohort: string; def: CohortDef | null | undefined }[];
  query: TableQuery; defaults: string[];
  /** a page, the per-part counts, one column's values, or one patient's place in the order */
  mode: "page" | "counts" | "values" | "rank";
  limit?: number; offset?: number; column?: string; patient?: string;
  /** a table of one patient's: whose, and the order of their samples (the Samples column's) */
  subject?: { patient: string; order?: string[] };
  /** the alterations tables: every sample of a patient (default) or only the cohort's */
  samples?: "patient" | "cohort";
  /** the OncoKB version this instance annotates with, for the tables that carry OncoKB's call */
  oncokbPin?: string | null;
}
export interface PeerRowsAnswer {
  rows?: ChRow[]; counts?: RowCounts[]; values?: ChRow[]; rank?: number | null;
  /** the OncoKB version the peer annotated its rows with (null: not annotated) */
  oncokbPin?: string | null;
  /** which samples the peer read, echoed so a peer that ignored the request is caught */
  samples?: "patient" | "cohort";
}
export function hasPatientTimeline(r: Resolver): r is Resolver & PatientTimelineCapable {
  return typeof (r as unknown as Partial<PatientTimelineCapable>).patientTimeline === "function";
}
/** The peer behind `r` when it may serve `kind`'s rows to this instance, else null. */
export function peerRowsFor(r: Resolver, kind: PatientKind): (Resolver & RemotePatientRows) | null {
  const p = r as unknown as Partial<RemotePatientRows>;
  return typeof p.patientRows === "function" && !!p.patientKinds?.has(kind) ? r as Resolver & RemotePatientRows : null;
}

/** The case-level pieces of a plot: what an entitled participant answers, local or a peer sharing `plot`. */
export type PlotCasesCapable = Pick<PatientLevelCapable, "plotPoints" | "plotOutlierPoints" | "plotScatterPoints" | "plotRankedPoints" | "plotHighlightPoints">;
/**
 * Who may be asked for a plot's cases: a local patient-level participant, or a peer this instance
 * accepts the `plot` kind from (whose resolver then has the methods; lib/federation-remote.ts).
 * null for every other participant, whose plot draws its density alone.
 */
export function plotCasesOf(r: Resolver): (Resolver & PlotCasesCapable) | null {
  if (isPatientLevel(r)) return r;
  const p = r as unknown as Partial<PlotCasesCapable>;
  return typeof p.plotScatterPoints === "function" && typeof p.plotPoints === "function" ? r as Resolver & PlotCasesCapable : null;
}

/**
 * Whether `r` is a federation peer this instance accepts oncoprint columns from (the `oncoprint`
 * kind), whose resolver then has oncoprintInputs (lib/federation-remote.ts).
 */
export function sharesOncoprint(r: Resolver): r is Resolver & OncoprintPeer {
  return typeof (r as unknown as Partial<OncoprintPeer>).oncoprintInputs === "function";
}

/**
 * The federation peer serving `study`, when there is one, for an oncoprint's columns: null for a
 * study this instance holds itself. A peer that does not share oncoprint columns is refused by
 * name rather than drawn without its patients.
 */
export async function oncoprintPeerOf(study: string): Promise<OncoprintPeer | null> {
  const { peerForStudy } = await import("./federation-remote.ts");
  if (!(await peerForStudy(study))) return null;
  const r = await resolverFor(study, {});
  if (sharesOncoprint(r)) return r;
  throw new Error("an oncoprint's columns are patients, and " + r.instance.label + " does not share oncoprint columns of " + study +
    " with this instance (FEDERATION_ACCEPT_PATIENT_LEVEL)");
}

export function isPatientLevel(r: Resolver): r is PatientLevelCapable {
  return r.instance.mode === "patient-level";
}

/** How this app reaches the study `r` answers for, for lib/view-coverage.ts. */
export function studyAccess(r: Resolver): StudyAccess {
  // a peer's label also says what it shares; `shares` says that here
  return { instance: r.instance.label.replace(/ \(shares [^)]*\)$/, ""), patientLevel: isPatientLevel(r), remote: r.instance.id === "peer",
    shares: PATIENT_KINDS.filter((k) => peerRowsFor(r, k)) };
}

/**
 * The per-site pieces a federated plot needs (see BaseResolver's "a federated plot" methods,
 * below) — available on every local participant, patient-level or aggregate-only alike, but not
 * yet on a remote federation peer (RemoteAggregateResolver.plot() itself still refuses even a single
 * study). Kept as its own capability interface rather than optional methods on AggregateCapable,
 * the same way PatientLevelCapable is kept separate from it: a caller should be told which
 * participants lack a capability, not find out from an undefined method call.
 */
export interface FederatedPlotCapable {
  plotAxisKinds(spec: { x: PlotAxis; y: PlotAxis; colorBy?: PlotAxis }): Promise<{ xk: AxisKind; yk: AxisKind; shape: PlotShape; xLabel: string; yLabel: string; colorLabel?: string }>;
  plotExtent(def: CohortDef | null | undefined, spec: PlotRequest, xk: AxisKind, yk: AxisKind):
    Promise<{ n: number; x0: number; x1: number; y0: number; y1: number }>;
  /** a numeric axis's lowest value here and how many values are below 0, before a log scale is drawn */
  plotAxisNegatives?(def: CohortDef | null | undefined, axis: PlotAxis, unit: PlotRequest["unit"]): Promise<{ min: number | null; negatives: number }>;
  plotBinCounts(def: CohortDef | null | undefined, spec: PlotRequest, xk: AxisKind, yk: AxisKind,
    bins: [number, number], extent: { x0: number; x1: number; y0: number; y1: number }): Promise<PlotCell[]>;
  plotMoments(def: CohortDef | null | undefined, spec: PlotRequest, xk: AxisKind, yk: AxisKind): Promise<Moments>;
  plotTableCells(def: CohortDef | null | undefined, spec: PlotRequest, xk: AxisKind, yk: AxisKind):
    Promise<{ cx: string; cy: string; n: number }[]>;
  plotBoxRows(def: CohortDef | null | undefined, spec: PlotRequest, xk: AxisKind, yk: AxisKind):
    Promise<{ g: string; n: number; lo: number; hi: number; q1: number; median: number; q3: number }[]>;
  /** a box's density per group (and colour class), binned over a value range every site shares */
  plotViolinCounts(def: CohortDef | null | undefined, spec: PlotRequest, xk: AxisKind, yk: AxisKind,
    bins: number, range: [number, number]): Promise<ViolinBin[]>;
  plotCoverage(def: CohortDef | null | undefined, spec: PlotRequest, xk: AxisKind, yk: AxisKind):
    Promise<NonNullable<PlotData["coverage"]>>;
  /** a highlight's patients that are in the plotted cohort, here — a count */
  plotHighlightCount(def: CohortDef | null | undefined, highlight: CohortDef): Promise<number>;
  /** a highlight's cases as cells on the plotted scatter's own grid and extent */
  plotHighlightBins(def: CohortDef | null | undefined, highlight: CohortDef, spec: PlotRequest, xk: AxisKind, yk: AxisKind,
    bins: [number, number], extent: { x0: number; x1: number; y0: number; y1: number }): Promise<{ bx: number; by: number; n: number }[]>;
  /** a highlight's cases as quartiles per group of the plotted box */
  plotHighlightBoxRows(def: CohortDef | null | undefined, highlight: CohortDef, spec: PlotRequest, xk: AxisKind, yk: AxisKind):
    Promise<{ g: string; n: number; lo: number; hi: number; q1: number; median: number; q3: number }[]>;
}
/**
 * The aggregates in lib/federation-views.ts, behind the view kinds in lib/views/ that query through
 * them (genome, pathways, enrichment, …). Every local participant has them,
 * aggregate-only included; a remote federation peer does not yet, so those views name it as unable to
 * answer rather than silently leaving its patients out.
 */
export interface ViewAggregateCapable {
  /** `materialize`: build is handed whether its statement may hold materialized subqueries on this connection (lib/ch.ts cte) */
  viewAggregate(label: string, def: CohortDef | null | undefined,
    build: (cohortSql: CohortSql, study: string, db: string, materialized: boolean) => AggregateSql, opts?: { materialize?: boolean }): Promise<ChRow[]>;
  viewAggregateMany(label: string, defs: (CohortDef | null | undefined)[],
    build: (cohortSqls: CohortSql[], study: string, db: string) => AggregateSql): Promise<ChRow[]>;
  viewMeta(label: string, build: (study: string, db: string) => AggregateSql): Promise<ChRow[]>;
}
export function hasViewAggregates(r: Resolver): r is Resolver & ViewAggregateCapable {
  return typeof (r as unknown as Partial<ViewAggregateCapable>).viewAggregate === "function";
}
export function hasFederatedPlot(r: Resolver): r is Resolver & FederatedPlotCapable {
  return typeof (r as unknown as Partial<FederatedPlotCapable>).plotAxisKinds === "function";
}

// NOTE: no TS parameter properties / enums / namespaces anywhere in this repo —
// Node runs the scripts and MCP server through strip-only type removal, which
// rejects any TypeScript syntax that would emit code.
abstract class BaseResolver implements AggregateCapable {
  abstract readonly instance: Instance;
  readonly study: string;
  readonly queries: QueryLogEntry[] = [];
  protected readonly ctx: Partial<CompileCtx>;
  /**
   * Run a query and record it with what it cost. The entry is pushed BEFORE the
   * await and stamped after, so concurrent queries each update their own entry
   * rather than racing for "the last one".
   */
  protected async runLogged<R = ChRow>(label: string, sql: AggregateSql, conn: ChConn): Promise<ChResult<R>> {
    return this.logged<R>(label, sql, conn);
  }
  /** an aggregate this resolver needs for itself (a count, a profile's metadata), not logged */
  protected runQuiet<R = ChRow>(sql: AggregateSql): Promise<ChResult<R>> {
    return chQuery<R>(sql, this.instance.conn);
  }
  /** the one place a resolver's statement reaches the database and its log; the typed runners above and PatientLevelResolver's decide what may */
  protected async logged<R>(label: string, sql: string, conn: ChConn): Promise<ChResult<R>> {
    // logged with each resolved cohort's definition in place of its rows, so the entry runs on its own
    const entry: QueryLogEntry = { label, sql: withCohortDefinitions(sql) };
    this.queries.push(entry);
    const r = await chQuery<R>(sql, conn);
    entry.ms = r._ms;
    return r;
  }
  constructor(study: string, ctx: Partial<CompileCtx>) {
    this.study = study;
    this.ctx = ctx;
  }

  /** the cohort's compiled definition: what provenance shows */
  definitionSql(def: CohortDef | null | undefined): CohortSql {
    return cohortSubquery(compileCohortDef(def, { ...this.ctx, study: this.study, db: this.instance.conn.db }));
  }
  /** the cohort as this resolver's queries read it */
  cohortSql(def: CohortDef | null | undefined): CohortSql {
    return this.definitionSql(def);
  }
  async count(def: CohortDef | null | undefined): Promise<number> {
    return (await this.sizes(def)).patients;
  }
  async sizes(def: CohortDef | null | undefined): Promise<CohortSizes> {
    const r = await this.runQuiet<ChRow>(aggregateSql(cohortSizesSql(this.cohortSql(def))));
    return { patients: Number(r.data[0].patients), samples: Number(r.data[0].samples) };
  }
  async geneCounts(def: CohortDef | null | undefined, genes: string[]): Promise<GeneCounts[]> {
    if (!genes.length) return [];
    const r = await this.runLogged<ChRow>("geneCounts",
      geneCountsSql(this.cohortSql(def), genes, this.study, this.ctx.oncokbPin ?? null, this.instance.conn.db), this.instance.conn);
    const zeroType = (): TypeCounts => ({ profiled: 0, altered: 0 });
    const byGene = new Map<string, GeneCounts>();
    for (const g of genes) byGene.set(g, { gene: g, profiled: 0, altered: 0, driver: 0,
      byType: { mutation: zeroType(), cna: zeroType(), structuralVariant: zeroType() } });
    for (const x of r.data) {
      const g = byGene.get(x.gene as string);
      if (!g) continue; // defensive: a row for a gene we didn't ask about
      const known = (n: unknown) => n === null ? null : Number(n);
      const profiled = known(x.profiled), altered = known(x.altered);
      if (x.vtype === "any") { g.profiled = Number(x.profiled); g.altered = Number(x.altered); g.driver = Number(x.driver); }
      else if (x.vtype === "mutation") g.byType.mutation = { profiled, altered };
      else if (x.vtype === "cna") g.byType.cna = { profiled, altered };
      else if (x.vtype === "structural_variant") g.byType.structuralVariant = { profiled, altered };
    }
    return genes.map((g) => byGene.get(g)!);
  }
  async survivalCounts(def: CohortDef | null | undefined, endpoint = "OS", anchor?: SurvivalAnchor | null, columns?: EndpointColumns): Promise<SurvivalCount[]> {
    const sql = anchor
      ? anchoredSurvivalSql(this.cohortSql(def), this.study, this.instance.conn.db, endpoint, anchor, columns)
      : survivalCountsSql(this.cohortSql(def), this.study, this.instance.conn.db, endpoint, columns);
    const r = await this.runLogged<ChRow>("survivalCounts:" + endpoint + (anchor ? "@" + anchor.eventType : ""), sql, this.instance.conn);
    return r.data.map((x) => ({
      months: Number(x.m), event: Number(x.ev), n: Number(x.n),
      ...(anchor ? { entry: Number(x.entry) } : {})
    }));
  }
  async survivalEndpoints(): Promise<string[]> {
    const r = await this.runQuiet<ChRow>(survivalEndpointsSql(this.study, this.instance.conn.db))
      .catch(() => ({ data: [] as ChRow[] }));
    return r.data.map((x) => String(x.endpoint));
  }
  async timelineSpan(def: CohortDef | null | undefined): Promise<TimelineSpan[]> {
    const sql = timelineSpanSql(this.cohortSql(def), this.study, this.instance.conn.db);
    const r = await this.runLogged<ChRow>("timelineSpan", sql, this.instance.conn);
    return r.data.map((x) => ({
      eventType: String(x.et), patients: Number(x.pts), events: Number(x.events),
      days: Number(x.days), firstDay: Number(x.first_day), lastDay: Number(x.last_day),
      intervalEvents: Number(x.interval_events)
    }));
  }
  async treatmentSequence(def: CohortDef | null | undefined, opts: SequenceOpts): Promise<SequenceFlow[]> {
    const sql = sequenceSql(this.cohortSql(def), this.study, this.instance.conn.db, opts);
    const r = await this.runLogged<ChRow>("treatmentSequence:" + opts.labelKey + "/gap" + opts.lineGap, sql, this.instance.conn);
    return r.data.map((x) => ({ step: Number(x.step), from: String(x.a), to: String(x.b),
      n: Number(x.n), fate: Number(x.fate) as 0 | 1 | 2 }));
  }
  async sequenceKeys(def: CohortDef | null | undefined, eventType: string): Promise<{ key: string; label: string; patients: number; values: number }[]> {
    const sql = sequenceKeysSql(this.cohortSql(def), this.study, this.instance.conn.db, eventType);
    const r = await this.runLogged<ChRow>("sequenceKeys", sql, this.instance.conn).catch(() => ({ data: [] as ChRow[] }));
    return r.data.map((x) => ({ key: String(x.k), label: String(x.label), patients: Number(x.pts), values: Number(x.values) }));
  }
  async eventCourse(def: CohortDef | null | undefined, opts: CourseOpts): Promise<CourseCount[]> {
    const sql = eventCourseSql(this.cohortSql(def), this.study, this.instance.conn.db, opts);
    const label = "eventCourse:" + (opts.anchor ? "@" + opts.anchor.eventType : "day0") +
      "/" + opts.binMonths + "mo";
    const r = await this.runLogged<ChRow>(label, sql, this.instance.conn);
    return r.data.map((x) => ({ bin: Number(x.bin), eventType: String(x.et), n: Number(x.n) }));
  }
  async profileMoments(def: CohortDef | null | undefined, genes: string[], profileType: string): Promise<ProfileMoments[]> {
    if (!genes.length || !profileType) return [];
    const r = await this.runLogged<ChRow>("profileMoments",
      profileMomentsSql(this.cohortSql(def), genes, profileType, this.study, this.instance.conn.db), this.instance.conn);
    return r.data.map((x) => ({ gene: x.gene, n: Number(x.n), sum: Number(x.sx), sumsq: Number(x.sxx) }));
  }

  async variantCounts(def: CohortDef | null | undefined, genes: string[], minCount = 1): Promise<VariantReport> {
    const empty = { variants: [], totals: [], minCount };
    if (!genes.length) return empty;
    const cohort = this.cohortSql(def), db = this.instance.conn.db, conn = this.instance.conn;
    const [v, t] = await Promise.all([
      this.runLogged<ChRow>("variantCounts", variantCountsSql(cohort, genes, this.study, minCount, db), conn),
      this.runLogged<ChRow>("geneMutationTotals", geneMutationTotalsSql(cohort, genes, this.study, db), conn)
    ]);
    return {
      minCount,
      variants: v.data.map((x) => ({
        gene: x.gene, variant: x.variant, type: x.mtype,
        pos: x.pos == null || x.pos === "" ? null : Number(x.pos), n: Number(x.n)
      })),
      totals: t.data.map((x) => ({ gene: x.gene, n: Number(x.n), distinctVariants: Number(x.distinct_variants) }))
    };
  }

  async lollipopCounts(def: CohortDef | null | undefined, genes: string[], minCount = 1, oql?: LollipopOql, drivers?: DriverSettings, rows?: LollipopRows): Promise<LollipopReport> {
    const pin = this.ctx.oncokbPin ?? null;
    const d = drivers === undefined ? undefined : resolveDrivers(drivers);
    // the settings this report applied, echoed so a caller can tell a site that ignored them
    const echo = drivers !== undefined ? { drivers } : {};
    if (!genes.length) return { changes: [], types: [], totals: [], cohortSamples: 0, cohortPatients: 0, minCount, annotated: d ? d.oncokb && !!pin : !!pin, ...echo };
    const hotspotPins = await variantPins();
    const src = d ? offeredSources(d, pin, hotspotPins) : null;
    const cohort = this.cohortSql(def), db = this.instance.conn.db, conn = this.instance.conn;
    const pos = (x: unknown) => x == null || x === "" ? null : Number(x);
    const filters = oql ? mutationFilters(oql, genes, { study: this.study, db, oncokbPin: pin, hotspotPins }) : undefined;
    const fusionLines = oql?.lines;
    if (rows) {
      // the table's search and filters read row values (a sample id among them): only a participant that may show those rows narrows by them
      if (!isPatientLevel(this as unknown as Resolver))
        throw new Error(this.study + " is not patient-level here, so its lollipop cannot be narrowed by the mutation table's search or filters");
      if (!genes.includes(rows.gene)) throw new Error("the table's gene " + rows.gene + " is not among the lollipop's genes (" + genes.join(", ") + ")");
      const bad = checkQuery(rows, [...MUTATION_COLUMNS, ...(rows.clinical || [])]); if (bad) throw new Error("rows: " + bad);
    }
    const rowKeys = rows
      ? { gene: rows.gene, keys: mutationRowKeysSql({ cohort: "", study: this.study, cohortSql: cohort }, db, rows.gene, pin, hotspotPins, oql, rows, rows.clinical) } : undefined;
    const [c, t, tot, cs, gc] = await Promise.all([
      this.runLogged<ChRow>("lollipop:changes", lollipopChangesSql(cohort, genes, this.study, minCount, pin, db, hotspotPins, filters, fusionLines, d, rowKeys), conn),
      this.runLogged<ChRow>("lollipop:types", lollipopTypesSql(cohort, genes, this.study, minCount, pin, db, hotspotPins, filters, fusionLines, d, rowKeys), conn),
      this.runLogged<ChRow>("lollipop:totals", lollipopTotalsSql(cohort, genes, this.study, db, filters, fusionLines ? { lines: fusionLines, pin } : undefined, d, { pin, hotspotPins }), conn),
      this.runLogged<ChRow>("lollipop:samples", cohortSizesSql(cohort), conn),
      this.runLogged<ChRow>("lollipop:germline-consented", germlineConsentedCountSql(cohort, this.study, db), conn)
    ]);
    return {
      germlineCohortSamples: Number(gc.data[0]?.lists) > 0 ? Number(gc.data[0]?.n || 0) : Number(cs.data[0]?.samples || 0),
      minCount, annotated: src ? src.sure || tot.data.some((x) => Number(x.annotating) === 1) : !!pin, cohortSamples: Number(cs.data[0]?.samples || 0), cohortPatients: Number(cs.data[0]?.patients || 0), ...echo,
      changes: c.data.map((x) => ({ gene: String(x.gene), pos: pos(x.pos), change: String(x.change), n: Number(x.n), rows: Number(x.rows), driver: Number(x.driver) === 1,
        ...(x.impact ? { impact: String(x.impact) } : {}) })),
      types: t.data.map((x) => ({ gene: String(x.gene), pos: pos(x.pos), mtype: String(x.mtype), driver: Number(x.driver) === 1, rows: Number(x.rows) })),
      totals: tot.data.map((x) => ({ gene: String(x.gene), patients: Number(x.patients), pairs: Number(x.pairs), somaticSamples: Number(x.somatic_samples),
        ...(x.germline_samples != null ? { germlineSamples: Number(x.germline_samples) } : {}) }))
    };
  }

  async pairMoments(def: CohortDef | null | undefined, pairs: [string, string][], profileType: string): Promise<PairMoments[]> {
    if (!pairs.length || !profileType) return [];
    const r = await this.runLogged<ChRow>("pairMoments",
      momentPairsSql(this.cohortSql(def), pairs, profileType, this.study, this.instance.conn.db), this.instance.conn);
    return r.data.map((x) => ({
      a: x.ga, b: x.gb, n: Number(x.n),
      sx: Number(x.sx), sy: Number(x.sy), sxy: Number(x.sxy), sxx: Number(x.sxx), syy: Number(x.syy)
    }));
  }

  /**
   * Clinical attribute distributions. The SITE decides which of its attributes
   * are numeric, from its own clinical_attribute_meta — only it knows what it
   * declared. An attribute it does not declare is reported as skipped rather
   * than sniffed from the data and silently mis-typed.
   */
  async attributeStats(def: CohortDef | null | undefined, attributes: string[], opts?: { histograms?: boolean; topValues?: number }): Promise<AttrStats[]> {
    const attrs = [...new Set(attributes)].filter((a) => ATTR_NAME_RE.test(a)).slice(0, 20);
    if (!attrs.length) return [];
    const db = this.instance.conn.db, conn = this.instance.conn;
    const list = attrs.map(sq).join(",");
    const meta = await this.runQuiet<ChRow>(aggregateSql(
      "SELECT cam.attr_id AS a, upper(cam.datatype) AS dt, lower(toString(cam.patient_attribute)) AS pa\n" +
      "FROM " + clinicalMetaTable(db) + " cam\n" +
      "JOIN " + db + ".cancer_study cs ON cs.cancer_study_id = cam.cancer_study_id\n" +
      "WHERE cs.cancer_study_identifier = " + sq(this.study) + " AND cam.attr_id IN (" + list + ")"))
      .catch(() => ({ data: [] as ChRow[] }));
    const kindOf = new Map<string, "cat" | "num">(
      meta.data.map((r) => [r.a, String(r.dt) === "NUMBER" ? "num" as const : "cat" as const]));
    // the level the study declares, for an answer with no rows to read it from
    const declared = new Map<string, "patient" | "sample">(meta.data.map((r) => [r.a, ["1", "true"].includes(String(r.pa)) ? "patient" as const : "sample" as const]));
    const catAttrs = attrs.filter((a) => kindOf.get(a) === "cat");
    const numAttrs = attrs.filter((a) => kindOf.get(a) === "num");
    const cohort = this.cohortSql(def);
    const empty = { data: [] as ChRow[] };
    const [cats, nums, hist] = await Promise.all([
      catAttrs.length ? this.runLogged<ChRow>("clinicalCounts", clinicalCountsSql(cohort, catAttrs, this.study, db), conn) : Promise.resolve(empty),
      numAttrs.length ? this.runLogged<ChRow>("clinicalMoments", clinicalMomentsSql(cohort, numAttrs, this.study, db), conn) : Promise.resolve(empty),
      opts?.histograms && numAttrs.length
        ? this.runLogged<ChRow>("clinicalHistogram", clinicalHistogramSql(cohort, numAttrs, this.study, db), conn)
        : Promise.resolve(empty)
    ]);
    const out: AttrStats[] = [];
    const grouped = new Map<string, { per: string; values: { v: string; n: number }[] }>();
    for (const r of cats.data) {
      if (!grouped.has(r.a)) grouped.set(r.a, { per: r.per, values: [] });
      grouped.get(r.a)!.values.push({ v: r.v, n: Number(r.n) });
    }
    for (const a of catAttrs) {
      const g = grouped.get(a);
      if (!g) { out.push({ attribute: a, per: declared.get(a) ?? "patient", kind: "cat", values: [] }); continue; }
      // a caller choosing which values deserve a group of its own asks for the most frequent
      // ones only; it runs no test over the table, so nothing is wrong about a partial one
      const top = opts?.topValues != null ? Math.max(1, Math.min(500, Math.floor(opts.topValues))) : null;
      if (top != null) {
        out.push({ attribute: a, per: g.per as "patient" | "sample", kind: "cat",
          values: [...g.values].sort((x, y) => y.n - x.n || (x.v < y.v ? -1 : 1)).slice(0, top), distinct: g.values.length });
        continue;
      }
      out.push(g.values.length > ATTR_VALUE_CAP
        // refused, not truncated: a chi-squared on a partial table is wrong
        ? { attribute: a, per: g.per as "patient" | "sample", kind: "cat",
            skipped: "more than " + ATTR_VALUE_CAP + " distinct values in " + this.study + "; a contingency test on a truncated table would be wrong" }
        : { attribute: a, per: g.per as "patient" | "sample", kind: "cat", values: g.values });
    }
    const histGrouped = new Map<string, { v: number; n: number }[]>();
    for (const r of hist.data) {
      const key = r.a + "|" + r.per;
      if (!histGrouped.has(key)) histGrouped.set(key, []);
      histGrouped.get(key)!.push({ v: Number(r.x), n: Number(r.n) });
    }
    for (const r of nums.data) {
      const vc = histGrouped.get(r.a + "|" + r.per);
      const truncated = !!vc && vc.length > HISTOGRAM_CAP;
      out.push({ attribute: r.a, per: r.per as "patient" | "sample", kind: "num",
        n: Number(r.n), sum: Number(r.sx), sumsq: Number(r.sxx), min: Number(r.mn), max: Number(r.mx),
        ...(opts?.histograms ? { valueCounts: truncated ? undefined : vc, histogramTruncated: truncated } : {}) });
    }
    for (const a of attrs) {
      if (!kindOf.has(a))
        out.push({ attribute: a, per: "patient", kind: "cat", skipped: "not declared by " + this.study });
    }
    return out;
  }

  async attributeQuantile(def: CohortDef | null | undefined, attribute: string, p: number): Promise<number | null> {
    const r = await this.runLogged<ChRow>("attributeQuantile",
      attributeQuantileSql(this.cohortSql(def), attribute, p, this.study, this.instance.conn.db), this.instance.conn);
    const v = r.data[0]?.q;
    return v == null || v === "" ? null : Number(v);
  }

  /**
   * Which of these axes' clinical attributes the STUDY declares as numbers. Only it knows: it
   * declared them. An attribute it does not declare has no answer here rather than a guess.
   */
  protected async clinicalKinds(axes: (PlotAxis | undefined)[]): Promise<Map<string, "num" | "cat">> {
    return (await this.clinicalMeta(axes)).kinds;
  }

  /** each clinical axis's type as the study declares it, and its display name (the portal's title, PLT-DT-19): one query */
  protected async clinicalMeta(axes: (PlotAxis | undefined)[]): Promise<{ kinds: Map<string, "num" | "cat">; names: Map<string, string> }> {
    const attrs = [...new Set(axes.filter((a) => a?.source === "clinical").map((a) => (a as { attribute: string }).attribute))];
    const kinds = new Map<string, "num" | "cat">(), names = new Map<string, string>();
    if (!attrs.length) return { kinds, names };
    const meta = await this.runQuiet<ChRow>(clinicalMetaSql(attrs, this.study, this.instance.conn.db)).catch(() => ({ data: [] as ChRow[] }));
    for (const r of meta.data) {
      kinds.set(String(r.a), String(r.dt) === "NUMBER" ? "num" : "cat");
      const n = displayTitle(r.name);
      if (n) names.set(String(r.a), n);
    }
    return { kinds, names };
  }

  /**
   * A plot: two axes over the same cases, aggregated inside the database.
   *
   * Nothing here returns a point. A scatter comes back as counts per grid cell, a box as
   * quartiles per group, a contingency as counts per pair — so the answer is a few kilobytes
   * whatever the cohort's size, and an aggregate-only participant can compute it at all.
   */
  async plot(def: CohortDef | null | undefined, spec: PlotRequest): Promise<PlotData> {
    const db = this.instance.conn.db, conn = this.instance.conn;
    validateAxis(spec.x, "x", { cohort: true });
    validateAxis(spec.y, "y");
    const unit = spec.unit === "sample" ? "sample" as const : "patient" as const;
    const ctx = { study: this.study, db, unit, cohortSql: this.cohortSql(def), ...(await this.plotAxisCtx()) };

    const { kinds, names } = await this.clinicalMeta([spec.x, spec.y, spec.colorBy]);
    const title = (a: PlotAxis) => axisLabel(named(a, names));
    const kindOf = (attr: string) => kinds.get(attr);
    const xk = axisKind(spec.x, kindOf), yk = axisKind(spec.y, kindOf);
    const shape = plotShape(xk, yk);
    if (shape === "waterfall") throw new Error("an ordered-cases axis (a waterfall) is not implemented yet; give both axes a source");
    const { xSel, ySel } = plotSelects(spec, ctx, xk, yk);
    const logOf = (ax: PlotAxis) => { const rule = logRuleOf(ax); return rule ? { log: rule } : {}; };
    const label = { x: { label: title(spec.x), kind: xk, ...logOf(spec.x) }, y: { label: title(spec.y), kind: yk, ...logOf(spec.y) } };
    // alongside the plot's own queries, never failing it: a missing coverage just means no note
    const coverage = this.runLogged<ChRow>("plot:coverage", plotCoverageSql(axisSelect(spec.x, ctx, xk), axisSelect(spec.y, ctx, yk), ctx), conn)
      .then((r) => coverageOf(r.data[0] || {}))
      .catch(() => undefined);
    const done = async (d: PlotData): Promise<PlotData> => { const c = await coverage; return c ? { ...d, coverage: c } : d; };

    if (shape === "scatter") {
      const c = await this.runLogged<ChRow>("plot:extent", plotCountSql(xSel, ySel, ctx, true), conn);
      const n = Number(c.data[0]?.n || 0);
      if (!n) return done({ shape, n: 0, ...label, note: "no " + unit + " has a value on both axes" });
      const extent = plotExtent({ x0: Number(c.data[0].x0), x1: Number(c.data[0].x1), y0: Number(c.data[0].y0), y1: Number(c.data[0].y1) },
        spec.range, { x: logRuleOf(spec.x), y: logRuleOf(spec.y) });
      const [st, bins] = await Promise.all([
        this.runLogged<ChRow>("plot:stats", plotStatsSql(xSel, ySel, ctx), conn),
        this.runLogged<ChRow>("plot:bins", plotBinsSql(xSel, ySel, ctx, spec.bins, spec.range ? extent : undefined), conn)
      ]);
      const r = st.data[0] || {};
      const pearson = num(r.pearson), spearman = num(r.spearman);
      return done({
        shape, n, ...label, extent,
        grid: [spec.bins?.[0] ?? DEFAULT_BINS[0], spec.bins?.[1] ?? DEFAULT_BINS[1]],
        bins: bins.data.map(binOf),
        stats: { pearson, spearman, slope: num(r.slope), intercept: num(r.intercept),
          pPearson: corrPValue(pearson, n), pSpearman: corrPValue(spearman, n) },
        ...fitOf({ n, sx: Number(r.sx), sy: Number(r.sy), sxy: Number(r.sxy), sxx: Number(r.sxx), syy: Number(r.syy) })
      });
    }

    if (shape === "table") {
      const c = await this.runLogged<ChRow>("plot:extent", plotCountSql(xSel, ySel, ctx, false), conn);
      const n = Number(c.data[0]?.n || 0), kx = Number(c.data[0]?.kx || 0), ky = Number(c.data[0]?.ky || 0);
      if (!n) return done({ shape, n: 0, ...label, note: "no " + unit + " has a value on both axes" });
      // a truncated contingency table is a wrong contingency table, so it is refused
      if (kx > CATEGORY_CAP || ky > CATEGORY_CAP)
        throw new Error("this pair has " + Math.max(kx, ky) + " distinct categories on one axis and " + CATEGORY_CAP +
          " is the most a contingency table stays readable (and testable) at; narrow the cohort or pick another attribute");
      const cells = await this.runLogged<ChRow>("plot:cells", plotTableSql(xSel, ySel, ctx), conn);
      return done({ shape, n, ...label, cells: cells.data.map((r) => ({ cx: String(r.cx), cy: String(r.cy), n: Number(r.n) })) });
    }

    // box: the numeric axis grouped by the categorical one, whichever way round they were given
    const numFirst = xk === "num";
    const colorSel = spec.colorBy ? axisSelect(spec.colorBy, ctx, "cat") : undefined;
    const [rows, vio] = await Promise.all([
      this.runLogged<ChRow>("plot:box", plotBoxSql(numFirst ? xSel : ySel, numFirst ? ySel : xSel, ctx), conn),
      this.runLogged<ChRow>("plot:violin",
        plotViolinSql(numFirst ? xSel : ySel, numFirst ? ySel : xSel, ctx, VIOLIN_BINS, colorSel), conn)
    ]);
    if (rows.data.length > CATEGORY_CAP)
      throw new Error("more than " + CATEGORY_CAP + " groups on the categorical axis; narrow the cohort or pick another attribute");
    const groups = rows.data.map((r) => {
      const q = (r.q as unknown as number[]).map(Number);
      const lo = Number(r.lo), hi = Number(r.hi);
      const t = tukey(q[0], q[2], lo, hi);
      return { g: String(r.g), n: Number(r.n), lo, hi, q1: q[0], median: q[1], q3: q[2],
        loWhisker: t.loWhisker, hiWhisker: t.hiWhisker };
    });
    const violin = vio.data.map((r) => ({ g: String(r.g), b: Number(r.b), n: Number(r.n),
      ...(spec.colorBy ? { c: String(r.c ?? "") } : {}) }));
    const vx0 = num(vio.data[0]?.vx0), vx1 = num(vio.data[0]?.vx1);
    return done({ shape, n: groups.reduce((a, g) => a + g.n, 0), ...label, groups,
      violin, violinBins: VIOLIN_BINS, overlay: "violin",
      ...(vx0 != null && vx1 != null ? { violinExtent: [vx0, vx1] as [number, number] } : {}),
      ...(spec.colorBy ? { colorLabel: title(spec.colorBy), legend: legendFor(violin.map((v) => v.c || ""), false, spec.colorBy) } : {}) });
  }

  // ---- a federated plot: one pass per site, pooled by lib/views/plot/run.ts -------
  //
  // plot() above answers a single study end to end. A cohort spanning several studies cannot
  // just call plot() per site and stack the results — a scatter's bin grid is scaled to
  // whichever study computed it, a table's category set may differ, and a box's quartiles are
  // per-site statistics, not additive ones. The methods below expose the smaller pieces a
  // federated plot needs instead, mirroring the shape pairMoments() already uses for
  // co-expression: each site answers a cheap, self-contained question, and lib/views/ pools
  // the answers using the same sufficient-statistic arguments this file already relies on
  // elsewhere (shared bin edges, moment sums).

  /**
   * Which shape a pair draws as, and its axis labels — decided from THIS site's own clinical
   * metadata, the same way plot() decides it for one study. A federated plot calls this on one
   * reference site (the first) and hands the SAME xk/yk to every other site's calls below, so a
   * site whose metadata classifies an attribute differently cannot quietly split the combined
   * figure into two incompatible shapes.
   */
  async plotAxisKinds(spec: { x: PlotAxis; y: PlotAxis; colorBy?: PlotAxis }): Promise<{ xk: AxisKind; yk: AxisKind; shape: PlotShape; xLabel: string; yLabel: string; colorLabel?: string }> {
    validateAxis(spec.x, "x", { cohort: true }); validateAxis(spec.y, "y");
    const { kinds, names } = await this.clinicalMeta([spec.x, spec.y, spec.colorBy]);
    const xk = axisKind(spec.x, (a) => kinds.get(a)), yk = axisKind(spec.y, (a) => kinds.get(a));
    return { xk, yk, shape: plotShape(xk, yk), xLabel: axisLabel(named(spec.x, names)), yLabel: axisLabel(named(spec.y, names)),
      ...(spec.colorBy ? { colorLabel: axisLabel(named(spec.colorBy, names)) } : {}) };
  }

  /** what an OQL axis needs from this participant: its pinned OncoKB version and its profiles */
  protected oqlCtx() { return { oncokbPin: this.ctx.oncokbPin, profiles: this.ctx.profiles }; }
  /** an axis's context: the OQL pins and the Genome Nexus releases a driver axis reads Cancer Hotspots at */
  protected async axisCtx() {
    return { ...this.oqlCtx(), variantPins: await variantPins() };
  }
  /** a plot's axis context: axisCtx, and whether this site's statements may be materialized (lib/ch.ts withStatement) */
  protected async plotAxisCtx() {
    const [axis, materialized] = await Promise.all([this.axisCtx(), materializedCteSupported(this.instance.conn)]);
    return { ...axis, materialized };
  }

  protected async plotCtx(def: CohortDef | null | undefined, spec: PlotRequest) {
    return { study: this.study, db: this.instance.conn.db,
      unit: spec.unit === "sample" ? "sample" as const : "patient" as const, cohortSql: this.cohortSql(def), ...(await this.plotAxisCtx()) };
  }

  /** This site's cases, and how many carry each axis — summed across sites by lib/views/plot/run.ts. */
  async plotCoverage(def: CohortDef | null | undefined, spec: PlotRequest, xk: AxisKind, yk: AxisKind):
    Promise<NonNullable<PlotData["coverage"]>> {
    const ctx = (await this.plotCtx(def, spec));
    const r = await this.runLogged<ChRow>("plot:coverage",
      plotCoverageSql(axisSelect(spec.x, ctx, xk), axisSelect(spec.y, ctx, yk), ctx), this.instance.conn);
    return coverageOf(r.data[0] || {});
  }

  /** One numeric axis's lowest value over this site's cases and how many are below 0, read before a log scale is drawn (PLT-AX-4). */
  async plotAxisNegatives(def: CohortDef | null | undefined, axis: PlotAxis, unit: PlotRequest["unit"]): Promise<{ min: number | null; negatives: number }> {
    const ctx = (await this.plotCtx(def, { x: axis, y: axis, unit }));
    const r = await this.runLogged<ChRow>("plot:negatives", plotNegativesSql(axisSelect(axis, ctx, "num"), ctx), this.instance.conn);
    const row = r.data[0] || {};
    return { min: Number(row.n) > 0 ? Number(row.lo) : null, negatives: Number(row.neg || 0) };
  }

  /** Pass 1 of a federated numeric pair: this site's count and extent (plotBinsSql's `extent` arg). */
  async plotExtent(def: CohortDef | null | undefined, spec: PlotRequest, xk: AxisKind, yk: AxisKind):
    Promise<{ n: number; x0: number; x1: number; y0: number; y1: number }> {
    const ctx = (await this.plotCtx(def, spec));
    const { xSel, ySel } = plotSelects(spec, ctx, xk, yk);
    const r = await this.runLogged<ChRow>("plot:extent", plotCountSql(xSel, ySel, ctx, true), this.instance.conn);
    const row = r.data[0] || {};
    return { n: Number(row.n || 0), x0: Number(row.x0), x1: Number(row.x1), y0: Number(row.y0), y1: Number(row.y1) };
  }

  /** Pass 2: this site's bin counts against the shared extent every participant was given. */
  async plotBinCounts(def: CohortDef | null | undefined, spec: PlotRequest, xk: AxisKind, yk: AxisKind,
    bins: [number, number], extent: { x0: number; x1: number; y0: number; y1: number }): Promise<PlotCell[]> {
    return this.binCountsIn("plot:bins", (await this.plotCtx(def, spec)), spec, xk, yk, bins, extent);
  }

  private async binCountsIn(label: string, ctx: Awaited<ReturnType<BaseResolver["plotCtx"]>>, spec: PlotRequest, xk: AxisKind, yk: AxisKind,
    bins: [number, number], extent: { x0: number; x1: number; y0: number; y1: number }): Promise<PlotCell[]> {
    const { xSel, ySel } = plotSelects(spec, ctx, xk, yk);
    const r = await this.runLogged<ChRow>(label, plotBinsSql(xSel, ySel, ctx, bins, extent), this.instance.conn);
    return r.data.map(binOf);
  }

  /** This site's six sums for the pair — sufficient for a federated Pearson/regression (lib/stats.ts). */
  async plotMoments(def: CohortDef | null | undefined, spec: PlotRequest, xk: AxisKind, yk: AxisKind): Promise<Moments> {
    const ctx = (await this.plotCtx(def, spec));
    const { xSel, ySel } = plotSelects(spec, ctx, xk, yk);
    const r = await this.runLogged<ChRow>("plot:moments", plotMomentsSql(xSel, ySel, ctx), this.instance.conn);
    const row = r.data[0] || {};
    return { n: Number(row.n || 0), sx: Number(row.sx || 0), sy: Number(row.sy || 0),
      sxy: Number(row.sxy || 0), sxx: Number(row.sxx || 0), syy: Number(row.syy || 0) };
  }

  /** This site's contingency cells for a categorical pair — exact sums, no shared-scale issue at all. */
  async plotTableCells(def: CohortDef | null | undefined, spec: PlotRequest, xk: AxisKind, yk: AxisKind):
    Promise<{ cx: string; cy: string; n: number }[]> {
    const ctx = (await this.plotCtx(def, spec));
    const { xSel, ySel } = plotSelects(spec, ctx, xk, yk);
    const r = await this.runLogged<ChRow>("plot:cells", plotTableSql(xSel, ySel, ctx), this.instance.conn);
    return r.data.map((row) => ({ cx: String(row.cx), cy: String(row.cy), n: Number(row.n) }));
  }

  /**
   * This site's per-group quartile summary for a numeric x categorical pair. n/lo/hi sum and
   * pool exactly; q1/median/q3 do not decompose exactly across sites and are approximated by
   * lib/views/plot/run.ts with the same size-weighted mean Explore's federated numeric histograms
   * already use for the same reason — stated as an approximation, never silent.
   */
  async plotBoxRows(def: CohortDef | null | undefined, spec: PlotRequest, xk: AxisKind, yk: AxisKind):
    Promise<{ g: string; n: number; lo: number; hi: number; q1: number; median: number; q3: number }[]> {
    return this.boxRowsIn("plot:box", (await this.plotCtx(def, spec)), spec, xk, yk);
  }

  /** Pass 2 of a federated box's density: this site's bins against the range every participant was given. */
  async plotViolinCounts(def: CohortDef | null | undefined, spec: PlotRequest, xk: AxisKind, yk: AxisKind,
    bins: number, range: [number, number]): Promise<ViolinBin[]> {
    const ctx = (await this.plotCtx(def, spec));
    const numFirst = xk === "num";
    const { xSel, ySel } = plotSelects(spec, ctx, xk, yk);
    const colorSel = spec.colorBy ? axisSelect(spec.colorBy, ctx, "cat") : undefined;
    const r = await this.runLogged<ChRow>("plot:violin",
      plotViolinSql(numFirst ? xSel : ySel, numFirst ? ySel : xSel, ctx, bins, colorSel, range), this.instance.conn);
    return r.data.map((row) => ({ g: String(row.g), b: Number(row.b), n: Number(row.n),
      ...(spec.colorBy ? { c: String(row.c ?? "") } : {}) }));
  }

  private async boxRowsIn(label: string, ctx: Awaited<ReturnType<BaseResolver["plotCtx"]>>, spec: PlotRequest, xk: AxisKind, yk: AxisKind):
    Promise<{ g: string; n: number; lo: number; hi: number; q1: number; median: number; q3: number }[]> {
    const numFirst = xk === "num";
    const { xSel, ySel } = plotSelects(spec, ctx, xk, yk);
    const r = await this.runLogged<ChRow>(label,
      plotBoxSql(numFirst ? xSel : ySel, numFirst ? ySel : xSel, ctx), this.instance.conn);
    return r.data.map((row) => {
      const q = (row.q as unknown as number[]).map(Number);
      return { g: String(row.g), n: Number(row.n), lo: Number(row.lo), hi: Number(row.hi), q1: q[0], median: q[1], q3: q[2] };
    });
  }

  // ---- a highlight: another cohort drawn over the plotted one -------------------
  //
  // Its cases are the plotted cohort's cases that are also in the highlight cohort, so every
  // query below is one of the plot's own aggregates over that narrower cohort. The points of a
  // highlight are case-level and live on PatientLevelResolver alone (plotHighlightPoints).

  /** the plotted cohort narrowed to a highlight, as a plot context */
  protected async highlightCtx(def: CohortDef | null | undefined, highlight: CohortDef, spec: PlotRequest) {
    const ctx = (await this.plotCtx(def, spec));
    return { ...ctx, cohortSql: highlightCohortSql(ctx.cohortSql, this.cohortSql(highlight)) };
  }

  async plotHighlightCount(def: CohortDef | null | undefined, highlight: CohortDef): Promise<number> {
    const r = await this.runLogged<ChRow>("plot:highlight:count",
      plotHighlightCountSql(this.cohortSql(def), this.cohortSql(highlight)), this.instance.conn);
    return Number(r.data[0]?.n || 0);
  }

  async plotHighlightBins(def: CohortDef | null | undefined, highlight: CohortDef, spec: PlotRequest, xk: AxisKind, yk: AxisKind,
    bins: [number, number], extent: { x0: number; x1: number; y0: number; y1: number }): Promise<{ bx: number; by: number; n: number }[]> {
    return this.binCountsIn("plot:highlight:bins", (await this.highlightCtx(def, highlight, spec)), spec, xk, yk, bins, extent);
  }

  async plotHighlightBoxRows(def: CohortDef | null | undefined, highlight: CohortDef, spec: PlotRequest, xk: AxisKind, yk: AxisKind):
    Promise<{ g: string; n: number; lo: number; hi: number; q1: number; median: number; q3: number }[]> {
    return this.boxRowsIn("plot:highlight:box", (await this.highlightCtx(def, highlight, spec)), spec, xk, yk);
  }

  /**
   * One of lib/federation-views.ts's aggregates, for a view in lib/views/: this resolver
   * supplies its own cohort SQL (which, on an aggregate-only instance, refuses an id-carrying
   * definition), study and database, and logs what ran. `build` is a function, never text, so a
   * document cannot reach it; every builder it is given is swept by test/boundary.test.ts.
   */
  async viewAggregate(label: string, def: CohortDef | null | undefined,
    build: (cohortSql: CohortSql, study: string, db: string, materialized: boolean) => AggregateSql, opts?: { materialize?: boolean }): Promise<ChRow[]> {
    const materialized = opts?.materialize ? await materializedCteSupported(this.instance.conn) : false;
    const r = await this.runLogged<ChRow>(label, build(this.cohortSql(def), this.study, this.instance.conn.db, materialized), this.instance.conn);
    return r.data;
  }
  /** The same for an aggregate over SEVERAL cohorts at once (how they overlap): each definition is
   *  compiled by this resolver, in order, exactly as viewAggregate compiles one. */
  async viewAggregateMany(label: string, defs: (CohortDef | null | undefined)[],
    build: (cohortSqls: CohortSql[], study: string, db: string) => AggregateSql): Promise<ChRow[]> {
    const r = await this.runLogged<ChRow>(label, build(defs.map((d) => this.cohortSql(d)), this.study, this.instance.conn.db), this.instance.conn);
    return r.data;
  }
  /** Study metadata for those views (no cohort involved), logged the same way. */
  async viewMeta(label: string, build: (study: string, db: string) => AggregateSql): Promise<ChRow[]> {
    const r = await this.runLogged<ChRow>(label, build(this.study, this.instance.conn.db), this.instance.conn);
    return r.data;
  }
  async pairCounts(def: CohortDef | null | undefined, pairs: [string, string][], oql?: PairOql): Promise<PairCounts[]> {
    if (!pairs.length) return [];
    const lines = oql ? { oncokbPin: this.ctx.oncokbPin, profiles: this.ctx.profiles, hotspotPins: this.ctx.hotspotPins,
      pins: { ...(oql.exp ? { EXP: oql.exp } : {}), ...(oql.prot ? { PROT: oql.prot } : {}), ...(oql.ifHeld ? { ifHeld: true } : {}) },
      ...(oql.drivers !== undefined ? { drivers: oql.drivers } : {}) } : undefined;
    const r = await this.runLogged<ChRow>("pairCounts",
      pairCountsSql(this.cohortSql(def), pairs, this.study, this.instance.conn.db, lines), this.instance.conn);
    return r.data.map((x) => {
      const profiled = Number(x.profiled), both = Number(x.both), onlyA = Number(x.only_a), onlyB = Number(x.only_b);
      return { a: x.ga, b: x.gb, both, onlyA, onlyB, profiled, neither: profiled - both - onlyA - onlyB };
    });
  }
}

/** Full access: may return member ids, so every view is answerable. */
/**
 * Full access. Note that runAnalysis does NOT call members() — cohort sizes are
 * counts, and the oncoprint re-derives its columns inside the owning database
 * from the cohort SQL. The method is kept deliberately: it is the structural
 * marker of the entitlement, and the type system routes any future feature that
 * genuinely needs identities to an instance permitted to give them.
 */
/** Rows past which a cohort is read as its definition rather than shipped with every view query. */
const COHORT_IDS_LIMIT = Number(process.env.COHORT_IDS_LIMIT || 50000);
/** a resolved cohort's subquery -> its compiled definition, for the query log (withCohortDefinitions) */
const resolvedDefinitions = new Map<string, string>();
const RESOLVED_TABLE_RE = /SELECT pid, sid FROM _cohort_rows_[0-9a-f]{16}/g;
/** `sql` with each resolved cohort's rows replaced by the definition they were evaluated from */
export function withCohortDefinitions(sql: string): string {
  return sql.replace(RESOLVED_TABLE_RE, (m) => resolvedDefinitions.get(m) ?? m);
}
/**
 * The external table a resolved cohort is published as: one per (connection, compiled definition).
 * The connection's database name is left out of the hash: it is fixed for the connection, and the
 * view snapshots replay the same statements under another name.
 */
const resolvedCohortTable = (conn: ChConn, sql: string): string =>
  "_cohort_rows_" + createHash("sha256").update(conn.id + "\0" + sql.split(conn.db + ".").join(".")).digest("hex").slice(0, 16);

export class PatientLevelResolver extends BaseResolver implements PatientLevelCapable {
  readonly instance: Instance & { mode: "patient-level" };
  /** a statement whose rows name patients or samples: only this class can run one */
  protected runPatientRows<R = ChRow>(label: string, sql: PatientSql, conn: ChConn): Promise<ChResult<R>> {
    return this.logged<R>(label, sql, conn);
  }
  /** the same, for a list this resolver needs for itself (a cohort's members), not logged */
  protected runPatientQuiet<R = ChRow>(sql: PatientSql): Promise<ChResult<R>> {
    return chQuery<R>(sql, this.instance.conn);
  }
  constructor(study: string, ctx: Partial<CompileCtx>, instance: Instance) {
    super(study, ctx);
    this.instance = { ...instance, conn: { ...instance.conn, study }, mode: "patient-level" };
  }
  /** the cohort as its queries read it: its rows, once resolveCohort has published them for this request; else its definition */
  cohortSql(def: CohortDef | null | undefined): CohortSql {
    const sql = this.definitionSql(def);
    const table = resolvedCohortTable(this.instance.conn, sql);
    if (!hasChExternal(table)) return sql;
    const rows = "SELECT pid, sid FROM " + table;
    if (!resolvedDefinitions.has(rows)) {
      // bounded: an entry is needed only while a request that resolved it is still logging
      if (resolvedDefinitions.size >= 5000) resolvedDefinitions.delete(resolvedDefinitions.keys().next().value!);
      resolvedDefinitions.set(rows, sql);
    }
    return cohortSubquery(rows);
  }
  /**
   * Evaluates the cohort once and publishes its `(pid, sid)` rows as an external table for the
   * rest of the request, bound to this instance's connection, so each view query reads the rows
   * instead of evaluating the definition again: a timeline cohort runs 3-6x faster over an
   * analysis (docs/PERFORMANCE.md, "One cohort evaluation per analysis"). Returns the cohort's
   * sizes, or null when it stays a definition: no request context, or more than
   * COHORT_IDS_LIMIT rows.
   */
  async resolveCohort(def: CohortDef | null | undefined): Promise<CohortSizes | null> {
    if (!inChContext()) return null;
    const sql = this.definitionSql(def);
    const r = await this.runPatientQuiet<ChRow>(patientSql("SELECT DISTINCT pid, sid FROM (" + sql + ") LIMIT " + (COHORT_IDS_LIMIT + 1)));
    if (r.data.length > COHORT_IDS_LIMIT) return null;
    const clean = (v: unknown): string => String(v).replace(/[\t\n\\]/g, "");
    const data = r.data.map((x) => clean(x.pid) + "\t" + clean(x.sid) + "\n").join("");
    if (!registerChExternal({ name: resolvedCohortTable(this.instance.conn, sql), structure: "pid String, sid String", data, conn: this.instance.conn.id }))
      return null;
    return { patients: new Set(r.data.map((x) => String(x.pid))).size, samples: new Set(r.data.map((x) => String(x.sid))).size };
  }
  /**
   * The points behind a box plot, with their case ids, so a reader can find one on the figure:
   * every value. (Past the cap, the values beyond the whiskers are plotOutlierPoints'.)
   *
   * It lives here and nowhere else. `AggregateResolver` has no such method, and neither does a
   * remote peer, so a participant that may not disclose a case cannot be asked for one — the
   * same guarantee as `members()`, and for the same reason. The cap is what stops a quarter of
   * a million dots being called a drawing: past it this returns null, never the first `cap`.
   */
  async plotPoints(def: CohortDef | null | undefined, spec: PlotRequest, cap = POINTS_CAP): Promise<PlotPoint[] | null> {
    const b = await this.boxSelects(def, spec);
    if (!b) return [];
    const colorSel = spec.colorBy ? axisSelect(spec.colorBy, b.ctx, "cat") : undefined;
    const ringSel = spec.ringBy ? axisSelect(spec.ringBy, b.ctx, "cat") : undefined;
    const r = await this.runPatientRows<ChRow>("plot:points",
      plotPointsSql(b.numSel, b.catSel, b.ctx, cap, colorSel, ringSel), this.instance.conn);
    if (r.data.length > cap) return null;
    return r.data.map((x) => ({ id: String(x.id), g: String(x.g), v: Number(x.v),
      ...(colorSel ? { c: String(x.c ?? "") } : {}), ...(ringSel ? { r: String(x.r ?? "") } : {}) }));
  }

  /**
   * A box's values beyond their group's whiskers, with their case ids: the `cap` most extreme
   * (outlierExtremity), and how many lie beyond the whiskers in all. Here for the reason
   * plotPoints is.
   */
  async plotOutlierPoints(def: CohortDef | null | undefined, spec: PlotRequest, cap: number, whiskers: Whiskers[]):
    Promise<{ points: PlotPoint[]; total: number }> {
    const b = await this.boxSelects(def, spec);
    if (!b) return { points: [], total: 0 };
    const r = await this.runPatientRows<ChRow>("plot:outliers",
      plotOutlierPointsSql(b.numSel, b.catSel, b.ctx, whiskers, cap), this.instance.conn);
    return { points: r.data.map((x) => ({ id: String(x.id), g: String(x.g), v: Number(x.v) })), total: Number(r.data[0]?.total || 0) };
  }

  /** a box's numeric and categorical axes as this study answers them; null when the pair is not a box */
  private async boxSelects(def: CohortDef | null | undefined, spec: PlotRequest) {
    const db = this.instance.conn.db;
    const unit = spec.unit === "sample" ? "sample" as const : "patient" as const;
    const ctx = { study: this.study, db, unit, cohortSql: this.cohortSql(def), ...(await this.plotAxisCtx()) };
    const kinds = await this.clinicalKinds([spec.x, spec.y]);
    const xk = axisKind(spec.x, (a) => kinds.get(a)), yk = axisKind(spec.y, (a) => kinds.get(a));
    if (plotShape(xk, yk) !== "box") return null;
    const { xSel, ySel } = plotSelects(spec, ctx, xk, yk);
    return { ctx, numSel: xk === "num" ? xSel : ySel, catSel: xk === "num" ? ySel : xSel };
  }

  /**
   * A scatter's cases with their ids: every one, or with `sparse` only those in the density's
   * sparse cells (binned against the plot's own grid and extent, so they are exactly the cells
   * the figure leaves undrawn). Case-level, so here and nowhere else, for the reason plotPoints
   * is; null past the cap.
   */
  async plotScatterPoints(def: CohortDef | null | undefined, spec: PlotRequest, cap = POINTS_CAP, sparse?: SparseCells): Promise<PlotXYPoint[] | null> {
    const db = this.instance.conn.db, conn = this.instance.conn;
    const unit = spec.unit === "sample" ? "sample" as const : "patient" as const;
    const ctx = { study: this.study, db, unit, cohortSql: this.cohortSql(def), ...(await this.plotAxisCtx()) };
    const kinds = await this.clinicalKinds([spec.x, spec.y]);
    const xk = axisKind(spec.x, (a) => kinds.get(a)), yk = axisKind(spec.y, (a) => kinds.get(a));
    if (plotShape(xk, yk) !== "scatter") return [];
    // the fill and ring categories travel with every case, as a box's points carry them; not with
    // the sparse cells an outliers layer draws in its own colour
    const colorSel = !sparse && spec.colorBy ? axisSelect(spec.colorBy, ctx, "cat") : undefined;
    const ringSel = !sparse && spec.ringBy ? axisSelect(spec.ringBy, ctx, "cat") : undefined;
    const { xSel, ySel } = plotSelects(spec, ctx, xk, yk);
    const r = await this.runPatientRows<ChRow>(sparse ? "plot:outliers" : "plot:points",
      plotScatterPointsSql(xSel, ySel, ctx, cap, sparse, colorSel, ringSel), conn);
    if (r.data.length > cap) return null;
    return r.data.map((p) => ({ id: String(p.id), x: Number(p.x), y: Number(p.y),
      ...(colorSel ? { c: String(p.c ?? "") } : {}), ...(ringSel ? { r: String(p.r ?? "") } : {}) }));
  }

  /**
   * A ranked layer's points with their case ids: the highest and lowest values of one axis (per
   * group on a box), or on a scatter the cases furthest from the fitted line. Case-level, so here
   * and nowhere else, for the reason plotPoints is; bounded by the rank's `n`.
   */
  async plotRankedPoints(def: CohortDef | null | undefined, spec: PlotRequest, xk: AxisKind, yk: AxisKind, rank: PointRank): Promise<HighlightPoint[]> {
    const ctx = (await this.plotCtx(def, spec));
    const shape = plotShape(xk, yk);
    if (shape !== "scatter" && shape !== "box") return [];
    const { xSel, ySel } = plotSelects(spec, ctx, xk, yk);
    const r = await this.runPatientRows<ChRow>("plot:layer:" + rank.by,
      plotRankedPointsSql(xSel, ySel, ctx, shape, xk === "num", rank), this.instance.conn);
    return shape === "scatter"
      ? r.data.map((p) => ({ id: String(p.id), x: Number(p.x), y: Number(p.y) }))
      : r.data.map((p) => ({ id: String(p.id), g: String(p.g), v: Number(p.v) }));
  }

  /**
   * A cohort layer's points: the plotted cohort's cases that are also in `highlight`, each with its
   * case id — (x, y) on a scatter, (group, value) on a box. Case-level, so here and nowhere else,
   * for the reason plotPoints is. null when there are more than `cap`: the caller draws the same
   * cases as an aggregate rather than the first `cap` of them.
   */
  async plotHighlightPoints(def: CohortDef | null | undefined, highlight: CohortDef, spec: PlotRequest, xk: AxisKind, yk: AxisKind,
    cap = POINTS_CAP): Promise<HighlightPoint[] | null> {
    const ctx = (await this.highlightCtx(def, highlight, spec));
    const { xSel, ySel } = plotSelects(spec, ctx, xk, yk);
    const shape = plotShape(xk, yk);
    if (shape === "scatter") {
      const r = await this.runPatientRows<ChRow>("plot:highlight:points", plotScatterPointsSql(xSel, ySel, ctx, cap), this.instance.conn);
      if (r.data.length > cap) return null;
      return r.data.map((p) => ({ id: String(p.id), x: Number(p.x), y: Number(p.y) }));
    }
    if (shape !== "box") return [];
    const numFirst = xk === "num";
    const r = await this.runPatientRows<ChRow>("plot:highlight:points",
      plotPointsSql(numFirst ? xSel : ySel, numFirst ? ySel : xSel, ctx, cap), this.instance.conn);
    if (r.data.length > cap) return null;
    return r.data.map((p) => ({ id: String(p.id), g: String(p.g), v: Number(p.v) }));
  }

  async members(def: CohortDef | null | undefined): Promise<string[]> {
    const r = await this.runPatientQuiet<ChRow>(patientSql("SELECT DISTINCT pid FROM (" + this.cohortSql(def) + ")"));
    return r.data.map((x) => x.pid);
  }

  /** A cohort's samples, as bare ids: what locking a cohort records beside its patients. */
  async memberSamples(def: CohortDef | null | undefined): Promise<string[]> {
    const r = await this.runPatientQuiet<ChRow>(memberSamplesSql(this.cohortSql(def)));
    return r.data.map((x) => x.sid);
  }

  /**
   * How far the data has moved from a locked cohort (lib/cohort-lock.ts): counts only, but over the
   * frozen patients' ids, so patient-level only, as members() is.
   */
  async lockDrift(locked: CohortDef, live: CohortDef): Promise<{ present: number; now: number; entered: number; left: number; sql: string }> {
    const sql = lockDriftSql(this.cohortSql(locked), this.cohortSql(live));
    const r = (await this.runLogged<ChRow>("lock: drift since locked", sql, this.instance.conn)).data[0];
    return { present: Number(r.present), now: Number(r.now), entered: Number(r.entered), left: Number(r.left), sql };
  }

  /**
   * Per-patient (time, event, covariate values) rows for a Cox fit — patient-level only, for
   * the same reason plotPoints() is: it lives nowhere on AggregateResolver, so a participant
   * that may not disclose a case structurally cannot be asked for these rows, even though no
   * single row carries an identifier. `kinds` says which covariates came back numeric so the
   * caller (which dummy-codes categoricals) doesn't have to re-derive it.
   */
  /** a count query's answer, or 0 when there is nothing to count */
  private async countIfAny(label: string, sql: AggregateSql | null, conn: ChConn): Promise<number> {
    if (!sql) return 0;
    const r = await this.runLogged<ChRow>(label, sql, conn);
    return Number(r.data[0]?.n || 0);
  }

  async coxRows(def: CohortDef | null | undefined, endpoint: string, covariates: PlotAxis[], columns?: EndpointColumns):
    Promise<{ rows: { t: number; event: number; values: (number | string)[] }[]; kinds: AxisKind[]; notProfiled: number }> {
    covariates.forEach((c, i) => validateAxis(c, "covariate " + (i + 1)));
    const db = this.instance.conn.db, conn = this.instance.conn;
    const kindsMap = await this.clinicalKinds(covariates);
    const kinds = covariates.map((c) => axisKind(c, (a) => kindsMap.get(a)));
    const ctx = { study: this.study, db, unit: "patient" as const, cohortSql: this.cohortSql(def), ...(await this.axisCtx()), labels: "model" as const };
    const sels = covariates.map((c, i) => ({ label: "c" + i, sel: axisSelect(c, ctx, kinds[i]) }));
    // a patient not profiled for a covariate's gene has no value to fit, so the fit leaves them
    // out (in the query the method record re-runs) and counts them, rather than coding "unknown"
    const decided = sels.map((s, i) => undecidable(covariates[i]) ? { ...s, sel: decidedOnly(s.sel) } : s);
    const sql = coxRowsSql(ctx.cohortSql, this.study, db, endpoint, decided, columns);
    const [r, np] = await Promise.all([
      this.runPatientRows<ChRow>("coxRows:" + endpoint, sql, conn),
      this.countIfAny("coxNotProfiled:" + endpoint, notProfiledCountSql(coxRowsSql(ctx.cohortSql, this.study, db, endpoint, sels, columns), sels, covariates), conn)]);
    const rows = r.data.map((row) => ({
      t: Number(row.m), event: Number(row.ev),
      values: covariates.map((_, i) => kinds[i] === "num" ? Number(row["c" + i]) : String(row["c" + i]))
    }));
    return { rows, kinds, notProfiled: np };
  }

  /**
   * One row per PATIENT for a view in lib/views/ (a waterfall's bars): values, never an
   * identifier, but still one patient's own values, so — like plotPoints and coxRows — only a
   * patient-level participant has this method. An aggregate-only or remote resolver cannot be
   * asked, because the method does not exist on it.
   */
  async viewRows(label: string, def: CohortDef | null | undefined,
    build: (cohortSql: CohortSql, study: string, db: string) => PatientSql): Promise<ChRow[]> {
    const r = await this.runPatientRows<ChRow>(label, build(this.cohortSql(def), this.study, this.instance.conn.db), this.instance.conn);
    return r.data;
  }

  /**
   * One page of the clinical table — patient and sample ids with every requested attribute's
   * value — across every part (cohort × study) this instance holds, sorted together in its
   * database. The rows are patients by definition, so — like plotPoints and members() — this lives
   * on the patient-level resolver alone, and its query (lib/clinical-table.ts) sits outside the
   * aggregate builders a peer may be sent.
   */
  /**
   * One page of a table view's rows — the clinical table, a gene's mutations — across every part
   * (cohort × study) this instance holds, searched, filtered and sorted together in its database
   * (lib/table-query.ts). The rows name patients and samples, so this lives on the patient-level
   * resolver alone, and the row sources (lib/clinical-table.ts, lib/mutation-table.ts) sit outside
   * the aggregate builders a peer may be sent.
   */
  async rowsPage(label: string, source: (db: string, materialized: boolean) => RowSource, q: TableQuery, defaults: string[], limit: number, offset: number): Promise<{ rows: ChRow[]; total: number }> {
    const r = await this.runPatientRows<ChRow>(label, pageSql(source(this.instance.conn.db, await materializedCteSupported(this.instance.conn)), q, defaults, limit, offset), this.instance.conn);
    return { rows: r.data, total: r.data.length ? Number(r.data[0].total) : 0 };
  }
  /** per part: the rows the query keeps and every row. Counts only. */
  async rowsCounts(label: string, source: (db: string, materialized: boolean) => RowSource, q: TableQuery, defaults: string[], summarize: SummaryAsk[] = []): Promise<RowCounts[]> {
    const r = await this.runPatientRows<ChRow>(label, countsSql(source(this.instance.conn.db, await materializedCteSupported(this.instance.conn)), q, defaults, summarize), this.instance.conn);
    return r.data.map((x) => ({ cohort: String(x.cohort), study: String(x.study), n: Number(x.n), all: Number(x.all), ...(x.dup != null ? { dup: Number(x.dup) } : {}),
      ...(x.ns != null && x.np != null ? { ns: Number(x.ns), np: Number(x.np) } : {}), ...(summarize.length ? { sums: summaryOf(summarize, x) } : {}) }));
  }
  /** a column's distinct values with counts, or its range — what its filter offers */
  async rowsValues(label: string, source: (db: string, materialized: boolean) => RowSource, q: TableQuery, defaults: string[], column: string): Promise<ChRow[]> {
    return (await this.runPatientRows<ChRow>(label, valuesSql(source(this.instance.conn.db, await materializedCteSupported(this.instance.conn)), q, defaults, column), this.instance.conn)).data;
  }
  /** one patient's 0-based place in the query's order, or null when the query leaves it out */
  async rowsRank(label: string, source: (db: string, materialized: boolean) => RowSource, q: TableQuery, defaults: string[], study: string, patient: string): Promise<number | null> {
    const r = await this.runPatientRows<ChRow>(label, rankSql(source(this.instance.conn.db, await materializedCteSupported(this.instance.conn)), q, defaults, study, patient), this.instance.conn);
    return r.data.length ? Number(r.data[0].idx) : null;
  }

  /**
   * One named patient's clinical events (with every attribute) and samples, for the timeline view.
   * The answer IS one patient's record, so — like members() and rowsPage — it lives on the
   * patient-level resolver alone; an aggregate-only or remote participant has no such method.
   */
  async patientTimeline(patient: string): Promise<PatientTimeline> {
    if (!PATIENT_ID.test(patient)) throw new Error("not a patient id: " + JSON.stringify(patient).slice(0, 90));
    const db = this.instance.conn.db, conn = this.instance.conn;
    const [ev, sm] = await Promise.all([
      this.runPatientRows<ChRow>("timeline:events", patientEventsSql(this.study, patient, db), conn),
      this.runPatientRows<ChRow>("timeline:samples", patientSamplesSql(this.study, patient, db), conn),
    ]);
    return { study: this.study, patient, events: toEvents(ev.data), samples: toSamples(sm.data), source: { label: this.instance.label } };
  }

  /**
   * Per-patient (outcome, covariate values) rows for a logistic fit — patient-level only, for
   * the same reason coxRows is. The outcome is validated and axis-selected exactly like a
   * covariate; the caller (runAnalysis's logistic branch) is the one that knows which observed
   * level, or which already-0/1 numeric value, counts as the event.
   */
  async logisticRows(def: CohortDef | null | undefined, outcome: PlotAxis, covariates: PlotAxis[]):
    Promise<{ rows: { y: number | string; values: (number | string)[] }[]; outcomeKind: AxisKind; kinds: AxisKind[]; notProfiled: number }> {
    validateAxis(outcome, "outcome");
    covariates.forEach((c, i) => validateAxis(c, "covariate " + (i + 1)));
    const db = this.instance.conn.db, conn = this.instance.conn;
    const kindsMap = await this.clinicalKinds([outcome, ...covariates]);
    const outcomeKind = axisKind(outcome, (a) => kindsMap.get(a));
    const kinds = covariates.map((c) => axisKind(c, (a) => kindsMap.get(a)));
    const ctx = { study: this.study, db, unit: "patient" as const, cohortSql: this.cohortSql(def), ...(await this.axisCtx()), labels: "model" as const };
    const outcomeSel = { label: "y0", sel: axisSelect(outcome, ctx, outcomeKind) };
    const sels = covariates.map((c, i) => ({ label: "c" + i, sel: axisSelect(c, ctx, kinds[i]) }));
    // as for Cox: not profiled for the outcome's or a covariate's gene is left out and counted
    const all = [outcomeSel, ...sels], axes = [outcome, ...covariates];
    const [dOut, ...dSels] = all.map((s, i) => undecidable(axes[i]) ? { ...s, sel: decidedOnly(s.sel) } : s);
    const sql = logisticRowsSql(ctx.cohortSql, dOut, dSels);
    const counted = all.map((s, i) => ({ ...s, label: i === 0 ? "y" : s.label }));
    const [r, np] = await Promise.all([
      this.runPatientRows<ChRow>("logisticRows", sql, conn),
      this.countIfAny("logisticNotProfiled", notProfiledCountSql(logisticRowsSql(ctx.cohortSql, outcomeSel, sels), counted, axes), conn)]);
    const rows = r.data.map((row) => ({
      y: outcomeKind === "num" ? Number(row.y) : String(row.y),
      values: covariates.map((_, i) => kinds[i] === "num" ? Number(row["c" + i]) : String(row["c" + i]))
    }));
    return { rows, outcomeKind, kinds, notProfiled: np };
  }
}

/**
 * Aggregate-only participant. Note what is NOT here: there is no members(),
 * no row fetch, no id-returning method of any kind. Everything it can answer
 * is a count computed inside the database.
 */
export class AggregateResolver extends BaseResolver {
  readonly instance: Instance;
  constructor(study: string, ctx: Partial<CompileCtx>, instance: Instance) {
    super(study, ctx);
    this.instance = { ...instance, conn: { ...instance.conn, study } };
  }
  /** compiled SQL for an aggregate-only instance may never embed identifiers */
  cohortSql(def: CohortDef | null | undefined): CohortSql {
    if (carriesPatientIds(def)) throw new Error(NO_IDS_MSG + " (" + this.instance.label + ")");
    return super.cohortSql(def);
  }
  /** every result leaves with its small counts withheld (lib/aggregate-only.ts); a query with no rule for them is not run */
  protected async logged<R>(label: string, sql: string, conn: ChConn): Promise<ChResult<R>> {
    assertWithheld(label, this.study);
    assertStatementAllowed(sql, this.study);
    const r = await super.logged<R>(label, sql, conn);
    return { ...r, data: withholdRows(label, r.data as ChRow[], this.study) as R[] };
  }
  /** a study's metadata: what it holds, of no cohort, so there is no count of patients to withhold */
  async viewMeta(label: string, build: (study: string, db: string) => AggregateSql): Promise<ChRow[]> {
    return (await super.logged<ChRow>(label, build(this.study, this.instance.conn.db), this.instance.conn)).data;
  }
  async plot(def: CohortDef | null | undefined, spec: PlotRequest): Promise<PlotData> {
    const d = await super.plot(def, spec);
    const thin = d.shape === "scatter" && d.bins && d.bins.reduce((n, b) => n + b.n, 0) < d.n;
    return thin ? { ...d, note: [d.note, "cells with fewer than " + minCount() + " cases are left blank: " + this.study + " is aggregate-only (the statistics count every case)"].filter(Boolean).join("; ") } : d;
  }
  async variantCounts(def: CohortDef | null | undefined, genes: string[], least = 1): Promise<VariantReport> {
    return super.variantCounts(def, genes, Math.max(least, minCount()));
  }
  async viewAggregate(...args: Parameters<BaseResolver["viewAggregate"]>): Promise<ChRow[]> {
    this.notLollipop(args[0]);
    return super.viewAggregate(...args);
  }
  async viewAggregateMany(...args: Parameters<BaseResolver["viewAggregateMany"]>): Promise<ChRow[]> {
    this.notLollipop(args[0]);
    return super.viewAggregateMany(...args);
  }
  /** a lollipop's rows are withheld together, by lollipopCounts, and are nobody's to read apart */
  private notLollipop(label: string): void {
    if (label.startsWith("lollipop:")) throw new WithheldError(this.study + " is aggregate-only, and gives its lollipop's counts through lollipopCounts alone (" + label + ")");
  }
  async lollipopCounts(def: CohortDef | null | undefined, genes: string[], least = 1, oql?: LollipopOql, drivers?: DriverSettings, rows?: LollipopRows): Promise<LollipopReport> {
    const min = minCount();
    return withholdLollipop(await super.lollipopCounts(def, genes, Math.max(least, min), oql, drivers, rows), this.study, min);
  }
  /** a value-by-value distribution is mostly counts of one, so it is said to be unavailable, never sent */
  async attributeStats(def: CohortDef | null | undefined, attributes: string[], opts?: { histograms?: boolean; topValues?: number }): Promise<AttrStats[]> {
    const stats = await super.attributeStats(def, attributes, { ...opts, histograms: false });
    return stats.map((s) => s.kind === "num" && opts?.histograms ? { ...s, histogramTruncated: true }
      // pooled values are no value of the attribute, so none can become a group of its own
      : s.kind === "cat" && opts?.topValues != null && s.values ? { ...s, values: s.values.filter((v) => !isPooledLabel(v.v)) } : s);
  }
}

export async function resolverFor(study: string, ctx: Partial<CompileCtx>): Promise<Resolver> {
  // A peer reached through its federation API takes precedence: its data is not ours to query.
  const { peerForStudy, peerPatientKinds, RemoteAggregateResolver, RemotePatientResolver, RemoteTimelineResolver } = await import("./federation-remote.ts");
  const { kindsText } = await import("./disclosure.ts");
  const peer = await peerForStudy(study);
  if (peer) {
    const inst: Instance = { id: "peer", mode: "aggregate-only", label: peer.label, conn: PRIMARY /* unused: nothing is queried locally */ };
    // the opt-in patient-level mode: the kinds this instance's rules accept from the peer for this study
    const kinds = peerPatientKinds(study);
    if (!kinds.size) return new RemoteAggregateResolver(study, peer.url, inst);
    const shared = { ...inst, label: peer.label + " (shares " + kindsText(kinds) + ")" };
    return kinds.has("timeline") ? new RemoteTimelineResolver(study, peer.url, shared, kinds) : new RemotePatientResolver(study, peer.url, shared, kinds);
  }
  const inst = await instanceForStudy(study);
  // the Genome Nexus releases an OQL clause's Cancer Hotspots are read at, as the lollipop's
  const full = ctx.hotspotPins ? ctx : { ...ctx, hotspotPins: await variantPins() };
  return inst.mode === "patient-level"
    ? new PatientLevelResolver(study, full, inst)
    : new AggregateResolver(study, full, inst);
}

/** Expand pooled (months, event, n) triples into KM input records. */
export function expandSurvivalCounts(counts: SurvivalCount[]): { t: number; event: number; entry?: number }[] {
  const out: { t: number; event: number; entry?: number }[] = [];
  for (const c of counts)
    for (let i = 0; i < c.n; i++)
      out.push(c.entry == null ? { t: c.months, event: c.event } : { t: c.months, event: c.event, entry: c.entry });
  return out;
}
