// Analysis-document engine: evaluate named cohorts (DSL v2) and produce view results.
// Document: { study: "<default>", cohorts: {name: def}, views: [{kind, ...}] }
// A cohort may override with "study" or "studies": [...] — it is evaluated per study
// (compilers stay single-study) and its size is the SUM of per-study counts. No
// patient identifier is fetched here: views ask each study for aggregates, and the
// oncoprint — the one view whose output is patients — carries the cohort SQL and
// re-derives its columns inside the owning database.
// Deliberately deferred: cross-study patient dedup and attribute harmonization.
import { applyLocks, lockDate } from "./cohort-lock.ts";
import { chQuery, STUDY, PRIMARY, ensureChContext, studiesChangeWhileRunning, type ChConn } from "./ch.ts";
import { sq } from "./compiler.ts";
import { inGeneticAlterationDerived, type ProfileInfo } from "./profile-catalog.ts";
import { describeCohortDef } from "./cohort2.ts";
import type { AnalysisDoc, AnalysisResult, Clause, CohortDef, PartitionDef, ViewResult, ViewKind, ViewParticipation, TemplateDoc, SplitBy, LockDrift } from "./types.ts";
import { plainResult } from "./types.ts";
import { resolveSplitBy, type AttributeDistribution } from "./cohort-splitby.ts";
import { resolverFor, PatientLevelResolver, AggregateResolver, studyRouting, restrictedStudies, studyAccess, hasViewAggregates, attributeCutsSql, attributeLevels, HISTOGRAM_CAP, type Resolver } from "./federation.ts";
import { cantDraw } from "./view-coverage.ts";
import { describeSources, sourceIndex } from "./provenance.ts";
import { resolveParams } from "./params.ts";
import { resolveExtends } from "./cohort-extends.ts";
import { resolvePartitions, comparableChildren, assertPartitionChildrenFit } from "./cohort-partitions.ts";
import { partitionFromValues, partitionFromGene, partitionFromOql, uniqueName, expandSplits, viewDrawProblem, flattenSplits, withoutSplitTrees, splitKey, chooseArmValues, armLabel, quantilePoints, pooledCuts, rangeArms, SPLIT_BY_DEFAULT_MIN_COUNT, ANALYSIS_MAX_COHORTS } from "./partition-arms.ts";
import { ENTITY_RE, isCategoricalAssay, assayCohortMedianSql, assayCohortValuesSql, assayCohortCutsSql } from "./generic-assay.ts";
import { entityShortName } from "./profile-names.ts";
import { upgradeDocument } from "./doc-version.ts";
import { resolveCohortPercentiles } from "./cohort-percentile.ts";
import { ATTR_NAME_RE, assertCustomDataPresent } from "./custom-data.ts";
import { isPooledLabel, namedRefusal, WithheldError } from "./aggregate-only.ts";
import { viewRunner } from "./views/index.ts";
import { Untimed, type ViewRun, type RiskFitter, type EvaluatedCohort } from "./views/run.ts";
import { overLimit } from "./views/shared.ts";
import { oncokbPin } from "./annotation.ts";

const _profileCache = new Map<string, StudyProfiles>(); // per-study
export interface StudyProfiles {
  profiles: string[]; gaProfiles: string[];
  /** every profile as the study describes it (genetic_profile), for what a plot axis may read */
  catalog: ProfileInfo[];
  /** set when the study's peer did not answer: its lists are empty because they are unknown, not because it holds none */
  unanswered?: true;
}
/**
 * Each study's profiles, many studies at once (studyProfiles is the list of one), rather than
 * queries per study one after another. Two genetic_profile queries run once per connection over
 * every study not yet cached (30-60ms); the profile types are the catalog's profiles whose values
 * genetic_alteration_derived holds (inGeneticAlterationDerived), not a DISTINCT over that table,
 * which read 35M rows for one large study. Fills the same cache studyProfiles reads.
 */
export async function studyProfilesMany(studies: string[]): Promise<Map<string, StudyProfiles>> {
  const { peerForStudy, remoteProfiles } = await import("./federation-remote.ts");
  const routing = await studyRouting();
  const todo = studies.filter((s) => !_profileCache.has(s) || studiesChangeWhileRunning());
  const peers = await Promise.all(todo.map((s) => peerForStudy(s)));
  // a peer's study: its profiles as the peer describes them (metadata only); a peer that cannot say
  // has none to offer, and a view that needs one is refused naming what is missing. Cached only once
  // the peer has answered, so a peer that was down is asked again
  const fromPeers = new Map<string, StudyProfiles>();
  const peerAsks = todo.map(async (s, i) => {
    const peer = peers[i];
    if (!peer) return;
    const out: StudyProfiles = await remoteProfiles(s, peer.url).catch(() => ({ profiles: [], gaProfiles: [], catalog: [], unanswered: true as const }));
    fromPeers.set(s, out);
    if (out.catalog.length) _profileCache.set(s, out);
  });
  const groups = new Map<string, { conn: ChConn; studies: string[] }>();
  todo.forEach((s, i) => {
    if (peers[i]) return;
    const conn = routing.get(s) || PRIMARY;
    const k = conn.id + "|" + conn.db;
    if (!groups.has(k)) groups.set(k, { conn, studies: [] });
    groups.get(k)!.studies.push(s);
  });
  await Promise.all([...groups.values()].map(async ({ conn, studies: ss }) => {
    const IN = "(" + ss.map(sq).join(",") + ")";
    const [ga, cat] = await Promise.all([
      // by the study's own id, not a prefix of the profile id, which also matches sibling studies
      chQuery("SELECT DISTINCT cs.cancer_study_identifier AS s, replaceOne(gp.stable_id, concat(cs.cancer_study_identifier, '_'), '') AS pt FROM " + conn.db + ".genetic_profile gp\n" +
        "JOIN " + conn.db + ".cancer_study cs ON cs.cancer_study_id = gp.cancer_study_id\n" +
        "WHERE cs.cancer_study_identifier IN " + IN + " AND gp.genetic_alteration_type = 'GENERIC_ASSAY'", conn),
      chQuery("SELECT cs.cancer_study_identifier AS s, replaceOne(gp.stable_id, concat(cs.cancer_study_identifier, '_'), '') AS profile, gp.genetic_alteration_type AS type, gp.datatype AS datatype,\n" +
        "       gp.name AS name, ifNull(toString(gp.generic_assay_type), '') AS assay, toInt32OrZero(ifNull(toString(gp.sort_order), '')) AS ord,\n" +
        "       toInt32OrZero(ifNull(toString(gp.patient_level), '')) AS pl\n" +
        "FROM " + conn.db + ".genetic_profile gp\n" +
        "JOIN " + conn.db + ".cancer_study cs ON cs.cancer_study_id = gp.cancer_study_id\n" +
        "WHERE cs.cancer_study_identifier IN " + IN, conn),
    ]);
    const out = new Map<string, StudyProfiles>(ss.map((s) => [s, { profiles: [], gaProfiles: [], catalog: [] }]));
    for (const r of cat.data) if (inGeneticAlterationDerived(String(r.type))) out.get(String(r.s))?.profiles.push(String(r.profile));
    for (const r of ga.data) out.get(String(r.s))?.gaProfiles.push(r.pt);
    for (const r of cat.data) out.get(String(r.s))?.catalog.push({
      profile: String(r.profile), type: String(r.type), datatype: String(r.datatype), name: String(r.name), study: String(r.s),
      ...(r.assay ? { assayType: String(r.assay) } : {}), ...(Number(r.pl) === 1 ? { patientLevel: true } : {}), order: Number(r.ord) || 0 });
    for (const [s, p] of out) _profileCache.set(s, p);
  }));
  await Promise.all(peerAsks);
  return new Map(studies.map((s) => [s, _profileCache.get(s) || fromPeers.get(s)!]));
}

