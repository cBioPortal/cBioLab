// Aggregate-only studies, on a database: what test/aggregate-only.test.ts cannot show on a stand-in.
//   D1 a compiled cohort of fewer than the minimum of patients, nobody included, is refused whatever the
//      statement around it reads, in samples or patients; the minimum itself is allowed; Explore too
//   D2 identifier attributes are in no read of the clinical data or its metadata: plain, and
//      with an attribute lifted to samples; another study's are all there
//   D3 a study that is not aggregate-only answers as it did
//   D4 whole answers over the fixture study hold no count from 1 to 9, nor one a subtraction gives
//      (how many have no recorded value aside: docs/AGGREGATE-ONLY.md)
//   D5 enrichment leaves out the genes with a small count in a cohort, and no others; the counts of the
//      rest, and the script's data file, are the study's own (test/aggregate-only-views.test.ts, E1, E3)
//   D6 a lollipop's counts, for several genes and minimums, are the study's own less what H1 to H4 there withhold
//
// Reads the fixture study (test/fixtures/peer-study, 53 patients) on connection b, and writes D2's few
// rows to a scratch database there, dropped after. Runs when CLICKHOUSE2_* point at the fixture
// (`npm run peer-db` prints the lines; scripts/gate.sh sets them); skipped otherwise.
import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { exec } from "@cbiolab/clickhouse";
import type { ChConn } from "../lib/ch.ts";
import type { ExploreResult } from "../lib/types.ts";

const FIXTURE = "cbiolab_peer_fixture";
for (const k of ["CH_RUN_CACHE", "AGGREGATE_ONLY_STUDIES", "AGGREGATE_ONLY_INSTANCES", "AGGREGATE_ONLY_MIN_COUNT"]) delete process.env[k];
const { secondary, chQuery } = await import("../lib/ch.ts");
const { compileCohortDef } = await import("../lib/cohort2.ts");
const { clinicalTable, clinicalMetaTable, withSampleLevel } = await import("../lib/custom-data.ts");
const { AggregateResolver, PatientLevelResolver } = await import("../lib/federation.ts");
const { buildExplore } = await import("../lib/explore.ts");
const { enrichEventsAlteredSql, enrichEventsPanelProfiledSql, enrichEventsWesSql } = await import("../lib/federation-views.ts");
const { MUTATION_UNIT_LIST } = await import("../lib/alteration-events.ts");
const { runEnrichment } = await import("../lib/views/enrichment/run.ts");
const { methodFiles } = await import("../lib/method-data.ts");

const skip = process.env.CLICKHOUSE2_LABEL === "fixture peer" ? false : "needs the fixture study on connection b: CLICKHOUSE2_* from `npm run peer-db`";
const hold = (o: { studies?: string; instances?: string; min?: string }) => {
  for (const [k, v] of [["AGGREGATE_ONLY_STUDIES", o.studies], ["AGGREGATE_ONLY_INSTANCES", o.instances], ["AGGREGATE_ONLY_MIN_COUNT", o.min]] as const)
    if (v == null) delete process.env[k]; else process.env[k] = v;
};
let conn: ChConn;
before(() => { if (!skip) conn = secondary()!; });
beforeEach(() => hold({}));
after(() => hold({}));
const rows = async (sql: string) => (await chQuery<Record<string, unknown>>(sql, conn)).data;
const small = (n: number) => n > 0 && n < 10;
/** the fixture's patients are FX-P01 to FX-P53, and P01 to P04 have two samples each */
const patients = (n: number, from = 5) => ({ all: [{ kind: "patientList", ids: Array.from({ length: Math.max(1, n) }, (_, i) =>
  FIXTURE + ":FX-" + (n ? "P" + String(from + i).padStart(2, "0") : "NOBODY")) }] }) as never;

