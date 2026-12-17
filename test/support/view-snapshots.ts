// Every view kind's output, pinned: one gallery example per kind (and a few that combine studies)
// runs through the whole engine (cohort compiler, runner, statistics, figure, results text) with
// the warehouse replaced by answers recorded from it. Five files per case in test/snapshots/ are
// compared byte for byte:
//   <case>.sql   each cohort's compiled SQL and each view's queries, by label and study
//   <case>.json  what each view computed (its result, without timings or the queries above; a long
//                array, or an object of more than 50 keys, as its first 20 items, then the rest's
//                count and digest)
//   <case>.svg   each view's figure;  <case>.txt  the results text MCP clients and the AI tools read
//   <case>.html  each view's card as the lab page draws it: header, controls, body
//                (test/support/render-views.ts)
// A change to shared code that moves another view's numbers, figure, text or queries fails here,
// named by the case. A changed query has no recorded answer, so it fails as "not recorded".
// Each case runs twice, its answers delivered in the order its queries were sent and then in the
// reverse, and the two runs must agree exactly: output that depends on which query finished first
// fails as such. (A view's
// queries are listed sorted in <case>.sql: independent queries form a set, and the snapshot pins
// which are sent, not the order they happen to be sent in.)
//
// The cases run in four parallel test files, test/view-snapshots.test.ts and -2, -3, -4.test.ts.
//
//   UPDATE_SNAPSHOTS=1 npm test          output changed on purpose, queries did not: rewrite the four files
//   RECORD_SNAPSHOTS=1 node --env-file=.env.local --test test/view-snapshots*.test.ts
//                                        queries changed: re-ask the warehouse, then rewrite everything
// Recording reads the public warehouse only (the second instance is unset first); the answers are
// stored gzipped in test/snapshots/answers/, keyed by statement, under the database name below.
// Calls to outside services (Genome Nexus, UniProt — the lollipop's transcript, domains and entry
// name) are recorded and replayed the same way, in answers/_external-http.json: a live call would
// make a case depend on whether that service answered in time. A call with no recorded answer fails
// the case as "not recorded";
//   RECORD_HTTP=1 node --test --test-concurrency=1 test/view-snapshots*.test.ts
//                                        records only the outside calls, leaving the warehouse answers
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { gunzipSync, gzipSync } from "node:zlib";
import { join } from "node:path";

const RECORD = !!process.env.RECORD_SNAPSHOTS;
const UPDATE = RECORD || !!process.env.UPDATE_SNAPSHOTS;
/** the database name every snapshot is written under, whatever the recording ran against */
const SNAPSHOT_DB = "snapshot_db";
const realDb = (process.env.CLICKHOUSE_DB || "").replace(/[^A-Za-z0-9_]/g, "");
if (RECORD) {
  for (const k of Object.keys(process.env)) if (k.startsWith("CLICKHOUSE2_") || k === "LOOPBACK_PEER") delete process.env[k];
  if (!realDb) throw new Error("RECORD_SNAPSHOTS needs the warehouse: run with node --env-file=.env.local");
} else {
  process.env.CLICKHOUSE_DB = SNAPSHOT_DB;
  for (const k of Object.keys(process.env)) if (k.startsWith("CLICKHOUSE2_")) delete process.env[k];
}


// ---- outside services: recorded and replayed, never called live by a replaying run ------------

const RECORD_HTTP = RECORD || !!process.env.RECORD_HTTP;
delete process.env.GENOME_NEXUS_URL; // every run asks (and records under) the public addresses
const HTTP_FILE = join(import.meta.dirname, "..", "snapshots", "answers", "_external-http.json");
type HttpAnswer = { status: number; type: string; body: string };
const HTTP: Record<string, HttpAnswer> = existsSync(HTTP_FILE) ? JSON.parse(readFileSync(HTTP_FILE, "utf8")) : {};
/** outside calls the recording never answered, since the case began */
let httpMisses: string[] = [];
const liveFetch = globalThis.fetch;
const warehouse = [process.env.CLICKHOUSE_URL, process.env.CLICKHOUSE2_URL].flatMap((u) => { try { return u ? [new URL(u).origin] : []; } catch { return []; } });
globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (warehouse.includes(new URL(url).origin)) return liveFetch(input, init);
  const key = (init?.method || "GET") + " " + url + (typeof init?.body === "string" ? "\n" + init.body : "");
  if (RECORD_HTTP && !(key in HTTP)) {
    const r = await liveFetch(input, { ...init, signal: AbortSignal.timeout(60000) });
    HTTP[key] = { status: r.status, type: r.headers.get("content-type") || "", body: await r.text() };
    writeFileSync(HTTP_FILE, JSON.stringify(Object.fromEntries(Object.entries(HTTP).sort()), null, 1) + "\n");
  }
  const a = HTTP[key];
  if (!a) {
    httpMisses.push(key);
    throw new Error("not recorded (an outside call; RECORD_HTTP=1, see this file's header): " + key);
  }
  return new Response(a.body, { status: a.status, headers: a.type ? { "content-type": a.type } : {} });
};