export async function studyProfiles(study: string): Promise<StudyProfiles> {
  return (await studyProfilesMany([study])).get(study)!;
}

/**
 * Every study any configured instance holds (federation-aware).
 *
 * Deliberately NOT memoized here: `studyRouting()` already caches, and only when it got a
 * complete answer. A second cache on top of it could outlive a bad routing map — which is how
 * one cancelled request turned into a process that rejected every study as unknown until it was
 * restarted. Rebuilding the set is a few hundred map keys.
 */
export async function validStudies(): Promise<Set<string>> {
  return new Set((await studyRouting()).keys());
}

export async function resolveStudy(requested?: string | null, fallback?: string | null): Promise<string> {
  const study = String(requested || fallback || STUDY).replace(/[^A-Za-z0-9._-]/g, "");
  const { peerForStudy } = await import("./federation-remote.ts");
  if (await peerForStudy(study)) return study; // held by a peer; only it can validate
  const set = await validStudies();
  if (!set.has(study)) {
    if (restrictedStudies.has(study))
      throw new Error("study '" + study.slice(0, 60) + "' is consortium/private-access and is excluded from this deployment");
    throw new Error("unknown study '" + study.slice(0, 60) + "'");
  }
  // the simulated peer (lib/loopback-peer.ts) holds its own connection's studies and no others
  const { servingAsLoopbackPeer, loopbackConnId } = await import("./loopback-peer.ts");
  if (servingAsLoopbackPeer() && (await studyRouting()).get(study)?.id !== loopbackConnId())
    throw new Error("unknown study '" + study.slice(0, 60) + "' (this peer holds only its own studies)");
  return study;
}

function cohortStudies(def: CohortDef | undefined, docStudy: string): string[] {
  if (def && Array.isArray(def.studies) && def.studies.length) return def.studies;
  if (def && def.study) return [def.study];
  return [docStudy];
}

/**
 * `oncoprint: "spec"` returns what to ask for instead of a rendered picture: the web app
 * fetches the binary contract itself and draws it, so the run does no oncoprint queries.
 * The default, "svg", is what MCP needs.
 */
export interface RunOpts {
  oncoprint?: "svg" | "spec";
  /** a paged view's page (app/api/view-page): rows offset to offset + limit of its one global order */
  page?: { offset: number; limit: number };
  /** a table view's column whose values to return instead of rows (what its filter offers) */
  values?: string;
  /** which of a view's tables `page` or `values` reads, for a view that holds several (the alterations view's "mutations", "cna", "sv") */
  table?: string;
  /**
   * How a local participant counts the rows of a statement: the Next routes pass a cached one
   * (lib/next-cache.ts), so the per-view requests the page sends do not each count every cohort
   * again. It is given the cohort's compiled SQL (its samples, one row each) and that SQL's
   * distinct patients. A remote peer always answers for itself.
   */
  count?: (conn: ChConn, sql: string) => Promise<number>;
  /**
   * How a risk model is fitted: the Next routes pass a cached one (lib/next-cache.ts), so a change
   * to a risk model's groups, which the fit does not depend on, refits nothing.
   */
  riskFit?: RiskFitter;
}

/**
 * A categorical attribute's value counts within a cohort, merged across every study the cohort
 * spans. Each study answers for its own part of the cohort (attributeStats is on AggregateCapable, so an
 * aggregate-only or remote participant answers too), and disagreeing declared types across
 * studies are refused, not silently merged, as the clinical view's cross-study comparison does — and so
 * are studies storing it at different levels, whose counts would add patients to samples.
 */