describe("D1 the minimum cohort", { skip }, () => {
  const compiled = (def: unknown) => compileCohortDef(def as never, { study: FIXTURE, db: conn.db });
  const READERS: Record<string, (c: string) => string> = {
    "its size": (c) => "SELECT uniqExact(pid) AS n FROM (" + c + ")",
    "its rows": (c) => "SELECT pid FROM (" + c + ")",
    "a constant, one row": (c) => "SELECT 1 AS x FROM (" + c + ") LIMIT 1",
    "a constant from no row": (c) => "SELECT 1 AS x FROM (" + c + ") WHERE pid = 'none'",
    "members of another table": (c) => "SELECT count() AS n FROM " + conn.db + ".sample_derived WHERE replaceOne(patient_unique_id, '" + FIXTURE + "_', '') IN (SELECT pid FROM (" + c + "))",
    "non-members": (c) => "SELECT count() AS n FROM " + conn.db + ".sample_derived WHERE replaceOne(patient_unique_id, '" + FIXTURE + "_', '') NOT IN (SELECT pid FROM (" + c + "))",
    "a WITH clause, its samples": (c) => "WITH c AS (" + c + ") SELECT count() AS n FROM " + conn.db + ".sample_derived WHERE replaceOne(sample_unique_id, '" + FIXTURE + "_', '') IN (SELECT sid FROM c)",
    "one half of a union": (c) => "SELECT pid FROM (" + c + ") UNION ALL SELECT 'x' AS pid",
    "the far side of a join": (c) => "SELECT count() AS n FROM (SELECT 'FX-P05' AS pid) a LEFT JOIN (" + c + ") b ON a.pid = b.pid",
    "a difference": (c) => "SELECT count() AS n FROM (SELECT 'FX-P05' AS pid, 'FX-P05-T1' AS sid EXCEPT DISTINCT " + c + ")",
  };
  for (const [name, read] of Object.entries(READERS)) test("read as " + name, async () => {
    hold({ studies: FIXTURE });
    for (const n of [0, 1, 9]) await assert.rejects(rows(read(compiled(patients(n)))), /fewer than 10 patients/, n + " patients");
    for (const n of [10, 11]) await rows(read(compiled(patients(n))));
  });
  test("patients are counted, not samples: 9 patients with 13 samples are too few", async () => {
    hold({ studies: FIXTURE });
    await assert.rejects(rows(READERS["its size"](compiled(patients(9, 1)))), /fewer than 10 patients/);
  });
  test("however the cohort is written: no definition, a filter, its negation, nobody", async () => {
    hold({ instances: "b", min: "54" });
    for (const def of [null, { all: [] }]) await assert.rejects(rows(READERS["its size"](compiled(def))), /fewer than 54 patients/);
    hold({ instances: "b", min: "53" });
    for (const def of [null, { all: [] }]) assert.equal(Number((await rows(READERS["its size"](compiled(def))))[0].n), 53);
    hold({ instances: "b" });
    const sex = (value: string) => ({ kind: "clinical", attribute: "SEX", op: "=", value });
    await assert.rejects(rows(READERS["its size"](compiled({ all: [sex("no such value")] }))), /fewer than 10 patients/);
    await assert.rejects(rows(READERS["its size"](compiled({ all: [sex("Female"), { not: sex("Female") }] }))), /fewer than 10 patients/);
    assert.ok(Number((await rows(READERS["its size"](compiled({ all: [sex("Female")] }))))[0].n) >= 10);
  });
  test("an allowed cohort is the same rows; another study's has no minimum", async () => {
    const sorted = async () => (await rows("SELECT pid, sid FROM (" + compiled(patients(12, 1)) + ") ORDER BY pid, sid"));
    const free = await sorted();
    hold({ studies: FIXTURE });
    assert.deepEqual(await sorted(), free);
    hold({ studies: "another_study" });
    assert.equal(Number((await rows(READERS["its size"](compiled(patients(1)))))[0].n), 1);
  });
  test("Explore refuses a selection of 9 and answers one of 10; so do a resolver's counts", async () => {
    hold({ studies: FIXTURE });
    await assert.rejects(buildExplore({ study: FIXTURE, conn, draft: patients(9) }), /fewer than 10 patients/);
    assert.equal((await buildExplore({ study: FIXTURE, conn, draft: patients(10) })).draftCount, 10);
    const r = new AggregateResolver(FIXTURE, {}, { id: "b", mode: "aggregate-only", label: "b", conn });
    const tp53 = (gene: string) => ({ all: [{ kind: "oql", q: gene + ": MUT" }] }) as never;
    assert.equal(await r.count(tp53("TP53")), 17);
    await assert.rejects(r.count(tp53("STK11")), /fewer than 10 patients/, "9 patients");
    await assert.rejects(r.geneCounts(tp53("STK11"), ["TP53"]), /fewer than 10 patients/);
  });
  test("a filter of several parts, each allowed, that together select too few is refused in Explore", async () => {
    // three filter groups: enough for Explore's single scan, which would combine the parts itself
    const clause = (attribute: string, value: string) => ({ kind: "clinical", attribute, op: "=", value });
    const parts = [clause("SEX", "Female"), clause("OS_STATUS", "1:DECEASED"), { kind: "oql", q: "TP53: MUT" }];
    const run = (all: unknown[]) => buildExplore({ study: FIXTURE, conn, draft: { all } as never });
    assert.ok(small((await run(parts)).draftCount!), "the fixture has 1 to 9 of them");
    hold({ studies: FIXTURE });
    for (const p of parts) assert.ok((await run([p])).draftCount! >= 10);
    await assert.rejects(run(parts), /fewer than 10 patients/);
  });
});

