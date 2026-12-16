// A grant's life and its administration, and the routes under it, through the routes themselves
// (app/api/**/route.ts) on the in-process Postgres and a stand-in warehouse:
//   G1, G4, G8 a granted member's answers are patient-level and go round the result cache; nobody else's change
//   G5 withdrawing a grant, removing the member or deleting the group applies to the next request
//   G6 a store that fails answers as aggregate-only; G11 and a page cannot then learn its reader's grants
//   G9 a lock never honours a grant
//   G10 only an administrator lists, grants and withdraws; each change is logged, and the log is kept
// The rule itself, case by case, is test/study-access.test.ts.
import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

process.env.CLICKHOUSE_URL = "http://primary.invalid";
process.env.CLICKHOUSE_DB = "cbioportal_a";
process.env.STUDY_ID = "open_s";
process.env.AGGREGATE_ONLY_STUDIES = "held_s held2_s";
process.env.AUTH_DEV_LOGIN = "1";
process.env.AUTH_SESSION_SECRET = "study-access-db-test-secret-0123456789ab";
process.env.ADMIN_EMAILS = "admin@access.test";
process.env.ONCOKB_PIN = "v-test";
process.env.GENOME_NEXUS_PIN = process.env.GENOME_NEXUS_GRCH38_PIN = "v-test";
for (const k of ["CLICKHOUSE2_URL", "AGGREGATE_ONLY_INSTANCES", "AGGREGATE_ONLY_MIN_COUNT", "FEDERATION_PEERS", "LOOPBACK_PEER", "CH_RUN_CACHE", "RESULT_CACHE", "VERCEL_ENV", "AUTH_OIDC_ISSUER"]) delete process.env[k];

// what exists only under Next: its cache records each entry made, and a request is always live
const module = (source: string) => "data:text/javascript," + encodeURIComponent(source);
const STUBS = { "next/cache": module("export const cacheLife = () => {}, cacheTag = () => { globalThis.__kept.push(1); };"), "next/server": module("export const connection = async () => {};") };
const kept: number[] = (globalThis as unknown as { __kept: number[] }).__kept = [];
register("./support/tsx-loader.mjs", import.meta.url);
register(module("const S = " + JSON.stringify(STUBS) + "; export const resolve = (s, c, next) => S[s] ? { url: S[s], shortCircuit: true } : next(s, c);"));

const { startPostgres, APP_ROLE } = await import("./support/postgres.ts");
const { setDatabaseForTests } = await import("../lib/db.ts");
const { setChTransport } = await import("../lib/ch.ts");
const { sessionCookie } = await import("../lib/auth.ts");
const { userForEmail } = await import("../lib/users.ts");
const { createGroup, addMember, removeMember, deleteGroup, updateGroup } = await import("../lib/groups.ts");
const { readersGrants } = await import("../lib/agent-access.ts");
const admin = await import("../app/api/admin/access/route.ts");
const studies = await import("../app/api/studies/route.ts");
const analysis = await import("../app/api/analysis/route.ts");
const patientsOf = await import("../app/api/oncoprint/patients-of/route.ts");
const lock = await import("../app/api/lock/route.ts");

type Row = Record<string, any>;
type User = { id: string; email: string };
const db = await startPostgres();
const asApp = (sql: string, params?: unknown[]) => db.transaction(async (tx) => { await tx.exec("set local role " + APP_ROLE); return tx.query(sql, params); });

