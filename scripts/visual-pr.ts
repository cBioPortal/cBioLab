// Before and after screenshots of what a pull request changes (issue #542, docs/UI.md). CI runs it
// in .github/workflows/visual.yml; it runs the same way by hand, against two servers you start.
//
//   node scripts/visual-pr.ts plan   --out=DIR [--changed=FILE | --base=REF] [--body=FILE]
//        which shots: the ones the description lists under `## Screenshots` (--body, else $PR_BODY),
//        and the ones the changed files reach (--changed: one path per line; else `git diff` from
//        the merge base with --base, default origin/master). Writes DIR/plan.json.
//   node scripts/visual-pr.ts render --out=DIR --before=URL --after=URL [--before-sha=SHA --after-sha=SHA]
//        takes each planned shot from both servers, light and dark, and compares them. Writes
//        DIR/report.json and DIR/{before,after,diff}/<name>-<scheme>.png. Exits 0 whatever it
//        finds: a difference is for a reviewer to judge (scripts/visual/comment.ts writes the comment).
//   node scripts/visual-pr.ts        --out=DIR --before=URL --after=URL [...]   plan, then render
//
// What it may show is public: a shot that names a study cbioportal.org does not list as public is
// refused before it is opened (scripts/visual/select.ts shotRefusal), and a shot on which the
// warehouse's name appears is not kept. It runs the pull request's own code, so these checks guard
// against mistakes; they are not a sandbox.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { EXAMPLE_SHOTS, PAGES, type Shot } from "./visual/shots.ts";
import { SCHEMES, compare, isNoise, pool, take, type Scheme } from "./visual/shoot.ts";
import { affectedBy, declaredShots, pickShots, resolveStoredLink, shotRefusal, withImported, type Planned } from "./visual/select.ts";
import { redact, type Report, type ReportShot, type Result } from "./visual/comment.ts";

const require = createRequire(import.meta.url);
const { launch } = require("../e2e-browser.cjs");

const arg = (name: string) => process.argv.find((a) => a.startsWith("--" + name + "="))?.slice(name.length + 3);
const ROOT = new URL("../", import.meta.url).pathname;
/** most shots taken from the files a PR changes; the ones it lists are capped on their own */
const PICK_LIMIT = Number(process.env.VISUAL_PICK_LIMIT || 30);
/** where a stored link (?s=) is read: the public deployment, which keeps the links its readers copy */
const LINKS_FROM = process.env.VISUAL_LINKS_FROM || "https://cbiolab.vercel.app";
const PUBLIC_STUDIES = "https://www.cbioportal.org/api/studies?projection=SUMMARY&pageSize=100000";
/** the committed fixture study (test/fixtures/peer-study), public by being in this repository */
const FIXTURE_STUDIES = ["cbiolab_peer_fixture"];

interface Plan { shots: Planned[]; notShot: { what: string; reason: string }[]; refused: { what: string; reason: string }[] }

/** app/ and lib/ sources, and every file they import from elsewhere in the repo, for the import graph */
function sources(): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (dir: string) => {
    for (const e of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
      const p = dir + "/" + e.name;
      if (e.isDirectory()) walk(p);
      else if (/\.(ts|tsx|js|cjs|mjs|css)$/.test(e.name)) out[p] = readFileSync(join(ROOT, p), "utf8");
    }
  };
  walk("app");
  walk("lib");
  return withImported(out, (p) => {
    const file = join(ROOT, p);
    return existsSync(file) && statSync(file).isFile() ? readFileSync(file, "utf8") : null;
  });
}

function changedFiles(): string[] {
  const file = arg("changed");
  if (file) return readFileSync(file, "utf8").split("\n").map((l) => l.trim()).filter(Boolean);
  const base = arg("base") || "origin/master";
  const mergeBase = execFileSync("git", ["merge-base", base, "HEAD"], { cwd: ROOT, encoding: "utf8" }).trim();
  return execFileSync("git", ["diff", "--name-only", mergeBase], { cwd: ROOT, encoding: "utf8" }).split("\n").filter(Boolean);
}

