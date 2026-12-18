// Server-side ClickHouse HTTP client. Credentials never leave the server.
//
// Supports several instances for data-level federation. Every connection is
// declared by environment variables and referenced by id; SQL is always sent to
// an explicit connection, defaulting to the primary so the 40-odd existing call
// sites are unaffected.
//
//   primary : CLICKHOUSE_URL / _USER / _PASSWORD / _DB
//   peers   : CLICKHOUSE2_URL / _USER / _PASSWORD / _DB   (id "b")
//
// Note that the *database name* is per-connection, which is why SQL builders
// take a `db` argument rather than closing over a module constant.
import { loopbackConnId, servingAsLoopbackPeer } from "./loopback-peer.ts";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ChResult, ChRow } from "./types.ts";
import { customExternalsFor } from "./custom-data.ts";
import { idSetExternalsFor } from "./id-sets.ts";
import { setting } from "./settings.ts";

export interface ChConn {
  id: string;
  url: string;
  user: string;
  password: string;
  /** database (schema) name on THIS instance — may differ between instances */
  db: string;
  label: string;
  /** the one study every statement on this connection is about (a resolver's): see studyScope */
  study?: string;
}

/** The tables of the file-shaped schema (packages/importer/src/lab-schema.ts LAB_TABLES), each partitioned by study_id. */
export const LAB_STUDY_TABLES = ["lab_study", "lab_patient", "lab_sample", "lab_clinical", "lab_clinical_attribute", "lab_profile",
  "lab_sample_profile", "lab_profile_value", "lab_cna_event", "lab_mutation", "lab_structural_variant", "lab_segment",
  "lab_timeline_event", "lab_case_list", "lab_case_list_sample"];

/**
 * The URL setting that holds a statement to its connection's study on a database in the
 * file-shaped schema: ClickHouse adds `study_id = <study>` to every read of a lab_ table, inside
 * the views too, so it reads that study's partitions alone. The app's SQL names a study through
 * joins (cancer_study, then patient), which ClickHouse cannot prune partitions by: without this a
 * one-study timeline query reads every study's events. A database without lab_ tables (cBioPortal's
 * own) ignores it.
 */