const STUDIES = ["open_s", "held_s", "held2_s"];
let sent: string[] = [];
setChTransport(async ({ query: q }) => {
  sent.push(q);
  const data: Row[] = /SELECT cancer_study_identifier AS id, name FROM \w+\.cancer_study/.test(q) ? STUDIES.map((id) => ({ id, name: id }))
    : /^SELECT DISTINCT replaceOne\(patient_unique_id/.test(q) ? [{ pid: "P1" }]
    : /cancer_study/.test(q) && /patients/i.test(q) && /samples/i.test(q) ? STUDIES.map((id) => ({ id, name: id, patients: 100, samples: 100 }))
    : /AS patients/.test(q) ? [{ patients: 4, samples: 4 }]
    : /^SELECT DISTINCT pid, sid/.test(q) ? ["P1", "P2", "P3", "P4"].map((pid) => ({ pid, sid: pid + "-T" }))
    : /^SELECT count\(\) AS n/.test(q) ? [{ n: 4 }]
    : /'TP53'/.test(q) ? [{ gene: "TP53", vtype: "any", profiled: 4, altered: 3, driver: 1 }] : [];
  const meta = Object.keys(data[0] ?? {}).map((name) => ({ name, type: "String" }));
  return JSON.stringify({ meta, data: /FORMAT JSONCompact/.test(q) ? data.map((r) => Object.values(r)) : data, rows: data.length, statistics: { rows_read: 1, elapsed: 0, bytes_read: 0 } });
});
after(() => { setChTransport(null); setDatabaseForTests(null); });

let boss: User, lead: User, member: User, outsider: User;
before(async () => { [boss, lead, member, outsider] = await Promise.all(["admin", "lead", "member", "outsider"].map((n) => userForEmail(n + "@access.test"))); });

/** a request from `u`, with a JSON body when one is given */
function ask(u: User | null, body?: unknown): Request {
  const url = "http://lab.test/api/x";
  const cookie = u && sessionCookie(new Request(url), { id: u.id, email: u.email, name: null }).split(";")[0];
  return new Request(url, { headers: cookie ? { cookie } : {}, ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }) });
}
const answer = async (r: Promise<Response>) => { const res = await r; return { status: res.status, body: await res.json() as Row }; };
const change = (u: User | null, body: unknown) => answer(admin.POST(ask(u, body)));
const set = async (action: "grant" | "withdraw", study: string, group: string) => { const r = await change(boss, { action, study, group }); assert.equal(r.status, 200, r.body.error); return r.body; };
/** the patient of a sample in `study`, or why not */
const patients = (u: User | null, study = "held_s") => answer(patientsOf.POST(ask(u, { study, samples: ["P1-T"] })));
const reads = async (u: User | null, study?: string) => (await patients(u, study)).status === 200;
const newGroup = async (name: string) => { const g = await createGroup(lead.id, name); await addMember(lead.id, g.id, member.email); return g.id; };
const logged = async () => (await db.query<{ study: string; group_name: string; granted: boolean; email: string }>(
  "select l.study, l.group_name, l.granted, u.email from study_access_log l left join app_user u on u.id = l.changed_by order by l.id")).rows.map((r) => [r.granted ? "grant" : "withdraw", r.study, r.group_name, r.email]);
beforeEach(async () => {
  await db.exec("delete from study_access; delete from study_access_log");
  sent = []; kept.length = 0;
});

describe("the routes under a grant", () => {
  const doc = { study: "held_s", cohorts: { A: { all: [] } }, views: [{ kind: "compare", cohorts: ["A"], genes: ["TP53"] }] };
  beforeEach(async () => { await set("grant", "held_s", await newGroup("Readers")); });

  test("G1, G4 a member is listed the patients of the study granted, and of no other", async () => {
    assert.deepEqual(await patients(member), { status: 200, body: { patients: ["P1"] } });
    for (const [u, study] of [[member, "held2_s"], [outsider, "held_s"], [null, "held_s"]] as const) {
      const r = await patients(u, study);
      assert.equal(r.status, 400);
      assert.match(r.body.error, /not entitled to patient-level data/);
    }
  });
  test("G1, G8 an analysis gives a member the small counts and is not kept; the next reader is refused them", async () => {
    const granted = await answer(analysis.POST(ask(member, doc)));
    assert.equal(granted.body.views?.[0].rows?.[0].cells[0].any, 3, granted.body.error || JSON.stringify(granted.body.views));
    assert.equal(kept.length, 0, "the shared cache was written");
    const other = await answer(analysis.POST(ask(outsider, doc)));
    assert.ok(other.body.error || other.body.views[0].error, "a count of 3 was given");
    assert.ok(kept.length > 0, "the stand-in cache sees what goes through it");
  });
  test("G1, G4 the study list says which studies are the reader's by a grant", async () => {
    const list = async (u: User | null) => Object.fromEntries((await answer(studies.GET(ask(u)))).body.studies.map((s: Row) => [s.id, [s.access?.patientLevel, s.access?.granted]]));
    assert.deepEqual(await list(member), { open_s: [true, undefined], held_s: [true, true], held2_s: [false, undefined] });
    for (const u of [outsider, null]) assert.deepEqual(await list(u), { open_s: [true, undefined], held_s: [false, undefined], held2_s: [false, undefined] });
  });
  test("G9 a lock is refused to a member too, and no member list is asked for", async () => {
    sent = [];
    const r = await answer(lock.POST(ask(member, { doc: { ...doc, views: [] } })));
    assert.equal(r.status, 400);
    assert.match(r.body.error, /not entitled to patient-level data/);
    assert.ok(!sent.some((q) => /^SELECT DISTINCT (pid|sid) FROM/.test(q)));
  });

  describe("when the store fails", () => {
    const down = async <T>(fn: () => Promise<T>) => { setDatabaseForTests(async () => { throw new Error("connection refused"); }); try { return await fn(); } finally { setDatabaseForTests(asApp); } };
    test("G6 the study list answers, with the study held", async () => {
      const r = await down(() => answer(studies.GET(ask(member))));
      assert.equal(r.status, 200);
      assert.equal(r.body.studies.find((s: Row) => s.id === "held_s").access.patientLevel, false);
    });
    test("G11 the page's assistant is not told its reader has no grants", async () => {
      await assert.rejects(down(() => readersGrants(() => studies.GET(ask(member)))));
    });
  });
});

