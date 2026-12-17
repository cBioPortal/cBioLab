// A group's access to aggregate-only studies (lib/study-access*.ts, lib/agent-access.ts). Expected
// values come from the rule, not from the code:
//   G1 a signed-in member of a granted group gets the study as an ordinary one
//   G2 nobody else does: not signed in, not in the group, disabled, a forged or expired cookie
//   G3 a grant is for its study alone, on the same database and in the same request
//   G4 it applies where the body names the study, or names none and the study is the default one
//   G6 grants that cannot be read answer as aggregate-only
//   G7 access never outlives its request, nor reaches one beside it
//   G8 an answer under a grant neither reads nor writes the shared result cache
//   G9 the routes that honour a grant are the ones listed here
//   G11 a page's assistant tools refuse while a granted study is in play
// What a grant's life does to it (G5), its administration (G10) and the routes themselves are
// test/study-access.db-test.ts; the page's note (G12) is test/aggregate-only-notices.test.ts.
//
// Grants are in the in-process Postgres; the warehouse is a stand-in (setChTransport), but for the
// clinical tables' SQL, which the Postgres runs, with ClickHouse's functions it lacks defined there.
import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { readFileSync, globSync } from "node:fs";

process.env.CLICKHOUSE_URL = "http://primary.invalid";
process.env.CLICKHOUSE_DB = "cbio_a";
process.env.CLICKHOUSE2_URL = "http://secondary.invalid";
process.env.CLICKHOUSE2_DB = "cbio_b";
process.env.STUDY_ID = "default_s";
process.env.AUTH_DEV_LOGIN = "1";
process.env.AUTH_SESSION_SECRET = "study-access-test-secret-0123456789abcdef";
process.env.ONCOKB_PIN = "v-test";
for (const k of ["FEDERATION_PEERS", "LOOPBACK_PEER", "CH_RUN_CACHE", "RESULT_CACHE", "STUDY_DENY", "STUDY_ALLOW", "VERCEL_ENV", "AUTH_OIDC_ISSUER", "AGGREGATE_ONLY_MIN_COUNT"]) delete process.env[k];
// held by name on a, and the whole of b
const HELD = { AGGREGATE_ONLY_STUDIES: "held_s held2_s default_s", AGGREGATE_ONLY_INSTANCES: "b" };
Object.assign(process.env, HELD);

register("./support/tsx-loader.mjs", import.meta.url);
const module = (source: string) => "data:text/javascript," + encodeURIComponent(source);
// next/cache exists only under Next; the header's tool menu is drawn as nothing, so a page's tools install without a DOM
const STUBS = { "next/cache": module("export const cacheLife = () => {}, cacheTag = () => {};"), "./AgentToolsMenu.tsx": module("export const AgentToolsMenu = () => null;") };
register(module("const S = " + JSON.stringify(STUBS) + "; export const resolve = (s, c, next) => S[s] ? { url: S[s], shortCircuit: true } : next(s, c);"));

const { startPostgres } = await import("./support/postgres.ts");
const { setDatabaseForTests } = await import("../lib/db.ts");
const { setChTransport } = await import("../lib/ch.ts");
const { sessionCookie } = await import("../lib/auth.ts");
const { userForEmail } = await import("../lib/users.ts");
const { createGroup, addMember } = await import("../lib/groups.ts");
const { instanceForStudy, resolverFor, PatientLevelResolver, AggregateResolver } = await import("../lib/federation.ts");
const { compileCohortDef } = await import("../lib/cohort2.ts");
const { clinicalTable, clinicalMetaTable, withSampleLevel } = await import("../lib/custom-data.ts");
const { runAnalysis } = await import("../lib/analysis.ts");
const { withholdExplore } = await import("../lib/explore-withhold.ts");
const { throughCache, pack } = await import("../lib/next-cache.ts");
const access = await import("../lib/study-access.ts");
const { withReaderAccess, setAccess, ALL_STUDIES } = await import("../lib/study-access-store.ts");
const { withoutGrantedStudies } = await import("../lib/agent-access.ts");

type Row = Record<string, any>;
const db = await startPostgres();
const asApp = (sql: string, params?: unknown[]) => db.transaction(async (tx) => { await tx.exec("set local role cohort_lab_app"); return tx.query(sql, params); });

