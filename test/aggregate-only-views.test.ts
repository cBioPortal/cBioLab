// The enrichment and hotspots views over an aggregate-only study (AGGREGATE_ONLY_STUDIES). M is
// AGGREGATE_ONLY_MIN_COUNT, 10 unless a test sets it; "small" is 1 to M-1; zero may be said. The rules:
//   E1 a gene is left out whole when, in any cohort of an aggregate-only study, its altered, profiled, or
//      profiled-less-altered samples are small; never read as altered in zero; how many are left out is
//      said, not which; p and q are over the tested genes; the method record gives no small count
//   E2 ordinary studies are unchanged; in a mix, E1 is applied to the aggregate-only study's own counts
//   E3 the script's data file holds the view's genes and counts; a query with no rule is refused, not run
//   H1 a change fewer than M patients carry is absent whatever minCount is named (a higher one is
//      honoured); a gene's pairs less those given are never small: whole codons go until that holds
//   H2 a codon's small type/driver rows are counted in its commonest, so its rows still total; fusions
//      stay fusions; no badge figure is small
//   H3 a gene is refused by name when its mutated or other patients, or somatic or other samples, are
//      small, or those mutated in the germline alone, or mutated without one of its changes; one with no
//      mutations is drawn empty
//   H4 a germline rate is absent when its numerator, denominator or difference is small; the note says so
//   H5 mutcompare is refused; ordinary studies' hotspots are unchanged
// "Not inferable" tests compare two whole answers that differ only in a number the rules withhold: they
// must be the same answer, its text, figure, method record and data file included.
// The warehouse is a stand-in that answers from a list of mutations as the database would. The real SQL
// is run in test/aggregate-only-fixture.test.ts.
import { test, describe, beforeEach, after } from "node:test";
import assert from "node:assert/strict";

process.env.CLICKHOUSE_URL = "http://primary.invalid";
process.env.CLICKHOUSE_DB = "agg_a";
process.env.STUDY_ID = "agg_s";
process.env.ONCOKB_PIN = "v-test";
process.env.PORTAL_URL = "https://portal.example";
for (const k of ["CLICKHOUSE2_URL", "FEDERATION_PEERS", "LOOPBACK_PEER", "CH_RUN_CACHE", "STUDY_DENY", "STUDY_ALLOW", "AGGREGATE_ONLY_INSTANCES", "AGGREGATE_ONLY_MIN_COUNT"]) delete process.env[k];
process.env.AGGREGATE_ONLY_STUDIES = "agg_s";

const { setChTransport } = await import("../lib/ch.ts");
const { runAnalysis } = await import("../lib/analysis.ts");
const { AggregateResolver } = await import("../lib/federation.ts");
const { PRIMARY } = await import("../lib/ch.ts");
const { methodFiles } = await import("../lib/method-data.ts");
const { viewToSvg } = await import("../lib/view-svg.ts");
const { fisherExact, chiSquareTest, benjaminiHochberg } = await import("../lib/stats.ts");
const { DOC_VERSION } = await import("../lib/doc-version.ts");
import type { ViewResult } from "../lib/types.ts";
import type { HotspotGene } from "../lib/views/hotspots/types.ts";
import type { EnrichmentGene, EnrichmentResult } from "../lib/views/enrichment/types.ts";

type Row = Record<string, unknown>;
const small = (n: number, m = 10) => n > 0 && n < m;
const sum = (l: number[]) => l.reduce((a, b) => a + b, 0);

/** one cohort of one study: whole-exome samples, altered samples per gene, samples on a panel listing each gene */
interface Counts { wes: number; altered: Record<string, number>; panel?: Record<string, number> }
/** one protein change: the patients carrying it, and its mutation rows by type and driver status */
interface Change { pos: number | null; change: string; n: number; types: [mtype: string, driver: boolean, rows: number][] }
interface Gene { patients: number; somatic: number; germline?: number; changes: Change[]; fusions?: [driver: boolean, rows: number][] }
interface Lollipop { patients?: number; samples?: number; consented?: number; genes: Record<string, Gene> }