const { setChTransport } = await import("../../lib/ch.ts");
const { EXAMPLES } = await import("../../lib/dsl-reference.ts");
const { runAnalysis } = await import("../../lib/analysis.ts");
const { withRequestCustomData } = await import("../../lib/custom-data-server.ts");
const { viewToSvg } = await import("../../lib/view-svg.ts");
const { analysisText } = await import("../../lib/result-text.ts");
const { renderViewCards } = await import("./render-views.ts");
import type { AnalysisDoc, AnalysisResult } from "../../lib/types.ts";
import { viewKinds } from "./view-kinds.ts";

/**
 * The cases: every gallery example marked `snapshot` (lib/views/kind-doc.ts), by that name, in gallery
 * order. One per view kind — the smallest gallery example that draws it, in the kind's doc.ts or the
 * guide's examples (the oncoprint is pinned by test/oncoprint-svg.test.ts) — and one per option that
 * changes what a view asks; then examples that combine studies, where a view adds up answers from
 * several databases.
 */
const CASES: Record<string, string> = Object.fromEntries(EXAMPLES.flatMap((e) => e.snapshot ? [[e.snapshot, e.title]] : []));

const DIR = join(import.meta.dirname, "..", "snapshots");
const ANSWERS = join(DIR, "answers");
const toSnapshotDb = (s: string) => realDb ? s.replaceAll(realDb + ".", SNAPSHOT_DB + ".").replaceAll("'" + realDb + "'", "'" + SNAPSHOT_DB + "'") : s;

/** a statement's key: the instance, the format, the text and every table sent with it */
async function keyOf(st: { conn: { id: string }; format: string; query: string; externals: { name: string; structure: string; blob: Blob }[] }): Promise<string> {
  const h = createHash("sha256").update(st.conn.id + "\n" + st.format + "\n" + toSnapshotDb(st.query));
  for (const e of st.externals) h.update("\n" + e.name + "\n" + e.structure + "\n" + await e.blob.text());
  return h.digest("hex").slice(0, 32);
}

/** a ClickHouse answer without its timing statistics, which differ on every run */
function steady(text: string): string {
  try { const j = JSON.parse(text); delete j.statistics; return JSON.stringify(j); } catch { return text; }
}

/**
 * A long array (or an object keyed by gene, by value, …) keeps its first items in full and stands in
 * for the rest by their count and digest, so a change anywhere still fails the comparison while the
 * file stays small enough to review.
 */
const KEEP = 20, KEEP_KEYS = 50;
function compact(x: unknown): unknown {
  if (Array.isArray(x)) {
    const head = x.slice(0, KEEP).map(compact);
    if (x.length <= KEEP) return head;
    return [...head, { "…": x.length - KEEP + " more", sha256: createHash("sha256").update(JSON.stringify(x.slice(KEEP))).digest("hex").slice(0, 16) }];
  }
  if (x && typeof x === "object") {
    const entries = Object.entries(x);
    const head = entries.slice(0, entries.length > KEEP_KEYS ? KEEP : entries.length).map(([k, v]) => [k, compact(v)]);
    if (entries.length > KEEP_KEYS) head.push(["…", { more: entries.length - KEEP, sha256: createHash("sha256").update(JSON.stringify(entries.slice(KEEP))).digest("hex").slice(0, 16) }]);
    return Object.fromEntries(head);
  }
  return x;
}
const json = (x: unknown) => JSON.stringify(compact(x), null, 2) + "\n";

