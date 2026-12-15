// Aggregate-only studies (AGGREGATE_ONLY_STUDIES, AGGREGATE_ONLY_INSTANCES): what may be said of a
// study held in aggregate. Expected values come from the rules, not from the code; M is
// AGGREGATE_ONLY_MIN_COUNT, 10 unless a test sets it:
//   R1 another study's compiled SQL, clinical tables and results are what they were
//   R2 identifier attributes: which names are, and a cohort clause on one refused by name at any depth
//   R4 no result gives a count from 1 to M-1, nor lets one be had by subtraction from a total beside it;
//      zero may be said; small values are pooled, and a pool is never a split's arm; a query with no
//      rule is refused unsent
//   R6 query_cohort, describe_study, derive_treatment_lines, the catalog and /api/lines alike
//   R7 a refusal in one view is that view's error; a cohort too small refuses the document, by name
// How many have NO recorded value may be had by subtraction (docs/DATA-BOUNDARY.md), so no case asks for it.
// The warehouse is a stand-in (setChTransport). What only a database can show (R2's rows, R3's minimum
// cohort, whole answers over a study) is test/aggregate-only-fixture.test.ts; Explore's answer (R5) is
// test/explore-withhold.test.ts.
import { test, describe, beforeEach, after } from "node:test";
import assert from "node:assert/strict";

process.env.CLICKHOUSE_URL = "http://primary.invalid";
process.env.CLICKHOUSE_DB = "agg_a";
process.env.CLICKHOUSE2_URL = "http://secondary.invalid";
process.env.CLICKHOUSE2_DB = "agg_b";
process.env.STUDY_ID = "agg_s";
process.env.ONCOKB_PIN = "v-test";
process.env.PORTAL_URL = "https://portal.example";
for (const k of ["FEDERATION_PEERS", "LOOPBACK_PEER", "CH_RUN_CACHE", "STUDY_DENY", "STUDY_ALLOW", "AGGREGATE_ONLY_INSTANCES", "AGGREGATE_ONLY_MIN_COUNT"]) delete process.env[k];
process.env.AGGREGATE_ONLY_STUDIES = "agg_s";

const { McpServer } = await import("@modelcontextprotocol/sdk/server/mcp.js");
const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");
const { registerTools } = await import("../mcp/tools.ts");
const { setChTransport, PRIMARY, secondary } = await import("../lib/ch.ts");
const { compileCohortDef } = await import("../lib/cohort2.ts");
const { clinicalTable, clinicalMetaTable } = await import("../lib/custom-data.ts");
const { AggregateResolver, PatientLevelResolver, instanceForStudy } = await import("../lib/federation.ts");
const { runAnalysis } = await import("../lib/analysis.ts");
const { catalogFor } = await import("../lib/study-catalog.ts");
const { LINE_TYPE } = await import("../lib/compiler.ts");
const { DOC_VERSION } = await import("../lib/doc-version.ts");
const agg = await import("../lib/aggregate-only.ts");

type Row = Record<string, unknown>;
let sent: string[] = [];
let answers: [RegExp, Row[] | ((q: string) => Row[])][] = [];
const on = (re: RegExp, rows: Row[] | ((q: string) => Row[])) => { answers.push([re, rows]); };
const ROUTING: [RegExp, Row[]][] = [
  [/SELECT cancer_study_identifier AS id, name FROM agg_a\.cancer_study/, [{ id: "agg_s", name: "Held in aggregate" }, { id: "open_s", name: "Open" }]],
  [/SELECT cancer_study_identifier AS id, name FROM agg_b\.cancer_study/, [{ id: "b_s", name: "On b" }]],
  [/SELECT count\(\) AS n FROM agg_a\.cancer_study WHERE cancer_study_identifier = '(agg|open)_s'/, [{ n: 1 }]],
];
setChTransport(async ({ query }) => {
  sent.push(query);
  const hit = ROUTING.find(([re]) => re.test(query)) ?? answers.find(([re]) => re.test(query));
  const data = hit ? (typeof hit[1] === "function" ? hit[1](query) : hit[1]) : [];
  return JSON.stringify({ meta: [], data, rows: data.length, statistics: { rows_read: 1, elapsed: 0, bytes_read: 0 } });
});
after(() => setChTransport(null));
beforeEach(() => { sent = []; answers = []; });

async function withEnv<T>(env: Record<string, string | undefined>, fn: () => Promise<T> | T): Promise<T> {
  const was = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  const set = (e: Record<string, string | undefined>) => { for (const [k, v] of Object.entries(e)) if (v == null) delete process.env[k]; else process.env[k] = v; };
  set(env);
  try { return await fn(); } finally { set(was); }
}
const OFF = { AGGREGATE_ONLY_STUDIES: undefined, AGGREGATE_ONLY_INSTANCES: undefined };