let sent: string[] = [];
let enrich: Record<string, Record<string, Counts>> = {};
let hot: Record<string, Lollipop> = {};
const studyOf = (q: string) => /open_s/.test(q) ? "open_s" : "agg_s";
// a patient-level study's cohort is read once, as members, and sent with each query after
const cohortOf = (q: string) => /'SEX'|in-B-/.test(q) ? "B" : /'SITE'|in-C-/.test(q) ? "C" : "A";
function answer(q: string): Row[] {
  if (/SELECT cancer_study_identifier AS id, name FROM/.test(q)) return [{ id: "agg_s", name: "Held in aggregate" }, { id: "open_s", name: "Open" }];
  if (/SELECT count\(\) AS n FROM agg_a\.cancer_study WHERE/.test(q)) return [{ n: 1 }];
  if (/^SELECT DISTINCT pid, sid FROM/.test(q)) return Array.from({ length: 200 }, (_, i) => ({ pid: "in-" + cohortOf(q) + "-P" + i, sid: "in-" + cohortOf(q) + "-S" + i }));
  const e = enrich[studyOf(q)]?.[cohortOf(q)], l = hot[studyOf(q)];
  if (/uniqExact\(g\.sample_unique_id\) AS altered/.test(q)) return Object.entries(e?.altered || {}).map(([gene, altered]) => ({ gene, altered: String(altered) }));
  if (/sum\(n\) AS profiled/.test(q)) return Object.entries(e?.panel || {}).map(([gene, profiled]) => ({ gene, profiled: String(profiled) }));
  if (/count\(\) AS n FROM ps WHERE has\(panels, 'WES'\)/.test(q)) return [{ n: String(e?.wes ?? 0) }];
  // the lollipop's floor is the database's: read from the statement, as ClickHouse would apply it
  const floor = Number(/>= (\d+)\)/.exec(q)?.[1] ?? 1);
  const genes = Object.entries(l?.genes || {}).filter(([g]) => q.includes("'" + g + "'"));
  if (/AS impact\b/.test(q)) return genes.flatMap(([gene, g]) => g.changes.filter((c) => c.n >= floor).map((c) =>
    ({ gene, pos: c.pos, change: c.change, n: String(c.n), rows: String(sum(c.types.map((t) => t[2]))), driver: c.types.some((t) => t[1]) ? 1 : 0, impact: "missense" })));
  if (/SELECT gene, pos, mtype, driver, count\(\) AS rows/.test(q)) return genes.flatMap(([gene, g]) => {
    const by = new Map<string, { gene: string; pos: number | null; mtype: string; driver: number; rows: number }>();
    for (const c of g.changes.filter((x) => x.n >= floor)) for (const [mtype, driver, rows] of c.types) {
      const k = [c.pos, mtype, driver].join("|"), cur = by.get(k);
      if (cur) cur.rows += rows; else by.set(k, { gene, pos: c.pos, mtype, driver: driver ? 1 : 0, rows });
    }
    return [...by.values(), ...(g.fusions || []).map(([driver, rows]) => ({ gene, pos: null, mtype: "Fusion", driver: driver ? 1 : 0, rows }))];
  });
  if (/AS pairs\b/.test(q)) return genes.map(([gene, g]) => ({ gene, patients: String(g.patients), pairs: String(sum(g.changes.map((c) => c.n))), somatic_samples: String(g.somatic), germline_samples: String(g.germline ?? 0) }));
  if (/AS lists\b/.test(q)) return [{ lists: l?.consented == null ? 0 : 1, n: l?.consented ?? 0 }];
  if (/AS patients/.test(q)) return [{ patients: l?.patients ?? 200, samples: l?.samples ?? 200 }];
  return [];
}
setChTransport(async ({ query, externals }) => {
  sent.push(query);
  const members = await Promise.all((externals || []).map((x) => x.blob.slice(0, 20).text()));
  const data = answer(query + members.join(""));
  return JSON.stringify({ meta: [], data, rows: data.length, statistics: { rows_read: 1, elapsed: 0, bytes_read: 0 } });
});
// no protein service: an axis runs to the highest codon
const realFetch = globalThis.fetch;
globalThis.fetch = (() => Promise.reject(new Error("no network in this test"))) as typeof fetch;
after(() => { setChTransport(null); globalThis.fetch = realFetch; });
beforeEach(() => { sent = []; enrich = {}; hot = {}; });

async function withEnv<T>(env: Record<string, string | undefined>, fn: () => Promise<T>): Promise<T> {
  const was = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  const set = (e: Record<string, string | undefined>) => { for (const [k, v] of Object.entries(e)) if (v == null) delete process.env[k]; else process.env[k] = v; };
  set(env);
  try { return await fn(); } finally { set(was); }
}

const clause = (attribute: string) => ({ kind: "clinical", attribute, op: "=", value: "x" });
const view = async (v: Row, studies = ["agg_s"]): Promise<ViewResult> => {
  const of = (all: unknown[]) => ({ ...(studies.length > 1 || studies[0] !== "agg_s" ? { studies } : {}), all });
  const doc = { dsl: DOC_VERSION, study: studies[0], cohorts: { A: of([]), B: of([clause("SEX")]), C: of([clause("SITE")]) }, views: [v] };
  return (await runAnalysis(doc as never)).views[0];
};
/** everything a reader gets of a view: the result without its timing, its figure, and its script's data */
const whole = async (v: ViewResult) => {
  const { ms: _ms, queries: _q, ...rest } = v;
  return { rest: JSON.parse(JSON.stringify(rest)) as unknown, svg: viewToSvg(v), files: v.error ? null : (await methodFiles(v)).files };
};

// ---- enrichment ----------------------------------------------------------------------------------

const enrichment = async (o: { view?: Row; studies?: string[] } = {}) => {
  const v = await view({ kind: "enrichment", alteration: "mutation", cohorts: ["A", "B"], allRows: true, ...o.view }, o.studies);
  return { v, e: (v as unknown as Row).enrichment as EnrichmentResult };
};
const cellsOf = (g: EnrichmentGene) => g.cells.map((c) => [c.altered, c.profiled]);
const row = (e: EnrichmentResult, gene: string) => e.rows.find((g) => g.gene === gene);
const close = (a: number, b: number, what = "") => assert.ok(Math.abs(a - b) <= 1e-9 * Math.max(1e-30, Math.abs(b)), what + " " + a + " is not " + b);
/** the enrichment_counts.csv rows, as gene → cohort → [altered, profiled] */
const csvCounts = (csv: string) => {
  const [head, ...lines] = csv.trim().split("\n");
  assert.equal(head, "cohort,gene,altered,profiled");
  const out: Record<string, Record<string, number[]>> = {};
  for (const l of lines) { const [c, g, a, p] = l.split(","); (out[g] ??= {})[c] = [Number(a), Number(p)]; }
  return out;
};
const KEPT = { GOOD: 40, ALSO: 20 };
const base = (a: Record<string, number> = {}, b: Record<string, number> = {}): Record<string, Counts> =>
  ({ A: { wes: 100, altered: { ...KEPT, ...a } }, B: { wes: 100, altered: { GOOD: 10, ALSO: 30, ...b } } });