const ON: Record<string, string[]> = { cbio_a: ["held_s", "held2_s", "default_s", "open_s"], cbio_b: ["b1_s", "b2_s"] };
let sent: string[] = [];
const nothing = (_q: string): Row[] => [];
let answer = nothing;
setChTransport(async ({ query }) => {
  sent.push(query);
  const routed = /SELECT cancer_study_identifier AS id, name FROM (\w+)\.cancer_study/.exec(query);
  const data = routed ? ON[routed[1]].map((id) => ({ id, name: id })) : answer(query);
  return JSON.stringify({ meta: [], data, rows: data.length, statistics: { rows_read: 1, elapsed: 0, bytes_read: 0 } });
});
after(() => { setChTransport(null); setDatabaseForTests(null); });
beforeEach(() => { sent = []; answer = nothing; });

type User = { id: string; email: string };
let lead: User, member: User, outsider: User, disabled: User, elsewhere: User;
let group: string;
before(async () => {
  [lead, member, outsider, disabled, elsewhere] = await Promise.all(["lead", "member", "outsider", "disabled", "elsewhere"].map((n) => userForEmail(n + "@access.test")));
  group = (await createGroup(lead.id, "Granted")).id;
  await addMember(lead.id, group, member.email);
  await addMember(lead.id, group, disabled.email);
  await db.query("update app_user set disabled_at = now() where id = $1", [disabled.id]);
  for (const s of ["held_s", "default_s", "b1_s"]) await setAccess(s, group, true, lead.id);
  await setAccess("held2_s", (await createGroup(elsewhere.id, "Another")).id, true, elsewhere.id);
});

const URL_ = "http://lab.test/api/analysis";
const cookieOf = (u: User) => sessionCookie(new Request(URL_), { id: u.id, email: u.email, name: null }).split(";")[0];
const withCookie = (cookie: string | null) => new Request(URL_, cookie ? { headers: { cookie } } : undefined);
const from = (u: User | null) => withCookie(u && cookieOf(u));
const mode = async (study: string) => (await instanceForStudy(study)).mode;
/** which of these studies a request with this body reads at patient level */
const openTo = (req: Request, uses: unknown, studies = ["held_s", "held2_s", "default_s", "b1_s", "b2_s"]) =>
  withReaderAccess(req, uses, async () => (await Promise.all(studies.map(async (s) => await mode(s) === "patient-level" ? [s] : []))).flat());

describe("G1 a member of a granted group", () => {
  for (const [study, how] of [["held_s", "held by name"], ["b1_s", "on a connection held whole"]]) test("G1 reads a study " + how + " as patient-level, by the group's access", () =>
    withReaderAccess(from(member), { study }, async () => {
      const inst = await instanceForStudy(study);
      assert.deepEqual([inst.mode, inst.granted], ["patient-level", true]);
      assert.match(inst.label, /group.*access/);
      assert.doesNotMatch(inst.label, /aggregate-only/);
      assert.ok(await resolverFor(study, {}) instanceof PatientLevelResolver);
    }));
  test("G1 an ordinary study is not said to be by a group's access", () => withReaderAccess(from(member), { study: "open_s" }, async () => {
    const inst = await instanceForStudy("open_s");
    assert.deepEqual([inst.mode, "granted" in inst], ["patient-level", false]);
  }));
  test("G1 gets the statements and the small counts of a study nothing holds, and Explore's answer whole", async () => {
    answer = (q) => /^SELECT DISTINCT pid, sid/.test(q) ? ["P1", "P2", "P3", "P4"].map((pid) => ({ pid, sid: pid + "-T" })) : /'TP53'/.test(q) ? [{ gene: "TP53", vtype: "any", profiled: 4, altered: 3, driver: 1 }] : [];
    const doc = { study: "held_s", cohorts: { A: { all: [{ kind: "clinical", attribute: "SEX", op: "=", value: "Female" }] } }, views: [{ kind: "compare", cohorts: ["A"], genes: ["TP53"] }] };
    const run = async () => { sent = []; const r = await runAnalysis(doc as never); return { n: r.cohorts.A.count, views: (r.views[0] as Row).rows, error: r.views[0].error, sent: sent.filter((q) => /cbio_a\.(?!cancer_study\b)/.test(q)) }; };
    const explored = { totals: { patients: 4, samples: 4 }, clinical: [], events: [{ type: "Surgery", n: 2 }], caseLists: [] } as never;
    const granted = await withReaderAccess(from(member), doc, async () => {
      assert.equal(withholdExplore(explored, [{ study: "held_s", db: "cbio_a" }]), explored);
      await run();   // what is asked once per process is asked here
      return run();
    });
    assert.deepEqual([granted.n, granted.views[0].cells[0].any], [4, 3]);
    assert.equal(granted.error, undefined);
    process.env.AGGREGATE_ONLY_STUDIES = "held2_s default_s";
    try { assert.deepEqual(granted, await run()); } finally { Object.assign(process.env, HELD); }
  });
  test("G1 filters by an identifier attribute, which is refused to others", async () => {
    const clause = () => compileCohortDef({ all: [{ kind: "clinical", attribute: "OTHER_PATIENT_ID", op: "=", value: "x" }] } as never, { study: "held_s", db: "cbio_a" });
    assert.match(await withReaderAccess(from(member), { study: "held_s" }, async () => clause()), /OTHER_PATIENT_ID/);
    await assert.rejects(withReaderAccess(from(outsider), { study: "held_s" }, async () => clause()), /OTHER_PATIENT_ID/);
  });
});