const closed = () => new AggregateResolver("agg_s", {}, { id: "a", mode: "aggregate-only", label: "test", conn: PRIMARY });
const open = () => new PatientLevelResolver("open_s", {}, { id: "a", mode: "patient-level", label: "test", conn: PRIMARY });
/** a count the rules forbid: neither nobody nor M */
const small = (n: number, m = 10) => n > 0 && n < m;
const anything = /[\s\S]/;
/** refused because too few patients are behind a number, without saying how many there are */
const tooFew = (n: number) => (e: Error) => {
  assert.match(e.message, /fewer than 10\b/);
  assert.doesNotMatch(e.message, new RegExp("\\b" + n + "\\b"), "the refusal gives the count away");
  return true;
};

describe("which studies, and the minimum", () => {
  test("named in AGGREGATE_ONLY_STUDIES, or held by a connection in AGGREGATE_ONLY_INSTANCES", async () => {
    const mode = async (s: string) => (await instanceForStudy(s)).mode;
    assert.deepEqual([await mode("agg_s"), await mode("open_s"), await mode("b_s")], ["aggregate-only", "patient-level", "patient-level"]);
    assert.deepEqual([agg.isAggregateOnly("agg_s", "agg_a"), agg.isAggregateOnly("open_s", "agg_a"), agg.isAggregateOnly("b_s", "agg_b")], [true, false, false]);
    await withEnv({ AGGREGATE_ONLY_STUDIES: undefined, AGGREGATE_ONLY_INSTANCES: "b" }, async () => {
      assert.deepEqual([await mode("agg_s"), await mode("b_s")], ["patient-level", "aggregate-only"]);
      assert.deepEqual([agg.isAggregateOnly("agg_s", "agg_a"), agg.isAggregateOnly("b_s", "agg_b")], [false, true]);
    });
    await withEnv(OFF, () => assert.equal(agg.isAggregateOnly("agg_s", "agg_a"), false));
  });
  test("a study whose name merely contains a listed one is not listed", () => {
    assert.equal(agg.isAggregateOnly("agg_s2", "agg_a"), false);
    assert.equal(agg.isAggregateOnly("my_agg_s", "agg_a"), false);
  });
  for (const [value, expected] of [[undefined, 10], ["", 10], ["0", 10], ["-5", 10], ["abc", 10], ["2.5", 10], ["1e1", 10], ["5", 5], ["25", 25], ["1", 1]] as const)
    test(`AGGREGATE_ONLY_MIN_COUNT ${value === undefined ? "unset" : JSON.stringify(value)} is ${expected}`, () =>
      withEnv({ AGGREGATE_ONLY_MIN_COUNT: value }, () => assert.equal(agg.minCount(), expected)));
});

const IDENTIFIERS = ["OTHER_PATIENT_ID", "PATIENT_DISPLAY_NAME", "PATHOLOGY_REPORT_FILE_NAME", "PATHOLOGY_REPORT_UUID", "SAMPLE_NAME", "MRN",
  "PATIENT_ID", "SAMPLE_ID", "other_patient_id", "Mrn"];
const ORDINARY = ["SAMPLE_TYPE_ID", "PROJECT_ID", "CENTER_ID", "SEX", "CANCER_TYPE", "OS_MONTHS", "OS_STATUS", "VALID_STATUS", "AGE", "SAMPLE_TYPE"];
const eq = (attribute: string) => ({ kind: "clinical", attribute, op: "=", value: "x" });
const sqlOf = (leaf: unknown, study = "agg_s", db = "agg_a") => compileCohortDef({ all: [leaf] } as never, { study, db });

describe("R2 a cohort clause on an identifier attribute", () => {
  for (const a of IDENTIFIERS) test(a + " is refused by name", () => assert.throws(() => sqlOf(eq(a)), (e: Error) => e.message.includes(a)));
  for (const a of ORDINARY) test(a + " is an ordinary clause", () => assert.match(sqlOf(eq(a)), new RegExp("'" + a + "'")));
  const leaf = eq("MRN"), other = eq("SEX");
  for (const [where, c] of Object.entries({
    "in any": { any: [other, leaf] }, "under not": { not: leaf }, "under a double not": { not: { not: leaf } },
    "in any under not": { not: { any: [other, leaf] } }, "four deep": { not: { not: { not: { any: [leaf] } } } },
    "as a list of values": { kind: "clinical", attribute: "MRN", values: ["1", "2"] },
    "as a range": { kind: "clinical", attribute: "MRN", range: { gt: 5 } },
    "as anything recorded": { kind: "clinical", attribute: "MRN", op: "!=", value: "" },
  })) test(where, () => assert.throws(() => sqlOf(c), /MRN/));
  test("another study may use it, and so may this one once it is not aggregate-only", async () => {
    assert.match(sqlOf(eq("MRN"), "open_s"), /'MRN'/);
    await withEnv(OFF, () => assert.match(sqlOf(eq("MRN")), /'MRN'/));
  });
  test("a study of an aggregate-only connection is refused it, one of the other connection is not", () =>
    withEnv({ AGGREGATE_ONLY_STUDIES: undefined, AGGREGATE_ONLY_INSTANCES: "b" }, () => {
      assert.throws(() => sqlOf(eq("MRN"), "b_s", "agg_b"), /MRN/);
      assert.match(sqlOf(eq("MRN")), /'MRN'/);
    }));
  test("a quantile or a plot axis of one is refused by name", async () => {
    on(anything, [{ q: 5 }]);
    await assert.rejects(closed().attributeQuantile(null, "MRN", 0.5), /MRN/);
    await assert.rejects(closed().plot(null, { x: { source: "clinical", attribute: "MRN" }, y: { source: "clinical", attribute: "SEX" } } as never), /MRN/);
    await assert.rejects(closed().attributeQuantile({ all: [eq("MRN")] } as never, "AGE", 0.5), /MRN/);
  });
});