describe("E1 which genes are left out", () => {
  // [what, samples altered and profiled in A, in B, left out?]; B is ample unless the case is of B
  const CASES: [string, [number, number], [number, number], boolean][] = [
    ["1 altered", [1, 100], [40, 100], true], ["M-1 altered", [9, 100], [40, 100], true], ["M altered", [10, 100], [40, 100], false],
    ["none altered in one cohort", [0, 100], [40, 100], false],
    ["1 not altered", [99, 100], [40, 100], true], ["M-1 not altered", [91, 100], [40, 100], true], ["M not altered", [90, 100], [40, 100], false],
    ["everyone altered", [100, 100], [40, 100], false],
    ["M-1 profiled, none altered", [0, 9], [40, 100], true], ["M-1 profiled, all altered", [9, 9], [40, 100], true],
    ["M profiled, none altered", [0, 10], [40, 100], false], ["M profiled, all altered", [10, 10], [40, 100], false],
    ["small in the second cohort only", [40, 100], [3, 100], true], ["small in both", [3, 100], [4, 100], true],
    ["small not altered in the second cohort only", [40, 100], [95, 100], true], ["profiled in too few in the second cohort only", [40, 100], [0, 5], true],
  ];
  for (const [what, a, b, out] of CASES) test(what + (out ? ": left out" : ": kept"), async () => {
    // every gene is on a panel, GENE's numbers of samples among them
    const site = ([alt, prof]: [number, number], good: number): Counts => ({ wes: 0, altered: { GOOD: good, ...(alt ? { GENE: alt } : {}) }, panel: { GOOD: 100, GENE: prof } });
    enrich = { agg_s: { A: site(a, 40), B: site(b, 20) } };
    const { e, v } = await enrichment();
    assert.equal(v.error, undefined);
    assert.equal(e.withheld ?? 0, out ? 1 : 0);
    assert.equal(e.tested, out ? 1 : 2);
    if (out) assert.doesNotMatch(JSON.stringify(await whole(v)), /GENE\b/, "the gene is named somewhere");
    else assert.deepEqual(cellsOf(row(e, "GENE")!), [a, b]);
  });
  test("what is profiled is the panel's and the whole-exome samples together", async () => {
    enrich = { agg_s: { A: { wes: 6, altered: { GOOD: 50, PAIR: 0, LOW: 12 }, panel: { GOOD: 100, PAIR: 5, LOW: 15 } }, B: { wes: 100, altered: { GOOD: 20, PAIR: 30, LOW: 30 } } } };
    const { e } = await enrichment();
    assert.deepEqual(cellsOf(row(e, "PAIR")!), [[0, 11], [30, 100]], "6 + 5 are enough");
    assert.equal(row(e, "LOW"), undefined, "21 profiled, 12 altered: 9 are not");
    assert.equal(e.withheld, 1);
  });
  test("a gene of three cohorts is left out for any one of them", async () => {
    enrich = { agg_s: { ...base({ X: 40 }, { X: 40 }), C: { wes: 100, altered: { GOOD: 15, ALSO: 15, X: 2 } } } };
    const { e } = await enrichment({ view: { cohorts: ["A", "B", "C"] } });
    assert.deepEqual([e.tested, e.withheld, row(e, "X")], [2, 1, undefined]);
    close(row(e, "GOOD")!.p, chiSquareTest([[40, 60], [10, 90], [15, 85]]).p);
  });
  test("M is the setting's", () => withEnv({ AGGREGATE_ONLY_MIN_COUNT: "3" }, async () => {
    enrich = { agg_s: base({ THREE: 3, TWO: 2 }, { THREE: 30, TWO: 30 }) };
    const { e } = await enrichment();
    assert.ok(row(e, "THREE")); assert.equal(row(e, "TWO"), undefined);
  }));
});