/** the four files of one case */
function render(doc: AnalysisDoc, r: AnalysisResult): Record<string, string> {
  const sql: string[] = [];
  for (const [name, c] of Object.entries(r.cohorts)) sql.push("-- cohort " + name + "\n" + toSnapshotDb(String((c as { sql?: string }).sql ?? "")));
  // a view's independent queries form a set (see this file's header)
  r.views.forEach((v, i) => sql.push(...(v.queries || []).map((q) =>
    "-- view " + i + " " + v.kind + ": " + q.label + " · " + q.study + (q.remote ? " · remote" : "") + "\n" + toSnapshotDb(q.sql)).sort()));
  const views = r.views.map(({ ms: _ms, renderMs: _r, queries: _q, method, ...v }) =>
    ({ ...v, ...(method ? { method: { ...method, python: undefined } } : {}) }));
  const cohorts = Object.fromEntries(Object.entries(r.cohorts).map(([n, c]) => {
    const { sql: _sql, ...rest } = c as { sql?: string };
    return [n, rest];
  }));
  const svg = r.views.map((v, i) => "<!-- view " + i + " " + v.kind + " -->\n" + (viewToSvg(v, { theme: "light" }) ?? "(no figure)")).join("\n") + "\n";
  return {
    sql: sql.join("\n\n") + "\n",
    json: json({ study: r.study, cohorts, splits: r.splits, views }),
    svg,
    txt: analysisText(doc, r).join("\n\n").replace(/ — \d+ms\./, " — (time)ms.") + "\n",
    html: renderViewCards(doc, r),
  };
}

if (UPDATE) mkdirSync(ANSWERS, { recursive: true });

/**
 * Every case's recorded answers, pooled: what the engine asks once per process (which database
 * holds a study, a study's profiles) is recorded by whichever case asked it first, so a case run
 * alone finds it in another case's file.
 */
const POOL: Record<string, string> = {};
if (!RECORD) for (const name of Object.keys(CASES)) {
  const f = join(ANSWERS, name + ".json.gz");
  if (existsSync(f)) Object.assign(POOL, JSON.parse(gunzipSync(readFileSync(f)).toString("utf8")));
}

/**
 * One thread per statement while recording: ClickHouse otherwise adds floats across threads in
 * whatever order they finish, and returns rows of a query without ORDER BY in no fixed order, so
 * a re-recorded case would differ from the last recording where nothing changed.
 */
const RECORD_SETTINGS = "max_threads=1";

/**
 * Delivery in a chosen order: answers that are waiting together are held for a moment, then
 * released in the order their statements were sent ("sent") or the reverse ("reversed"). Two runs
 * in opposite orders give any two concurrent answers opposite arrival orders, so output that depends
 * on which arrived first differs between them, every time.
 */
type Delivery = "sent" | "reversed";
let waiting: (() => void)[] = [];
function arrive(order: Delivery): Promise<void> {
  return new Promise((release) => {
    waiting.push(release);
    if (waiting.length === 1) setTimeout(() => {
      const batch = order === "reversed" ? waiting.reverse() : waiting;
      waiting = [];
      for (const r of batch) r();
    }, 1);
  });
}

/** run the example once: live while recording, else from the pool, delivered in `order` */
async function runCase(ex: (typeof EXAMPLES)[number], recorded: Record<string, string>, order: Delivery | null): Promise<AnalysisResult> {
  setChTransport(async (st, send) => {
    const key = await keyOf(st);
    if (RECORD) return (recorded[key] = toSnapshotDb(steady(await send(RECORD_SETTINGS))));
    if (!(key in POOL)) throw new Error("not recorded (a query changed; RECORD_SNAPSHOTS=1, see this file's header):\n" + toSnapshotDb(st.query).slice(0, 2000));
    if (order) await arrive(order);
    return POOL[key];
  });
  try { return await withRequestCustomData(ex.customData, () => runAnalysis(ex.doc as unknown as AnalysisDoc, { oncoprint: "spec" })); }
  finally { setChTransport(null); }
}

// ---- no p- or q-value ever reads as zero (cBioPortal/cbioportal#10818) ------------------------

/** a result's p- and q-value fields, by name */
const P_FIELD = /^([pq]|[a-z]+[PQ]|[pq](Any|Driver|Exclusive|Cooccur|Stratified|Pearson|Spearman))$/;

/** the result with every p- and q-value replaced by `to` */
function withEveryP(r: AnalysisResult, to: number): AnalysisResult {
  const set = (x: unknown, field: string, inside: Record<string, unknown> | null): unknown => {
    if (Array.isArray(x)) return x.map((y) => set(y, field, inside));
    if (x && typeof x === "object") return Object.fromEntries(Object.entries(x).map(([k, y]) => [k, set(y, k, x as Record<string, unknown>)]));
    // a forest's `q` is Cochran's Q, beside its degrees of freedom
    return typeof x === "number" && P_FIELD.test(field) && !(field === "q" && inside && "qDf" in inside) ? to : x;
  };
  return { ...r, views: set(r.views, "", null) as AnalysisResult["views"] };
}

/** every piece of text a reader sees in a figure or card: what is written, and what a tooltip says */
const words = (markup: string): string[] =>
  [...markup.matchAll(/>([^<]+)<|data-tip="([^"]*)"/g)].map((m) => (m[1] ?? m[2]).trim()).filter(Boolean);