describe("R1 other studies are as they were", () => {
  const DEFS: [string, unknown][] = [["every sample", null], ["no clauses", { all: [] }],
    ["oql", { all: [{ kind: "oql", q: "TP53: MUT" }] }],
    ["one patient", { all: [{ kind: "patientList", ids: ["open_s:P1"] }] }]];
  for (const [name, def] of DEFS) test("compiled cohort: " + name, async () => {
    const sql = () => compileCohortDef(def as never, { study: "open_s", db: "agg_a" });
    assert.equal(sql(), await withEnv(OFF, sql));
  });
  test("a database holding no aggregate-only study keeps its clinical tables", () =>
    withEnv({ AGGREGATE_ONLY_STUDIES: undefined, AGGREGATE_ONLY_INSTANCES: "b" }, async () => {
      const tables = () => [clinicalTable("agg_a", "all"), clinicalTable("agg_a", ["SEX"]), clinicalMetaTable("agg_a")];
      assert.deepEqual(tables(), await withEnv(OFF, tables));
    }));
  test("small counts, a value held by one patient and a numeric attribute's every value are still given", async () => {
    on(/AS dt/, [{ a: "SEX", dt: "STRING", pa: "1" }, { a: "AGE", dt: "NUMBER", pa: "1" }]);
    on(/'Female'|AS v\b/, [{ a: "SEX", per: "patient", v: "Female", n: 2 }, { a: "SEX", per: "patient", v: "Male", n: 1 }]);
    const [s] = await open().attributeStats(null, ["SEX"]);
    assert.deepEqual(s.values, [{ v: "Female", n: 2 }, { v: "Male", n: 1 }]);
    answers = []; on(anything, [{ gene: "TP53", vtype: "any", profiled: 9, altered: 1, driver: 1 }]);
    const [g] = await open().geneCounts(null, ["TP53"]);
    assert.deepEqual([g.profiled, g.altered, g.driver], [9, 1, 1]);
  });
});

describe("R4 gene counts", () => {
  const gene = (any: Row, types: Row[] = []) => {
    answers = [];
    on(anything, [{ gene: "TP53", vtype: "any", profiled: 100, altered: 40, driver: 20, ...any }, ...types.map((t) => ({ gene: "TP53", driver: 0, ...t }))]);
    return closed().geneCounts(null, ["TP53"]).then((r) => r[0]);
  };
  test("counts of M and more, and zero, are given", async () => {
    assert.deepEqual((({ profiled, altered, driver }) => [profiled, altered, driver])(await gene({})), [100, 40, 20]);
    assert.equal((await gene({ altered: 10, driver: 10 })).altered, 10);
    const none = await gene({ altered: 0, driver: 0 });
    assert.deepEqual([none.altered, none.driver], [0, 0]);
    assert.equal((await gene({ altered: 100, driver: 100 })).altered, 100, "everyone altered leaves nobody to name");
    assert.equal((await gene({ profiled: 0, altered: 0, driver: 0 })).profiled, 0);
  });
  for (const [what, row, n] of [["altered", { altered: 9, driver: 0 }, 9], ["altered, one patient", { altered: 1, driver: 0 }, 1], ["driver", { driver: 4 }, 4],
    ["unaltered (profiled less altered)", { altered: 97 }, 3], ["unaltered, M-1", { altered: 91 }, 9], ["profiled", { profiled: 6, altered: 0, driver: 0 }, 6]] as const)
    test("too few " + what + " refuses the gene", () => assert.rejects(gene(row), tooFew(n)));
  test("too few altered without a driver (altered less driver) is not recoverable", () =>
    assert.rejects(gene({ altered: 20, driver: 18 }), tooFew(2)));

  test("one type's small count is null, not zero, and does not refuse the gene; a true zero stays zero", async () => {
    const g = await gene({}, [{ vtype: "mutation", profiled: 100, altered: 38 }, { vtype: "cna", profiled: 100, altered: 3 }, { vtype: "structural_variant", profiled: 100, altered: 0 }]);
    assert.equal(g.altered, 40);
    assert.deepEqual([g.byType.mutation.altered, g.byType.cna.altered, g.byType.structuralVariant.altered], [38, null, 0]);
  });
  test("one type altered in nearly all it is profiled in is null too", async () => {
    assert.equal((await gene({}, [{ vtype: "mutation", profiled: 45, altered: 38 }])).byType.mutation.altered, null);
  });
  for (const altered of [0, 5]) test(`one type profiled in 5 patients, ${altered} altered: the 5 is not reported`, async () => {
    const t = (await gene({}, [{ vtype: "cna", profiled: 5, altered }])).byType.cna;
    assert.ok(t.profiled === null || !small(t.profiled), "profiled: " + t.profiled);
    assert.ok(t.altered === null || !small(t.altered));
  });
  test("M is the setting's", () => withEnv({ AGGREGATE_ONLY_MIN_COUNT: "3" }, async () => {
    assert.equal((await gene({ altered: 3, driver: 3 })).altered, 3);
    await assert.rejects(gene({ altered: 2, driver: 0 }), /fewer than 3\b/);
  }));
});