function plan(out: string): Plan {
  const bodyFile = arg("body");
  const body = bodyFile ? readFileSync(bodyFile, "utf8") : process.env.PR_BODY || "";
  const declared = declaredShots(body);
  const changed = changedFiles();
  const { routes, kinds } = affectedBy(changed, sources());
  const picked = pickShots({ declared: declared.shots, routes, kinds, pages: PAGES, examples: EXAMPLE_SHOTS, limit: PICK_LIMIT });
  const p: Plan = { shots: picked.shots, notShot: picked.notShot, refused: declared.refused.map((r) => ({ what: r.line, reason: r.reason })) };
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, "plan.json"), JSON.stringify(p, null, 2));
  console.log(`${changed.length} changed files reach routes [${routes.join(", ")}] and kinds [${kinds.join(", ")}]`);
  console.log(`${p.shots.length} shots planned, ${p.notShot.length} not shot, ${p.refused.length} refused`);
  for (const s of p.shots) console.log(`  ${s.name}  ${s.why}`);
  return p;
}

async function getJson(url: string): Promise<any> {
  const res = await fetch(url, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(60000) });
  if (!res.ok) throw new Error(url.split("?")[0] + " answered " + res.status);
  return res.json();
}

/**
 * The warehouse's names, which a public image must not show: its host and password always, and its
 * database and user names when they look like identifiers (a digit, "_" or "-" in them). A name
 * that is an ordinary word ("cbioportal", "default") is on many pages for other reasons, and would
 * refuse every shot.
 */