export function studyScope(conn: ChConn): string {
  if (!conn.study) return "";
  const lit = (s: string) => "'" + s.replace(/\\/g, "\\\\").replace(/'/g, "\\'") + "'";
  const filter = lit("study_id = " + lit(conn.study));
  return "additional_table_filters=" + encodeURIComponent("{" + LAB_STUDY_TABLES.map((t) => lit(conn.db + "." + t) + ": " + filter).join(", ") + "}");
}

const clean = (s: string | undefined) => (s || "").replace(/[^A-Za-z0-9_]/g, "");

export const DB = clean(process.env.CLICKHOUSE_DB);
export const STUDY = process.env.STUDY_ID || "msk_chord_2024";
export const PORTAL = process.env.PORTAL_URL || "https://www.cbioportal.org";

export const PRIMARY: ChConn = {
  id: "a",
  url: process.env.CLICKHOUSE_URL || "",
  user: process.env.CLICKHOUSE_USER || "",
  password: process.env.CLICKHOUSE_PASSWORD || "",
  db: DB,
  get label() { return setting("CLICKHOUSE_LABEL") || "primary"; }
};

/** Secondary instance, present only when CLICKHOUSE2_* is configured. */
export function secondary(): ChConn | null {
  if (!process.env.CLICKHOUSE2_URL) return null;
  return {
    id: "b",
    url: process.env.CLICKHOUSE2_URL,
    user: process.env.CLICKHOUSE2_USER || "",
    password: process.env.CLICKHOUSE2_PASSWORD || "",
    db: clean(process.env.CLICKHOUSE2_DB),
    label: setting("CLICKHOUSE2_LABEL") || "secondary"
  };
}

/** All configured connections, primary first. */
export function connections(): ChConn[] {
  const b = secondary();
  return b ? [PRIMARY, b] : [PRIMARY];
}

/** The configured connections as /admin shows them: never a password, nor credentials in a URL. */
export function describeConnections(): { id: string; label: string; url: string; user: string; db: string; passwordSet: boolean }[] {
  return connections().map((c) => {
    let url: string;
    try { const u = new URL(c.url); u.username = ""; u.password = ""; url = u.toString(); } catch { url = c.url ? "(not a URL)" : ""; }
    return { id: c.id, label: c.label, url, user: c.user, db: c.db, passwordSet: !!c.password };
  });
}

export function connById(id: string): ChConn | null {
  return connections().find((c) => c.id === id) || null;
}

/**
 * Per-request context, carried implicitly so the 40-odd call sites keep their signatures.
 *
 * Two things live here, both properties of "the request being served" rather than of any one
 * query:
 *
 * - `signal` — the reader's connection. When they supersede a request (ticking another facet
 *   before the last answer arrives) every query it still owes is abandoned, and
 *   `cancel_http_readonly_queries_on_client_close` makes ClickHouse stop rather than finish
 *   work nobody will read. Measured: four facet clicks 250ms apart cost the final answer 2x
 *   without this, because the discarded passes still hold database capacity.
 * - `externals` — resolved cohorts, sent as ClickHouse external tables. The compiled cohort
 *   predicate is otherwise re-evaluated inside every facet query (~30 of them, measured at 2x
 *   the cost of the same query without it); resolving once and shipping the ids means the
 *   database evaluates the definition a single time per request. Keyed by table name, so the
 *   studies of a federated request register side by side without colliding.
 */
/** `conn`: the one connection whose statements may carry it (ids go back only to the database they came from) */
export interface ChExternal { name: string; structure: string; data: string; conn?: string }
/** The payload is encoded once per request, not once per query that carries it. */
interface ChExternalEnc { name: string; structure: string; blob: Blob; conn?: string }
interface ChCtx { signal?: AbortSignal; externals: Map<string, ChExternalEnc> }
const ctxStore = new AsyncLocalStorage<ChCtx>();

/**
 * Queries that failed under a cached computation, whether or not the caller caught them. The
 * engine turns many failures into a view's `error` so the other views still answer, and that is
 * right for the reader in front of it — but such a result must not be cached, or a dropped
 * connection is served to everyone for a day as "this view failed".
 */
const failedStore = new AsyncLocalStorage<{ n: number }>();
export class FailedQueriesError extends Error {
  readonly count: number;
  constructor(count: number) {
    super(count + " database quer" + (count === 1 ? "y" : "ies") + " failed while computing this answer; it is not cached");
    this.count = count;
  }
}
/** Count a failed request to another participant (a federation peer) as a failed query: its answer is not cached either. */
export function noteFailedQuery(): void {
  const f = failedStore.getStore();
  if (f) f.n++;
}
/** `fn`'s value, or a throw when any query under it failed — for the body of a cached function. */
export async function withoutFailedQueries<T>(fn: () => Promise<T>): Promise<T> {
  const s = { n: 0 };
  const v = await failedStore.run(s, fn);
  if (s.n) throw new FailedQueriesError(s.n);
  return v;
}

/** Run `fn` in a fresh context — the request boundary. */
export function withChContext<T>(ctx: { signal?: AbortSignal }, fn: () => Promise<T>): Promise<T> {
  return ctxStore.run({ signal: ctx.signal, externals: new Map() }, fn);
}
/** Run `fn` in the inherited context, or a fresh one when there is none (MCP, scripts, tests). */
export function ensureChContext<T>(fn: () => Promise<T>): Promise<T> {
  return ctxStore.getStore() ? fn() : withChContext({}, fn);
}
/** Publish a resolved cohort for the rest of this request. Returns false when there is no context. */
export function registerChExternal(ext: ChExternal): boolean {
  const s = ctxStore.getStore();
  if (!s) return false;
  s.externals.set(ext.name, { name: ext.name, structure: ext.structure, blob: new Blob([ext.data]), ...(ext.conn ? { conn: ext.conn } : {}) });
  return true;
}
/** Whether there is a request context to publish external tables in. */
export function inChContext(): boolean {
  return !!ctxStore.getStore();
}
/** Whether this request has published an external table by this name. */
export function hasChExternal(name: string): boolean {
  return !!ctxStore.getStore()?.externals.has(name);
}
export function chExternalRegistered(name: string): boolean {
  return !!ctxStore.getStore()?.externals.has(name);
}

/**
 * A cancelled query, as opposed to a failed one. The distinction matters to any caller that
 * catches an error and remembers the result: an abort says the READER left, never that the
 * data or the instance is unavailable, so it must not be folded into a cached answer.
 */
export function isAbortError(e: unknown): boolean {
  const n = (e as { name?: string } | undefined)?.name;
  // undici raises AbortError; Next.js raises ResponseAborted when the reader's response is
  // gone. Both mean the same thing here, and missing one of these names is precisely the
  // omission that let a cancelled query be cached as "this instance holds no studies".
  return n === "AbortError" || n === "TimeoutError" || n === "ResponseAborted";
}
const isAbort = isAbortError;
function abortError(): Error {
  const e = new Error("ClickHouse query abandoned: the request was superseded or the client disconnected");
  e.name = "AbortError";
  return e;
}

/**
 * Bounded concurrency for ClickHouse. A federated oncoprint fans out four queries per study;
 * at eleven studies that is 44 in flight, and ClickHouse Cloud has closed the connection
 * mid-response under that load. Queries queue instead, and a dropped socket is retried once.
 */
const MAX_INFLIGHT = Number(process.env.CLICKHOUSE_MAX_INFLIGHT || 8);
let inflight = 0;
const waiting: (() => void)[] = [];
async function acquire(): Promise<void> {
  if (inflight < MAX_INFLIGHT) { inflight++; return; }
  await new Promise<void>((res) => waiting.push(res));
  inflight++;
}
function release(): void { inflight--; const next = waiting.shift(); if (next) next(); }

const RETRYABLE = /socket|ECONNRESET|ETIMEDOUT|EPIPE|other side closed|fetch failed|terminated/i;

/** A JSON-format error body's own message, so a refusal raised in SQL (throwIf) reads as itself. */
export function chException(body: string): string {
  const m = /"exception":\s*("(?:[^"\\]|\\.)*")/.exec(body);
  if (!m) return body;
  let msg: string;
  try { msg = String(JSON.parse(m[1])); } catch { return body; }
  // 395 is throwIf's code: the message is ours, without the server's account of where it ran
  const own = /^Code: 395\. DB::Exception: ([\s\S]*?): while executing/.exec(msg);
  return own ? own[1] : msg;
}