describe("R4 a categorical attribute's values", () => {
  const stats = async (counts: Record<string, number>, opts?: { topValues?: number; histograms?: boolean }, cohort = 0) => {
    answers = [];
    on(/AS dt/, [{ a: "SITE", dt: "STRING", pa: "1" }]);
    on(/AS patients/, [{ patients: cohort, samples: cohort }]);
    on(anything, Object.entries(counts).map(([v, n]) => ({ a: "SITE", per: "patient", v, n })));
    const r = closed();
    return { size: cohort ? await r.count(null) : 0, values: (await r.attributeStats(null, ["SITE"], opts))[0].values || [] };
  };
  const total = (l: { n: number }[]) => l.reduce((n, x) => n + x.n, 0);
  for (const [name, counts] of Object.entries({
    "two small values": { Lung: 50, Liver: 30, Skin: 8, Bone: 7 }, "one small value": { Lung: 50, Liver: 30, Skin: 3 },
    "small values too few to pool alone": { Lung: 50, Liver: 30, Skin: 1, Bone: 2 }, "every value held by one patient": Object.fromEntries(Array.from({ length: 40 }, (_, i) => ["id" + i, 1])),
    "all small, all too few": { Skin: 3, Bone: 2 }, "M-1": { Lung: 50, Skin: 9 },
  })) test(name + ": no small count, none named, and none recoverable from the true total", async () => {
    const { values } = await stats(counts as Record<string, number>);
    for (const v of values) assert.ok(!small(v.n), v.v + ": " + v.n);
    for (const [v, n] of Object.entries(counts)) if (small(n)) assert.ok(!values.some((x) => x.v === v), v + " is listed");
    const hidden = total(Object.values(counts).map((n) => ({ n }))) - total(values);
    assert.ok(hidden === 0 || hidden >= 10 || !values.length, hidden + " cases are missing from the list");
  });
  test("values all of M or more are untouched", async () => {
    assert.deepEqual((await stats({ Lung: 50, Liver: 10 })).values, [{ v: "Lung", n: 50 }, { v: "Liver", n: 10 }]);
  });
  test("asked for the values that may each be a group, only values of the attribute come back", async () => {
    const { values } = await stats({ Lung: 50, Liver: 30, Skin: 8, Bone: 7 }, { topValues: 100 });
    assert.deepEqual(values.map((v) => v.v).sort(), ["Liver", "Lung"]);
  });
});