describe("E1 what is said of them", () => {
  const WITH = () => base({ HIDDENA: 3, HIDDENB: 40, HIDDENC: 96 }, { HIDDENA: 60, HIDDENB: 2, HIDDENC: 20 });
  test("left out of every list: rows, the columns of every gene, top frequency, labels, the grid's count", async () => {
    enrich = { agg_s: WITH() };
    const { v, e } = await enrichment();
    assert.equal(e.tested, 2);
    assert.deepEqual(e.rows.map((g) => g.gene).sort(), ["ALSO", "GOOD"]);
    assert.deepEqual(e.topFrequency!.map((g) => g.gene).sort(), ["ALSO", "GOOD"], "HIDDENC would be the most frequent");
    assert.equal(e.rows.length + sum((e.grid?.cells || []).map((c) => c[2])), 2);
    assert.doesNotMatch(JSON.stringify(await whole(v)), /HIDDEN/);
  });
  test("more genes than the table holds: none in `all`, and the grid counts only the tested", async () => {
    const many = (f: (i: number) => number) => Object.fromEntries(Array.from({ length: 340 }, (_, i) => ["G" + i, f(i)]));
    enrich = { agg_s: base({ ...many((i) => 10 + i % 60), HIDDENA: 3 }, { ...many((i) => 10 + i % 7), HIDDENA: 60 }) };
    const { v, e } = await enrichment();
    assert.equal(e.tested, 342);
    assert.equal(e.all!.gene.length, 342);
    assert.equal(e.rows.length + sum(e.grid!.cells.map((c) => c[2])), 342);
    assert.doesNotMatch(JSON.stringify(await whole(v)), /HIDDEN/);
  });
  test("how many is in the result and the caveat", async () => {
    enrich = { agg_s: WITH() };
    const { v, e } = await enrichment();
    assert.equal(e.withheld, 3);
    assert.match(v.caveat!, /\b3 altered genes were not tested\b/);
    assert.match(v.caveat!, /agg_s/);
  });
  test("nothing left out, nothing said", async () => {
    enrich = { agg_s: base() };
    const { v, e } = await enrichment();
    assert.ok(!e.withheld);
    assert.doesNotMatch(v.caveat!, /does not report/);
  });
  test("p and q are over the tested genes only", async () => {
    enrich = { agg_s: WITH() };
    const { v, e } = await enrichment();
    const p = [fisherExact(40, 60, 10, 90), fisherExact(20, 80, 30, 70)], q = benjaminiHochberg(p);
    (["GOOD", "ALSO"] as const).forEach((g, i) => { close(row(e, g)!.p, p[i], g + " p"); close(row(e, g)!.q, q[i], g + " q"); });
    assert.equal(v.method!.check!["enrichment:tested"].v, 2);
  });
  test("every gene left out: refused, with no gene named and no small count", async () => {
    enrich = { agg_s: { A: { wes: 100, altered: { HIDDENA: 7 } }, B: { wes: 100, altered: { HIDDENA: 40 } } } };
    const { v } = await enrichment();
    assert.match(v.error!, /agg_s/);
    assert.doesNotMatch(v.error!, /HIDDEN|\b7\b/);
  });
  test("a small count leaves the participant as neither the number nor none; M and more as they are", async () => {
    enrich = { agg_s: base({ FEW: 3, TEN: 10 }) };
    const r = new AggregateResolver("agg_s", {}, { id: "a", mode: "aggregate-only", label: "a", conn: PRIMARY });
    const rows = await r.viewAggregate("enrichment:altered:A", null, () => "SELECT g.hugo_gene_symbol AS gene, uniqExact(g.sample_unique_id) AS altered" as never);
    const of = (g: string) => rows.find((x) => x.gene === g)?.altered as unknown;
    assert.equal(Number(of("TEN")), 10);
    assert.equal(of("FEW"), null, "said to be withheld");
  });
  // noninterference: whatever the withheld number is, the reader gets the same answer
  const PAIRS: Record<string, (n: number) => Record<string, Counts>> = {
    "how many are altered": (n) => base({ HIDDENA: n }, { HIDDENA: 60 }),
    "how many are not": (n) => base({ HIDDENA: 100 - n }, { HIDDENA: 60 }),
    "altered, under driver counting": (n) => base({ HIDDENA: n }, { HIDDENA: 60 }),
    "how many a panel profiled": (n) => ({ A: { wes: 0, altered: KEPT, panel: { GOOD: 100, ALSO: 100, HIDDENA: n } }, B: { wes: 100, altered: { GOOD: 10, ALSO: 30, HIDDENA: 60 } } }),
    "how many have a whole exome, the rest on a panel": (n) => ({ A: { wes: n, altered: KEPT, panel: { GOOD: 100 - n, ALSO: 100 - n } }, B: base().B }),
  };
  for (const [what, site] of Object.entries(PAIRS)) test("not inferable: " + what, async () => {
    const of = async (n: number) => { enrich = { agg_s: site(n) }; return whole((await enrichment({ view: what.includes("driver") ? { measure: "driver" } : {} })).v); };
    assert.deepEqual(await of(2), await of(8));
  });
  test("the method record gives no small count", async () => {
    enrich = { agg_s: { A: { wes: 4, altered: KEPT, panel: { GOOD: 100, ALSO: 100 } }, B: base().B } };
    const { v } = await enrichment();
    const wes = v.method!.steps.filter((s) => s.kind === "fetch").map((s) => s.params!.find(([k]) => k === "whole-exome samples")![1]);
    assert.ok(!small(Number(wes[0])), "whole-exome samples: " + wes[0]);
    assert.ok(Number.isNaN(Number(wes[1])), "nor a large one, which a gene's profiled samples would be taken from: " + wes[1]);
  });
  test("nor does a gene's profiled samples less the method record's whole-exome samples", async () => {
    enrich = { agg_s: { A: { wes: 95, altered: KEPT, panel: { GOOD: 4 } }, B: base().B } };
    const { v, e } = await enrichment();
    const wes = Number(v.method!.steps[0].params!.find(([k]) => k === "whole-exome samples")![1].replace(/,/g, ""));
    const good = row(e, "GOOD");
    assert.ok(!good || Number.isNaN(wes) || !small(good.cells[0].profiled - wes), `${good?.cells[0].profiled} profiled, ${wes} of them whole-exome: ${good && good.cells[0].profiled - wes} on a panel`);
  });
});

describe("E2 ordinary studies", () => {
  test("small counts are given, tested and described as they were", async () => {
    const site = base({ RARE: 1, MOST: 98 }, { RARE: 2, MOST: 50 });
    enrich = { open_s: { ...site, A: { ...site.A, wes: 95, panel: { GOOD: 5, ALSO: 5, RARE: 5, MOST: 5 } } } };
    const get = async () => { const { v } = await enrichment({ studies: ["open_s"], view: { minAltered: 1 } }); return { v, w: await whole(v) }; };
    const { v, w } = await get();
    const e = (v as unknown as Row).enrichment as EnrichmentResult;
    assert.deepEqual([e.tested, e.withheld], [4, undefined]);
    assert.deepEqual([cellsOf(row(e, "RARE")!), cellsOf(row(e, "MOST")!)], [[[1, 100], [2, 100]], [[98, 100], [50, 100]]]);
    assert.deepEqual(csvCounts(w.files!["enrichment_counts.csv"]).RARE, { A: [1, 100], B: [2, 100] });
    await withEnv({ AGGREGATE_ONLY_STUDIES: undefined }, async () => assert.deepEqual((await get()).w, w));
  });
  const MIX = ["open_s", "agg_s"];
  test("in a mix, the aggregate-only study's own counts decide, not the sums", async () => {
    enrich = {
      open_s: base({ SUMOK: 50, OPENFEW: 2, OPENONLY: 4 }, { SUMOK: 50, OPENFEW: 3, OPENONLY: 5 }),
      agg_s: base({ SUMOK: 3, OPENFEW: 20 }, { SUMOK: 30, OPENFEW: 20 }),
    };
    const { v, e } = await enrichment({ studies: MIX });
    assert.equal(row(e, "SUMOK"), undefined, "53 altered, 3 of them the aggregate-only study's");
    assert.deepEqual(cellsOf(row(e, "OPENFEW")!), [[22, 200], [23, 200]], "the ordinary study's small counts are no reason");
    assert.deepEqual(cellsOf(row(e, "OPENONLY")!), [[4, 200], [5, 200]], "none altered there may be said");
    assert.equal(e.withheld, 1);
    assert.match(v.caveat!, /1 altered gene was not tested/);
    assert.deepEqual(csvCounts((await methodFiles(v)).files["enrichment_counts.csv"]), Object.fromEntries(["GOOD", "ALSO", "OPENFEW", "OPENONLY"].map((g) => [g, { A: cellsOf(row(e, g)!)[0], B: cellsOf(row(e, g)!)[1] }])));
  });
  test("a gene altered only in the ordinary study is left out when too few are profiled for it in the other", async () => {
    enrich = { open_s: base({ X: 40 }, { X: 40 }), agg_s: { A: { wes: 0, altered: KEPT, panel: { GOOD: 100, ALSO: 100, X: 5 } }, B: base().B } };
    assert.equal(row((await enrichment({ studies: MIX })).e, "X"), undefined);
  });
  test("in a mix the method record gives the ordinary study's small count and not the other's", async () => {
    const panels = (wes: number): Record<string, Counts> => ({ A: { wes, altered: KEPT, panel: { GOOD: 100, ALSO: 100 } }, B: base().B });
    enrich = { open_s: panels(4), agg_s: panels(6) };
    const { v } = await enrichment({ studies: MIX });
    const wes = (scope: string) => v.method!.steps.find((s) => s.scope === scope)!.params![0][1];
    assert.equal(wes("A · open_s"), "4");
    assert.ok(!small(Number(wes("A · agg_s"))), wes("A · agg_s"));
  });
});