function secrets(): string[] {
  const url = process.env.CLICKHOUSE_URL || "";
  const host = url.replace(/^[a-z]+:\/\//, "").replace(/[:/].*$/, "");
  const names = [process.env.CLICKHOUSE_DB, process.env.CLICKHOUSE_USER].filter((s) => s && /[\d_-]/.test(s));
  return [host, process.env.CLICKHOUSE_PASSWORD, ...names].filter((s): s is string => !!s && s.length >= 4);
}

async function render(out: string, p: Plan) {
  const refused = [...p.refused];
  const notShot = [...p.notShot];
  const hidden = secrets();
  // the comment publishes every note, a page's own errors among them: no secret goes into the report
  const write = (shots: ReportShot[]) => {
    const report: Report = { before: arg("before-sha") || "0".repeat(40), after: arg("after-sha") || "0".repeat(40), shots, notShot, refused };
    writeFileSync(join(out, "report.json"), JSON.stringify(redact(report, hidden), null, 2));
  };
  // nothing to take: no server is asked anything (CI starts none)
  if (!p.shots.length) { write([]); console.log("no shots planned — " + join(out, "report.json")); return; }
  const before = arg("before"), after = arg("after");
  if (!before || !after) throw new Error("render needs --before=URL and --after=URL");

  // the studies the servers know, and the ones that may be shown
  let known: string[] = [];
  try {
    const both = await Promise.all([before, after].map((u) => getJson(u + "/api/studies")));
    known = [...new Set(both.flatMap((j) => (j.studies || []).map((s: { id: string }) => s.id)))];
  } catch (e) {
    refused.push({ what: "every shot", reason: "the servers' study lists could not be read (" + (e as Error).message + "), so no shot could be checked" });
  }
  const allowed = new Set(FIXTURE_STUDIES);
  try {
    for (const s of await getJson(PUBLIC_STUDIES)) if (typeof s?.studyId === "string") allowed.add(s.studyId);
  } catch (e) {
    refused.push({ what: "cbioportal.org's study list", reason: "could not be read (" + (e as Error).message + "): only the fixture study may be shown" });
  }

  const shots: (Shot & { why: string })[] = [];
  const byName = new Map([...PAGES, ...EXAMPLE_SHOTS].map((s) => [s.name, s]));
  for (const s of p.shots) {
    const resolved = await resolveStoredLink(s.path, async (id) => {
      const j = await getJson(LINKS_FROM + "/api/links/" + encodeURIComponent(id));
      return j && typeof j.params === "object" ? j.params : null;
    });
    if ("refused" in resolved) { refused.push({ what: s.path, reason: resolved.refused }); continue; }
    if (!known.length) { notShot.push({ what: s.name, reason: "not checked, so not shot" }); continue; }
    const fixed = s.page ? byName.get(s.page) : undefined;
    const why = shotRefusal(resolved.path, known, allowed) ||
      (fixed?.studies?.some((id) => !allowed.has(id)) ? "its setup opens a study cbioportal.org does not list as public" : null);
    if (why) { refused.push({ what: resolved.path, reason: why }); continue; }
    shots.push({ name: s.name, path: resolved.path, why: s.why, setup: fixed?.setup });
  }

  for (const d of ["before", "after", "diff"]) { rmSync(join(out, d), { recursive: true, force: true }); mkdirSync(join(out, d), { recursive: true }); }
  const results = new Map<string, Result[]>();
  const browser = await launch();
  const jobs = shots.flatMap((s) => SCHEMES.map((scheme) => ({ s, scheme })));
  const started = Date.now();
  await pool(jobs, Number(process.env.VISUAL_CONCURRENCY || 2), async ({ s, scheme }) => {
    const file = `${s.name}-${scheme}.png`;
    const side = async (base: string, dir: string): Promise<{ png?: Buffer; note?: string }> => {
      try {
        const t = await take(browser, base, s, scheme);
        if (hidden.some((h) => t.text.includes(h))) return { note: dir + ": the page shows the warehouse's name, so the shot is not kept" };
        writeFileSync(join(out, dir, file), t.png);
        const notes = [t.status && t.status >= 400 ? `${dir}: HTTP ${t.status}` : "", t.errors.length ? `${dir}: page errors: ${t.errors.join(" | ")}` : ""].filter(Boolean);
        return { png: t.png, note: notes.join("; ") || undefined };
      } catch (e) {
        return { note: dir + ": " + String((e as Error).message).split("\n")[0] };
      }
    };
    // both servers at once: a page that never settles costs its 3 minutes once, not twice
    const [b, a] = await Promise.all([side(before, "before"), side(after, "after")]);
    const note = [b.note, a.note].filter(Boolean).join("; ") || undefined;
    let r: Result;
    if (!a.png) r = { scheme: scheme as Scheme, status: "error", note };
    else if (!b.png) r = { scheme, status: "new", note };
    else {
      const c = compare(b.png, a.png, join(out, "diff", file));
      r = { scheme, status: !c.changed ? "same" : isNoise(c) ? "noise" : "diff", changed: c.changed, total: c.total, note: [c.note, note].filter(Boolean).join("; ") || undefined };
    }
    if (!results.has(s.name)) results.set(s.name, []);
    results.get(s.name)!.push(r);
    console.log(`${r.status.padEnd(5)} ${s.name}-${scheme}${r.changed ? "  " + r.changed + " px" : ""}${r.note ? "  " + r.note : ""}`);
  });
  await browser.close();

  write(shots.map((s) => ({
    name: s.name, path: s.path, why: s.why,
    results: (results.get(s.name) || []).sort((x, y) => SCHEMES.indexOf(x.scheme) - SCHEMES.indexOf(y.scheme)),
  })));
  console.log(`\n${jobs.length} shots in ${Math.round((Date.now() - started) / 1000)} s — ${join(out, "report.json")}`);
}

async function main() {
  const cmd = process.argv[2] && !process.argv[2].startsWith("--") ? process.argv[2] : "all";
  const out = arg("out") || join(ROOT, ".visual/pr");
  if (cmd === "plan") { plan(out); return; }
  if (cmd === "render") {
    const file = join(out, "plan.json");
    if (!existsSync(file)) throw new Error("no plan: run `node scripts/visual-pr.ts plan` first");
    await render(out, JSON.parse(readFileSync(file, "utf8")));
    return;
  }
  if (cmd === "all") { await render(out, plan(out)); return; }
  throw new Error("usage: node scripts/visual-pr.ts [plan|render] --out=DIR ...");
}

main().catch((e) => { console.error(e); process.exit(2); });