async function mergedDistribution(cohortName: string, def: CohortDef, studies: string[],
  resolverOf: (s: string) => Promise<Resolver>, attribute: string, opts?: { topValues?: number; histograms?: boolean }):
  Promise<AttributeDistribution & { partial?: boolean; valueCounts?: { v: number; n: number }[]; histogramTruncated?: boolean }> {
  const perStudyStats = await Promise.all(studies.map(async (s) => {
    const [stat] = await (await resolverOf(s)).attributeStats(def, [attribute], opts);
    return stat;
  }));
  const skipped = perStudyStats.find((s) => s?.skipped);
  if (skipped) return { kind: "cat", per: "patient", skipped: skipped!.skipped! };
  const kinds = new Set(perStudyStats.map((s) => s?.kind).filter((k) => k != null));
  if (kinds.size > 1)
    return { kind: "cat", per: "patient",
      skipped: "'" + attribute + "' is declared inconsistently (numeric in one study, categorical in another) across “" + cohortName + "”'s studies" };
  const levels = attributeLevels(studies.map((study, i) => ({ study, stat: perStudyStats[i] })));
  if (levels.conflict) return { kind: "cat", per: levels.level ?? "patient", skipped: "'" + attribute + "' across “" + cohortName + "”'s studies: " + levels.conflict };
  const kind = (perStudyStats[0]?.kind ?? "cat") as "cat" | "num";
  const per = (levels.level ?? perStudyStats[0]?.per ?? "patient") as "patient" | "sample";
  // every study's (value, count) pairs, pooled: exact for a quantile cut across studies; none when a study's were cut
  if (kind === "num") return opts?.histograms
    ? (perStudyStats.some((st) => st?.histogramTruncated || !st?.valueCounts)
      ? { kind, per, histogramTruncated: true }
      : { kind, per, valueCounts: perStudyStats.flatMap((st) => st?.valueCounts || []) })
    : { kind, per };
  const merged = new Map<string, number>();
  for (const s of perStudyStats) for (const { v, n } of (s?.values || [])) merged.set(v, (merged.get(v) || 0) + n);
  const partial = perStudyStats.some((s) => s?.distinct != null && s.distinct > (s.values || []).length);
  // pooled values are no value of the attribute, so none can become an arm
  return { kind: "cat", per, values: [...merged.entries()].filter(([v]) => !isPooledLabel(v)).map(([v, n]) => ({ v, n })), ...(partial ? { partial } : {}) };
}

/** The document's split tree, expanded into ordinary child cohorts (lib/cohort-partitions.ts);
 *  the cohorts handed on carry no `splits` of their own. */
function expandSplitTree(doc: AnalysisDoc) {
  const flat = flattenSplits(doc.cohorts || {});
  return resolvePartitions({ ...doc, cohorts: withoutSplitTrees(doc.cohorts || {}) }, flat);
}

/** how many of a categorical attribute's values a split proposal ranks, per study */
const PARTITION_TOP_VALUES = 100;

export interface PartitionProposalRequest {
  doc: AnalysisDoc | TemplateDoc;
  /** the cohort to split: a named cohort or a partition's child */
  cohort: string;
  attribute?: string; gene?: string; oql?: string[];
  /** a generic-assay entity: a median split of its numbers, or an arm per value of its categories */
  assay?: { profileType: string; entity: string };
  maxArms?: number; minCount?: number;
  /** a numeric attribute or entity cut into this many equal-count groups (2: at its median, 4: its
   *  quartiles) within the cohort, every group an arm of its own range, instead of the median split */
  quantiles?: number;
  /** the partition's name; default "<cohort> by <attribute|gene>" */
  name?: string;
}

/**
 * A document's cohorts as runAnalysis evaluates them — parameters, splits, `extends` and
 * percentiles resolved — for a request about one of its cohorts outside a run (a split's arms, a
 * link to its cells). `paramsDoc` is the document with only its parameters resolved.
 */
export async function resolveDocCohorts(input: unknown): Promise<{ paramsDoc: AnalysisDoc; doc: AnalysisDoc; docStudy: string }> {
  const { doc: paramsDoc } = resolveParams(upgradeDocument(input as AnalysisDoc).doc);
  const { doc: partitionedDoc } = expandSplitTree(paramsDoc as AnalysisDoc);
  const extendsDoc = resolveExtends(applyLocks(partitionedDoc).doc);
  const docStudy = await resolveStudy(extendsDoc.study);
  const doc = await resolveCohortPercentiles(extendsDoc, docStudy, async (study, refDef, attribute, p) =>
    (await resolverFor(study, {})).attributeQuantile(refDef, attribute, p));
  return { paramsDoc: paramsDoc as AnalysisDoc, doc, docStudy };
}

/**
 * Write a partition's arms from the data, for an author to review and edit: one arm per frequent
 * value of a categorical attribute (the same rule as a view's splitBy), a median split of a
 * numeric one, a gene's mutated / wild-type, or one arm per OQL query. The returned definition
 * is explicit — arms and clauses, no "split by" left to resolve — so the document alone decides
 * what a reader sees, and re-running it later cannot quietly regroup patients.
 */