describe("R4 the other aggregates", () => {
  const r = closed;
  /** each method answered with `rows`: given as they are when ok, refused when small */
  const refusals: [string, () => Promise<unknown>, Row, Row][] = [
    ["profileMoments", () => r().profileMoments(null, ["TP53"], "mrna"), { gene: "TP53", n: 10, sx: 1, sxx: 1 }, { n: 9 }],
    ["pairMoments", () => r().pairMoments(null, [["TP53", "KRAS"]], "mrna"), { ga: "TP53", gb: "KRAS", n: 10, sx: 1, sy: 1, sxy: 1, sxx: 1, syy: 1 }, { n: 1 }],
    ["timelineSpan", () => r().timelineSpan(null), { et: "Treatment", pts: 10, events: 30, days: 1, first_day: 0, last_day: 1, interval_events: 30 }, { pts: 9 }],
    ["treatmentSequence", () => r().treatmentSequence(null, { labelKey: "AGENT", lineGap: 90, eventType: "Treatment" } as never), { step: 1, a: "X", b: "Y", n: 10, fate: 0 }, { n: 2 }],
    ["eventCourse", () => r().eventCourse(null, { binMonths: 3, from: 0, to: 12, eventTypes: ["Treatment"] } as never), { bin: 0, et: "Treatment", n: 10 }, { n: 2 }],
    ["pairCounts both", () => r().pairCounts(null, [["TP53", "KRAS"]]), { ga: "TP53", gb: "KRAS", profiled: 100, both: 20, only_a: 20, only_b: 20 }, { both: 3 }],
    ["pairCounts only A", () => r().pairCounts(null, [["TP53", "KRAS"]]), { ga: "TP53", gb: "KRAS", profiled: 100, both: 0, only_a: 10, only_b: 10 }, { only_a: 3 }],
    ["pairCounts only B", () => r().pairCounts(null, [["TP53", "KRAS"]]), { ga: "TP53", gb: "KRAS", profiled: 100, both: 0, only_a: 10, only_b: 0 }, { only_b: 3 }],
    ["pairCounts neither", () => r().pairCounts(null, [["TP53", "KRAS"]]), { ga: "TP53", gb: "KRAS", profiled: 60, both: 20, only_a: 20, only_b: 20 }, { profiled: 63 }],
    ["overlap patients", () => r().viewAggregateMany("overlap", [null, null], () => "SELECT 1" as never), { mask: 3, n: 10, samples: 12 }, { n: 4 }],
    ["overlap samples", () => r().viewAggregateMany("overlap", [null, null], () => "SELECT 1" as never), { mask: 3, n: 0, samples: 12 }, { samples: 4 }],
    ["highlight count", () => r().plotHighlightCount(null, { all: [] }), { n: 10 }, { n: 9 }],
  ];
  for (const [name, call, row, bad] of refusals) test(name, async () => {
    on(anything, [row]);
    await call();
    answers = []; on(anything, [{ ...row, ...bad }]);
    await assert.rejects(call(), /fewer than 10\b/);
  });
  test("survival: an endpoint known for fewer than M is refused, one known for M is not", async () => {
    const rows = (k: number) => Array.from({ length: k }, (_, i) => ({ m: i, ev: i % 2, n: 1 }));
    on(anything, rows(10));
    await closed().survivalCounts(null, "OS");
    answers = []; on(anything, rows(9));
    await assert.rejects(closed().survivalCounts(null, "OS"), tooFew(9));
  });
  test("sequence keys few patients have are left out", async () => {
    on(anything, [{ k: "AGENT", label: "Agent", pts: 10, values: 3 }, { k: "NOTE", label: "Note", pts: 2, values: 2 }]);
    assert.deepEqual((await closed().sequenceKeys(null, "Treatment")).map((k) => k.key), ["AGENT"]);
  });
  test("variants few patients have are left out, whatever floor is asked for; a gene mutated in too few is refused", async () => {
    let n = 40;
    on(/distinct_variants/, () => [{ gene: "KRAS", n, distinct_variants: 2 }]);
    on(anything, [{ gene: "KRAS", variant: "G12D", mtype: "Missense", pos: "12", n: 25 }, { gene: "KRAS", variant: "Q61H", mtype: "Missense", pos: "61", n: 2 }]);
    const v = await closed().variantCounts(null, ["KRAS"], 1);
    assert.deepEqual(v.variants.map((x) => [x.variant, x.n]), [["G12D", 25]]);
    assert.equal(v.minCount, 10, "the floor applied is the one said");
    n = 3;
    await assert.rejects(closed().variantCounts(null, ["KRAS"], 1), tooFew(3));
  });
  test("a numeric attribute: too few is refused; its value-by-value distribution is never given, and said not to be", async () => {
    let n = 10;
    on(/AS dt/, [{ a: "AGE", dt: "NUMBER", pa: "1" }]);
    on(/AS mn|AS sxx/, () => [{ a: "AGE", per: "patient", n, sx: 1, sxx: 1, mn: 0, mx: 9 }]);
    on(anything, [{ a: "AGE", per: "patient", x: 5, n: 1 }]);
    const [s] = await closed().attributeStats(null, ["AGE"], { histograms: true });
    assert.equal(s.n, 10);
    assert.ok(!s.valueCounts?.length && s.histogramTruncated === true);
    n = 9;
    await assert.rejects(closed().attributeStats(null, ["AGE"]), tooFew(9));
  });
});

describe("R4 a plot", () => {
  const num = (attribute: string) => ({ source: "clinical", attribute });
  const meta = (x: string, y: string) => on(/cam\.datatype|AS dt/, [{ a: "X", dt: x, name: "X" }, { a: "Y", dt: y, name: "Y" }]);
  const spec = { x: num("X"), y: num("Y") } as never;
  // plot:coverage, :extent, :stats and :bins, told apart by what they return
  const scatter = (n: number, bins: number[], cov: Row = { total: 200, nx: 150, ny: 120 }) => {
    answers = []; meta("NUMBER", "NUMBER");
    on(/AS nx/, [cov]); on(/AS pearson/, [{ pearson: 0.1, spearman: 0.1, slope: 1, intercept: 0, sx: 1, sy: 1, sxy: 1, sxx: 1, syy: 1 }]);
    on(/AS bx/, bins.map((k, i) => ({ bx: i, by: 0, n: k }))); on(/AS x0/, [{ n, x0: 0, x1: 1, y0: 0, y1: 1 }]);
    return closed().plot(null, spec);
  };
  test("a scatter's cells of M or more are given; too few points refuse it", async () => {
    assert.deepEqual((await scatter(60, [40, 20])).bins!.map((b) => b.n), [40, 20]);
    await assert.rejects(scatter(8, [8]), tooFew(8));
  });
  test("thin cells are left out", async () => {
    for (const b of (await scatter(60, [40, 5, 5, 5, 5])).bins!) assert.ok(!small(b.n));
  });
  test("one thin cell is not the plot's count less the cells drawn", async () => {
    const d = await scatter(50, [27, 20, 3]);
    const drawn = d.bins!.reduce((n, b) => n + b.n, 0);
    assert.ok(!small(d.n - drawn), d.n + " cases, " + drawn + " in the cells drawn");
  });
  test("an axis missing for too few is not said", async () => {
    const d = await scatter(100, [60, 40], { total: 103, nx: 100, ny: 103 });
    assert.ok(!d.coverage || !small(d.coverage.total - d.coverage.nx));
  });
  const table = (cells: number[]) => {
    answers = []; meta("STRING", "STRING");
    on(/AS nx/, [{ total: 200, nx: 150, ny: 120 }]); on(/AS cx[\s\S]*AS cy/, cells.map((n, i) => ({ cx: "c" + i, cy: "d", n })));
    on(anything, [{ n: cells.reduce((a, b) => a + b, 0), kx: cells.length, ky: 1 }]);
    return closed().plot(null, spec);
  };
  test("a contingency table with a thin cell is refused, not drawn without it", async () => {
    assert.equal((await table([30, 20])).cells!.length, 2);
    await assert.rejects(table([30, 4]), tooFew(4));
  });
  const box = (groups: number[], violin: number[]) => {
    answers = []; meta("STRING", "NUMBER");
    on(/AS nx/, [{ total: 200, nx: 150, ny: 120 }]);
    on(/vx0/, violin.map((n, b) => ({ g: "g0", b, n, vx0: 0, vx1: 1 })));
    on(anything, groups.map((n, i) => ({ g: "g" + i, n, lo: 0, hi: 9, q: [1, 2, 3] })));
    return closed().plot(null, spec);
  };
  test("a box of too few is refused; a density with a thin bin is not drawn in part", async () => {
    assert.equal((await box([30, 20], [15, 15])).violin!.length, 2);
    assert.equal((await box([30, 20], [26, 4])).violin!.length, 0);
    await assert.rejects(box([30, 4], [30]), tooFew(4));
  });
});