describe("G5 the next request after a change", () => {
  const CHANGES: Record<string, (group: string) => Promise<unknown>> = {
    "a withdrawal": (g) => set("withdraw", "held_s", g),
    "the member's removal": (g) => removeMember(lead.id, g, member.id),
    "the group's deletion": (g) => deleteGroup(lead.id, g),
  };
  for (const [what, act] of Object.entries(CHANGES)) test("G5 " + what + " closes the study, and a grant by another group would keep it", async () => {
    const group = await newGroup("One"), other = await newGroup("Two");
    await set("grant", "held_s", group);
    assert.equal(await reads(member), true);
    await set("grant", "held_s", other);
    await act(group);
    assert.equal(await reads(member), true, "the other group's grant stands");
    await set("withdraw", "held_s", other);
    assert.equal(await reads(member), false);
  });
});

describe("G10 administration", () => {
  let group: string;
  beforeEach(async () => { group = await newGroup("Breast group"); });

  test("G10 nobody but an administrator lists, grants or withdraws", async () => {
    await set("grant", "held_s", group);
    for (const u of [lead, member, null]) for (const r of [await answer(admin.GET(ask(u))), await change(u, { action: "grant", study: "held2_s", group }), await change(u, { action: "withdraw", study: "held_s", group })]) {
      assert.equal(r.status, 403);
      assert.deepEqual(Object.keys(r.body), ["error"]);
    }
    assert.deepEqual([await reads(member), await reads(member, "held2_s")], [true, false]);
  });
  test("G10 a deployment with no sign-in has no such page", async () => {
    delete process.env.AUTH_DEV_LOGIN;
    try { assert.deepEqual([(await answer(admin.GET(ask(boss)))).status, (await change(boss, { action: "grant", study: "held_s", group })).status], [404, 404]); }
    finally { process.env.AUTH_DEV_LOGIN = "1"; }
  });
  const REFUSED: [string, (g: string) => unknown, RegExp][] = [
    ["a study id that is not one", (g) => ({ action: "grant", study: "held_s'; drop table study_access; --", group: g }), /study/],
    ["no study", (g) => ({ action: "grant", group: g }), /study/],
    ["a group that does not exist", () => ({ action: "grant", study: "held_s", group: "00000000-0000-4000-8000-000000000000" }), /group/],
    ["a group that is no id", () => ({ action: "withdraw", study: "held_s", group: "Breast group" }), /group/],
    ["an unknown action", (g) => ({ action: "revoke", study: "held_s", group: g }), /grant or withdraw/],
    ["no body", () => null, /./],
  ];
  for (const [what, body, why] of REFUSED) test("G10 " + what + " is refused with a message, and changes nothing", async () => {
    const r = await change(boss, body(group));
    assert.ok(r.status >= 400 && r.status < 500, String(r.status));
    assert.match(r.body.error, why);
    assert.deepEqual([(await db.query("select 1 from study_access")).rows, await logged()], [[], []]);
  });
  test("G10 each actual change is logged with who made it and the group's name then; one that changes nothing is not", async () => {
    await set("withdraw", "held_s", group);
    await set("grant", "held_s", group);
    await set("grant", "held_s", group);
    await updateGroup(lead.id, group, { name: "Renamed" });
    await set("withdraw", "held_s", group);
    await set("withdraw", "held_s", group);
    const expected = [["grant", "held_s", "Breast group", boss.email], ["withdraw", "held_s", "Renamed", boss.email]];
    assert.deepEqual(await logged(), expected);
    const { log } = (await answer(admin.GET(ask(boss)))).body;
    assert.deepEqual(log.map((l: Row) => [l.granted ? "grant" : "withdraw", l.study, l.group, l.by]), [...expected].reverse());
  });
  test("G10 the report names each group's admins and how many are in it", async () => {
    const r = await set("grant", "held_s", group);
    const mine = { id: group, name: "Breast group", members: 2, admins: [lead.email] };
    assert.deepEqual(r.groups.find((g: Row) => g.id === group), mine);
    assert.deepEqual(r.grants.map((g: Row) => [g.study, g.group, g.by]), [["held_s", mine, boss.email]]);
    assert.deepEqual(r.studies, ["held_s", "held2_s"]);
  });
  test("G10 deleting a group takes its grants and keeps the log", async () => {
    await set("grant", "held_s", group);
    await deleteGroup(lead.id, group);
    const r = (await answer(admin.GET(ask(boss)))).body;
    assert.deepEqual(r.grants, []);
    assert.deepEqual((await db.query("select 1 from study_access")).rows, []);
    assert.deepEqual(r.log.map((l: Row) => [l.study, l.group, l.granted]), [["held_s", "Breast group", true]]);
  });
  test("G10 the app's role adds to the log and cannot change it", async () => {
    await set("grant", "held_s", group);
    for (const sql of ["delete from study_access_log", "update study_access_log set granted = false", "truncate study_access_log"]) await assert.rejects(asApp(sql), /permission denied/, sql);
    assert.equal((await logged()).length, 1);
  });
});