describe("G2 everyone else", () => {
  const body = { study: "held_s" };
  const READERS: Record<string, () => Request> = {
    "not signed in": () => from(null),
    "signed in, in no granted group": () => from(outsider),
    "in a group granted another study": () => from(elsewhere),
    "a disabled member": () => from(disabled),
    "a member's session under another signature": () => withCookie(cookieOf(member).slice(0, -4) + "AAAA"),
    "another's session naming a member": () => {
      const [head, mac] = cookieOf(outsider).split(".");
      const claims = JSON.parse(Buffer.from(head.split("=")[1], "base64url").toString());
      return withCookie("cl_session=" + Buffer.from(JSON.stringify({ ...claims, u: member.id })).toString("base64url") + "." + mac);
    },
    "a member's expired session": () => {
      const now = Date.now;
      Date.now = () => now() - 365 * 86400_000;
      try { return from(member); } finally { Date.now = now; }
    },
  };
  for (const [who, req] of Object.entries(READERS)) test("G2 " + who + " gets aggregates", async () => {
    assert.deepEqual(await openTo(req(), body, ["held_s"]), []);
    await withReaderAccess(req(), body, async () => {
      const inst = await instanceForStudy("held_s");
      assert.match(inst.label, /\(aggregate-only\)$/);
      assert.equal("granted" in inst, false);
      assert.ok(await resolverFor("held_s", {}) instanceof AggregateResolver);
      assert.match(compileCohortDef({ all: [] }, { study: "held_s", db: "cbio_a" }), /throwIf/);
    });
  });
});

