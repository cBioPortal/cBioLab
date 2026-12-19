// Which screenshots a pull request gets (issue #542): the ones its description lists under
// `## Screenshots`, and the ones picked from the files it changes. Pure functions, no browser, no
// network: scripts/visual-pr.ts gathers the inputs, and test/visual-select.test.ts holds the rules.
//
// What a PR may screenshot is public: its images go to a branch and an artifact of a public
// repository. So a shot that names a study cbioportal.org does not list as public is refused here,
// before any page is opened (shotRefusal), whoever asked for it.
import ts from "typescript";
import { readUrlJson } from "../../lib/url-json.ts";

/** most shots a PR's description may list; more are refused, with the limit named */
export const DECLARED_LIMIT = 20;
const NAME_MAX = 48;
/** the hosts a listed URL may name: the public deployment and a local server */
const CBIOLAB_HOSTS = new Set(["cbiolab.vercel.app", "localhost", "127.0.0.1"]);

export interface Declared { name: string; target: string }
export interface Refusal { line: string; reason: string }

/** lowercase words joined by "-", at most `max` characters, never ending in "-" */
function slug(s: string, max = NAME_MAX): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+/, "").slice(0, max).replace(/-+$/, "");
}

/** `name`, or `name-2`, `name-3`… when it is taken; the suffix stays within the length */
function unique(name: string, taken: Set<string>): string {
  let out = name;
  for (let i = 2; taken.has(out); i++) out = name.slice(0, NAME_MAX - String(i).length - 1).replace(/-+$/, "") + "-" + i;
  taken.add(out);
  return out;
}

/** the lines of the description's Screenshots section, HTML comments removed */
function screenshotLines(body: string): string[] {
  const lines = body.replace(/\r\n?/g, "\n").replace(/<!--[\s\S]*?(-->|$)/g, "").split("\n");
  const out: string[] = [];
  let level = 0;
  for (const line of lines) {
    const h = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (h) {
      if (level && h[1].length <= level) break;
      if (!level && /^screenshots$/i.test(h[2])) level = h[1].length;
      continue;
    }
    if (level) out.push(line);
  }
  return out;
}

/** a listed URL's app path, or why it can't be one */
function appPath(target: string): { path: string } | { refused: string } {
  if (target.startsWith("/")) return { path: target };
  let u: URL;
  try { u = new URL(target); } catch { return { refused: "not a path or a URL" }; }
  if (!CBIOLAB_HOSTS.has(u.hostname)) return { refused: "not a cBioLab address (" + u.hostname + "): list a path of this app, like /lab?tab=analysis" };
  return { path: u.pathname + u.search + u.hash };
}