describe("R4 a query nothing is decided about", () => {
  test("is refused, named for its study, and never sent", async () => {
    for (const label of ["enrichment", "cancertypes:x", "geneCountsByPanel", "notgeneCounts", "somethingNew", "lollipop:changes"]) {
      await assert.rejects(closed().viewAggregate(label, null, () => "SELECT 1 AS secret" as never), /agg_s/);
      await assert.rejects(closed().viewAggregateMany(label, [null], () => "SELECT 1 AS secret" as never), /agg_s/);
    }
    await assert.rejects(closed().lollipopCounts(null, ["TP53"]), /agg_s/);
    assert.deepEqual(sent.filter((q) => /secret|TP53/.test(q)), []);
  });
});

const doc = (o: Row) => ({ dsl: DOC_VERSION, study: "agg_s", cohorts: { A: { all: [] } }, views: [], ...o }) as never;
const geneRow = (gene: string, altered: number) => ({ gene, vtype: "any", profiled: 100, altered, driver: 0 });

describe("an analysis of an aggregate-only study", () => {
  const A = { all: [] }, B = { all: [eq("SEX")] };
  const sized = (n = 100) => on(/AS patients/, [{ patients: n, samples: n }]);
  test("R7 a view too small to answer is an error of its own; those before and after it answer", async () => {
    sized();
    on(/'TP53'[\s\S]*vtype|vtype[\s\S]*'TP53'/, [geneRow("TP53", 40)]);
    on(/'KRAS'/, [geneRow("KRAS", 3)]);
    const view = (g: string) => ({ kind: "compare", cohorts: ["A", "B"], genes: [g] });
    const r = await runAnalysis(doc({ cohorts: { A, B }, views: [view("TP53"), view("KRAS"), view("TP53")] }));
    assert.deepEqual(r.views.map((v) => !!v.error), [false, true, false], JSON.stringify(r.views.map((v) => v.error)));
    assert.match(r.views[1].error!, /fewer than 10\b/);
    assert.equal((r.views[2] as { rows?: { cells: { any: number }[] }[] }).rows![0].cells[0].any, 40);
  });
  test("R7 so is a view with no rule, and one naming an identifier attribute", async () => {
    sized();
    on(/'TP53'/, [geneRow("TP53", 40)]);
    on(/AS dt|cam\.datatype/, [{ a: "MRN", dt: "STRING", name: "MRN" }, { a: "SEX", dt: "STRING", name: "Sex" }]);
    const ok = { kind: "compare", cohorts: ["A"], genes: ["TP53"] };
    const r = await runAnalysis(doc({ views: [{ kind: "hotspots", cohorts: ["A"], genes: ["TP53"] },
      { kind: "plot", cohorts: ["A"], x: { source: "clinical", attribute: "MRN" }, y: { source: "clinical", attribute: "SEX" } }, ok] }));
    assert.ok(r.views[0].error, "hotspots");
    assert.match(r.views[1].error || "", /MRN/);
    assert.equal(r.views[2].error, undefined);
  });
  test("R7 a cohort the database refuses as too small refuses the document, by the cohort's name", async () => {
    on(/AS patients/, (q) => { if (/'SEX'/.test(q)) throw new Error("ClickHouse error [a]: this cohort has fewer than 10 patients in agg_s, which is aggregate-only: counts that small are not reported"); return [{ patients: 100, samples: 100 }]; });
    await assert.rejects(runAnalysis(doc({ cohorts: { A, B }, views: [] })), /^\w*Error: cohort “B” has fewer than 10 patients in agg_s/);
  });
  test("a split never has an arm for a pool of values", async () => {
    sized();
    on(/AS dt/, [{ a: "SITE", dt: "STRING", pa: "1" }]);
    on(/'SITE'/, [["Lung", 50], ["Liver", 30], ["Skin", 8], ["Bone", 7]].map(([v, n]) => ({ a: "SITE", per: "patient", v, n })));
    on(/'TP53'/, [geneRow("TP53", 40)]);
    const r = await runAnalysis(doc({ views: [{ kind: "compare", genes: ["TP53"], splitBy: { cohort: "A", attribute: "SITE" } }] }));
    const names = (r.views[0].splitBy?.arms || []).map((a) => a.name);
    assert.ok(names.some((n) => /Lung/.test(n)) && names.some((n) => /Liver/.test(n)), r.views[0].error || names.join("; "));
    assert.deepEqual(names.filter((n) => /pooled|under 10/i.test(n)), []);
  });
  test("attrition: a clause leaving out too few is not the difference of two steps", async () => {
    let after = 97;
    on(/AS patients/, (q) => { const n = /'SEX'/.test(q) ? after : 100; return [{ patients: n, samples: n }]; });
    const run = async () => (await runAnalysis(doc({ cohorts: { B }, views: [{ kind: "attrition", cohorts: ["B"] }] }))).views[0] as { error?: string; attrition?: { steps: { excluded: number }[] }[] };
    const v = await run();
    assert.ok(v.error, "100 then 97 was given: " + JSON.stringify(v.attrition));
    assert.doesNotMatch(v.error!, /\b3\b/);
    after = 60;
    assert.equal((await run()).attrition![0].steps[0].excluded, 40);
  });
  test("survival: patients without the endpoint are not given as a small number", async () => {
    sized();
    on(/AS ev\b/, [{ m: 5, ev: 1, n: 40 }, { m: 9, ev: 0, n: 57 }]);
    const v = (await runAnalysis(doc({ views: [{ kind: "survival", cohorts: ["A"], endpoint: "OS" }] }))).views[0] as { error?: string; curves?: { n: number; missing?: number }[] };
    assert.equal(v.error, undefined);
    assert.equal(v.curves![0].n, 97, "the stand-in answered");
    assert.ok(!small(v.curves![0].missing ?? 0), "missing: " + v.curves![0].missing);
  });
});