/** External tables this statement actually names — an unreferenced cohort is not uploaded. */
function externalsFor(query: string, conn: string): ChExternalEnc[] {
  const s = ctxStore.getStore();
  if (!s || !s.externals.size) return [];
  const out: ChExternalEnc[] = [];
  for (const ext of s.externals.values()) {
    if (ext.conn && ext.conn !== conn) continue;
    // identifier boundary, so `_cohort_brca` does not drag in `_cohort_brca_tcga`
    if (new RegExp("(^|[^A-Za-z0-9_])" + ext.name + "([^A-Za-z0-9_]|$)").test(query)) out.push(ext);
  }
  return out;
}

/**
 * The simulated peer's database (LOOPBACK_PEER, lib/loopback-peer.ts) is read only while answering
 * as that peer, through the federation API — never directly by the app it serves. Refused before anything is sent:
 * a query on its connection, and a query naming its database on any other connection (the two may
 * share a server and a login).
 */
export function assertNotLoopbackDirect(sql: string, conn: ChConn): void {
  const peer = loopbackOnlyConn();
  if (!peer) return;
  const id = peer.id;
  const names = peer.db && new RegExp("(^|[^A-Za-z0-9_.])`?" + peer.db.replace(/[^A-Za-z0-9_]/g, "") + "`?\\.").test(sql);
  if (conn.id === id || names) {
    const e = new LoopbackDirectError("the " + peer.label + " database is reached only through the federation API (LOOPBACK_PEER=" + id + "); this query went to it directly");
    // logged as well as thrown: a caller that treats a failed instance as an absent one must not hide it
    console.error("[boundary] " + e.message + "\n" + sql.slice(0, 300) + "\n" + e.stack);
    throw e;
  }
}

/** A query the boundary above refused. Never a sign that an instance is unreachable. */
export class LoopbackDirectError extends Error {}

/** The connection served to this app as a simulated peer, while it may not be read directly. */
export function loopbackOnlyConn(): ChConn | null {
  const id = loopbackConnId();
  return id && !servingAsLoopbackPeer() ? connById(id) : null;
}

/** The connections this code may query directly: all of them but the simulated peer's (above). */
export function directConnections(): ChConn[] {
  const peer = loopbackOnlyConn();
  return connections().filter((c) => c.id !== peer?.id);
}

