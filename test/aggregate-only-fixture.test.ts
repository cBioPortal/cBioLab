// Aggregate-only studies, on a database: what test/aggregate-only.test.ts cannot show on a stand-in.
//   D1 a compiled cohort of fewer than the minimum of patients, nobody included, is refused whatever the
//      statement around it reads, in samples or patients; the minimum itself is allowed; Explore too
//   D2 identifier attributes are in no read of the clinical data or its metadata: plain, and
//      with an attribute lifted to samples; another study's are all there
//   D3 a study that is not aggregate-only answers as it did
//   D4 whole answers over the fixture study hold no count from 1 to 9, nor one a subtraction gives
//      (how many have no recorded value aside: docs/DATA-BOUNDARY.md)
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