describe("R6 the catalog", () => {
  const warehouse = (line: number, types: Row[] = [{ t: "Treatment", n_pat: 40, n_ev: 90 }, { t: "Biopsy", n_pat: 3, n_ev: 30 }], patients = 50) => {
    on(/AS n_pat[\s\S]*line_events/, [{ n_pat: line, n_ev: line * 12 }]);
    on(/SELECT combo/, [{ combo: "FOLFOX", n: 20, pts: 20 }, { combo: "RareDrug", n: 14, pts: 2 }]);
    on(/event_type AS t, uniqExact/, types);
    on(/ce\.event_type AS t/, types);
    on(/value AS v/, [{ t: "Treatment", k: "AGENT", v: "FOLFOX", n: 20 }, { t: "Treatment", k: "AGENT", v: "RareDrug", n: 14 }]);
    on(/uniqExact\(value\)/, [{ t: "Treatment", k: "AGENT", nv: 2 }]);
    on(/SELECT uniqExact\(patient_unique_id\) AS n FROM/, [{ n: patients }]);
  };
  test("event types, values and regimens few patients have are not listed", async () => {
    warehouse(25);
    const c = await catalogFor("agg_s");
    assert.deepEqual(c.types.map((t) => (t as Row).t), ["Treatment", LINE_TYPE]);
    assert.deepEqual((c.values as Record<string, Record<string, string[]>>)[LINE_TYPE].COMPOSITION, ["FOLFOX"]);
    answers = []; warehouse(25);
    const strict = await withEnv({ AGGREGATE_ONLY_MIN_COUNT: "15" }, () => catalogFor("agg_s"));
    assert.deepEqual((strict.values as Record<string, Record<string, string[]>>).Treatment.AGENT, ["FOLFOX"], "a value 14 patients have, with a minimum of 15");
  });
  test("the derived line type gives no small count either", async () => {
    warehouse(4);
    for (const t of (await catalogFor("agg_s")).types as Row[]) assert.ok(!small(Number(t.n_pat)), t.t + ": " + t.n_pat + " patients");
  });
  test("a study of fewer than M patients does not say how many", async () => {
    warehouse(0, [], 6);
    const n = await catalogFor("agg_s").then((c) => c.totalPatients, () => 0);
    assert.ok(!small(n), n + " patients");
  });
  test("another study's catalog is whole", async () => {
    warehouse(4);
    const c = await catalogFor("open_s");
    assert.deepEqual(c.types.map((t) => Number((t as Row).n_pat)), [40, 3, 4]);
  });
});