/** the shots the PR's description lists under `## Screenshots`, and the lines refused */
export function declaredShots(body: string | null | undefined): { shots: Declared[]; refused: Refusal[] } {
  const shots: Declared[] = [];
  const refused: Refusal[] = [];
  if (!body) return { shots, refused };
  const names = new Set<string>();
  const targets = new Set<string>();
  for (const raw of screenshotLines(body)) {
    // a list marker, then backticks around the whole line or its target
    const line = raw.trim().replace(/^(?:[-*+]|\d+[.)])\s+/, "").replace(/`/g, "").trim();
    if (!line || /^!\[|^<img\b/i.test(line)) continue;   // an image attached by hand
    let label = "", target: string;
    const link = /^\[([^\]]*)\]\(\s*<?([^)\s>]+)>?\s*\)$/.exec(line);
    const named = /^(.+?):\s+(\/\S*|https?:\/\/\S+)$/.exec(line);
    if (link) [label, target] = [link[1], link[2]];
    else if (named) [label, target] = [named[1], named[2]];
    else if (/^(\/\S*|https?:\/\/\S+)$/.test(line)) target = line;
    else continue;   // prose
    const at = appPath(target);
    if ("refused" in at) { refused.push({ line, reason: at.refused }); continue; }
    const pathname = at.path.split(/[?#]/)[0];
    if (pathname === "/api" || pathname.startsWith("/api/")) { refused.push({ line, reason: "not a page: " + pathname + " answers JSON" }); continue; }
    if (targets.has(at.path)) { refused.push({ line, reason: "listed twice" }); continue; }
    if (shots.length >= DECLARED_LIMIT) { refused.push({ line, reason: `over the limit of ${DECLARED_LIMIT} listed shots` }); continue; }
    targets.add(at.path);
    const base = slug(label) || slug(pathname) || "home";
    shots.push({ name: unique(slug("pr-" + base), names), target: at.path });
  }
  return { shots, refused };
}

// ---- which pages and view kinds a change reaches ----

/** the route a page file serves, or null when the file is not a page */
export function routeOfPage(file: string): string | null {
  const m = /^app\/(?:(.*)\/)?page\.(?:tsx|ts|jsx|js)$/.exec(file);
  if (!m) return null;
  const parts = (m[1] || "").split("/").filter(Boolean);
  if (parts[0] === "api" || parts.some((p) => p.startsWith("_"))) return null;
  return "/" + parts.filter((p) => !/^\(.*\)$/.test(p)).join("/");
}

/**
 * The module specifiers a source names, in order, once each. JavaScript and TypeScript are read by
 * TypeScript's own scanner, which knows comments, strings, template literals and regular
 * expressions: a `/*` inside a line comment or a string starts nothing (a hand-written stripper read
 * one in app/verification/page.tsx's first comment and lost every import of the page). CSS's
 * `@import url("…")`, which is not JavaScript, is read from the source with its comments blanked.
 */
export function importsOf(source: string): string[] {
  const hits = ts.preProcessFile(source, true, true).importedFiles.map((f) => ({ at: f.pos, spec: f.fileName }));
  const css = source.replace(/\/\*[\s\S]*?\*\//g, (c) => " ".repeat(c.length));
  for (const m of css.matchAll(/@import\s+(?:url\(\s*)?["']([^"']+)["']/g)) hits.push({ at: m.index, spec: m[1] });
  const found: string[] = [];
  for (const h of hits.sort((a, b) => a.at - b.at)) if (!found.includes(h.spec)) found.push(h.spec);
  return found;
}

const EXTENSIONS = [".ts", ".tsx", ".js", ".cjs", ".mjs", ".css", ".json"];

/** POSIX normalise: no ".", no "..", no empty parts; null when it climbs above the root */
function normalise(path: string): string | null {
  const out: string[] = [];
  for (const p of path.split("/")) {
    if (!p || p === ".") continue;
    if (p === "..") { if (!out.length) return null; out.pop(); } else out.push(p);
  }
  return out.join("/");
}

/** the repo file an import names, or null for a package or a file that is not there */
export function resolveImport(from: string, spec: string, exists: (path: string) => boolean): string | null {
  let base: string | null;
  if (spec.startsWith("@/")) base = normalise(spec.slice(2));
  else if (spec.startsWith("./") || spec.startsWith("../")) base = normalise(from.split("/").slice(0, -1).join("/") + "/" + spec);
  else return null;
  if (base === null) return null;
  for (const c of [base, ...EXTENSIONS.map((e) => base + e), base + "/index.ts", base + "/index.tsx"]) if (exists(c)) return c;
  return null;
}

const CODE = /\.(?:[cm]?[jt]sx?|css)$/;

/**
 * `files` and every repo file their imports reach outside them, followed through: the data a page
 * imports from docs/ or test/, or code in mcp/ or packages/ that lib imports. `read` gives a file's
 * text, or null when it is not there; only code is read for its own imports.
 */
export function withImported(files: Record<string, string>, read: (path: string) => string | null): Record<string, string> {
  const out: Record<string, string> = { ...files };
  const has = (p: string) => Object.prototype.hasOwnProperty.call(out, p);
  const seen = new Map<string, string | null>();
  const text = (p: string) => { if (!seen.has(p)) seen.set(p, read(p)); return seen.get(p)!; };
  const exists = (p: string) => has(p) || text(p) !== null;
  const queue = Object.keys(files);
  for (let i = 0; i < queue.length; i++) {
    const file = queue[i];
    if (!CODE.test(file)) continue;
    for (const spec of importsOf(out[file])) {
      const p = resolveImport(file, spec, exists);
      if (p === null || has(p)) continue;
      out[p] = text(p) ?? "";
      queue.push(p);
    }
  }
  return out;
}

/** the routes and view kinds whose files reach a changed file through their imports */
export function affectedBy(changed: string[], files: Record<string, string>): { routes: string[]; kinds: string[] } {
  const exists = (p: string) => Object.prototype.hasOwnProperty.call(files, p);
  const deps = new Map<string, string[]>();
  for (const [file, src] of Object.entries(files)) {
    if (CODE.test(file)) deps.set(file, importsOf(src).map((s) => resolveImport(file, s, exists)).filter((p): p is string => p !== null));
  }
  const memo = new Map<string, Set<string>>();
  /** every file `root` reaches, itself included (iterative, so a cycle ends) */
  const reach = (root: string): Set<string> => {
    const hit = memo.get(root);
    if (hit) return hit;
    const seen = new Set<string>([root]);
    const stack = [root];
    while (stack.length) for (const d of deps.get(stack.pop()!) || []) if (!seen.has(d)) { seen.add(d); stack.push(d); }
    memo.set(root, seen);
    return seen;
  };
  const touches = (roots: string[]) => roots.some((r) => changed.some((c) => reach(r).has(c)));

  const routes = new Set<string>();
  const layouts = Object.keys(files).filter((f) => /^app\/(?:.*\/)?layout\.(?:tsx|ts|jsx|js)$/.test(f));
  for (const file of Object.keys(files)) {
    const route = routeOfPage(file);
    if (route === null) continue;
    const dir = file.slice(0, file.lastIndexOf("/") + 1);
    const above = layouts.filter((l) => dir.startsWith(l.slice(0, l.lastIndexOf("/") + 1)));
    if (touches([file, ...above])) routes.add(route);
  }

  const kindFiles = new Map<string, string[]>();
  const add = (k: string, f: string) => { if (!kindFiles.has(k)) kindFiles.set(k, []); kindFiles.get(k)!.push(f); };
  for (const f of Object.keys(files)) {
    const v = /^lib\/views\/([^/]+)\/./.exec(f);
    if (v) add(v[1], f);
    const p = /^app\/lab\/kinds\/([^/]+)\.tsx$/.exec(f);
    if (p && p[1] !== "index") add(p[1], f);
  }
  // a changed file of a kind counts even when the record does not hold it (deleted, or not code)
  for (const c of changed) {
    const v = /^lib\/views\/([^/]+)\/./.exec(c) || /^app\/lab\/kinds\/((?!index\.)[^/]+)\.tsx$/.exec(c);
    if (v && !kindFiles.has(v[1])) kindFiles.set(v[1], []);
  }
  const kinds = new Set<string>();
  for (const [k, fs] of kindFiles) {
    if (changed.some((c) => c.startsWith("lib/views/" + k + "/") || c === "app/lab/kinds/" + k + ".tsx") || touches(fs)) kinds.add(k);
  }
  return { routes: [...routes].sort(), kinds: [...kinds].sort() };
}

// ---- the plan ----

/** a fixed page shot; one with a `setup` acts on the page first, so it is not the same shot as its bare path */
export interface PageShot { name: string; path: string; route: string; setup?: unknown }
export interface ExampleShot { name: string; path: string; kinds: string[]; snapshot: boolean }
export interface Planned { name: string; path: string; why: string; page?: string }

/** the shots to take: the listed ones, then page shots of the routes reached, then an example per kind reached */
export function pickShots(input: {
  declared: Declared[]; routes: string[]; kinds: string[];
  pages: PageShot[]; examples: ExampleShot[]; limit: number;
}): { shots: Planned[]; notShot: { what: string; reason: string }[] } {
  const shots: Planned[] = input.declared.map((d) => ({ name: d.name, path: d.target, why: "listed under ## Screenshots" }));
  const notShot: { what: string; reason: string }[] = [];
  const paths = new Set(shots.map((s) => s.path));
  const picked: Planned[] = [];
  const take = (s: Planned, key = s.path) => { if (!paths.has(key)) { paths.add(key); picked.push(s); } };

  for (const route of [...input.routes].sort()) {
    const pages = input.pages.filter((p) => p.route === route);
    const why = "a changed file reaches " + route;
    if (pages.length) for (const p of pages) take({ name: p.name, path: p.path, why, page: p.name }, p.setup ? "setup:" + p.name : p.path);
    else if (route.includes("[")) notShot.push({ what: route, reason: "needs an id: list one of its pages under ## Screenshots" });
    else take({ name: slug(route) || "home", path: route, why });
  }
  const covered = new Set<string>();
  for (const kind of [...input.kinds].sort()) {
    if (covered.has(kind)) continue;
    const withKind = input.examples.filter((e) => e.kinds.includes(kind));
    const ex = withKind.find((e) => e.snapshot) || withKind[0];
    if (!ex) { notShot.push({ what: kind, reason: "no gallery example draws this view kind" }); continue; }
    const also = input.kinds.filter((k) => ex.kinds.includes(k));
    also.forEach((k) => covered.add(k));
    take({ name: ex.name, path: ex.path, why: "a changed file reaches the " + also.join(", ") + " view" + (also.length > 1 ? "s" : "") });
  }
  for (const [i, s] of picked.entries()) {
    if (i < input.limit) shots.push(s);
    else notShot.push({ what: s.name, reason: `over the limit of ${input.limit} shots picked from changed files: list it under ## Screenshots to take it` });
  }
  return { shots, notShot };
}

// ---- what a shot may show ----

/** every piece of text a path carries: its segments, its query values, and the documents they decode to */
function pathTexts(path: string): string[] {
  const u = new URL(path, "http://x");
  const out = u.pathname.split("/").map((s) => { try { return decodeURIComponent(s); } catch { return s; } });
  for (const [, v] of u.searchParams) {
    out.push(v);
    const doc = readUrlJson(v);
    if (doc !== null && typeof doc === "object") out.push(JSON.stringify(doc));
  }
  return out;
}

/** the known study ids a path names, anywhere in it */
export function studiesNamed(path: string, known: Iterable<string>): string[] {
  const text = pathTexts(path).join("\n");
  const found = new Set<string>();
  for (const id of known) {
    if (!id) continue;
    const re = new RegExp("(^|[^A-Za-z0-9_])" + id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(?![A-Za-z0-9_])");
    if (re.test(text)) found.add(id);
  }
  return [...found].sort();
}

/** why a shot may not be taken, or null when it may */
export function shotRefusal(path: string, known: Iterable<string>, allowed: ReadonlySet<string>): string | null {
  if (new URL(path, "http://x").searchParams.has("s")) return "a stored link (?s=) must be read before its studies can be checked";
  const off = studiesNamed(path, known).filter((s) => !allowed.has(s));
  if (!off.length) return null;
  return "names " + off.join(", ") + ", which cbioportal.org does not list as a public study: screenshots of a pull request are public";
}

/** a path with its stored link (?s=) replaced by the parameters it holds; the stored ones win */
export async function resolveStoredLink(
  path: string, read: (id: string) => Promise<Record<string, string> | null>,
): Promise<{ path: string } | { refused: string }> {
  const u = new URL(path, "http://x");
  const id = u.searchParams.get("s");
  if (id === null) return { path };
  let params: Record<string, string> | null;
  try { params = await read(id); } catch { params = null; }
  if (!params) return { refused: `the stored link ${id} could not be read from the public deployment: list the page's full address instead` };
  u.searchParams.delete("s");
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  return { path: u.pathname + u.search + u.hash };
}