const SCRATCH = "cbiolab_aggregate_only_" + process.pid + "_" + Date.now();
const HIDDEN = ["OTHER_PATIENT_ID", "PATIENT_DISPLAY_NAME", "PATHOLOGY_REPORT_FILE_NAME", "PATHOLOGY_REPORT_UUID", "SAMPLE_NAME", "MRN", "Other_Patient_Id"];
const SHOWN = ["SAMPLE_TYPE_ID", "PROJECT_ID", "CENTER_ID", "SEX", "CANCER_TYPE", "OS_MONTHS", "VALID_STATUS"];
describe("D2 identifier attributes", { skip }, () => {
  before(async () => {
    if (skip) return;
    const [marker] = await rows("SELECT count() AS n FROM system.tables WHERE database = '" + conn.db + "' AND name = 'cbiolab_peer_fixture'");
    assert.equal(Number(marker.n), 1, "connection b is not the fixture peer: refusing to write there");
    await exec(conn, "CREATE DATABASE " + SCRATCH);
    for (const t of ["clinical_data_derived", "clinical_attribute_meta", "cancer_study", "sample_derived"]) await exec(conn, `CREATE TABLE ${SCRATCH}.${t} AS ${conn.db}.${t}`);
    const studies = ["held_s", "open_s"], names = [...HIDDEN, ...SHOWN];
    const values = (l: (string | number)[][]) => l.map((r) => "(" + r.map((x) => typeof x === "number" ? x : "'" + x + "'").join(", ") + ")").join(", ");
    await exec(conn, `INSERT INTO ${SCRATCH}.cancer_study (cancer_study_id, cancer_study_identifier) VALUES ` + values(studies.map((s, i) => [i + 1, s])));
    await exec(conn, `INSERT INTO ${SCRATCH}.sample_derived (sample_unique_id, patient_unique_id, cancer_study_identifier) VALUES ` + values(studies.map((s) => [s + "_S1", s + "_P1", s])));
    await exec(conn, `INSERT INTO ${SCRATCH}.clinical_attribute_meta (attr_id, datatype, cancer_study_id) VALUES ` + values(studies.flatMap((_, i) => names.map((a) => [a, "STRING", i + 1]))));
    await exec(conn, `INSERT INTO ${SCRATCH}.clinical_data_derived (sample_unique_id, patient_unique_id, attribute_name, attribute_value, cancer_study_identifier, type) VALUES ` +
      values(studies.flatMap((s) => names.flatMap((a) => [["", s + "_P1", a, "v", s, "patient"], [s + "_S1", s + "_P1", a, "v", s, "sample"]]))));
  });
  after(async () => { if (!skip) await exec(conn, "DROP DATABASE IF EXISTS " + SCRATCH); });

  const data = async (attrs: string[] | "all", study: string) =>
    (await rows("SELECT DISTINCT attribute_name AS a FROM " + clinicalTable(SCRATCH, attrs) + " WHERE cancer_study_identifier = '" + study + "'")).map((r) => String(r.a)).sort();
  const meta = async (id: number) => (await rows("SELECT attr_id AS a FROM " + clinicalMetaTable(SCRATCH) + " WHERE cancer_study_id = " + id)).map((r) => String(r.a)).sort();
  const all = [...HIDDEN, ...SHOWN].sort(), shown = [...SHOWN].sort();
  test("are not among the named study's, and are all among the other study's of the same database", async () => {
    hold({ studies: "held_s" });
    assert.deepEqual([await data("all", "held_s"), await data(HIDDEN, "held_s"), await meta(1)], [shown, shown, shown]);
    assert.deepEqual([await data("all", "open_s"), await meta(2)], [all, all]);
  });
  test("nor when an attribute is lifted to its patient's samples", async () => {
    hold({ studies: "held_s" });
    await withSampleLevel(["MRN", "SEX"], async () => {
      assert.deepEqual(await data("all", "held_s"), shown);
      assert.deepEqual(await data("all", "open_s"), all);
    });
  });
  test("every row is there again without the setting, or with another study's", async () => {
    for (const studies of [undefined, "another_study"]) {
      hold({ studies });
      assert.deepEqual([await data("all", "held_s"), await meta(1)], [all, all]);
    }
  });
});