describe("E3 the script's data file", () => {
  test("holds the view's genes and counts, nothing small, and no trace of the rest", async () => {
    enrich = { agg_s: { A: { wes: 0, altered: { GOOD: 40, NONE: 0, FEW: 4, MOST: 97, THIN: 0 }, panel: { GOOD: 100, NONE: 100, FEW: 100, MOST: 100, THIN: 6 } },
      B: { wes: 100, altered: { GOOD: 10, NONE: 20, FEW: 40, MOST: 40, THIN: 30 } } } };
    const { v, e } = await enrichment();
    assert.equal(e.withheld, 3);
    const { files, missing } = await methodFiles(v);
    assert.deepEqual(missing, []);
    const got = csvCounts(files["enrichment_counts.csv"]);
    assert.deepEqual(got, { GOOD: { A: [40, 100], B: [10, 100] }, NONE: { A: [0, 100], B: [20, 100] } });
    assert.deepEqual(Object.keys(got).sort(), e.rows.map((g) => g.gene).sort());
  });
  const q = (label: string, study = "agg_s") => ({ study, label, sql: "SELECT 1 AS secret" });
  const scripted = (kind: string, file: string, queries: unknown[], steps: unknown[] = [], o: Row = {}) => ({ ...o, kind, method: { python: `pd.read_csv("${file}")`, steps }, queries }) as unknown as ViewResult;
  const NO_RULE: [string, ViewResult][] = [
    ["logistic", scripted("logistic", "logistic_rows.csv", [q("logisticRows")])],
    ["cox", scripted("cox", "cox_rows.csv", [q("coxRows:A")], [{ kind: "fetch", scope: "agg_s" }])],
    ["diffexpr", scripted("diffexpr", "diffexpr_moments.csv", [q("diffexpr:moments:A")])],
    ["assays", scripted("assays", "assay_moments.csv", [q("assays:moments:A")])],
    ["composition", scripted("composition", "composition_moments.csv", [q("composition:moments:A")], [], { composition: { parts: [{ id: "x" }], groups: [{ cohort: "A" }] } })],
    ["correlates", scripted("correlates", "correlates_sums.csv", [q("correlates:moments")])],
  ];
  for (const [kind, v] of NO_RULE) test(kind + ": a query with no rule is refused by the study's name, and not run", async () => {
    await assert.rejects(methodFiles(v), /agg_s is aggregate-only/);
    assert.deepEqual(sent.filter((s) => /secret/.test(s)), []);
  });
  test("the same query of an ordinary study is run", async () => {
    await methodFiles(scripted("logistic", "logistic_rows.csv", [q("logisticRows", "open_s")]));
    assert.equal(sent.filter((s) => /secret/.test(s)).length, 1);
  });
});

// ---- hotspots --------------------------------------------------------------------------------------

const mis = (pos: number | null, change: string, n: number, driver = true): Change => ({ pos, change, n, types: [["Missense_Mutation", driver, n]] });
const gene = (changes: Change[], o: Partial<Gene> = {}): Gene => ({ patients: 60, somatic: 60, changes, ...o });
const hotspots = async (l: Lollipop | Record<string, Lollipop>, o: Row = {}, studies?: string[]) => {
  hot = "genes" in l ? { agg_s: l as Lollipop } : l as Record<string, Lollipop>;
  const v = await view({ kind: "hotspots", cohorts: ["A"], genes: ["KRAS"], ...o }, studies);
  return { v, g: ((v as unknown as Row).hotspots as HotspotGene[] | undefined)?.[0] as HotspotGene };
};
const kras = (changes: Change[], o: Partial<Gene> = {}, l: Partial<Lollipop> = {}): Lollipop => ({ ...l, genes: { KRAS: gene(changes, o) } });
const genesOf = (v: ViewResult) => (v as unknown as Row).hotspots as HotspotGene[];
const stems = (g: HotspotGene) => g.positions.map((p) => [p.pos, p.n]);
/** every count of a gene, and each total less its parts given beside it, with where it is */
function countsOf(g: HotspotGene): [string, number][] {
  const out: [string, number][] = [["mutated", g.mutated], ["cohort less mutated", g.cohortPatients! - g.mutated], ["somatic", g.somaticSamples], ["samples less somatic", g.cohortSamples - g.somaticSamples],
    ["pairs", g.mutations], ["withheld", g.withheld], ["unpositioned", g.unpositioned], ["pairs less those given", g.mutations - sum(g.positions.map((p) => p.n)) - g.unpositioned]];
  for (const p of g.positions) {
    out.push(["codon " + p.pos, p.n], ["codon " + p.pos + " rows less its changes'", sum(p.types!.map((t) => t.rows)) - sum(p.changes.map((c) => c.rows))]);
    for (const c of p.changes) out.push([c.change, c.n], [c.change + " rows", c.rows]);
    for (const t of p.types!) out.push(["codon " + p.pos + " " + t.mtype + " " + t.driver, t.rows]);
  }
  for (const c of g.topChanges) out.push(["top " + c.change, c.n]);
  for (const [k, t] of Object.entries(g.tally)) out.push(["tally " + k + " driver", t.driver], ["tally " + k + " VUS", t.vus], ["tally " + k, t.driver + t.vus]);
  if (g.germlineSamples != null) out.push(["germline", g.germlineSamples], ["germline cohort", g.germlineCohortSamples!], ["not germline", g.germlineCohortSamples! - g.germlineSamples]);
  return out;
}
const noneSmall = (g: HotspotGene, m = 10) => assert.deepEqual(countsOf(g).filter(([, n]) => small(n, m) || n < 0), []);

