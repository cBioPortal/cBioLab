// What a study held as aggregate-only may answer (AGGREGATE_ONLY_STUDIES, AGGREGATE_ONLY_INSTANCES;
// docs/DATA-BOUNDARY.md, "Aggregate-only studies"). A count can name a patient as surely as an id
// does: a cohort of one, or an attribute whose every value is a patient's other id. Three rules,
// each applied where nothing can go round it:
//
//   - an identifier attribute is not there: clinicalTable and clinicalMetaTable (lib/custom-data.ts),
//     which every reader of clinical data goes through, leave its rows out;
//   - a cohort under the minimum is refused by the database: compileCohortDef (lib/cohort2.ts)
//     wraps the compiled cohort in guardCohortSql, so every statement holding the cohort carries
//     the check;
//   - a result's small counts are withheld by a rule named for its query (withholdRows), and a query
//     with no rule is refused.
import { connections } from "./ch.ts";
import { sq } from "./compiler.ts";
import { setting } from "./settings.ts";
import { grantedHere, isGranted } from "./study-access.ts";
import type { ChRow } from "./types.ts";

const listed = (name: string): string[] => (setting(name) || "").split(/[,\s]+/).map((s) => s.trim()).filter(Boolean);
export const aggregateOnlyInstances = (): string[] => listed("AGGREGATE_ONLY_INSTANCES");
export const aggregateOnlyStudies = (): string[] => listed("AGGREGATE_ONLY_STUDIES");

export const DEFAULT_MIN_COUNT = 10;
/** The fewest patients an aggregate-only study answers about. A value that is not a whole number of 1 or more is the default. */
export function minCount(): number {
  const v = (setting("AGGREGATE_ONLY_MIN_COUNT") || "").trim();
  return /^[1-9]\d{0,8}$/.test(v) ? Number(v) : DEFAULT_MIN_COUNT;
}

/** Every study of this database is aggregate-only. Two connections naming one database share the stricter answer. */
const wholeDatabase = (db: string): boolean => {
  const ids = aggregateOnlyInstances();
  return ids.length > 0 && connections().some((c) => c.db === db && ids.includes(c.id));
};
/** Held to aggregates for this request's reader: by the settings, unless a group of theirs was granted the study (lib/study-access.ts). */
export const isAggregateOnly = (study: string, db: string): boolean => !isGranted(study) && (aggregateOnlyStudies().includes(study) || wholeDatabase(db));

/** true for a count that is neither nobody nor enough patients to report */
export const isSmall = (n: unknown, min = minCount()): boolean => Number(n) > 0 && Number(n) < min;

/** A refusal under these rules: one view's error, not its document's (lib/analysis.ts). */
export class WithheldError extends Error {}

// ---- identifier attributes ---------------------------------------------------
// By name, in syntax RE2 (the database) and JavaScript read alike. An attribute with an identifier's
// values under another name is covered by the minimum: a value few patients hold is never listed.
const IDENTIFIER = "(^|_)(ID|IDS|UUID|GUID|BARCODE|BARCODES|ACCESSION|MRN|SSN)(_|$)|_ID[0-9]*$" +
  "|(^|_)(PATIENT|SAMPLE|SUBJECT|CASE|DONOR|DISPLAY|FILE|SPECIMEN)_?NAME$|^NAME$|^DOB$|BIRTH_?DATE|DATE_OF_BIRTH";
/** named like an identifier, and a category: a code many patients share */
const NOT_IDENTIFIERS = ["SAMPLE_TYPE_ID", "PROJECT_ID", "CENTER_ID"];
const IDENTIFIER_RE = new RegExp(IDENTIFIER, "i");
export const isIdentifierAttribute = (attribute: string): boolean =>
  IDENTIFIER_RE.test(attribute) && !NOT_IDENTIFIERS.includes(attribute.toUpperCase());

const refusedAttribute = (attribute: string, study: string) =>
  new WithheldError("'" + attribute + "' identifies patients, and " + study + " is aggregate-only: it cannot be shown, filtered or split by");