/** the answer without its timing, each of its lists in one order: rows tied on their count come in any */
const strip = (r: ExploreResult) => Object.fromEntries(Object.entries(r).filter(([k]) => k !== "stats")
  .map(([k, v]) => [k, Array.isArray(v) ? [...(v as unknown[])].sort((a, b) => JSON.stringify(a) < JSON.stringify(b) ? -1 : 1) : v])) as unknown as ExploreResult;
const explore = (draft?: unknown) => buildExplore({ study: FIXTURE, conn, draft: draft as never, geneCharts: ["TP53", "STK11", "EGFR"], derived: [{ metric: "followupMonths" }, { metric: "alteredGenes" }, { metric: "lines", eventType: "Treatment" }] });
const DRAFTS: [string, unknown][] = [["the whole study", undefined], ["women", { all: [{ kind: "clinical", attribute: "SEX", op: "=", value: "Female" }] }], ["KRAS-mutant", { all: [{ kind: "oql", q: "KRAS: MUT" }] }]];

describe("D3 a study that is not aggregate-only", { skip }, () => {
  for (const [name, draft] of DRAFTS) test("Explore answers as it did: " + name, async () => {
    const free = strip(await explore(draft));
    hold({ studies: "another_study" });
    assert.deepEqual(strip(await explore(draft)), free);
    assert.ok(free.events.length && free.clinical.length && free.mutatedGenes!.some((g) => small(g.altered)), "the fixture has small counts to withhold, so this says something");
  });
});