export async function proposePartition(req: PartitionProposalRequest): Promise<{ name: string; def: PartitionDef; note?: string }> {
  const { paramsDoc, doc, docStudy } = await resolveDocCohorts(req.doc);
  const cohort = String(req.cohort || "");
  const def = doc.cohorts?.[cohort];
  if (!def) throw new Error("no cohort “" + cohort + "” to split; have " + Object.keys(doc.cohorts || {}).join(", "));
  const modes = [req.attribute, req.gene, req.oql, req.assay].filter((x) => x != null && x !== "").length;
  if (modes !== 1) throw new Error("name exactly one of attribute, gene, oql or assay to split by");
  // a split is named on its cohort, so only that cohort's other splits (and the cohort names its
  // children would collide with) are taken
  const taken = Object.values(flattenSplits((paramsDoc as AnalysisDoc).cohorts || {})).filter((p) => p.of === cohort).map((p) => p.split);
  const free = (n: string) => !taken.includes(n) && !doc.cohorts?.[splitKey(cohort, n)];
  const nameFor = (what: string) => req.name && req.name.trim() ? req.name.trim()
    : uniqueName(what, [...taken, ...Object.keys(doc.cohorts || {}).filter((c) => c.startsWith(cohort + " / ")).map((c) => c.slice(cohort.length + 3))]);
  if (req.name && !free(req.name.trim())) throw new Error("“" + cohort + "” already has a split named “" + req.name.trim() + "”");
  if (req.gene) {
    const p = partitionFromGene(cohort, req.gene);
    const name = nameFor(p.source!.gene!);
    return { name, def: { ...p, split: name } };
  }
  if (req.oql) { const name = nameFor("OQL"); return { name, def: { ...partitionFromOql(cohort, req.oql), split: name } }; }
  if (req.assay) return assayPartition(cohort, def, docStudy, req.assay, nameFor, { maxArms: req.maxArms, minCount: req.minCount, quantiles: req.quantiles });

  const attribute = String(req.attribute).trim();
  if (!ATTR_NAME_RE.test(attribute)) throw new Error("'" + attribute + "' is not a valid attribute name");
  const studies: string[] = [];
  for (const s of cohortStudies(def, docStudy)) studies.push(await resolveStudy(s, docStudy));
  const pin = process.env.ONCOKB_PIN || await oncokbPin();
  const resolverOf = async (s: string) => { const { profiles, gaProfiles } = await studyProfiles(s); return resolverFor(s, { oncokbPin: pin, profiles, gaProfiles }); };
  // Only the most frequent values can earn an arm, so a long tail is not a reason to refuse. The
  // ranking decides which values get arms; every arm's count comes from evaluating its clause.
  // over several studies a quantile split pools each study's value counts, so they are asked for then
  const acrossStudies = studies.length > 1 && req.quantiles != null;
  const dist = await mergedDistribution(cohort, def, studies, resolverOf, attribute, { topValues: PARTITION_TOP_VALUES, ...(acrossStudies ? { histograms: true } : {}) });
  if (dist.skipped) throw new Error("cannot split by '" + attribute + "': " + dist.skipped);
  if (dist.kind === "num") {
    // Across studies, quantiles cut over every study's value counts pooled, by the one-study rule
    // (pooledCuts: attributeCutsSql's quantilesExact) (STS-STM-12)
    if (acrossStudies) {
      if (dist.histogramTruncated || !dist.valueCounts)
        throw new Error("cannot cut '" + attribute + "' into quantiles across “" + cohort + "”'s studies: a study holds more than " + HISTOGRAM_CAP.toLocaleString("en-US") +
          " distinct values of it, and a cut from part of them would be wrong");
      return quantilePartition(cohort, nameFor(attribute), attribute, req.quantiles!, pooledCuts(dist.valueCounts, quantilePoints(req.quantiles!)),
        (range) => ({ kind: "clinical", attribute, range }), { attribute });
    }
    if (studies.length > 1) throw new Error("'" + attribute + "' is numeric, and a live median split needs a cohort in a single study (“" + cohort + "” spans " + studies.length +
      "); across studies, ask for quantiles: 2, a median cut over their values pooled");
    const name = nameFor(attribute);
    if (req.quantiles != null) {
      // within one study, ClickHouse cuts at its quantiles
      const r = await resolverOf(studies[0]);
      if (!hasViewAggregates(r)) throw new Error(studies[0] + " cannot answer a quantile split here");
      const ps = quantilePoints(req.quantiles);
      const [m] = await r.viewAggregate("partition:quantiles", def, (c, s, d) => attributeCutsSql(c, attribute, ps, s, d));
      return quantilePartition(cohort, name, attribute, req.quantiles, m, (range) => ({ kind: "clinical", attribute, range }), { attribute });
    }
    // A median split relative to the cohort being split, through a percentile leaf: the engine
    // resolves the cutoff live from this cohort's own values, at the level the study records them.
    return { name, note: "split at the median of " + attribute + " within “" + cohort + "”",
      def: { of: cohort, split: name, arms: [{ name: attribute + " below median", where: { kind: "clinical", attribute, op: "<", percentile: 0.5, percentileOf: cohort } }],
        other: attribute + " at or above median", source: { attribute, median: true } } };
  }
  if (req.quantiles != null) throw new Error("'" + attribute + "' is categorical; only a numeric attribute is cut into quantiles");
  const { def: p, pooled } = partitionFromValues(cohort, attribute, dist.values || [], { maxArms: req.maxArms, minCount: req.minCount });
  if (dist.partial && p.source) p.source.otherValuesTruncated = true;
  const name = nameFor(attribute);
  return { name, def: { ...p, split: name },
    ...(pooled.length ? { note: (dist.partial ? "Values" : pooled.length + " value" + (pooled.length === 1 ? "" : "s")) +
      " with fewer patients go to Other: " + pooled.slice(0, 12).join(", ") + (pooled.length > 12 || dist.partial ? ", …" : "") } : {}) };
}

/**
 * A split on one generic-assay entity, written out as explicit genericAssay clauses: a numeric
 * entity at its median within the cohort (the cut is written into the arm, so re-running cannot
 * move it), a categorical one an arm per value. A patient with no value goes to the engine's
 * "No … measured" child, never to an arm.
 */