/** cases still printing p-values by rules of their own; a case leaves this list as its view moves to formatNumber, and none joins */
const OWN_P_FORMAT = new Set(["two-studies-four-views"]);   // the compare table

/** a p or q written as zero where it is named: "p = 0.00", "q-Value: 0.0e+0", "p=0" */
const NAMED_ZERO = /\b[pq](-value)?\s*[=:]?\s*0(\.0+)?(e\+0)?(?![\d.])/i;

/**
 * A p of 0 (one too small for a double) must read as a p of 1e-300 does, which every log axis draws at
 * the same place: a format without a bound writes the two differently ("0.00" and "1.00e-300"), in a
 * table cell too, where nothing names it. And no text may name a p and give it as zero.
 */
function zeroPReadsAsABound(name: string, doc: AnalysisDoc, r: AnalysisResult): void {
  const zero = render(doc, withEveryP(r, 0)), tiny = render(doc, withEveryP(r, 1e-300));
  const wrong = ["svg", "html"].flatMap((ext) => {
    const a = words(zero[ext]), b = words(tiny[ext]);
    return a.flatMap((t, i) => t !== b[i] ? [ext + ": " + JSON.stringify(t) + " for 0, " + JSON.stringify(b[i]) + " for 1e-300"]
      : NAMED_ZERO.test(t) ? [ext + ": " + JSON.stringify(t)] : []);
  });
  if (OWN_P_FORMAT.has(name)) assert.notDeepEqual(wrong, [], name + " no longer writes a p of 0 as zero: take it off OWN_P_FORMAT");
  else assert.deepEqual(wrong.slice(0, 5), [], name + " writes a p-value of 0 as zero: use formatNumber(p, \"p\") (lib/chart/format.ts)");
}

/** One shard's tests, as [name, test] pairs: every `of`-th case from `shard` (1-based), in CASES order. */
export function snapshotCases(shard: number, of: number): [string, () => Promise<void>][] {
  return Object.entries(CASES).filter((_, i) => i % of === shard - 1).map(([kind, title]) => ["snapshot: " + kind, async () => {
    const ex = EXAMPLES.find((e) => e.title === title);
    assert.ok(ex, "no gallery example titled “" + title + "…”");
    const answersFile = join(ANSWERS, kind + ".json.gz");
    const recorded: Record<string, string> = {};
    httpMisses = [];
    const result = await runCase(ex, recorded, RECORD ? null : "sent");
    assert.deepEqual(httpMisses, [], "a view called an outside service the recording never answered");
    const failed = result.views.filter((v) => v.error && /not recorded/.test(v.error));
    assert.deepEqual(failed.map((v) => v.error), [], "a view asked something the recording never answered");
    if (RECORD) writeFileSync(answersFile, gzipSync(JSON.stringify(Object.fromEntries(Object.entries(recorded).sort())), { level: 9 }));
    const out = render(ex.doc as unknown as AnalysisDoc, result);
    if (!RECORD) {
      const again = render(ex.doc as unknown as AnalysisDoc, await runCase(ex, recorded, "reversed"));
      for (const ext of Object.keys(out))
        assert.equal(again[ext], out[ext], kind + "." + ext + " depends on the order database answers arrive: combine a view's answers " +
          "after they are all in, in a fixed order (askEachSite in lib/views/shared.ts), not as each one lands");
    }
    if (!UPDATE) zeroPReadsAsABound(kind, ex.doc as unknown as AnalysisDoc, result);
    for (const [ext, text] of Object.entries(out)) {
      const file = join(DIR, kind + "." + ext);
      if (UPDATE) { writeFileSync(file, text); continue; }
      assert.ok(existsSync(file), file + " is missing — RECORD_SNAPSHOTS=1, see this file's header");
      assert.equal(text, readFileSync(file, "utf8"), kind + "." + ext + " changed — review the diff; if intended, UPDATE_SNAPSHOTS=1 npm test");
    }
  }]);
}

/** That CASES covers every view kind, each case name once; the first shard runs it. */
export function everyKindHasACase(): void {
  const names = EXAMPLES.flatMap((e) => e.snapshot ? [e.snapshot] : []);
  assert.deepEqual(names.filter((n, i) => names.indexOf(n) !== i), [], "a snapshot case name is used by two examples");
  assert.deepEqual(viewKinds().filter((k) => k !== "oncoprint" && !(k in CASES)), [],
    "mark each one's smallest gallery example `snapshot: \"<kind>\"` (its lib/views/<kind>/doc.ts), then RECORD_SNAPSHOTS=1");
}