/** every count in an Explore answer, and every [total, what is listed of it], each with where it is */
function counts(r: ExploreResult): { listed: [string, number][]; rests: [string, number][] } {
  const listed: [string, number][] = [], rests: [string, number][] = [];
  const size = { patient: r.totals!.patients, sample: r.totals!.samples };
  const of = (where: string, l: number[], total?: number) => { for (const n of l) listed.push([where, n]); if (total != null && l.length) rests.push([where, total - l.reduce((a, b) => a + b, 0)]); };
  for (const f of r.clinical) {
    const base = f.disjunctive ? undefined : size[f.per];
    of(f.attribute + " patients", [f.patients]);
    if (f.kind === "cat") of(f.attribute + " values", [...f.values.map((v) => v.n), ...(f.na ? [f.na] : [])], base);
    else of(f.attribute + " bars", [...(f.bins || []).map((b) => b.count), ...(f.naCount ? [f.naCount] : [])], base);
  }
  for (const e of r.events) of("event " + e.type, [e.n]);
  for (const c of r.caseLists) of("case list " + c.id, [c.n]);
  for (const d of r.dataTypes || []) of("data type " + d.profile, [d.n]);
  for (const d of r.derived || []) of("derived " + d.metric, d.buckets.map((b) => b.n), d.covered);
  for (const g of r.geneFacets || []) { of("chart " + g.gene + " " + g.type, g.states.map((s) => s.n), g.total); of("chart profiled " + g.gene + " " + g.type, [g.profiled]); }
  for (const t of ["mutatedGenes", "cnaGenes", "svGenes"] as const) for (const g of r[t] || []) { of(t + " " + g.gene, [g.alteredOnPanel ?? g.altered], g.profiled); of(t + " off-panel " + g.gene, [g.alteredOnPanel ?? g.altered], g.altered); }
  return { listed, rests };
}
describe("D4 whole answers over the study held in aggregate", { skip }, () => {
  for (const [name, draft] of DRAFTS) {
    test("Explore lists no count from 1 to 9: " + name, async () => {
      hold({ studies: FIXTURE });
      const r = await explore(draft);
      assert.equal(r.withheld, 10);
      assert.deepEqual(counts(r).listed.filter(([, n]) => small(n)), []);
      assert.ok(counts(r).listed.length > 10, "and still answers");
    });
    test("nor lets one be had by subtraction: " + name, async () => {
      hold({ studies: FIXTURE });
      assert.deepEqual(counts(await explore(draft)).rests.filter(([, n]) => small(n)), []);
    });
  }
  test("a resolver's clinical distributions, over every attribute the study has", async () => {
    hold({ studies: FIXTURE });
    const r = new AggregateResolver(FIXTURE, {}, { id: "b", mode: "aggregate-only", label: "b", conn });
    const attrs = ["CANCER_TYPE", "CANCER_TYPE_DETAILED", "DEAD", "FLAG_BOOL", "ONCOTREE_CODE", "OS_STATUS", "PATIENT_FLAG", "SAMPLE_COUNT", "SAMPLE_TYPE", "SEX", "SITE_LABEL", "SMOKING_HISTORY", "TUMOR_GRADE"];
    const sum = (l: { n: number }[] = []) => l.reduce((t, v) => t + v.n, 0);
    const held = await r.attributeStats(null, attrs);
    hold({});
    const all = new Map((await new PatientLevelResolver(FIXTURE, {}, { id: "b", mode: "patient-level", label: "b", conn }).attributeStats(null, attrs)).map((s) => [s.attribute, sum(s.values)]));
    for (const s of held) {
      const n = (s.values || []).map((v) => v.n), rest = all.get(s.attribute)! - sum(s.values);
      assert.deepEqual(n.filter(small), [], s.attribute);
      assert.ok(!n.length || !small(rest), s.attribute + ": " + rest + " with a value are not listed");
    }
  });
});

const heldResolver = () => new AggregateResolver(FIXTURE, { oncokbPin: "fixture" }, { id: "b", mode: "aggregate-only", label: "b", conn });
const openResolver = () => new PatientLevelResolver(FIXTURE, { oncokbPin: "fixture" }, { id: "b", mode: "patient-level", label: "b", conn });
const isSmall = (n: number, m: number) => n > 0 && n < m;