describe("G3 a grant is for its study alone", () => {
  test("G3 other held studies named in the same request stay held", async () => {
    assert.deepEqual(await openTo(from(member), { studies: ["held_s", "held2_s", "b1_s", "b2_s"] }), ["held_s", "b1_s"]);
  });

  describe("the clinical tables, run", () => {
    before(async () => {
      await db.exec(`create function match(text, text) returns boolean language sql as 'select $1 ~ $2';
        create function lowerUTF8(text) returns text language sql as 'select lower($1)';
        create function trimBoth(text) returns text language sql as 'select btrim($1)';
        ` + Object.entries(ON).map(([d, studies]) => `create schema ${d};
        create table ${d}.clinical_data_derived (internal_id int, sample_unique_id text, patient_unique_id text, attribute_name text, attribute_value text, cancer_study_identifier text, type text);
        create table ${d}.sample_derived (sample_unique_id text, patient_unique_id text, cancer_study_identifier text);
        create table ${d}.cancer_study (cancer_study_id int, cancer_study_identifier text);
        create table ${d}.clinical_attribute_meta (attr_id text, cancer_study_id int);
        ` + studies.map((s, i) => `insert into ${d}.cancer_study values (${i}, '${s}');
          insert into ${d}.sample_derived values ('${s}_S', '${s}_P', '${s}');
          insert into ${d}.clinical_data_derived values (1, '', '${s}_P', 'SEX', 'Female', '${s}', 'patient'), (1, '', '${s}_P', 'MRN', '123', '${s}', 'patient');
          insert into ${d}.clinical_attribute_meta values ('SEX', ${i}), ('MRN', ${i});`).join("\n")).join("\n"));
    });
    /** the studies whose MRN is read, having checked that every study's SEX is */
    const read = async (table: string, d: string, meta = false) => {
      const rows = (await db.query<{ study: string; a: string }>(meta
        ? `select cs.cancer_study_identifier as study, t.attr_id as a from ${table} t join ${d}.cancer_study cs on cs.cancer_study_id = t.cancer_study_id`
        : `select t.cancer_study_identifier as study, t.attribute_name as a from ${table} t`)).rows;
      const having = (a: string) => [...new Set(rows.filter((r) => r.a === a).map((r) => r.study))].sort();
      assert.deepEqual(having("SEX"), [...ON[d]].sort());
      return having("MRN");
    };
    const CASES: [string, boolean, string, string, string[]][] = [
      ["no one's grant, on a", false, "held_s", "cbio_a", ["open_s"]],
      ["a grant on a", true, "held_s", "cbio_a", ["held_s", "open_s"]],
      ["no one's grant, on b", false, "b1_s", "cbio_b", []],
      ["a grant on b, held whole", true, "b1_s", "cbio_b", ["b1_s"]],
      ["a grant on the other database", true, "held_s", "cbio_b", []],
    ];
    for (const [name, granted, study, d, expected] of CASES) test("G3 identifier attributes read under " + name + ": " + (expected.join(", ") || "none"), () =>
      withReaderAccess(from(granted ? member : null), { study }, async () => {
        assert.deepEqual(await read(clinicalTable(d, "all"), d), expected);
        assert.deepEqual(await read(clinicalMetaTable(d), d, true), expected);
        await withSampleLevel(["SEX", "MRN"], async () => assert.deepEqual(await read(clinicalTable(d, "all"), d), expected, "read per sample"));
      }));
  });
});

describe("G4 what a request names", () => {
  const CASES: [string, unknown, string[]][] = [
    ["the study", { study: "held_s", cohorts: {} }, ["held_s"]],
    ["the study of one cohort", { study: "open_s", cohorts: { A: { studies: ["b1_s"], all: [] } } }, ["b1_s"]],
    ["it in a document sent as text", { doc: JSON.stringify({ study: "held_s" }) }, ["held_s"]],
    ["no study, so the default one", { cohorts: { A: { all: [] } }, views: [] }, ["default_s"]],
    ["nothing", undefined, ["default_s"]],
    ["another study", { study: "open_s", cohorts: {} }, []],
    ["every study (the study list)", ALL_STUDIES, ["held_s", "default_s", "b1_s"]],
  ];
  for (const [name, uses, expected] of CASES) test("G4 a request naming " + name + " opens " + (expected.join(", ") || "none"), async () =>
    assert.deepEqual(await openTo(from(member), uses), expected));
});

test("G6 grants that cannot be read answer as aggregate-only, and the request still runs", async () => {
  setDatabaseForTests(async () => { throw new Error("connection refused"); });
  try { assert.deepEqual(await openTo(from(member), { study: "held_s" }), []); } finally { setDatabaseForTests(asApp); }
  assert.deepEqual(await openTo(from(member), { study: "held_s" }), ["held_s"]);
});

test("G7 a granted and an ungranted reader at once each get their own answer, and nothing is open after", async () => {
  let entered = 0, go!: () => void;
  const both = new Promise<void>((r) => { go = r; });
  const ask = (u: User | null) => withReaderAccess(from(u), { study: "held_s" }, async () => {
    const before = await mode("held_s");
    if (++entered === 4) go();
    await both;
    return [before, await mode("held_s")];
  });
  const open = ["patient-level", "patient-level"], held = ["aggregate-only", "aggregate-only"];
  assert.deepEqual(await Promise.all([member, outsider, member, null].map(ask)), [open, held, open, held]);
  assert.equal(await mode("held_s"), "aggregate-only");
  assert.deepEqual([access.isGranted("held_s"), access.hasGrants(), access.grantedHere()], [false, false, []]);
  await assert.rejects(withReaderAccess(from(member), { study: "held_s" }, async () => { throw new Error("stopped"); }), /stopped/);
  assert.equal(access.hasGrants(), false);
});