async function assayPartition(cohort: string, def: CohortDef, docStudy: string, assay: { profileType: string; entity: string },
  nameFor: (what: string) => string, opts: { maxArms?: number; minCount?: number; quantiles?: number }): Promise<{ name: string; def: PartitionDef; note?: string }> {
  const { profileType, entity } = assay;
  if (!/^[A-Za-z0-9_.-]{1,64}$/.test(profileType) || !ENTITY_RE.test(entity)) throw new Error("name a generic-assay profile and one of its entities to split by");
  const studies: string[] = [];
  for (const s of cohortStudies(def, docStudy)) studies.push(await resolveStudy(s, docStudy));
  if (studies.length > 1) throw new Error("a split on a generic assay needs a cohort in a single study (“" + cohort + "” spans " + studies.length + ")");
  const study = studies[0];
  const { profiles, gaProfiles } = await studyProfiles(study);
  if (!gaProfiles.includes(profileType)) throw new Error(study + " has no generic-assay profile '" + profileType + "'");
  const r = await resolverFor(study, { oncokbPin: process.env.ONCOKB_PIN || await oncokbPin(), profiles, gaProfiles });
  if (!hasViewAggregates(r)) throw new Error(study + " cannot answer a split on a generic assay here");
  const short = entityShortName(entity, profileType);
  const name = nameFor(short);
  const source = { assay: { profileType, entity } };
  const [m] = await r.viewAggregate("partition:assay", def, (c, s, d) => assayCohortMedianSql(c, s, d, profileType, entity));
  if (isCategoricalAssay(String(m?.dt || ""))) {
    if (opts.quantiles != null) throw new Error(short + " is categorical; only a numeric entity is cut into quantiles");
    const rows = await r.viewAggregate("partition:assay values", def, (c, s, d) => assayCohortValuesSql(c, s, d, profileType, entity));
    const minCount = opts.minCount ?? SPLIT_BY_DEFAULT_MIN_COUNT;
    const { own, pooled } = chooseArmValues(rows.map((x) => ({ v: String(x.v), n: Number(x.n) })), opts.maxArms, minCount);
    if (!own.length) throw new Error("no value of " + short + " is held by at least " + minCount + " patients in “" + cohort + "” — nothing to split on");
    return { name, def: { of: cohort, split: name, arms: own.map((x) => ({ name: short + " " + armLabel(x.v), where: { kind: "genericAssay", profileType, entity, values: [x.v] } })),
      source: { ...source, minCount, ...(pooled.length ? { otherValues: pooled.slice(0, 50).map((x) => x.v) } : {}) } },
      ...(pooled.length ? { note: pooled.length + " value" + (pooled.length === 1 ? "" : "s") + " with fewer patients go to Other: " + pooled.slice(0, 12).map((x) => x.v).join(", ") } : {}) };
  }
  if (!(Number(m?.n) > 0)) throw new Error("no patient of “" + cohort + "” has a value for " + short);
  if (opts.quantiles != null) {
    const ps = quantilePoints(opts.quantiles);
    const [q] = await r.viewAggregate("partition:assay quantiles", def, (c, s, d) => assayCohortCutsSql(c, s, d, profileType, entity, ps));
    return quantilePartition(cohort, name, short, opts.quantiles, q, (range) => ({ kind: "genericAssay", profileType, entity, range }), source);
  }
  const cut = Number(m.median);
  return { name, note: "split at the median of " + short + " within “" + cohort + "” (" + cut.toPrecision(4) + ", over its samples' values)",
    def: { of: cohort, split: name, arms: [{ name: short + " above median", where: { kind: "genericAssay", profileType, entity, range: { gt: cut } } }],
      other: short + " at or below median", source: { ...source, median: true } } };
}

/**
 * A numeric value cut into `n` equal-count groups within the cohort, from its exact quantiles (`m`:
 * `qs`, `hi` the largest value, `n` how many values): an arm per interval, each with its cut
 * written in, so re-running cannot move it. A cut at the largest value would leave the arm above it
 * empty, and a cut shared by tied values would make an empty interval; both are dropped, so there
 * may be fewer groups than asked for, and the note says so. Fewer than two is refused.
 */
function quantilePartition(cohort: string, name: string, label: string, n: number, m: Record<string, unknown> | undefined,
  where: (range: { gt?: number; lte?: number }) => Clause, source: PartitionDef["source"]): { name: string; def: PartitionDef; note: string } {
  const count = Number(m?.n) || 0;
  if (!count) throw new Error("no case of “" + cohort + "” has a value for " + label);
  const hi = Number(m!.hi);
  const cuts = (Array.isArray(m!.qs) ? m!.qs : []).map(Number).filter((c) => Number.isFinite(c) && c < hi);
  if (!cuts.length) throw new Error(label + " takes a single value across the " + count + " cases of “" + cohort + "” that have one — nothing to cut");
  const arms = rangeArms(label, cuts, where);
  const what = n === 2 ? "its median" : n === 4 ? "its quartiles" : n + " equal-count groups";
  return { name, note: label + " cut at " + what + " within “" + cohort + "”" + (arms.length < n ? " — " + arms.length + " groups, not " + n + ", because tied values cannot be divided" : ""),
    def: { of: cohort, split: name, arms, source: { ...source, quantiles: n } } };
}

/** One request context for the whole analysis, so a cohort resolved once is read by every view (resolveCohort). */
export function runAnalysis(template: AnalysisDoc | TemplateDoc, opts: RunOpts = {}): Promise<AnalysisResult> {
  return ensureChContext(() => runAnalysisIn(template, opts));
}