describe("D5 enrichment over the study held in aggregate", { skip }, () => {
  const sex = (value: string) => ({ all: [{ kind: "clinical", attribute: "SEX", op: "=", value }] });
  const kras = { kind: "oql", q: "KRAS: MUT" };
  const PAIRS: [string, Record<string, unknown>][] = [["women and men", { A: sex("Female"), B: sex("Male") }], ["KRAS-mutant and not", { A: { all: [kras] }, B: { all: [{ not: kras }] } }]];
  /** samples altered in, and profiled for, each gene of a cohort, counted with nothing held */
  const truth = async (def: unknown) => {
    const r = openResolver(), d = def as never;
    const altered = new Map((await r.viewAggregate("t:altered", d, (c, s, db) => enrichEventsAlteredSql(c, s, db, MUTATION_UNIT_LIST, "fixture", false))).map((x) => [String(x.gene), Number(x.altered)]));
    const panel = new Map((await r.viewAggregate("t:panels", d, (c, s, db) => enrichEventsPanelProfiledSql(c, s, db, MUTATION_UNIT_LIST))).map((x) => [String(x.gene), Number(x.profiled)]));
    const wes = Number((await r.viewAggregate("t:wes", d, (c, s, db) => enrichEventsWesSql(c, s, db, MUTATION_UNIT_LIST)))[0]?.n || 0);
    return { genes: [...altered.keys()], of: (g: string) => [altered.get(g) || 0, (panel.get(g) || 0) + wes] };
  };
  const run = async (cohorts: Record<string, unknown>) => {
    const r = heldResolver(), vNames = Object.keys(cohorts);
    const participation = { studies: [{ study: FIXTURE, mode: "aggregate-only", instance: "b" }], requiresPatientLevel: false, aggregateOnly: [FIXTURE] };
    const v = await runEnrichment({ kind: "enrichment", alteration: "mutation", minAltered: 1 } as never, {
      doc: { study: FIXTURE, cohorts, views: [] }, vNames, vStudies: [FIXTURE], resolvers: { [FIXTURE]: r }, pin: "fixture",
      cohorts: Object.fromEntries(vNames.map((n) => [n, { studies: [FIXTURE], count: 20, samples: 20, text: "", perStudy: {} }])),
      participationFor: () => participation, studyProfiles: async () => ({ profiles: [], gaProfiles: [] }),
    } as never);
    return { ...v, queries: r.queries.map((q) => ({ ...q, study: FIXTURE })) } as unknown as Parameters<typeof methodFiles>[0] & { enrichment?: { tested: number; withheld?: number; rows: { gene: string; cells: { altered: number; profiled: number }[] }[] } };
  };
  for (const [name, cohorts] of PAIRS) for (const m of [2, 3, 5]) test(name + ", a minimum of " + m, async () => {
    const [a, b] = [await truth(cohorts.A), await truth(cohorts.B)];
    const genes = [...new Set([...a.genes, ...b.genes])];
    const out = genes.filter((g) => [a.of(g), b.of(g)].some(([alt, prof]) => [alt, prof, prof - alt].some((n) => isSmall(n, m))));
    const kept = Object.fromEntries(genes.filter((g) => !out.includes(g) && a.of(g)[1] && b.of(g)[1]).map((g) => [g, [a.of(g), b.of(g)]]));
    assert.ok(out.length && Object.keys(kept).length, "the fixture has genes of both sorts");
    hold({ studies: FIXTURE, min: String(m) });
    const v = await run(cohorts), e = v.enrichment!;
    assert.deepEqual(Object.fromEntries(e.rows.map((g) => [g.gene, g.cells.map((c) => [c.altered, c.profiled])])), kept);
    assert.deepEqual([e.withheld, e.tested], [out.length, Object.keys(kept).length]);
    const csv = (await methodFiles(v)).files["enrichment_counts.csv"].trim().split("\n").slice(1).map((l) => l.split(","));
    for (const g of out) assert.ok(!csv.some((r) => r[1] === g), g + " is in the script's data");
    for (const [i, c] of ["A", "B"].entries()) for (const [g, cells] of Object.entries(kept)) assert.deepEqual(csv.filter((r) => r[0] === c && r[1] === g).map((r) => [Number(r[2]), Number(r[3])]), [cells[i]], c + " " + g);
  });
});