describe("H1 rare changes", () => {
  test("M-1 patients: absent; M: given; whatever minCount is, or is not, named", async () => {
    const l = kras([mis(12, "G12D", 30), mis(61, "Q61H", 10), mis(13, "G13D", 9), mis(117, "K117N", 5)]);
    for (const minCount of [undefined, 1, 0, -3, 5, 9, 10]) {
      const { v, g } = await hotspots(l, minCount === undefined ? {} : { minCount });
      assert.deepEqual(stems(g), [[12, 30], [61, 10]], "minCount " + minCount);
      assert.equal(g.withheld, 14);
      assert.doesNotMatch(JSON.stringify(await whole(v)), /G13D|K117N/);
      noneSmall(g);
    }
  });
  test("a higher minCount is honoured", async () => {
    const { g } = await hotspots(kras([mis(12, "G12D", 30), mis(61, "Q61H", 19), mis(13, "G13D", 20)]), { minCount: 20 });
    assert.deepEqual(stems(g), [[12, 30], [13, 20]]);
  });
  test("M is the setting's", () => withEnv({ AGGREGATE_ONLY_MIN_COUNT: "4" }, async () => {
    const { g } = await hotspots(kras([mis(12, "G12D", 30), mis(61, "Q61H", 4), mis(13, "G13D", 3), mis(14, "V14I", 3)]));
    assert.deepEqual(stems(g), [[12, 30], [61, 4]]);
  }));
  // [what, changes, the stems the rule leaves]
  const REMAINDERS: [string, Change[], number[][]][] = [
    ["nothing left out", [mis(12, "G12D", 30), mis(13, "G13D", 12)], [[12, 30], [13, 12]]],
    ["one rare change: the rarest codon goes with it", [mis(12, "G12D", 30), mis(13, "G13D", 12), mis(61, "Q61H", 3)], [[12, 30]]],
    ["rare changes that add up to M: no codon need go", [mis(12, "G12D", 30), mis(13, "G13D", 12), mis(61, "Q61H", 6), mis(59, "A59T", 4)], [[12, 30], [13, 12]]],
    ["rare changes one short of M", [mis(12, "G12D", 30), mis(13, "G13D", 12), mis(61, "Q61H", 5), mis(59, "A59T", 4)], [[12, 30]]],
    ["a rare change at the commonest codon", [mis(12, "G12D", 30), mis(12, "G12F", 3), mis(13, "G13D", 12)], [[12, 30]]],
    ["a codon of two changes goes whole", [mis(12, "G12D", 30), mis(13, "G13D", 12), mis(13, "G13C", 11), mis(61, "Q61H", 3)], [[12, 30]]],
    ["the only codon left goes too", [mis(12, "G12D", 50), mis(61, "Q61H", 3)], []],
  ];
  for (const [what, changes, left] of REMAINDERS) test("the remainder: " + what, async () => {
    const { v, g } = await hotspots(kras(changes));
    assert.deepEqual(stems(g), left);
    assert.equal(g.withheld, sum(changes.map((c) => c.n)) - sum(left.map(([, n]) => n)));
    noneSmall(g);
    assert.doesNotMatch(JSON.stringify(await whole(v)), /Q61H|A59T|G12F/);
  });
  test("mutations with no codon count in the remainder, and a rare one of them is absent", async () => {
    const { g } = await hotspots(kras([mis(12, "G12D", 30), mis(null, "Promoter", 15), mis(null, "Other", 2)]));
    noneSmall(g);
    assert.ok(g.mutations === 47 && (g.withheld === 17 || g.withheld === 47), JSON.stringify([g.withheld, g.unpositioned]));
  });
  test("each gene of a view is held to it", async () => {
    const { v } = await hotspots({ genes: { KRAS: gene([mis(12, "G12D", 30), mis(13, "G13D", 12), mis(61, "Q61H", 3)]), TP53: gene([mis(175, "R175H", 25), mis(248, "R248Q", 14), mis(273, "R273H", 1)]) } }, { genes: ["KRAS", "TP53"] });
    assert.deepEqual(genesOf(v).map(stems), [[[12, 30]], [[175, 25]]]);
  });
  test("not inferable: how many patients carry the rare change", async () => {
    // the pairs left out total 20 either way
    const of = async (n: number) => whole((await hotspots(kras([mis(12, "G12D", 30), mis(13, "G13D", n), mis(14, "V14I", 9), mis(61, "Q61H", 11 - n)]))).v);
    assert.deepEqual(await of(2), await of(6));
  });
  test("mutated patients less a change's is not a small number of patients without it", async () => {
    // 40 mutated, 37 with G12D, and 12 with another change too, 3 of them without G12D
    const { v } = await hotspots(kras([mis(12, "G12D", 37), mis(61, "Q61H", 15)], { patients: 40, somatic: 40 }));
    assert.match(v.error || "", /KRAS.*fewer than 10\b/);
  });
});