describe("R6 the MCP tools and /api/lines", () => {
  async function call(name: string, args: Row = {}): Promise<{ error: boolean; text: string }> {
    const server = new McpServer({ name: "test", version: "0" });
    registerTools(server, {} as never);
    const [ct, st] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "c", version: "0" });
    await Promise.all([server.connect(st), client.connect(ct)]);
    try {
      const r = await client.callTool({ name, arguments: args }) as { isError?: boolean; content: { text?: string }[] };
      return { error: r.isError === true, text: r.content.map((c) => c.text || "").join("\n") };
    } finally { await client.close(); await server.close(); }
  }
  const cohort = (matched: number, denom: number, hist: Row[] = []) => {
    answers = [];
    on(/AS matched/, [{ matched, denom }]);
    on(/AS bucket/, hist);
    on(/AS pid/, [{ pid: "P-SECRET" }]);
    return call("query_cohort", { a: { eventType: "Diagnosis" }, b: { eventType: "Treatment" }, rel: { type: "BEFORE", maxDays: 120 } });
  };
  for (const [matched, denom, refused] of [[0, 100, true], [1, 100, true], [9, 100, true], [10, 100, false], [97, 100, true], [100, 100, false], [90, 100, false]] as const)
    test(`query_cohort: ${matched} of ${denom} is ${refused ? "refused, without the number" : "answered"}`, async () => {
      const r = await cohort(matched, denom);
      assert.equal(r.error, refused, r.text);
      assert.doesNotMatch(r.text, /P-SECRET/);
      if (refused) assert.doesNotMatch(r.text, new RegExp("\\b(" + matched + "|" + (denom - matched) + ")\\b"));
    });
  test("query_cohort: a histogram's small buckets, and what they hold together, are not given", async () => {
    const r = await cohort(60, 100, [{ bucket: 0, n: 30 }, { bucket: 10, n: 27 }, { bucket: 20, n: 3 }]);
    const shown = [...r.text.matchAll(/d:(\d+)/g)].map((m) => Number(m[1]));
    assert.ok(shown.every((n) => !small(n)), r.text);
    assert.ok(!small(60 - shown.reduce((a, b) => a + b, 0)), r.text);
  });
  test("describe_study: event types, values and regimens few patients have are not listed", async () => {
    on(/SELECT combo/, [{ combo: "FOLFOX", n: 20, pts: 20 }, { combo: "RareDrug", n: 14, pts: 2 }]);
    on(/ce\.event_type AS t/, [{ t: "Treatment", n_pat: 40, n_ev: 90 }, { t: "Biopsy", n_pat: 3, n_ev: 30 }]);
    on(/value AS v/, [{ t: "Treatment", k: "AGENT", v: "FOLFOX", n: 20 }, { t: "Treatment", k: "AGENT", v: "Odd", n: 4 }]);
    const r = await call("describe_study");
    assert.ok(!r.error, r.text);
    assert.match(r.text, /Treatment: 40 pts/);
    assert.doesNotMatch(r.text, /Biopsy|Odd|RareDrug/);
  });
  const lines = (hist: number[], trans: [string, string, number][]) => {
    answers = [];
    on(/AS bucket/, hist.map((n, i) => ({ bucket: i + 1, n })));
    on(/AS line1/, trans.map(([line1, line2, n]) => ({ line1, line2, n })));
  };
  test("derive_treatment_lines: small buckets and transitions are not given", async () => {
    lines([60, 30, 4], [["A", "B", 18], ["A", "C", 2]]);
    const r = await call("derive_treatment_lines");
    const shown = [...r.text.matchAll(/\b[1-8]\+?:(\d+)/g)].map((m) => Number(m[1]));
    assert.ok(shown.length && shown.every((n) => !small(n)), r.text);
    assert.ok(94 - shown.reduce((a, b) => a + b, 0) >= 10, "4 patients are the rest of the 94");
    assert.match(r.text, /A→B:18/);
    assert.doesNotMatch(r.text, /A→C/);
  });
  // /api/lines answers with the same two tables through the same function
  const result = (data: Row[]) => ({ data }) as never as { data: Row[] };
  const given = (hist: number[], trans: number[], study = "agg_s") => agg.withheldLines(result(hist.map((n, i) => ({ bucket: i + 1, n }))) as never,
    result(trans.map((n, i) => ({ line1: "A", line2: "L" + i, n }))) as never, study, "agg_a").map((t) => (t as { data: Row[] }).data.map((r) => Number(r.n)));
  test("a transition left out is not the patients with a second line less the transitions given", () => {
    const [hist, trans] = given([60, 30], [27, 3]);
    const second = hist.length === 2 ? hist[1] : null;
    assert.ok(second == null || !small(second - trans.reduce((a, b) => a + b, 0)), second + " have a second line, transitions: " + trans);
  });
  test("every bucket small gives none; another study's lines are whole", () => {
    assert.deepEqual(given([3, 2], [2])[0], []);
    assert.deepEqual(given([60, 4], [2], "open_s"), [[60, 4], [2]]);
  });
});

test("the second connection is configured, so the instance tests mean something", () => assert.equal(secondary()?.db, "agg_b"));