const MATERIALIZED = " AS MATERIALIZED (";
/**
 * One subquery of a WITH clause, `name AS (sql)`, or `name AS MATERIALIZED (sql)` when
 * `materialized`. ClickHouse inlines a CTE at every place it is referenced, so one a statement
 * reads several times is computed several times; materialized, it is computed once per statement.
 * A statement holding one needs `enable_materialized_cte` (withStatement adds it); without it the
 * keyword is ignored and the subquery is inlined.
 */
export function cte(name: string, sql: string, materialized: boolean): string {
  return name + (materialized ? MATERIALIZED : " AS (") + sql + ")";
}

/** one WITH subquery: computed once when the statement is materialized, or always inlined ("inline") */
export type WithCte = [name: string, sql: string] | [name: string, sql: string, mode: "inline"];
const MATERIALIZED_SETTING = "\nSETTINGS enable_materialized_cte = 1";
/**
 * `WITH <ctes> <body>`. When `materialized`, every subquery not marked "inline" is `AS
 * MATERIALIZED` and the statement ends with the setting that turns them on, so it runs as written
 * (and as logged) in any client. `body` is the rest of one top-level SELECT and must not end with
 * its own SETTINGS or FORMAT. Whether a connection may be sent one is materializedCteSupported's answer.
 */
/** what ends a statement holding a materialized subquery (cte): the setting that turns them on; nothing when not `materialized` */
export function materializedSetting(materialized: boolean): string {
  return materialized ? MATERIALIZED_SETTING : "";
}
export function withStatement(ctes: WithCte[], body: string, materialized: boolean): string {
  return "WITH " + ctes.map(([name, sql, mode]) => cte(name, sql, materialized && mode !== "inline")).join(",\n     ") + "\n" +
    body + (materialized ? MATERIALIZED_SETTING : "");
}

/** One statement as the database would receive it: its text, and the tables that ride along with it. */
export interface ChStatement { conn: ChConn; format: string; query: string; externals: { name: string; structure: string; blob: Blob }[] }
/**
 * Answers statements instead of the database, or watches them on their way to it (`send`, which
 * takes extra ClickHouse settings for that statement, e.g. "max_threads=1"). Only
 * the view snapshot tests (test/support/view-snapshots.ts) set one: they record the warehouse's
 * answers, then replay them.
 */
export type ChTransport = (st: ChStatement, send: (settings?: string) => Promise<string>) => Promise<string>;
let transport: ChTransport | null = null;
export function setChTransport(t: ChTransport | null): void { transport = t; }

/** how long a connection's answer is kept before it is asked again: its server can be upgraded, rolled back or re-pointed */
export const CTE_CHECK_TTL_MS = 10 * 60 * 1000;
/** how long the check may take, waiting its turn included; one that takes longer counts as no and is cancelled */
export const CTE_CHECK_TIMEOUT_MS = 5000;
const cteSupport = new Map<string, { at: number; known: Promise<boolean> }>();
/** the check: the setting itself, which fails where the server does not know it or this user may not set it */
export const CTE_CHECK_SQL = "SELECT 1 AS ok" + MATERIALIZED_SETTING;
/**
 * Whether statements to this connection may be materialized (withStatement): whether its server
 * runs `SETTINGS enable_materialized_cte = 1` for this user. That fails on a server too old to
 * know the setting, and where a settings profile, readonly=1 or allow_feature_tier stops this user
 * changing it (the setting is experimental). Asked once per connection and kept for
 * CTE_CHECK_TTL_MS; a check that fails, or has no answer within CTE_CHECK_TIMEOUT_MS, is kept as
 * no for as long, with one warning naming the connection. The check runs outside the request that
 * asked: it is not cancelled with that request, and its failure is not one of that request's
 * failed queries (withoutFailedQueries). CLICKHOUSE_MATERIALIZED_CTE=0 turns it off and
 * =1 on without asking. With a transport set (recorded answers) nothing is asked and the
 * statements are the plain ones, whatever CLICKHOUSE_MATERIALIZED_CTE says.
 */