describe("H2 mutation types and the badges", () => {
  const typed = (...types: Change["types"]) => ({ pos: 12, change: "G12D", n: sum(types.map((t) => t[2])), types });
  const at = (g: HotspotGene, pos = 12) => g.positions.find((p) => p.pos === pos)!.types!.map((t) => [t.mtype, t.driver, t.rows]);
  test("a rare type is counted in the codon's commonest", async () => {
    const { g } = await hotspots(kras([typed(["Missense_Mutation", true, 25], ["Nonsense_Mutation", true, 4], ["Splice_Site", true, 1])]));
    assert.deepEqual(at(g), [["Missense_Mutation", true, 30]]);
    assert.deepEqual([g.tally.missense.driver, g.tally.truncating.driver, g.tally.splice.driver], [30, 0, 0]);
    noneSmall(g);
  });
  test("so is the commonest type's rare other driver status", async () => {
    const { g } = await hotspots(kras([typed(["Missense_Mutation", true, 25], ["Missense_Mutation", false, 5])]));
    assert.deepEqual(at(g), [["Missense_Mutation", true, 30]]);
  });
  test("types of M or more are as they are", async () => {
    const { g } = await hotspots(kras([typed(["Missense_Mutation", true, 25], ["Nonsense_Mutation", true, 10])]));
    assert.deepEqual(at(g).sort(), [["Missense_Mutation", true, 25], ["Nonsense_Mutation", true, 10]]);
  });
  test("every type rare: all are the commonest's", async () => {
    const { g } = await hotspots(kras([typed(["Missense_Mutation", true, 7], ["Nonsense_Mutation", true, 6], ["Splice_Site", true, 2])]));
    assert.deepEqual(at(g), [["Missense_Mutation", true, 15]]);
  });
  test("the same rare type at several codons is not a badge of its own", async () => {
    const { g } = await hotspots(kras([typed(["Missense_Mutation", true, 25], ["Nonsense_Mutation", false, 4]), { pos: 61, change: "Q61H", n: 25, types: [["Missense_Mutation", true, 20], ["Nonsense_Mutation", false, 5]] }]));
    assert.deepEqual([g.tally.missense.driver, g.tally.truncating.vus], [54, 0], "4 and 5, each rare at its codon");
    noneSmall(g);
  });
  test("a codon left out takes its types with it", async () => {
    const { g } = await hotspots(kras([mis(12, "G12D", 30), { pos: 13, change: "G13fs", n: 12, types: [["Frame_Shift_Del", false, 12]] }, mis(61, "Q61H", 3)]));
    assert.equal(g.tally.truncating.vus, 0, "a badge of 12 would name the codon's type");
  });
  const fused = (fusions: [boolean, number][]) => kras([mis(12, "G12D", 30), mis(61, "Q61H", 12)], { fusions });
  for (const [what, fusions, badge] of [
    ["M or more are given", [[true, 14]], { driver: 14, vus: 0 }], ["both statuses of M or more are given", [[true, 14], [false, 11]], { driver: 14, vus: 11 }],
    ["a rare status is counted as the commonest", [[true, 14], [false, 2]], { driver: 16, vus: 0 }], ["too few are not given", [[true, 6]], { driver: 0, vus: 0 }],
    ["too few of both statuses together are not given", [[true, 5], [false, 2]], { driver: 0, vus: 0 }],
  ] as [string, [boolean, number][], { driver: number; vus: number }][]) test("fusions: " + what + ", and never as a mutation", async () => {
    const { g } = await hotspots(fused(fusions));
    assert.deepEqual(g.tally.fusion, badge);
    assert.equal(g.tally.missense.driver, 42);
    noneSmall(g);
  });
  test("fusion rows with no codon are not the types of mutations with no codon", async () => {
    const { g } = await hotspots(kras([mis(12, "G12D", 30), mis(null, "Promoter", 15)], { fusions: [[true, 3]] }));
    assert.equal(g.tally.missense.driver, 45);
    assert.equal(g.tally.fusion.driver, 0);
  });
  test("a change called both a mutation and a fusion leaves no small badge", async () => {
    const { g } = await hotspots(kras([mis(61, "Q61H", 30), typed(["Missense_Mutation", true, 7], ["Fusion", true, 5])]));
    assert.deepEqual(countsOf(g).filter(([, n]) => small(n)), []);
  });
  test("not inferable: how a codon's rare types divide", async () => {
    const of = async (n: number) => whole((await hotspots(kras([typed(["Missense_Mutation", true, 30 - n], ["Nonsense_Mutation", true, n])]))).v);
    assert.deepEqual(await of(2), await of(8));
  });
  test("not inferable: how many fusions, when too few", async () => {
    const of = async (n: number) => whole((await hotspots(fused([[true, n]]))).v);
    assert.deepEqual(await of(2), await of(8));
  });
});

describe("H3 a gene too few have mutated, or have not", () => {
  const CH = [mis(12, "G12D", 30), mis(61, "Q61H", 20)];
  // [what, patients mutated of 100, samples somatic of 120, refused]
  for (const [what, patients, somatic, refused] of [
    ["M-1 patients mutated", 9, 20, true], ["1 patient mutated", 1, 20, true], ["M patients mutated", 10, 20, false],
    ["M-1 patients not mutated", 91, 60, true], ["M patients not mutated", 90, 60, false], ["every patient mutated", 100, 60, false],
    ["M-1 samples somatic", 50, 9, true], ["M samples somatic", 50, 10, false], ["no sample somatic", 50, 0, false],
    ["M-1 samples not somatic", 50, 111, true], ["M samples not somatic", 50, 110, false], ["every sample somatic", 50, 120, false],
  ] as [string, number, number, boolean][]) test(what + (refused ? ": refused by name, without the number" : ": drawn"), async () => {
    const { v } = await hotspots({ patients: 100, samples: 120, genes: { KRAS: gene(CH, { patients, somatic }) } });
    if (!refused) { assert.equal(v.error, undefined); return; }
    assert.match(v.error!, /KRAS/); assert.match(v.error!, /agg_s/);
    for (const n of [patients, 100 - patients, somatic, 120 - somatic].filter((x) => small(x))) assert.doesNotMatch(v.error!, new RegExp("\\b" + n + "\\b"));
    assert.equal((v as unknown as Row).hotspots, undefined);
  });
  test("the small gene of two is the one named", async () => {
    const { v } = await hotspots({ genes: { KRAS: gene(CH), TP53: gene([mis(175, "R175H", 4)], { patients: 4, somatic: 4 }) } }, { genes: ["KRAS", "TP53"] });
    assert.match(v.error!, /TP53/); assert.doesNotMatch(v.error!, /KRAS/);
  });
  test("a gene with no mutations is drawn empty, beside one that has them", async () => {
    const { v } = await hotspots({ genes: { KRAS: gene(CH) } }, { genes: ["BRCA1", "KRAS"] });
    assert.equal(v.error, undefined);
    const [none, some] = genesOf(v);
    assert.deepEqual([none.gene, none.mutated, none.mutations, none.positions.length, none.withheld, some.positions.length], ["BRCA1", 0, 0, 0, 0, 2]);
    assert.match(v.note!, /BRCA1 has no mutations/);
  });
  test("not inferable from the refusal: how many", async () => {
    const of = async (n: number) => (await hotspots(kras(CH, { patients: n }))).v.error;
    assert.equal(await of(2), await of(8));
  });
});