test("G8 an answer under a grant is computed directly; the same reader's other answers use the cache", async () => {
  const ask = async (u: User | null, study: string) => {
    let reads = 0;
    const r = await withReaderAccess(from(u), { study }, () => throughCache(async () => { reads++; return pack("kept"); }, async () => "direct"));
    return [r, reads];
  };
  assert.deepEqual(await ask(member, "held_s"), ["direct", 0]);
  assert.deepEqual(await ask(member, "open_s"), ["kept", 1]);
  assert.deepEqual(await ask(outsider, "held_s"), ["kept", 1]);
});

describe("G9 closed unless a route asks", () => {
  const ROOT = new URL("..", import.meta.url).pathname;
  const naming = (re: RegExp) => globSync("{app,lib,mcp}/**/*.{ts,tsx}", { cwd: ROOT }).filter((f) => re.test(readFileSync(ROOT + f, "utf8"))).sort();
  // Adding a route is a decision: what it answers then goes, patient by patient, to a granted reader.
  const HONOURS = ["analysis", "analysis/method", "analysis/notebook", "catalog", "explore", "lines", "oncoprint", "oncoprint/detail",
    "oncoprint/notebook/[payload]/[file]", "oncoprint/patients-of", "partition", "studies", "table", "view-page"].map((r) => "app/api/" + r + "/route.ts");
  const NEVER = ["[transport]", "federation/v1/[op]", "lock", "custom-data/members", "custom-data/resolve", "custom-data/example", "id-sets",
    "legacy-comparison", "cell-explorer", "campaign", "campaign/[id]"].map((r) => "app/api/" + r + "/route.ts");
  test("G9 the routes that honour a grant are these, and nothing under them opens a study by itself", () => {
    assert.deepEqual(naming(/withReaderAccess\s*[(<]/), [...HONOURS, "lib/study-access-store.ts"].sort());
    assert.deepEqual(naming(/withGrantedStudies\s*[(<]/), ["lib/study-access-store.ts"]);
  });
  test("G9 the routes that never do exist, and are none of them", () => {
    for (const f of NEVER) { assert.ok(readFileSync(ROOT + f, "utf8")); assert.ok(!HONOURS.includes(f), f); }
  });
});

// ---- G11: the pages' assistant tools ---------------------------------------------------------
// This reader was granted held_s alone, as /api/studies tells the page.

const registered = new Map<string, Row>();
const fetched: string[] = [];
let studiesAnswer: () => Response = () => Response.json({ studies: [{ id: "held_s", access: { granted: true } }, { id: "open_s", access: {} }] });
const noop = () => {};
const g = globalThis as Row;
g.window = g;
g.HTMLIFrameElement = class {};
g.location = { assign: (to: string) => { fetched.push("opened " + to); } };
let pageText = "";
g.document = { nodeType: 9, addEventListener: noop, removeEventListener: noop, activeElement: null, defaultView: g,
  querySelector: () => ({ get innerText() { return pageText; } }),
  modelContext: { registerTool: (t: Row) => { registered.set(t.name, t); }, unregisterTool: (n: string) => registered.delete(n) } };
g.fetch = async (url: string) => {
  fetched.push(String(url));
  return url === "/api/studies" ? studiesAnswer() : Response.json({ involvedStudies: ["open_s"], stats: { ms: 1 }, cohorts: {}, views: [{ kind: "nothing", empty: true }] });
};
const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { installLabTools, LAB_TOOL_NAMES } = await import("../app/lab/agent-tools.ts");
const { usePortalTools, portalTools } = await import("../app/portal/agent-tools.ts");
const { PageTools } = await import("../app/_agent/PageTools.tsx");

/** what says only public things, whatever the page shows */
const PUBLIC = ["list_studies", "list_examples", "dsl_reference", "site_pages", "site_open", "open_tab"];
const REFUSED = /held_s.*group's access/;
type Way = (name: string, args?: Row) => Promise<string>;
/** both ways in: window.cohortLab.call, and the tool the browser was given */
const WAYS: Record<string, Way> = {
  "cohortLab.call": async (name, args = {}) => { try { return JSON.stringify(await g.cohortLab.call(name, args)) ?? ""; } catch (e) { return "REJECTED: " + (e as Error).message; } },
  WebMCP: async (name, args = {}) => (await registered.get(name)!.execute(args)).content[0].text,
};
/** each tool of the page and each named shortcut, refused; what is public is not */
async function allRefuse(shortcuts: string[], args: Row = {}): Promise<void> {
  const names = [...registered.keys()].filter((n) => !PUBLIC.includes(n));
  assert.ok(names.length >= 3, "the page has tools");
  for (const [way, call] of Object.entries(WAYS)) for (const n of names) assert.match(await call(n, args), REFUSED, way + " " + n);
  for (const s of shortcuts) await assert.rejects(async () => g.cohortLab[s](args), REFUSED, "cohortLab." + s);
}
/** mount a component that draws nothing, so its effects run */
async function mounted(element: unknown, fn: () => Promise<void>): Promise<void> {
  const container: Row = { nodeType: 1, nodeName: "DIV", tagName: "DIV", namespaceURI: "http://www.w3.org/1999/xhtml", ownerDocument: g.document,
    addEventListener: noop, removeEventListener: noop, childNodes: [], firstChild: null, removeChild: noop, appendChild: noop };
  g.document.documentElement = container;
  g.IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot(container as never);
  await React.act(async () => { root.render(element as never); });
  try { await fn(); } finally { await React.act(async () => { root.unmount(); }); }
}

describe("G11 the lab page's tools", () => {
  let page: Row, touched: string[], installed: { cleanup: () => void };
  const doc = (study?: string, cohorts: Row = {}) => ({ ...(study ? { study } : {}), cohorts, views: [] });
  const result = (study: string) => ({ study, involvedStudies: [study], stats: { ms: 1 }, oncokbPin: null, cohorts: { A: { count: 7, text: "all", studies: [study], sql: "" } }, views: [{ kind: "compare", rows: [{ gene: "TP53", cells: [{ any: 3, profiled: 7 }] }] }] });
  beforeEach(() => {
    touched = [];
    const act = (name: string, then: (...a: any[]) => unknown = noop) => (...a: unknown[]) => { touched.push(name); return then(...a); };
    page = { doc: doc("open_s"), result: null, busy: false, error: null, tab: "analysis", study: "open_s", savedAs: null, examplesElsewhere: null, exampleLink: () => "",
      validate: act("validate", async () => result("open_s")), proposePartition: act("split"), commit: act("commit", (d) => { page.doc = d; }), goTab: noop, runExample: act("example"),
      save: act("save"), link: () => "link", exploreStudies: [], draft: null, explore: null, exploreBusy: false, setExploreStudies: act("select"), addClause: act("add"), removeDraftClause: act("remove"),
      clearDraft: act("clear"), analyzeDraft: act("analyze"), saveDraft: act("saveDraft"), savedCohorts: {}, savedAnalyses: {}, openSaved: act("openSaved", (n) => { page.doc = page.savedAnalyses[n].doc; }) };
    installed = installLabTools(() => page as never);
  });
  const reset = () => installed.cleanup();

  // first: the page remembers the answer once it has one
  for (const [why, r] of [["is an error", () => new Response("{}", { status: 500 })], ["never comes", () => { throw new Error("offline"); }]] as const)
    test("G11 while the study list " + why + ", every tool that is not public refuses", async () => {
      const was = studiesAnswer;
      studiesAnswer = r;
      try {
        for (const call of Object.values(WAYS)) for (const n of [...registered.keys()].filter((x) => !PUBLIC.includes(x))) assert.match(await call(n), /^REJECTED/, n);
        assert.doesNotMatch(await WAYS.WebMCP("dsl_reference"), /^REJECTED/);
        assert.deepEqual(touched, []);
      } finally { studiesAnswer = was; reset(); }
    });

  const NAMES: Record<string, () => void> = {
    "the document is about": () => { page.doc = doc("held_s"); },
    "one cohort is of": () => { page.doc = doc("open_s", { A: { study: "held_s", all: [] } }); },
    "Explore has selected": () => { page.exploreStudies = ["open_s", "held_s"]; },
    "is the default of a document naming none": () => { page.doc = doc(); page.study = "held_s"; },
  };
  for (const [how, set] of Object.entries(NAMES)) test("G11 every tool and shortcut refuses for a granted study that " + how, async () => {
    set();
    const shortcuts = LAB_TOOL_NAMES.filter(([n]) => !PUBLIC.includes(n)).map(([, s]) => s.replace(/\(.*/, ""));
    assert.deepEqual([...registered.keys()].filter((n) => !LAB_TOOL_NAMES.some(([x]) => x === n)).sort(), ["site_open", "site_pages"]);
    await allRefuse(shortcuts);
    assert.deepEqual(touched, [], "the page was changed");
    reset();
  });
  test("G11 tools that say only public things still work there", async () => {
    page.doc = doc("held_s");
    for (const call of Object.values(WAYS)) {
      assert.match(await call("list_studies"), /open_s/);
      for (const [n, args] of [["list_examples", {}], ["dsl_reference", {}], ["site_pages", {}], ["open_tab", { tab: "explore" }]] as const) assert.doesNotMatch(await call(n, args), /^REJECTED/, n);
    }
    reset();
  });
  test("G11 a call whose arguments name it is refused before anything is asked or changed", async () => {
    fetched.length = 0;
    for (const call of Object.values(WAYS)) for (const [n, args] of Object.entries({ study_vocabulary: { study: "held_s" }, analysis_set_document: { document: doc("held_s") },
      analysis_set_cohort: { name: "B", definition: { studies: ["held_s"], all: [] } }, explore_select_studies: { studies: ["held_s"] } })) assert.match(await call(n, args), REFUSED, n);
    assert.deepEqual([touched, fetched.filter((u) => u !== "/api/studies")], [[], []]);
    reset();
  });
  test("G11 an answer naming it is refused, and so is one after which the page does", async () => {
    page.savedCohorts = { mine: { id: "1", def: { study: "held_s", all: [] }, savedAt: "2026-12-01" } };
    assert.match(await WAYS.WebMCP("cohorts_list_saved"), REFUSED);
    page.savedCohorts = {};
    page.savedAnalyses = { mine: { doc: doc("held_s"), savedAt: "2026-12-01" } };
    assert.match(await WAYS.WebMCP("analysis_open_saved", { name: "mine" }), REFUSED);
    assert.deepEqual(touched, ["openSaved"]);
    reset();
  });
  // the page keeps the last answer on screen while the next is counted, or when it fails (use-explore.ts, use-analysis.ts)
  test("G11 Explore's last facets, still those of a granted study just deselected, are refused", async () => {
    Object.assign(page, { exploreStudies: ["open_s"], exploreBusy: true,
      explore: { study: "held_s", studies: ["held_s"], draftCount: 7, totals: { patients: 7, samples: 7 }, clinical: [{ attribute: "SEX", per: "patient", kind: "cat", values: [{ v: "Female", n: 3 }] }], events: [], caseLists: [] } });
    for (const n of ["explore_get_facets", "explore_get_state"]) assert.match(await WAYS.WebMCP(n), REFUSED, n);
    reset();
  });
  test("G11 the analysis's last results, still those of a granted study just left, are refused", async () => {
    Object.assign(page, { doc: { ...doc("open_s", { A: { all: [] } }), views: [{ kind: "compare", cohorts: ["A"], genes: ["TP53"] }] }, busy: true, result: result("held_s") });
    for (const [n, args] of [["analysis_get_results", {}], ["analysis_get_view", { index: 0 }]] as const) assert.match(await WAYS.WebMCP(n, args), REFUSED, n);
    reset();
  });
  test("G11 a page without it works as ever", async () => {
    assert.match(await WAYS["cohortLab.call"]("analysis_get_document"), /open_s/);
    assert.match(await WAYS.WebMCP("analysis_set_cohort", { name: "B", definition: { all: [] } }), /applied/);
    reset();
  });
});

describe("G11 the portal and oncoprint pages' tools", () => {
  const layout = { tabs: [{ title: "Summary", views: [0] }], titles: ["First"], names: [], left: [] };
  const Portal = (study: string, ready = true) => React.createElement(function Page() {
    const doc = { study, cohorts: {}, views: [{ kind: "nothing" }] };
    usePortalTools({ page: "patient", subject: { study, patient: "P1" }, doc: ready ? doc : null, layout: ready ? { ...layout, doc } : null, open: "", openTab: noop } as never);
    return null;
  });
  for (const ready of [true, false]) test("G11 every portal tool refuses on a granted study's page, " + (ready ? "laid out" : "before it is laid out"), () => mounted(Portal("held_s", ready), async () => {
    assert.deepEqual([...registered.keys()].sort(), [...portalTools(() => null as never).map((t) => t.name), "site_open", "site_pages"].sort());
    await allRefuse([]);
  }));
  test("G11 a portal page of another study works, until its text names the granted one", () => mounted(Portal("open_s"), async () => {
    pageText = "a patient";
    for (const n of ["portal_get_page", "portal_get_document", "portal_get_tab_results", "portal_get_page_text"]) assert.doesNotMatch(await WAYS.WebMCP(n), /^REJECTED/, n);
    pageText = "a patient of held_s";
    assert.match(await WAYS.WebMCP("portal_get_page_text"), REFUSED);
  }));

  const SHORTCUTS = ["getSpec", "getText", "openSpec"];
  for (const kind of ["oncoprint-lab", "provenance"] as const) {
    test("G11 every " + kind + " tool refuses where its spec names a granted study, or no study", async () => {
      for (const spec of [{ studies: ["held_s"], genes: ["TP53"] }, { genes: ["TP53"] }, undefined])
        await mounted(React.createElement(PageTools, { kind, spec }), () => allRefuse(SHORTCUTS));
    });
    test("G11 a " + kind + " page of another study works, but opens no spec of the granted one", () => mounted(React.createElement(PageTools, { kind, spec: { studies: ["open_s"] } }), async () => {
      pageText = "a figure";
      fetched.length = 0;
      for (const n of ["oncoprint_get_spec", "page_get_text"]) assert.doesNotMatch(await WAYS.WebMCP(n), /^REJECTED/, n);
      await assert.rejects(g.cohortLab.openSpec({ studies: ["held_s"] }), REFUSED);
      await new Promise((r) => setTimeout(r, 350));
      assert.deepEqual(fetched.filter((x) => x.startsWith("opened")), []);
    }));
  }
  test("G11 the pages that expose tools are these", () => {
    const root = new URL("..", import.meta.url).pathname;
    assert.deepEqual(globSync("app/**/*.{ts,tsx}", { cwd: root }).filter((f) => /\bexposeTools\(/.test(readFileSync(root + f, "utf8"))).sort(),
      ["app/_agent/PageTools.tsx", "app/campaign/agent-tools.ts", "app/lab/agent-tools.ts", "app/portal/agent-tools.ts"]);
  });
});

describe("G11 any tool", () => {
  const tool = (run: (a: Row) => Promise<unknown>, name = "t") => ({ name, description: "", inputSchema: {}, run });
  test("G11 a reader with no grants gets the tool's own answer, error and arguments", async () => {
    const [same, fails] = withoutGrantedStudies([tool(async (a) => a), tool(async () => { throw new Error("its own reason, about held_s"); })], async () => [], () => ["held_s"]);
    const args = { study: "held_s" };
    assert.equal(await same.run(args), args);
    await assert.rejects(fails.run({}), /^Error: its own reason, about held_s$/);
  });
  test("G11 an error telling of a granted study is withheld as an answer is", async () => {
    const [t] = withoutGrantedStudies([tool(async () => { throw new Error("view 0: KRAS is altered in 3 patients of held_s"); })], async () => ["held_s"], () => ["open_s"]);
    await assert.rejects(t.run({}), (e: Error) => { assert.doesNotMatch(e.message, /KRAS|3 patients/); return true; });
  });
});