export function materializedCteSupported(conn: ChConn): Promise<boolean> {
  // recorded answers are keyed by statement, so a run with them gets the plain statements whatever is set
  if (transport) return Promise.resolve(false);
  const forced = setting("CLICKHOUSE_MATERIALIZED_CTE");
  if (forced === "0") return Promise.resolve(false);
  if (forced === "1") return Promise.resolve(true);
  const key = conn.id + "\u0000" + conn.url + "\u0000" + conn.db;
  const now = Date.now(), had = cteSupport.get(key);
  if (had && now - had.at < CTE_CHECK_TTL_MS) return had.known;
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(new Error("no answer within " + CTE_CHECK_TIMEOUT_MS + "ms")), CTE_CHECK_TIMEOUT_MS);
  timer.unref?.();
  const timedOut = new Promise<never>((_, reject) => stop.signal.addEventListener("abort", () => reject(stop.signal.reason), { once: true }));
  const asked = failedStore.exit(() => ctxStore.run({ signal: stop.signal, externals: new Map() }, () => chQuery<{ ok: number }>(CTE_CHECK_SQL, conn)));
  const known = Promise.race([asked, timedOut])
    .then((r) => Number(r.data[0]?.ok) === 1)
    .then((ok) => {
      if (!ok) console.warn("[ch] " + conn.id + ": materialized CTEs off for " + CTE_CHECK_TTL_MS / 60_000 + " minutes: the check did not answer 1");
      return ok;
    }, (e) => {
      console.warn("[ch] " + conn.id + ": materialized CTEs off for " + CTE_CHECK_TTL_MS / 60_000 + " minutes: " + String((e as Error)?.message || e).slice(0, 300));
      return false;
    })
    .finally(() => clearTimeout(timer));
  cteSupport.set(key, { at: now, known });
  return known;
}

async function post(sql: string, conn: ChConn, format: string): Promise<string> {
  assertNotLoopbackDirect(sql, conn);
  const ctx = ctxStore.getStore();
  const query = sql + "\nFORMAT " + format;
  // uploaded custom data and stored id sets ride along only with a statement that names them
  // (lib/custom-data.ts, lib/id-sets.ts)
  const externals = [...externalsFor(query, conn.id),
    ...[...customExternalsFor(query, conn.id), ...idSetExternalsFor(query, conn.id)]
      .map((e) => ({ name: e.name, structure: e.structure, blob: new Blob([e.data]) }))];
  if (transport) return transport({ conn, format, query, externals }, (settings) => postToDatabase(conn, query, externals, ctx, settings));
  const runCache = process.env.CH_RUN_CACHE;
  if (runCache) return throughRunCache(runCache, { conn, format, query, externals }, () => postToDatabase(conn, query, externals, ctx));
  return postToDatabase(conn, query, externals, ctx);
}

/**
 * The gate's warehouse checks are separate scripts that ask the same questions of the same studies
 * (each builds Explore for the same few studies, often in a loop), outside the Next result cache.
 * With CH_RUN_CACHE naming a folder, an answer is kept there for the rest of that gate run, shared
 * by every script, keyed by the whole statement (instance, format, text and every table sent with
 * it). Only answers are kept: a failed statement throws and is asked again next time. scripts/gate.sh
 * creates the folder for one run and deletes it after, so no answer outlives the data it came from.
 */
async function throughRunCache(dir: string, st: ChStatement, ask: () => Promise<string>): Promise<string> {
  const h = createHash("sha256").update(st.conn.id + "\n" + st.format + "\n" + st.query);
  for (const e of st.externals) h.update("\n" + e.name + "\n" + e.structure + "\n" + await e.blob.text());
  const file = join(dir, h.digest("hex"));
  try { return await readFile(file, "utf8"); } catch { /* not asked yet in this run */ }
  const text = await ask();
  // written aside and renamed, so a script reading at the same moment sees all of it or none
  const tmp = file + "." + randomUUID();
  await writeFile(tmp, text);
  await rename(tmp, file);
  return text;
}