describe("H4 the germline rate", () => {
  const CH = [mis(12, "G12D", 30), mis(61, "Q61H", 20)];
  // [what, germline samples, consented samples (undefined: no list, so all 200), given]
  for (const [what, germline, consented, given] of [
    ["M-1 germline", 9, undefined, false], ["M germline", 10, undefined, true], ["none germline", 0, undefined, true], ["1 germline", 1, undefined, false],
    ["M-1 consented", 0, 9, false], ["M consented, none germline", 0, 10, true], ["M-1 consented and not germline", 41, 50, false], ["M consented and not germline", 40, 50, true],
    ["every consented sample germline", 50, 50, true],
  ] as [string, number, number | undefined, boolean][]) test(what + (given ? ": given" : ": absent"), async () => {
    const { v, g } = await hotspots(kras(CH, { germline }, consented == null ? {} : { consented }));
    assert.equal(v.error, undefined);
    if (given) assert.deepEqual([g.germlineSamples, g.germlineCohortSamples], [germline, consented ?? 200]);
    else assert.deepEqual([g.germlineSamples, g.germlineCohortSamples], [undefined, undefined]);
    noneSmall(g);
    assert.doesNotMatch(v.note!, /older code/, "withheld, not unknown to the site");
  });
  test("the note says what was withheld", async () => {
    const { v } = await hotspots(kras([...CH, mis(13, "G13D", 12), mis(14, "V14I", 8), mis(59, "A59T", 7)], { germline: 4 }));
    assert.match(v.note!, /agg_s is aggregate-only/);
    assert.match(v.note!, /fewer than 10 patients/);
    assert.match(v.note!, /\b15 mutations not drawn/);
    assert.match(v.note!, /germline (mutation )?(frequency|rate)[^.]*(not shown|withheld)/i);
    assert.doesNotMatch(v.note!, /no suppression floor/);
  });
  test("the note names the floor in force: a higher minCount, the setting's M", async () => {
    assert.match((await hotspots(kras(CH), { minCount: 15 })).v.note!, /fewer than 15 patients/);
    await withEnv({ AGGREGATE_ONLY_MIN_COUNT: "7" }, async () => assert.match((await hotspots(kras(CH))).v.note!, /fewer than 7 patients/));
  });
  test("not inferable: how many germline samples", async () => {
    const of = async (germline: number) => whole((await hotspots(kras(CH, { germline }))).v);
    assert.deepEqual(await of(2), await of(8));
  });
  test("nor are they the mutated patients less the somatic samples, where each patient has one sample", async () => {
    const { g } = await hotspots(kras(CH, { patients: 50, somatic: 47, germline: 3 }));
    assert.ok(!g || !small(g.mutated - g.somaticSamples), `${g?.mutated} mutated patients, ${g?.somaticSamples} samples with a somatic mutation: ${g && g.mutated - g.somaticSamples} are germline`);
  });
});

describe("H5 mutcompare, and ordinary studies", () => {
  const L = kras([mis(12, "G12D", 30), mis(61, "Q61H", 20)]);
  test("mutcompare is refused by the study's name, with or without a gene, and its lollipops are not asked for", async () => {
    for (const o of [{}, { gene: "KRAS" }]) {
      hot = { agg_s: L }; enrich = { agg_s: base({ KRAS: 50 }, { KRAS: 50 }) };
      const v = await view({ kind: "mutcompare", cohorts: ["A", "B"], ...o });
      assert.match(v.error || "", /agg_s/);
      assert.equal((v as unknown as Row).mutcompare, undefined);
    }
  });
  // carriers of 3 and 1, a codon of two types, 4 mutated patients of 200, 2 germline
  const RARE: Lollipop = { genes: { KRAS: gene([mis(12, "G12D", 3), { pos: 61, change: "Q61H", n: 2, types: [["Missense_Mutation", true, 1], ["Nonsense_Mutation", false, 1]] }], { patients: 4, somatic: 3, germline: 2, fusions: [[true, 1]] }) } };
  test("an ordinary study's are unchanged, small counts and all", async () => {
    const get = () => hotspots({ open_s: RARE }, {}, ["open_s"]);
    const { v, g } = await get();
    assert.deepEqual(stems(g), [[12, 3], [61, 2]]);
    assert.deepEqual([g.mutated, g.somaticSamples, g.germlineSamples, g.germlineCohortSamples, g.withheld, g.tally.fusion.driver, g.tally.truncating.vus], [4, 3, 2, 200, 0, 1, 1]);
    assert.doesNotMatch(v.note!, /aggregate-only/);
    const was = await whole(v);
    await withEnv({ AGGREGATE_ONLY_STUDIES: undefined }, async () => assert.deepEqual(await whole((await get()).v), was));
  });
  test("in a mix the aggregate-only study's rare changes are absent and the ordinary one's given", async () => {
    const { v, g } = await hotspots({ open_s: RARE, agg_s: kras([mis(12, "G12D", 30), mis(13, "G13D", 12), mis(14, "V14I", 5), mis(59, "A59T", 6)], { germline: 4 }) }, {}, ["open_s", "agg_s"]);
    assert.equal(v.error, undefined);
    assert.deepEqual(stems(g), [[12, 33], [13, 12], [61, 2]]);
    assert.equal(g.withheld, 11);
    assert.equal(g.germlineSamples, undefined, "half the rate would be another rate");
    assert.match(v.note!, /agg_s is aggregate-only/);
    assert.doesNotMatch(v.note!, /open_s[^.]* aggregate-only/);
    assert.match(v.note!, /no suppression floor set/, "still true of the ordinary study");
  });
});