/** Refuse a clause on an identifier attribute of an aggregate-only study, rather than matching nobody. */
export function assertAttributeAllowed(attribute: string, study: string, db: string): void {
  if (isIdentifierAttribute(attribute) && isAggregateOnly(study, db)) throw refusedAttribute(attribute, study);
}
/** Refuse a statement that reads an identifier attribute by name. */
export function assertStatementAllowed(sql: string, study: string): void {
  for (const m of sql.matchAll(/attribute_name\s*(?:=|IN)\s*\(?\s*((?:'[^']*'[\s,]*)+)/g))
    for (const [, name] of m[1].matchAll(/'([^']*)'/g)) if (isIdentifierAttribute(name)) throw refusedAttribute(name, study);
}

/**
 * The condition that leaves aggregate-only studies' identifier attributes out of a clinical table;
 * null when no study of `db` is aggregate-only. `inStudies` states which rows are these studies'.
 */
export function identifierRowsOut(db: string, nameColumn: string, inStudies: (list: string) => string): string | null {
  const open = grantedHere(), all = wholeDatabase(db), studies = aggregateOnlyStudies().filter((s) => !open.includes(s));
  if (!all && !studies.length) return null;
  return "NOT (match(" + nameColumn + ", " + sq("(?i)" + IDENTIFIER) + ") AND upper(" + nameColumn + ") NOT IN (" + NOT_IDENTIFIERS.map(sq).join(", ") + ")" +
    (all ? (open.length ? " AND NOT (" + inStudies(open.map(sq).join(", ")) + ")" : "") : " AND " + inStudies(studies.map(sq).join(", "))) + ")";
}

// ---- the minimum cohort ------------------------------------------------------

export const tooFew = (what: string, study: string, min = minCount()): string =>
  what + " fewer than " + min + " patients in " + study + ", which is aggregate-only: counts that small are not reported";

/**
 * A compiled cohort (pid, sid) that the database refuses to evaluate when it holds fewer than the
 * minimum of patients, nobody included. The check is a scalar subquery, so it runs whatever the
 * statement around it reads. A study that is not aggregate-only gets its SQL back unchanged.
 */
export function guardCohortSql(sql: string, study: string, db: string): string {
  if (!isAggregateOnly(study, db)) return sql;
  const min = minCount();
  return "SELECT pid, sid FROM (\n" + sql + "\n)\nWHERE (SELECT throwIf(uniqExact(pid) < " + min + ", " + sq(tooFew("this cohort has", study, min)) + ") FROM (\n" + sql + "\n)) = 0";
}

/** The database's refusal of a cohort under the minimum, with the cohort's name; any other error as it is. */
export function namedRefusal(e: unknown, cohort: string): unknown {
  const said = e instanceof Error && /this cohort has (fewer than \d+ patients in .* are not reported)/.exec(e.message);
  return said ? new WithheldError("cohort “" + cohort + "” has " + said[1]) : e;
}

// ---- small counts in a result --------------------------------------------------

/** What pooled values are listed as; `k` of them, each under the minimum. */
export const pooledLabel = (k: number, min = minCount()): string => k + " value" + (k === 1 ? "" : "s") + " pooled (under " + min + " each)";
export const isPooledLabel = (v: string): boolean => /^\d+ values? pooled \(under \d+ each\)$/.test(v);

/**
 * A list of values with every count at or above the minimum: the small ones become one pooled entry,
 * joined by the next smallest while the pool itself is small (its remainder would give it away).
 */
export function poolSmall<T>(rows: T[], count: (r: T) => number, pool: (n: number, k: number, of: T[]) => T, min = minCount()): T[] {
  const sorted = [...rows].filter((r) => count(r) > 0).sort((a, b) => count(a) - count(b));
  const small = sorted.filter((r) => count(r) < min);
  if (!small.length) return rows;
  let n = small.reduce((s, r) => s + count(r), 0), k = small.length;
  while (n < min && k < sorted.length) n += count(sorted[k++]);
  const gone = new Set(sorted.slice(0, k));
  const kept = rows.filter((r) => !gone.has(r));
  return n < min ? kept : [...kept, pool(n, k, [...gone])];
}
/** poolSmall where a pool has no place: in a chart whose bars are filters, it would select nobody */
export function dropSmall<T>(rows: T[], count: (r: T) => number, min = minCount()): T[] {
  const pooled = Symbol("pooled") as unknown as T;
  return poolSmall(rows, count, () => pooled, min).filter((r) => r !== pooled);
}

type Rule = (rows: ChRow[], study: string, min: number) => ChRow[];
const refuse = (cols: string[], of: (r: ChRow) => string, extra: (r: ChRow) => number[] = () => []): Rule => (rows, study, min) => {
  for (const r of rows) if (cols.some((c) => isSmall(r[c], min)) || extra(r).some((n) => isSmall(n, min))) throw new WithheldError(tooFew(of(r), study, min));
  return rows;
};
const pass: Rule = (rows) => rows;
/** the rows of each group add up to enough patients; a row is one value of a distribution, which names nobody */
const groupTotals = (key: (r: ChRow) => string, what: string): Rule => (rows, study, min) => {
  const sums = new Map<string, number>();
  for (const r of rows) sums.set(key(r), (sums.get(key(r)) || 0) + Number(r.n));
  for (const n of sums.values()) if (isSmall(n, min)) throw new WithheldError(tooFew(what, study, min));
  return rows;
};
const pairOf = (r: ChRow) => r.ga + " and " + r.gb;
const unaltered = (r: ChRow) => Number(r.profiled) - Number(r.altered);

/**
 * How each query of an aggregate-only participant withholds its small counts, by the start of its
 * label (lib/federation.ts's runLogged). A query missing here is refused: adding one means deciding
 * what its counts may say.
 */
const RULES: [RegExp, Rule][] = [
  [/^geneCounts$/, (rows, study, min) => {
    refuse(["altered", "driver", "profiled"], (r) => r.gene + " has a group (altered, unaltered, or altered with or without a driver) of", (r) => [unaltered(r), Number(r.altered) - Number(r.driver)])(rows.filter((r) => r.vtype === "any"), study, min);
    // one alteration type's share of a gene is a detail: not known, rather than a reason to refuse the gene
    return rows.map((r) => r.vtype === "any" || !(isSmall(r.altered, min) || isSmall(unaltered(r), min) || isSmall(r.profiled, min)) ? r
      : { ...r, altered: null, profiled: isSmall(r.profiled, min) ? null : r.profiled } as unknown as ChRow);
  }],
  [/^geneMutationTotals$/, refuse(["n"], (r) => r.gene + " is mutated in")],
  [/^variantCounts$/, (rows, _s, min) => rows.filter((r) => !isSmall(r.n, min))],
  [/^survivalCounts:/, groupTotals(() => "", "the survival endpoint is known for")],
  // a caption's count: not known, rather than a reason to refuse the curves
  [/^survivalLeftOut:/, (rows, _s, min) => rows.some((r) => isSmall(r.no_status, min) || isSmall(r.no_time, min)) ? [] : rows],
  [/^survival$/, (rows, study, min) => rows.some((r) => r.mask != null)
    ? groupTotals((r) => String(r.mask), "a group of patients in the same cohorts has")(rows, study, min)
    : refuse(["n"], () => "the cohorts share")(rows, study, min)],
  [/^timelineSpan$/, refuse(["pts"], (r) => r.et + " is recorded for")],
  [/^sequenceKeys$/, (rows, _s, min) => rows.filter((r) => !isSmall(r.pts, min))],
  [/^treatmentSequence:/, refuse(["n"], (r) => r.a + " to " + r.b + " is the course of")],
  [/^eventCourse:/, refuse(["n"], (r) => r.et + " has an interval with")],
  [/^pairCounts$/, refuse(["both", "only_a", "only_b"], (r) => pairOf(r) + " together have a group of", (r) => [Number(r.profiled) - Number(r.both) - Number(r.only_a) - Number(r.only_b)])],
  [/^profileMoments$/, refuse(["n"], (r) => r.gene + " is measured in")],
  [/^pairMoments$/, refuse(["n"], (r) => pairOf(r) + " are measured together in")],
  [/^clinicalCounts$/, (rows, _s, min) => {
    const by = new Map<string, ChRow[]>();
    for (const r of rows) { const k = r.a + "\t" + r.per, l = by.get(k); if (l) l.push(r); else by.set(k, [r]); }
    return [...by.values()].flatMap((l) => poolSmall(l, (r) => Number(r.n), (n, k, [first]) => ({ ...first, v: pooledLabel(k, min), n: String(n) }), min));
  }],
  [/^clinicalMoments$/, refuse(["n"], (r) => r.a + " is recorded for")],
  [/^attributeQuantile$/, pass],
  [/^overlap$/, refuse(["n", "samples"], () => "an intersection of these cohorts has")],
  // a small count is null, not absent: an absent gene reads as altered in nobody. What is profiled, less
  // the altered, is known only once panels and exomes are added: enrichmentTally leaves those genes out
  [/^enrichment:altered:/, (rows, _s, min) => rows.map((r) => isSmall(r.altered, min) ? { ...r, altered: null } as unknown as ChRow : r)],
  [/^enrichment:(panels|wes):/, pass],
  // read together by AggregateResolver.lollipopCounts, whose answer goes through withholdLollipop
  [/^lollipop:/, pass],
  [/^plot:(extent|stats|moments)$/, refuse(["n"], () => "both axes have a value for")],
  [/^plot:coverage$/, refuse(["nx", "ny"], () => "an axis is missing for", (r) => [Number(r.total) - Number(r.nx), Number(r.total) - Number(r.ny)])],
  [/^plot:negatives$/, refuse(["n", "neg"], () => "a log scale would leave out")],
  [/^plot:bins$/, (rows, _s, min) => dropSmall(rows, (r) => Number(r.n), min)],
  [/^plot:cells$/, refuse(["n"], (r) => r.cx + " with " + r.cy + " has")],
  [/^plot:box$/, refuse(["n"], (r) => r.g + " has")],
  // a density missing its thin bins is another density: whole, or not drawn
  [/^plot:violin$/, (rows, _s, min) => rows.some((r) => isSmall(r.n, min)) ? [] : rows],
  [/^plot:highlight:(count|bins|box)$/, refuse(["n"], () => "the highlight marks")],
];

/** Refuse a query no rule covers, before it is run. */
export function assertWithheld(label: string, study: string): void {
  if (!RULES.some(([re]) => re.test(label)))
    throw new WithheldError(study + " is aggregate-only, and this view does not yet withhold its counts under " + minCount() + " patients (" + label.split(":")[0] + ")");
}
/** A query's rows with their small counts withheld, or a refusal naming what is too small. */
export function withholdRows(label: string, rows: ChRow[], study: string): ChRow[] {
  const rule = RULES.find(([re]) => re.test(label));
  if (!rule) throw new Error("no rule withholds the small counts of " + label);
  return rule[1](rows, study, minCount());
}

/** The derived treatment lines' two tables (compileLines) with their small counts left out. */
export function withheldLines<T extends { data: ChRow[] }>(hist: T, transitions: T, study: string, db: string): [T, T] {
  if (!isAggregateOnly(study, db)) return [hist, transitions];
  const n = (r: ChRow) => Number(r.n), sum = (l: ChRow[]) => l.reduce((t, r) => t + n(r), 0);
  // each transition is of patients with a second line, whose number the histogram gives
  const second = sum(hist.data.filter((r) => Number(r.bucket) >= 2));
  const kept = transitions.data.filter((r) => !isSmall(r.n)).sort((a, b) => n(b) - n(a));
  while (kept.length && isSmall(second - sum(kept))) kept.pop();
  return [{ ...hist, data: dropSmall(hist.data, n) }, { ...transitions, data: kept }];
}