async function postToDatabase(conn: ChConn, query: string, externals: ChStatement["externals"], ctx: ChCtx | undefined, settings?: string): Promise<string> {
  if (!conn.url || !conn.user || !conn.password || !conn.db)
    throw new Error("ClickHouse instance '" + conn.id + "' is missing configuration (url/password/db)");
  // Tell ClickHouse to stop a query whose client has gone away. Without it an abandoned
  // request keeps its share of the database until it finishes, which is most of what an
  // abandoned request costs.
  const scope = studyScope(conn);
  const url = conn.url.replace(/\/+$/, "") + "/?cancel_http_readonly_queries_on_client_close=1" + (settings ? "&" + settings : "") + (scope ? "&" + scope : "");
  const send = async (): Promise<string> => {
    const auth = "Basic " + Buffer.from(conn.user + ":" + conn.password).toString("base64");
    let init: RequestInit;
    if (externals.length) {
      // multipart carries the statement as a form field, so a long one is not bounded by
      // the URI limit, and each cohort rides along as a TSV table
      const fd = new FormData();
      fd.set("query", query);
      for (const ext of externals) {
        fd.set(ext.name + "_format", "TSV");
        fd.set(ext.name + "_structure", ext.structure);
        fd.set(ext.name, ext.blob, ext.name);
      }
      init = { method: "POST", headers: { Authorization: auth }, body: fd };
    } else {
      init = { method: "POST", headers: { Authorization: auth, "Content-Type": "text/plain" }, body: query };
    }
    const res = await fetch(url, { ...init, cache: "no-store", signal: ctx?.signal });
    const text = await res.text();
    // never echo the query (it can embed patient ids) or anything credential-shaped
    if (!res.ok) throw new Error("ClickHouse error [" + conn.id + "]: " + chException(text).slice(0, 500));
    return text;
  };
  await acquire();
  try {
    // A query that reached the front of the queue after its reader left is never started.
    if (ctx?.signal?.aborted) throw abortError();
    try { return await send(); }
    catch (e) {
      // An abort is the intended outcome, not a flaky socket — retrying it would reinstate
      // exactly the wasted work the abort exists to stop.
      if (isAbort(e) || ctx?.signal?.aborted) throw e;
      const msg = String((e as Error)?.message || e) + " " + String((e as { cause?: { code?: string } })?.cause?.code || "");
      if (!RETRYABLE.test(msg)) throw e;
      return await send();   // one retry: a dropped connection, not a bad query
    }
  } catch (e) {
    noteFailedQuery();
    throw e;
  } finally { release(); }
}

/**
 * A statement that writes, for local mode's importer (lib/import-conn.ts) and nothing else: the app's
 * reads go through `post`. Sent with `body` as its data (an INSERT's rows) when there is one, to
 * the connection's database, and through the same loopback check as every read. Not queued with
 * the reads, and never retried: a write sent twice is not the same as a write sent once.
 */
export async function chWrite(sql: string, conn: ChConn, body?: BodyInit, settings: Record<string, string> = {}): Promise<string> {
  assertNotLoopbackDirect(sql, conn);
  if (!conn.url || !conn.user || !conn.password || !conn.db)
    throw new Error("ClickHouse instance '" + conn.id + "' is missing configuration (url/password/db)");
  const params = new URLSearchParams({ database: conn.db, ...settings });
  if (body !== undefined) params.set("query", sql);
  const res = await fetch(conn.url.replace(/\/+$/, "") + "/?" + params.toString(), {
    method: "POST",
    headers: { Authorization: "Basic " + Buffer.from(conn.user + ":" + conn.password).toString("base64") },
    body: body === undefined ? sql : body,
    cache: "no-store"
  });
  const text = await res.text();
  if (!res.ok) throw new Error("ClickHouse error [" + conn.id + "]: " + chException(text).slice(0, 800));
  return text;
}

/**
 * Columnar result: `FORMAT JSONCompact` gives rows as arrays, which is ~45% fewer bytes and
 * ~35% less time than the object form on a million-row fetch, and leaves the caller free to
 * read by index instead of allocating an object per row. Used by the oncoprint's hot queries.
 */
export interface ChRows { names: string[]; rows: unknown[][]; _ms: number }
export async function chQueryRows(sql: string, conn: ChConn = PRIMARY): Promise<ChRows> {
  const t0 = Date.now();
  const text = await post(sql, conn, "JSONCompact");
  const j = JSON.parse(text) as { meta: { name: string }[]; data: unknown[][] };
  return { names: j.meta.map((m) => m.name), rows: j.data, _ms: Date.now() - t0 };
}

export async function chQuery<R = ChRow>(sql: string, conn: ChConn = PRIMARY): Promise<ChResult<R>> {
  const t0 = Date.now();
  const j = JSON.parse(await post(sql, conn, "JSON")) as ChResult<R>;
  j._ms = Date.now() - t0;
  return j;
}

/**
 * Whether the studies this process reads can change while it runs: a local instance (npm run
 * local) imports and updates studies, so facts kept per study (its profiles, its routing) are read
 * again there rather than kept for the life of the process.
 */
export const studiesChangeWhileRunning = (): boolean => process.env.CBIOLAB_LOCAL === "1";
