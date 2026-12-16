// Explore's answer for an aggregate-only study (withholdExplore): with the minimum at 10, nothing in it
// is a count from 1 to 9, and none is had by taking what is listed from a total given beside it.
//   W1 no selected study aggregate-only: the answer as it was; one of several (which W6
//      refuses first): withheld all the same, and said to be
//   W2 values, NA and bars: small ones go, with more when what is missing would itself be small
//   W3 genes, gene charts: altered, profiled, altered off-panel, and profiled less altered
//   W4 events, case lists, data types, treatments, derived buckets, charts, frequency tables
//   W5 the sizes of the selection itself
//   W6 an aggregate-only study is explored alone: beside anything else, itself included, the selection
//      is refused, naming it, before a count is queried (the route and peers:
//      test/explore-attributes-only-route.test.ts)
// How many have NO recorded value may be had by subtraction (docs/AGGREGATE-ONLY.md), so no case asks for it.
// Expected values are the rule's, worked by hand; test/aggregate-only-fixture.test.ts asks the same of
// whole answers computed by a database.
import { test, describe, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import type { ChConn } from "../lib/ch.ts";
import type { ClinicalFacet, ExploreResult } from "../lib/types.ts";

process.env.CLICKHOUSE_URL = "http://primary.invalid";
process.env.CLICKHOUSE_DB = "agg_a";
for (const k of ["CLICKHOUSE2_URL", "AGGREGATE_ONLY_INSTANCES", "AGGREGATE_ONLY_MIN_COUNT"]) delete process.env[k];
process.env.AGGREGATE_ONLY_STUDIES = "agg_s";
const { assertExploredAlone, withholdExplore } = await import("../lib/explore-withhold.ts");
const { buildExploreFederated } = await import("../lib/explore.ts");
const { PRIMARY, setChTransport } = await import("../lib/ch.ts");

const AGG = [{ study: "agg_s", db: "agg_a" }], OPEN = [{ study: "open_s", db: "agg_a" }];
/** 100 patients, one sample each */
const answer = (o: Partial<ExploreResult> = {}): ExploreResult => ({ study: "agg_s", draftCount: null, clinical: [], events: [], caseLists: [],
  totals: { patients: 100, samples: 100 }, studyBreakdown: [{ study: "agg_s", n: 100, instance: "a", instanceLabel: "a" }], profiles: [], gaProfiles: [], stats: { ms: 0 }, ...o });
const withheld = (o: Partial<ExploreResult>) => withholdExplore(answer(o), AGG);
const small = (n: number) => n > 0 && n < 10;
const sum = (l: number[]) => l.reduce((a, b) => a + b, 0);
/** `listed` gives no small count, and neither does what `total` has beyond it */
const safe = (listed: number[], total?: number) => {
  for (const n of listed) assert.ok(!small(n), "a count of " + n);
  if (total != null) assert.ok(!small(total - sum(listed)), total + " less the " + sum(listed) + " listed is " + (total - sum(listed)));
};

const cat = (values: number[], na?: number, o: Row = {}): ClinicalFacet => ({ attribute: "SITE", per: "patient", kind: "cat", patients: sum(values), samples: sum(values),
  values: values.map((n, i) => ({ v: "v" + i, n })), ...(na != null ? { na } : {}), ...o }) as ClinicalFacet;
const num = (counts: number[], naCount?: number): ClinicalFacet => ({ attribute: "AGE", per: "patient", kind: "num", patients: sum(counts), samples: sum(counts), min: 1, max: 9, median: 5,
  bins: counts.map((count, i) => ({ start: i, end: i + 1, count })), ...(naCount != null ? { naCount } : {}) }) as ClinicalFacet;
type Row = Record<string, unknown>;
const facet = (f: ClinicalFacet) => withheld({ clinical: [f] }).clinical[0] as ClinicalFacet & { values: { v: string; n: number }[]; bins: { count: number }[]; na?: number; naCount?: number } | undefined;

describe("W1 whose answer", () => {
  const r = answer({ clinical: [cat([97, 3])], events: [{ type: "Biopsy", n: 2 }] });
  test("no aggregate-only study: every count is kept, and nothing says otherwise", () => assert.deepEqual(withholdExplore(r, OPEN), r));
  test("one among several is enough, and the answer says the minimum", () => {
    const out = withholdExplore(r, [...OPEN, ...AGG]);
    assert.equal(out.withheld, 10);
    assert.deepEqual(out.events, []);
  });
  test("the minimum is the setting's", () => {
    process.env.AGGREGATE_ONLY_MIN_COUNT = "2";
    try { assert.deepEqual([withheld({ events: [{ type: "x", n: 2 }, { type: "y", n: 1 }] })].map((x) => [x.withheld, x.events]), [[2, [{ type: "x", n: 2 }]]]); }
    finally { delete process.env.AGGREGATE_ONLY_MIN_COUNT; }
  });
});

describe("W2 a clinical attribute", () => {
  test("values of 10 and more are kept", () => assert.deepEqual(facet(cat([60, 30, 10], 0))!.values.map((v) => v.n), [60, 30, 10]));
  for (const [name, values, na] of [["one small value", [60, 37, 3], 0], ["several, large together", [60, 8, 8, 8, 8, 8], 0], ["one of 9", [91, 9], 0],
    ["all ones", Array(40).fill(1), 60], ["a small value and a large NA", [60, 4], 36], ["a small NA beside small values", [60, 33, 4], 3],
    ["a small NA alone", [60, 37], 3]] as [string, number[], number][])
    test(name, () => {
      const f = facet(cat(values, na));
      if (f) safe([...f.values.map((v) => v.n), ...(f.na ? [f.na] : [])], 100);
    });
  test("an NA of 10 and more is kept beside the values", () => {
    const f = facet(cat([60, 25], 15))!;
    assert.deepEqual([f.values.map((v) => v.n), f.na], [[60, 25], 15]);
  });
  for (const [name, values, na, held] of [["a small value takes the next smallest with it", [60, 37, 3], 0, 40], ["an NA too", [60, 4], 36, 40], ["several small", [60, 8, 8, 8, 8, 8], 0, 40],
    ["nothing withheld", [60, 40], 0, undefined]] as [string, number[], number, number | undefined][])
    test("the cases whose value is not named are counted together, so shares are of everyone: " + name, () => {
      const f = facet(cat(values, na)) as { withheld?: number; values: { n: number }[]; na?: number };
      assert.equal(f.withheld, held);
      assert.equal(sum(f.values.map((v) => v.n)) + (f.na || 0) + (held || 0), 100);
    });
  test("a withheld count that is itself small is not given", () => assert.equal((facet(cat([3, 4], 0, { patients: 100, samples: 100 })) as { withheld?: number }).withheld, undefined));
  test("an attribute known for fewer than 10 is left out whole", () => {
    assert.equal(facet(cat([4], 96)), undefined);
    assert.equal(facet(num([4], 96)), undefined);
  });
  for (const [name, bins] of [["one thin bar", [50, 47, 3]], ["thin bars", [2, 40, 50, 8]], ["every bar thin", [5, 5, 5]]] as [string, number[]][])
    test("a histogram, " + name, () => { const f = facet(num(bins))!; safe((f.bins || []).map((b) => b.count), sum(bins)); });
  test("a small NA bar is not given", () => assert.ok(!small(facet(num([50, 47], 3))!.naCount ?? 0)));
});

const gene = (altered: number, profiled: number, o: Row = {}) => ({ gene: "TP53", altered, alteredOnPanel: altered, events: altered, profiled, freqPct: 1, ...o });
describe("W3 genes", () => {
  for (const table of ["mutatedGenes", "cnaGenes", "svGenes"] as const) {
    const rows = (g: ReturnType<typeof gene>) => withheld({ [table]: [g] })[table] || [];
    test(table + ": 10 of 100 is kept, 9 and 1 are not", () => {
      assert.equal(rows(gene(10, 100)).length, 1);
      assert.equal(rows(gene(9, 100)).length, 0);
      assert.equal(rows(gene(1, 100)).length, 0);
    });
    test(table + ": a gene profiled in fewer than 10 is not listed", () => assert.equal(rows(gene(0, 6)).length, 0));
    test(table + ": altered in 97 of the 100 profiled says 3 are not", () => { for (const g of rows(gene(97, 100))) safe([g.altered], g.profiled); });
    test(table + ": 20 altered, 17 of them on a panel, says 3 are off it", () => { for (const g of rows(gene(20, 100, { alteredOnPanel: 17 }))) safe([g.alteredOnPanel ?? g.altered], g.altered); });
  }
  const chart = (states: Record<string, number>, o: Row = {}) => withheld({ geneFacets: [{ gene: "TP53", type: "MUTATION", per: "sample", total: 100, profiled: 100 - (states.notProfiled || 0),
    states: Object.entries(states).map(([state, n]) => ({ state, label: state, n })), ...o }] as never }).geneFacets?.[0];
  test("a gene chart's states, and what is left of them", () => {
    assert.deepEqual(chart({ altered: 40, unaltered: 40, notProfiled: 20 })!.states.map((s) => s.n), [40, 40, 20]);
    for (const states of [{ altered: 3, unaltered: 77, notProfiled: 20 }, { altered: 40, unaltered: 57, notProfiled: 3 }] as Record<string, number>[])
      safe((chart(states)?.states || []).map((s) => s.n), 100);
  });
  test("samples altered off every panel are not counted out", () => assert.ok(!small(chart({ altered: 40, unaltered: 60 }, { alteredUnprofiled: 2, overlap: 1 })?.alteredUnprofiled ?? 0)));
});

describe("W4 the rest of the page", () => {
  test("events, case lists and data types few have are left out", () => {
    const r = withheld({ events: [{ type: "Treatment", n: 10 }, { type: "Biopsy", n: 9 }], caseLists: [{ id: "a", name: "A", n: 50 }, { id: "b", name: "B", n: 1 }],
      dataTypes: [{ profile: "p", label: "P", alterationType: "X", n: 50 }, { profile: "q", label: "Q", alterationType: "X", n: 5 }] });
    assert.deepEqual([r.events.map((e) => e.type), r.caseLists.map((c) => c.id), r.dataTypes!.map((d) => d.profile)], [["Treatment"], ["a"], ["p"]]);
  });
  const treated = (patients: number[], totalPatients: number) => withheld({ treatments: { patients: patients.map((n, i) => ({ agent: "a" + i, n })),
    samples: patients.map((n, i) => ({ agent: "a" + i, time: "Pre" as const, n })), totalPatients, totalSamples: totalPatients } }).treatments;
  test("treatments few have are left out of both tables", () => {
    const t = treated([30, 4], 34)!;
    assert.deepEqual([t.patients.map((x) => x.n), t.samples.map((x) => x.n)], [[30], [30]]);
  });
  test("fewer than 10 treated in all is not said", () => { const t = treated([4], 4); safe([t?.totalPatients ?? 0]); safe([t?.totalSamples ?? 0]); });
  const derived = (covered: number, buckets: number[]) => withheld({ derived: [{ metric: "lines", label: "Lines", unit: "lines", note: "", covered, buckets: buckets.map((n, i) => ({ label: String(i), n })) }] }).derived!;
  test("a derived chart's buckets against the patients it covers", () => {
    for (const b of [[50, 30, 3], [50, 4, 4], [3, 3, 3, 3]]) { const [d] = derived(sum(b), b); if (d) safe(d.buckets.map((x) => x.n), d.covered); }
    assert.deepEqual(derived(6, [6]), []);
  });
  const assay = (o: Row) => withheld({ assayFacets: [{ profileType: "p", entity: "e", kind: "cat", total: 100, measured: 100, studies: ["agg_s"], ...o }] as never }).assayFacets![0];
  test("an assay chart: values, bars, and one measured in too few", () => {
    const v = assay({ values: [{ v: "a", n: 60 }, { v: "b", n: 37 }, { v: "c", n: 3 }] }), b = assay({ kind: "num", bins: [{ count: 50 }, { count: 46 }, { count: 4 }] });
    safe((v.values || []).map((x) => x.n), 100);
    safe((b.bins || []).map((x) => x.count), 100);
    const few = assay({ measured: 5, values: [{ v: "a", n: 5 }], min: 1 });
    safe([few.measured, ...(few.values || []).map((x) => x.n)]);
    assert.equal(few.min, undefined);
    assert.doesNotMatch(few.error || "", /\b5\b/);
  });
  test("a frequency table: small rows go, and an entity's values do not leave a small rest", () => {
    const [t] = withheld({ assayFreqTables: [{ profileType: "p", name: "P", unit: "patient", binary: true, total: 100, studies: ["agg_s"],
      rows: [["e1", "Yes", 60], ["e1", "No", 40], ["e2", "Yes", 97], ["e2", "No", 3]].map(([entity, value, n]) => ({ entity, name: entity, value, n })) }] as never }).assayFreqTables!;
    const of = (e: string) => t.rows.filter((r) => r.entity === e).map((r) => r.n);
    assert.deepEqual(of("e1"), [60, 40]);
    for (const n of of("e2")) safe([n]);
    if (of("e2").length) safe(of("e2"), t.total);
  });
  test("mutation types few samples have are left out", () => {
    const [t] = withheld({ mutationTypeFacets: [{ gene: "TP53", total: 100, rows: [{ type: "m", label: "M", mutations: 40, samples: 30 }, { type: "n", label: "N", mutations: 12, samples: 2 }] }] }).mutationTypeFacets!;
    assert.deepEqual(t.rows.map((r) => r.samples), [30]);
  });
  test("a violin's values with the samples holding each are not given, and it says why", () => {
    const [v] = withheld({ violinFacets: [{ categorical: "SEX", numeric: "AGE", categories: [{ category: "F", values: [{ v: 61, n: 1, sel: 1 }] }] }] }).violinFacets!;
    assert.deepEqual(v.categories.flatMap((c) => c.values), []);
    assert.ok(v.error);
  });
});

describe("W5 the selection's own size", () => {
  test("a study of 6 patients, nothing filtered, does not say 6", () => {
    const r = withheld({ totals: { patients: 6, samples: 6 }, studyBreakdown: [{ study: "agg_s", n: 6, instance: "a", instanceLabel: "a" }] });
    safe([r.totals?.patients ?? 0, r.totals?.samples ?? 0]);
    safe((r.studyBreakdown || []).map((s) => s.n));
  });
});

describe("W6 explored alone", () => {
  const OTHER = { id: "other", url: "http://other.invalid", user: "u", password: "p", db: "agg_other", label: "other" } as ChConn;
  let sent: string[] = [];
  setChTransport(async ({ query }) => { sent.push(query); return JSON.stringify({ meta: [], data: [], rows: 0 }); });
  after(() => setChTransport(null));
  beforeEach(() => { sent = []; process.env.AGGREGATE_ONLY_STUDIES = "agg_s agg_t"; delete process.env.AGGREGATE_ONLY_INSTANCES; });
  after(() => { process.env.AGGREGATE_ONLY_STUDIES = "agg_s"; delete process.env.AGGREGATE_ONLY_INSTANCES; });

  /** a study named o_* is on the other connection, the rest on the primary */
  const connOf = (study: string) => study.startsWith("o_") ? OTHER : PRIMARY;
  const guard = (studies: string[]) => assertExploredAlone(studies.map((study) => ({ study, db: connOf(study).db })));
  const explore = (studies: string[]) => buildExploreFederated({ studies, profilesByStudy: new Map(), connByStudy: new Map(studies.map((s) => [s, connOf(s)])) });

  // [the selection, the studies the refusal may name (none: answered), the whole connection held]
  const CASES: [string, string[], string[], string?][] = [
    ["before an ordinary study", ["agg_s", "open_s"], ["agg_s"]],
    ["after an ordinary study", ["open_s", "agg_s"], ["agg_s"]],
    ["last of three", ["open_s", "o_s", "agg_s"], ["agg_s"]],
    ["beside another aggregate-only study", ["agg_s", "agg_t"], ["agg_s", "agg_t"]],
    ["beside itself", ["agg_s", "agg_s"], ["agg_s"]],
    ["by its connection, after another connection's study", ["o_s", "open_s"], ["open_s"], "a"],
    ["alone", ["agg_s"], []],
    ["alone, by its connection", ["open_s"], [], "a"],
    ["ordinary studies", ["open_s", "open_t", "o_s"], []],
    ["ordinary studies of a connection not held", ["o_s", "o_t"], [], "a"],
  ];
  for (const [name, studies, held, instances] of CASES) test("W6 " + name + (held.length ? ": refused" : ": answered"), async () => {
    if (instances) { process.env.AGGREGATE_ONLY_INSTANCES = instances; process.env.AGGREGATE_ONLY_STUDIES = ""; }
    if (!held.length) {
      guard(studies);
      assert.deepEqual((await explore(studies)).studies ?? studies, studies);
      assert.ok(sent.length > 0);
      return;
    }
    const names = (e: unknown) => /aggregate-only/.test((e as Error).message) && held.some((h) => (e as Error).message.includes(h)) && !studies.some((s) => !held.includes(s) && (e as Error).message.includes(s));
    assert.throws(() => guard(studies), names);
    await assert.rejects(explore(studies), names);
    assert.deepEqual(sent, [], "refused before any statement");
  });
});