async function runAnalysisIn(template: AnalysisDoc | TemplateDoc, opts: RunOpts = {}): Promise<AnalysisResult> {
  const t0 = Date.now();
  // Parameters are resolved FIRST, so everything downstream — compilers,
  // validators, provenance — sees an ordinary document and cannot tell a
  // template from one written out by hand. `extends` is resolved right after,
  // for the same reason: by the time anything else looks at doc.cohorts, every
  // cohort's `all` is already the full, flattened list. Partitions expand into child cohorts
  // that `extends` their parent, so they resolve just before it.
  // A document written in an older version is brought up to date before anything reads it, and
  // the result says so; one written for a newer version is refused (lib/doc-version.ts).
  const { doc: currentDoc, upgrade } = upgradeDocument(template);
  const { doc: paramsDoc, params: usedParams, unused: unusedParams } = resolveParams(currentDoc);
  const authoredNames = Object.keys(paramsDoc.cohorts || {});
  const { doc: partitionedDoc, plans: partitionPlans } = expandSplitTree(paramsDoc);
  // a locked cohort (and each locked arm) is its frozen set from here on; its definition is kept
  // aside, run beside it to say how far the data has moved (lib/cohort-lock.ts)
  const { doc: lockedDoc, live: liveDoc, locked } = applyLocks(partitionedDoc);
  const extendsDoc = resolveExtends(lockedDoc);
  assertPartitionChildrenFit(extendsDoc.cohorts, partitionPlans);
  assertCustomDataPresent(extendsDoc);
  const docStudy = await resolveStudy(extendsDoc.study);
  // A percentile leaf needs a real query (a percentile is a fact about the data, not the
  // document's own JSON), so this runs after extends/params but before anything compiles a
  // cohort — by the time compileCohortDef sees a leaf, `percentile` has already become an
  // ordinary `value`.
  const doc = await resolveCohortPercentiles(extendsDoc, docStudy, async (study, refDef, attribute, p) => {
    const res = await resolverFor(study, {});
    return res.attributeQuantile(refDef, attribute, p);
  });
  const live = Object.keys(locked).length
    ? await resolveCohortPercentiles(resolveExtends(liveDoc), docStudy, async (study, refDef, attribute, p) =>
      (await resolverFor(study, {})).attributeQuantile(refDef, attribute, p))
    : null;
  const pin = process.env.ONCOKB_PIN || await oncokbPin();
  const names = Object.keys(doc.cohorts || {});
  if (!names.length) throw new Error("document has no cohorts");
  // 16, not 6: a real multi-arm workup (e.g. splitting one population by a categorical
  // attribute with several levels, crossed with a base filter) routinely needs a dozen-plus
  // named cohorts, and 6 forced one such analysis into four separate documents. Views stay
  // at 6 — each one issues its own set of queries per cohort, so raising cohorts already
  // multiplies real query cost without also multiplying the view count.
  { const e = overLimit("an analysis document", ANALYSIS_MAX_COHORTS, authoredNames.length); if (e) throw new Error(e.replace("at most " + ANALYSIS_MAX_COHORTS, "at most " + ANALYSIS_MAX_COHORTS + " cohorts")); }
  // Partition children are counted separately: one split of a 16-cohort document can add a
  // dozen children, and each costs one count per study, not a view's worth of queries.
  { const e = overLimit("an analysis document", 48, names.length); if (e) throw new Error(e.replace("at most 48", "at most 48 cohorts including partition children")); }
  { const e = overLimit("an analysis document", 6, (doc.views || []).length); if (e) throw new Error(e.replace("at most 6", "at most 6 views")); }

  // ---- evaluate cohorts: per study, sum the counts ------------------------
  type EvaledCohort = EvaluatedCohort;
  const cohorts: Record<string, EvaledCohort> = {};
  const resolvers: Record<string, Resolver> = {}; // study -> its instance's resolver
  // Extracted so a splitBy arm (a synthetic cohort, never in `doc.cohorts`/`names`) can be
  // evaluated the exact same way as a named one — same studies/perStudy/count/text shape, same
  // provenance — without duplicating this block.
  const evalCohortDef = async (def: CohortDef): Promise<EvaledCohort> => {
    const studies = [];
    for (const s of cohortStudies(def, docStudy)) studies.push(await resolveStudy(s, docStudy));
    const perStudy: EvaledCohort["perStudy"] = {};
    // Every instance is asked for a COUNT, including the patient-level ones.
    // Cohort evaluation has no use for identities: the size is a count, and the
    // oncoprint — the only view whose output is patients — carries the cohort SQL
    // (PIDS_SQL) and re-derives membership inside the owning database. So no
    // identifier crosses an instance boundary here for any analysis.
    const evals = await Promise.all(studies.map(async (s) => {
      const { profiles, gaProfiles } = await studyProfiles(s);
      const res = await resolverFor(s, { oncokbPin: pin, profiles, gaProfiles });
      resolvers[s] = res;
      // sizes() first: a remote peer only learns its own SQL by answering, and
      // cohortSql() reads what it reported.
      const local = res instanceof PatientLevelResolver || res instanceof AggregateResolver;
      const rowsOf = opts.count;
      // provenance is the definition, read before resolveCohort makes the queries read its rows
      const sql = res.cohortSql(def);
      // resolved first wherever it can be: every view statement then reads its rows rather than
      // evaluating the definition again; the counts (cached on the web routes) are for a cohort
      // that stays a definition
      const resolved = res instanceof PatientLevelResolver ? await res.resolveCohort(def) : null;
      const { patients, samples } = resolved ?? (local && rowsOf
        ? await (async () => {
          const [patients, samples] = await Promise.all([rowsOf(res.instance.conn, "SELECT DISTINCT pid FROM (" + sql + ")"), rowsOf(res.instance.conn, sql)]);
          return { patients, samples };
        })()
        : await res.sizes(def));
      return { s, res, sql, count: patients, samples };
    }));
    for (const { s, res, sql, count, samples } of evals) {
      perStudy[s] = { sql, count, samples, mode: res.instance.mode };
    }
    return {
      studies, perStudy,
      count: Object.values(perStudy).reduce((n, x) => n + x.count, 0),
      samples: Object.values(perStudy).reduce((n, x) => n + x.samples, 0),
      text: describeCohortDef(def) +
        (studies.length > 1 ? " — across " + studies.length + " studies" :
         studies[0] !== docStudy ? " — in " + studies[0] : "")
    };
  };
  for (const name of names) cohorts[name] = await evalCohortDef(doc.cohorts[name]).catch((e: unknown) => { throw namedRefusal(e, name); });
  // A locked cohort answers from its frozen samples; its definition is run beside them, so the
  // reader is told how far the data has moved since, never left to notice.
  const drift: Record<string, LockDrift> = {};
  for (const [name, l] of Object.entries(locked)) {
    if (!cohorts[name] || !live) continue;
    const liveDef = live.cohorts[name];
    const d: LockDrift = { cohort: l.cohort, at: l.lock.at, ...(l.lock.dataVersion ? { dataVersion: l.lock.dataVersion } : {}),
      n: l.members.n, present: 0, now: 0, entered: 0, left: 0 };
    try {
      for (const s of cohorts[name].studies) {
        const res = resolvers[s];
        if (!(res instanceof PatientLevelResolver)) throw new Error(s + " is not held at patient level here");
        const r = await res.lockDrift(doc.cohorts[name], liveDef);
        d.present += r.present; d.now += r.now; d.entered += r.entered; d.left += r.left;
      }
    } catch (e) { d.error = "how far the data has moved could not be measured: " + ((e as Error)?.message || e); }
    drift[name] = d;
    const studies = cohorts[name].studies;
    cohorts[name].text = "locked " + lockDate(l.lock.at) + ": " + l.members.n.toLocaleString("en-US") + " sample" + (l.members.n === 1 ? "" : "s") +
      " that were " + describeCohortDef(liveDef) +
      (studies.length > 1 ? " — across " + studies.length + " studies" : studies[0] !== docStudy ? " — in " + studies[0] : "");
  }
  // The children of a partition are disjoint and cover the parent by construction; counting
  // them is the check that the construction held, so a mismatch is reported, never hidden.
  const partitionResults: NonNullable<AnalysisResult["splits"]> = {};
  for (const plan of partitionPlans) {
    const children = plan.children.map((c) => ({ name: c.name, label: c.label, role: c.role, count: cohorts[c.name].count, samples: cohorts[c.name].samples }));
    // arms are decided per sample, so they are disjoint in samples; a patient whose samples land in
    // different arms is in each of them, and the children's patients need not add up
    const sum = children.reduce((n, c) => n + c.samples, 0);
    const parentSamples = cohorts[plan.of].samples;
    partitionResults[plan.name] = { of: plan.of, split: plan.split, parentCount: cohorts[plan.of].count, parentSamples, children, sum, conserved: sum === parentSamples, unchecked: plan.unchecked };
  }
  const partitionShapes = partitionPlans.map((p) => ({ name: p.name, of: p.of, comparable: comparableChildren(p) }));
  const generatedNames = new Set(partitionPlans.flatMap((p) => p.children.map((c) => c.name)));
  const involved = [...new Set(Object.values(cohorts).flatMap((c) => c.studies))];

  // ---- views --------------------------------------------------------------
  // Every view records which studies answered it and in what mode, so a reader
  // never has to infer from prose whether patient-level data was involved.
  // each names its source in the result's `sources` (lib/provenance.ts)
  const sourceOf = sourceIndex(involved, resolvers);
  const participationFor = (studies: string[], requiresPatientLevel: boolean): ViewParticipation => {
    const per = studies.map((s) => {
      const inst = resolvers[s] ? resolvers[s].instance : null;
      const source = sourceOf.get(s);
      return {
        study: s,
        mode: (inst ? inst.mode : "patient-level") as "patient-level" | "aggregate-only",
        instance: inst ? inst.label : "unknown",
        ...(inst && inst.id === "peer" ? { remote: true } : {}),
        ...(source != null ? { source } : {})
      };
    });
    return { studies: per, requiresPatientLevel, aggregateOnly: per.filter((x) => x.mode === "aggregate-only").map((x) => x.study) };
  };

  // Provenance for the numbers, not just for the cohort: every resolver logs the
  // aggregate SQL it runs, so each view can report exactly the queries that
  // produced it — including, across the boundary, the ones a peer ran for us.
  const queryMark = (): Record<string, number> =>
    Object.fromEntries(Object.entries(resolvers).map(([s, r]) => [s, r.queries.length]));
  const queriesSince = (mark: Record<string, number>) => {
    const out: { study: string; label: string; sql: string; ms?: number; remote?: boolean }[] = [];
    for (const [s, r] of Object.entries(resolvers))
      for (const q of r.queries.slice(mark[s] ?? 0))
        out.push({ study: s, label: q.label, sql: q.sql, ...(q.ms != null ? { ms: q.ms } : {}), ...(q.remote ? { remote: true } : {}) });
    return out;
  };

  const views: ViewResult[] = [];
  const splitByForView: Record<number, NonNullable<ViewResult["splitBy"]>> = {};
  for (let vi = 0; vi < (doc.views || []).length; vi++) {
    const view = (doc.views || [])[vi];
    let vNames: string[];
    const sb = (view as { splitBy?: SplitBy }).splitBy;
    if (sb) {
      const baseName = sb.cohort;
      if (!cohorts[baseName]) {
        views.push(plainResult(view.kind, { error: "splitBy names cohort “" + baseName + "”, which doesn't exist" }));
        continue;
      }
      const baseDef = doc.cohorts[baseName];
      const distributionFor = (attribute: string) =>
        mergedDistribution(baseName, baseDef, cohorts[baseName].studies, async (st) => resolvers[st], attribute);
      try {
        const resolved = await resolveSplitBy(sb, names, baseDef, distributionFor);
        // Every view runner (lib/views/) reads its cohort's DEFINITION via
        // doc.cohorts[n] directly (never through the `cohorts` evaluation-result map, which only
        // holds studies/count/text/sql) — so an arm invisible to doc.cohorts would be invisible
        // to every query too, silently falling back to no filter at all. Writing it here, into
        // this run's own already-resolved `doc` (never the caller's original document — see
        // resolveCohortPercentiles above), makes every runner see it for free with no changes to
        // any of them, while `names`/`result.cohorts` (captured before this point) still don't.
        for (const arm of resolved.arms) { doc.cohorts[arm.name] = arm.def; cohorts[arm.name] = await evalCohortDef(arm.def); }
        // oql mode always includes an "Other" arm (unlike attribute mode, whether it's needed
        // can't be known ahead of a live count) — drop it here if it turns out empty, rather
        // than showing an always-empty bucket.
        let keptArms = resolved.arms;
        if (resolved.otherArmName && cohorts[resolved.otherArmName].count === 0) {
          keptArms = resolved.arms.filter((a) => a.name !== resolved.otherArmName);
          delete cohorts[resolved.otherArmName];
          delete doc.cohorts[resolved.otherArmName];
        }
        vNames = keptArms.map((a) => a.name);
        // Arms are not forced into a partition (a patient can match more than one), so disclose
        // by how much they overlap rather than leaving a reader to notice the arm counts don't
        // sum to the base cohort on their own. Never counts "Other" itself, which is disjoint
        // from the named arms by construction.
        let overlapCount: number | undefined;
        if (resolved.overlapCheckDef) {
          const namedArms = keptArms.filter((a) => a.name !== resolved.otherArmName);
          const sumCount = namedArms.reduce((n, a) => n + cohorts[a.name].count, 0);
          const overlapEval = await evalCohortDef(resolved.overlapCheckDef);
          overlapCount = sumCount - overlapEval.count;
        }
        splitByForView[vi] = {
          ...(resolved.gene ? { gene: resolved.gene } : resolved.oql ? { oql: resolved.oql } : { attribute: resolved.attribute }),
          cohort: baseName,
          arms: keptArms.map((a) => ({
            name: a.name, count: cohorts[a.name].count, samples: cohorts[a.name].samples, text: cohorts[a.name].text,
            sql: Object.entries(cohorts[a.name].perStudy).map(([s, x]) => "-- " + s + "\n" + x.sql).join("\n\n")
          })),
          ...(resolved.otherValues.length ? { otherValues: resolved.otherValues } : {}),
          ...(overlapCount ? { overlapCount } : {})
        };
      } catch (e) {
        views.push(plainResult(view.kind, { error: (e as Error).message }));
        continue;
      }
    } else {
      // A view draws the cohorts it names, whole; a split's name in the list stands for its arms
      // (expandSplits). One that names none is empty, which is a refusal, not "all of them".
      const listed = Array.isArray(view.cohorts) ? view.cohorts : [];
      if (!listed.length) {
        views.push(plainResult(view.kind, { error: "this view names no cohorts — list the ones it draws in its `cohorts` (this document has " +
          names.filter((n) => !generatedNames.has(n)).map((n) => "“" + n + "”").join(", ") + ")" }));
        continue;
      }
      const unknown = listed.filter((n) => !cohorts[n] && !partitionShapes.some((p) => p.name === n));
      if (unknown.length) {
        views.push(plainResult(view.kind, { error: "this view names " + unknown.map((n) => "“" + n + "”").join(", ") +
          ", which " + (unknown.length === 1 ? "is not a cohort" : "are not cohorts") + " in this document" }));
        continue;
      }
      const problem = viewDrawProblem(listed, partitionShapes);
      if (problem) { views.push(plainResult(view.kind, { error: problem })); continue; }
      vNames = expandSplits(listed, partitionShapes).filter((n) => cohorts[n]);
    }
    const vStudies = [...new Set(vNames.flatMap((n) => cohorts[n].studies))];
    // A view is drawn over every patient of its cohorts or not at all (lib/view-coverage.ts).
    const uncovered = cantDraw(view.kind, vStudies, (st) => resolvers[st] && studyAccess(resolvers[st]));
    if (uncovered) {
      views.push(plainResult(view.kind, { cohorts: vNames, error: uncovered, participation: participationFor(vStudies, false) }));
      continue;
    }
    const mark = queryMark(), pushedBefore = views.length, viewT0 = Date.now();

    const run: ViewRun = { doc, cohorts, resolvers, vNames, vStudies, participationFor, pin, studyProfiles,
      page: opts.page, values: opts.values, table: opts.table, oncoprint: opts.oncoprint, riskFit: opts.riskFit };
    const runner = viewRunner(view.kind);
    if (runner) {
      const out = await runner(view, run).catch((e: unknown) => {
        if (!(e instanceof WithheldError)) throw e;
        return plainResult(view.kind, { cohorts: vNames, error: e.message, participation: participationFor(vStudies, false) });
      });
      // a refusal carries neither timing nor queries
      if (out instanceof Untimed) { views.push(out.result); continue; }
      views.push(out);
    } else {
      // unreachable for well-typed documents, but documents arrive as untrusted
      // JSON from clients/chat/MCP, so an unknown kind must still be reported, under its own name
      views.push(plainResult(String((view as { kind?: unknown }).kind ?? "unknown") as ViewKind, { error: "unknown view kind" }));
    }
    // Wall-clock for the view, not the sum of its queries — they run
    // concurrently across cohorts and studies, so summing would overstate it.
    const ran = queriesSince(mark), viewMs = Date.now() - viewT0;
    for (let k = pushedBefore; k < views.length; k++) {
      views[k].ms = viewMs;
      // the oncoprint reports its own queries (it does not go through a resolver)
      if (ran.length && !views[k].queries) views[k].queries = ran;
    }
  }

  // An author's note belongs to the VIEW, not to the run, so it is copied across
  // by position rather than being threaded through every view runner.
  (doc.views || []).forEach((v, i) => {
    const note = v.note;
    if (views[i] && typeof note === "string" && note.trim()) views[i].annotationNote = note.trim();
  });
  // Same reason: splitBy's resolved arms are cheaper to attach by position, once, than to
  // thread through every view runner.
  for (const [i, info] of Object.entries(splitByForView)) if (views[+i]) views[+i].splitBy = info;

  return {
    study: docStudy, involvedStudies: involved, oncokbPin: pin,
    sources: await describeSources(involved, resolvers),
    // Echoed so a reader can see WHICH values produced these numbers, the same
    // reason the OncoKB pin is echoed. `unusedParams` catches a rename that
    // missed a reference: the run succeeds, so nothing else would say so.
    ...(Object.keys(usedParams).length ? { params: usedParams } : {}),
    ...(unusedParams.length ? { unusedParams } : {}),
    ...(partitionPlans.length ? { splits: partitionResults } : {}),
    ...(upgrade ? { upgraded: upgrade } : {}),
    cohorts: Object.fromEntries(names.map((n) => [n, {
      count: cohorts[n].count, samples: cohorts[n].samples, text: cohorts[n].text,
      studies: cohorts[n].studies,
      ...(drift[n] ? { lock: drift[n] } : {}),
      sql: Object.entries(cohorts[n].perStudy).map(([s, x]) => "-- " + s + "\n" + x.sql).join("\n\n-- combined at the analysis layer: each study is evaluated separately against its own\n" +
        "-- instance and the counts are ADDED; patient and sample overlap across studies is not deduplicated.\n\n")
    }])),
    views,
    stats: { ms: Date.now() - t0 }
  };
}