describe("D6 a lollipop over the study held in aggregate", { skip }, () => {
  const GENES = ["KRAS", "TP53", "EGFR", "PTEN", "STK11", "SMARCA4", "ATM", "BRCA1", "ALK"];
  const sum = (l: number[]) => l.reduce((a, b) => a + b, 0);
  const seen = { refused: 0, given: 0, popped: 0, noRate: 0 };
  for (const gene of GENES) test(gene, async () => {
    const free = await openResolver().lollipopCounts(null, [gene], 1);
    const t = free.totals.find((x) => x.gene === gene);
    for (const m of [2, 3, 4, 5, 6, 8, 10]) {
      const at = gene + ", a minimum of " + m + ": ";
      hold({ studies: FIXTURE, min: String(m) });
      const refuse = !!t && [t.patients, free.cohortPatients! - t.patients, t.somaticSamples, free.cohortSamples - t.somaticSamples,
        t.patients - t.somaticSamples, ...free.changes.filter((c) => c.n >= m).map((c) => t.patients - c.n)].some((n) => isSmall(n, m));
      if (refuse) { seen.refused++; await assert.rejects(heldResolver().lollipopCounts(null, [gene], 1), new RegExp(gene + ".*fewer than " + m + "\\b"), at + "refused"); continue; }
      const r = await heldResolver().lollipopCounts(null, [gene], 1);
      assert.equal(r.minCount, m);
      if (!t) { assert.deepEqual([r.changes, r.types, r.totals], [[], [], []]); continue; }
      // the codons of changes enough patients carry, commonest first; the rarest go while the rest is small
      const key = (c: { pos: number | null; change: string; n: number }) => c.pos + " " + c.change + " " + c.n;
      const enough = free.changes.filter((c) => c.n >= m), codons = [...new Set(enough.map((c) => c.pos))];
      const size = (p: number | null) => sum(enough.filter((c) => c.pos === p).map((c) => c.n));
      const left = [...new Set(r.changes.map((c) => c.pos))], gone = codons.filter((p) => !left.includes(p));
      assert.deepEqual(r.changes.map(key).sort(), enough.filter((c) => left.includes(c.pos)).map(key).sort(), at + "whole codons, with the study's counts");
      const rest = t.pairs - sum(r.changes.map((c) => c.n));
      assert.ok(!isSmall(rest, m), at + rest + " pairs are left out");
      if (gone.length) {
        seen.popped++;
        assert.ok(Math.max(...gone.map(size)) <= Math.min(...left.map(size), Infinity), at + "the rarest codons go");
        assert.ok(isSmall(rest - Math.max(...gone.map(size)), m), at + "and no more of them than it takes");
      }
      const fusion = (x: { mtype: string }) => /^fusion$/i.test(x.mtype);
      for (const x of r.types) assert.ok(!isSmall(x.rows, m), at + x.pos + " " + x.mtype + " " + x.rows);
      for (const p of left) assert.equal(sum(r.types.filter((x) => x.pos === p && !fusion(x)).map((x) => x.rows)), sum(r.changes.filter((c) => c.pos === p).map((c) => c.rows)), at + "codon " + p + "'s rows total");
      assert.ok(r.types.filter((x) => !fusion(x)).every((x) => left.includes(x.pos)), at + "types of a codon left out");
      const rate = [t.germlineSamples!, free.germlineCohortSamples!, free.germlineCohortSamples! - t.germlineSamples!].some((n) => isSmall(n, m));
      if (rate) seen.noRate++;
      assert.equal(r.totals[0].germlineSamples, rate ? undefined : t.germlineSamples, at + "germline samples");
      seen.given++;
    }
  });
  test("every rule was met by some gene of the fixture (but H2's, which only a refused gene meets: aggregate-only-views.test.ts)", () => {
    for (const [rule, n] of Object.entries(seen)) assert.ok(n > 0, rule + ": " + JSON.stringify(seen));
  });
});
