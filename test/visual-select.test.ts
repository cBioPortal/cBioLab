// The visual PR job's selection rules (scripts/visual/select.ts): which screenshots a PR's
// description asks for, which pages and view kinds its changed files reach, which of those are
// shot, and which are refused because they name a study that is not public. Written from the
// rule's table of cases before the code; each test is named after its row.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  declaredShots,
  routeOfPage,
  importsOf,
  resolveImport,
  affectedBy,
  withImported,
  pickShots,
  studiesNamed,
  shotRefusal,
  resolveStoredLink,
} from "../scripts/visual/select.ts";
import { encodeUrlJson } from "../lib/url-json.ts";

const section = (...lines: string[]) => ["## Screenshots", ...lines].join("\n");
const targets = (body: string) => declaredShots(body).shots.map((s) => s.target);
const STUB = "export const x = 1;";
// Made-up repo paths are built from parts, so test/doc-paths.test.ts does not read them as references.
const at = (...parts: string[]) => parts.join("/");

// ── declaredShots ─────────────────────────────────────────────────────────────

test("D1 no description gives no shots and no refusals", () => {
  for (const body of [null, undefined, ""]) assert.deepEqual(declaredShots(body), { shots: [], refused: [] });
});

test("D2 a path outside a Screenshots section is not read", () => {
  assert.deepEqual(declaredShots("Some notes.\n/lab\nMore notes."), { shots: [], refused: [] });
});

test("D3 a path under ## Screenshots is a shot", () => {
  const r = declaredShots(section("/lab?tab=explore"));
  assert.equal(r.shots.length, 1);
  assert.equal(r.shots[0].target, "/lab?tab=explore");
});

test("D3b the heading may be level 3 and lower case", () => {
  const r = declaredShots("### screenshots\n/lab");
  assert.equal(r.shots.length, 1);
  assert.equal(r.shots[0].target, "/lab");
});

test("D4 the section ends at the next heading of the same level", () => {
  assert.deepEqual(targets("## Screenshots\n/lab\n## Verified\n/rationale"), ["/lab"]);
});

test("D4b a deeper heading does not end the section, a same-level one does", () => {
  assert.deepEqual(targets("## Screenshots\n/lab\n### Detail\n/rationale\n## Next\n/datasets"), ["/lab", "/rationale"]);
});

test("D5 paths inside HTML comments, one-line or multi-line, are ignored", () => {
  const r = declaredShots("## Screenshots\n<!-- /lab -->\n<!--\n/rationale\n-->\n/datasets");
  assert.deepEqual(r.shots.map((s) => s.target), ["/datasets"]);
});

test("D6 list markers and code spans around a path are read through", () => {
  assert.deepEqual(targets(section("- /a", "* /b", "1. /c", "`/d`", "- `/e`")), ["/a", "/b", "/c", "/d", "/e"]);
});

test("D7 a named line gives a pr- name", () => {
  const r = declaredShots(section("Toolbar zoom: /lab?tab=analysis"));
  assert.equal(r.shots.length, 1);
  assert.equal(r.shots[0].name, "pr-toolbar-zoom");
  assert.equal(r.shots[0].target, "/lab?tab=analysis");
});

test("D8 a Markdown link names its shot, and a cBioLab URL gives its path", () => {
  const r = declaredShots(section("[Toolbar](/lab?x=1)", "- [Dark menu](https://cbiolab.vercel.app/lab?y=2)"));
  assert.deepEqual(r.shots.map((s) => s.name), ["pr-toolbar", "pr-dark-menu"]);
  assert.deepEqual(r.shots.map((s) => s.target), ["/lab?x=1", "/lab?y=2"]);
});

test("D9 cBioLab, localhost and 127.0.0.1 URLs give their path, query and hash", () => {
  const r = declaredShots(section(
    "https://cbiolab.vercel.app/portal/results?study=a",
    "http://localhost:3000/lab?z=1",
    "http://127.0.0.1:3109/rationale#x",
  ));
  assert.deepEqual(r.shots.map((s) => s.target), ["/portal/results?study=a", "/lab?z=1", "/rationale#x"]);
});

test("D10 another site's URL is refused", () => {
  const r = declaredShots(section("https://www.cbioportal.org/results?x=1"));
  assert.deepEqual(r.shots, []);
  assert.equal(r.refused.length, 1);
  assert.match(r.refused[0].reason, /not a cBioLab address/);
});

test("D11 an image attached by hand is neither a shot nor a refusal", () => {
  const r = declaredShots(section("![shot](https://github.com/user-attachments/assets/abc)", '<img src="https://x/y.png">'));
  assert.deepEqual(r, { shots: [], refused: [] });
});

test("D12 prose with no path or URL is ignored", () => {
  assert.deepEqual(declaredShots(section("Before and after of the toolbar:")), { shots: [], refused: [] });
});

test("D13 an API path is refused as not a page", () => {
  const r = declaredShots(section("/api/studies"));
  assert.deepEqual(r.shots, []);
  assert.ok(r.refused.length > 0);
  assert.ok(r.refused.some((x) => /not a page/.test(x.reason)), JSON.stringify(r.refused));
});

test("D14 past 20 paths the rest are refused with the limit named", () => {
  const lines = Array.from({ length: 25 }, (_, i) => "/p" + (i + 1));
  const r = declaredShots(section(...lines));
  assert.deepEqual(r.shots.map((s) => s.target), lines.slice(0, 20));
  assert.equal(r.refused.length, 5);
  for (const x of r.refused) assert.match(x.reason, /limit of 20/);
});

test("D15 the same path twice is shot once and the repeat refused", () => {
  const r = declaredShots(section("/lab", "/lab"));
  assert.equal(r.shots.length, 1);
  assert.equal(r.refused.length, 1);
  assert.match(r.refused[0].reason, /twice/);
});

test("D16 an unnamed shot is named from its path, and every name is a short pr- slug", () => {
  const named = declaredShots(section("/portal/results?study=a", "/"));
  assert.deepEqual(named.shots.map((s) => s.name), ["pr-portal-results", "pr-home"]);
  const long = "/" + Array.from({ length: 8 }, () => "abcdefgh").join("/");
  const r = declaredShots(section(
    "/portal/results?study=a", "/", long, "/lab?tab=analysis",
    "Über Menu!!: /lab?q=1", "A Very Long Name That Goes On And On And On Past The Limit: /lab?q=2",
  ));
  assert.ok(r.shots.length >= 6, JSON.stringify(r));
  for (const s of r.shots) {
    assert.match(s.name, /^pr-[a-z0-9-]+$/);
    assert.ok(s.name.length <= 48, s.name);
    assert.ok(!s.name.endsWith("-"), s.name);
  }
});

test("D17 two targets with the same name are told apart by a suffix", () => {
  assert.deepEqual(declaredShots(section("/lab?a=1", "/lab?b=2")).shots.map((s) => s.name), ["pr-lab", "pr-lab-2"]);
});

test("D18 CRLF line endings read the same as LF", () => {
  const body = [
    "Intro", "## Screenshots", "Toolbar zoom: /lab?tab=analysis", "- [Dark menu](https://cbiolab.vercel.app/lab?y=2)",
    "### Detail", "/rationale", "/api/studies", "/lab?tab=analysis", "<!--", "/hidden", "-->", "## Next", "/datasets",
  ];
  assert.deepEqual(declaredShots(body.join("\r\n")), declaredShots(body.join("\n")));
});

test("D19 a stored link is kept as written", () => {
  const r = declaredShots(section("/lab?s=AbCdEf"));
  assert.equal(r.shots.length, 1);
  assert.equal(r.shots[0].target, "/lab?s=AbCdEf");
});

test("D20 a colon with no path after it is prose", () => {
  assert.deepEqual(declaredShots(section("Name: not-a-path")), { shots: [], refused: [] });
});

// ── routeOfPage ───────────────────────────────────────────────────────────────

test("R1 the root page is /", () => assert.equal(routeOfPage(at("app", "page.tsx")), "/"));
test("R2 a folder's page is its path", () => assert.equal(routeOfPage(at("app/lab", "page.tsx")), "/lab"));
test("R3 a dynamic segment is kept as written", () => assert.equal(routeOfPage(at("app/campaign/[id]", "page.tsx")), "/campaign/[id]"));
test("R4 a (group) folder is not part of the route", () => assert.equal(routeOfPage(at("app/(marketing)/about", "page.tsx")), "/about"));
test("R5 a file that is not a page has no route", () => {
  assert.equal(routeOfPage(at("app/lab/kinds", "plot.tsx")), null);
  assert.equal(routeOfPage(at("lib", "x.ts")), null);
});
test("R6 a page under app/api is not a page", () => assert.equal(routeOfPage(at("app/api/studies", "page.tsx")), null));
test("R7 a page under a _private folder is not routed", () => assert.equal(routeOfPage(at("app/_ui", "page.tsx")), null));

// ── importsOf ─────────────────────────────────────────────────────────────────

const includesAll = (got: string[], want: string[]) => {
  for (const w of want) assert.ok(got.includes(w), w + " not in " + JSON.stringify(got));
};

test("I1 default and named imports, either quote", () => {
  includesAll(importsOf(`import a from "./a";\nimport { b } from '../b.ts';\n`), ["./a", "../b.ts"]);
});
test("I2 a side-effect import", () => includesAll(importsOf(`import "./style.css";\n`), ["./style.css"]));
test("I3 re-exports", () => includesAll(importsOf(`export * from "./c";\nexport { d } from "./d";\n`), ["./c", "./d"]));
test("I4 dynamic import and require", () => {
  includesAll(importsOf(`const m = await import("./e");\nrequire("./f.cjs")\n`), ["./e", "./f.cjs"]);
});
test("I5 a type-only import", () => includesAll(importsOf(`import type { T } from "./types";\n`), ["./types"]));
test("I6 an import over several lines", () => includesAll(importsOf(`import {\n  a,\n  b,\n} from "./multi";\n`), ["./multi"]));
test("I7 CSS @import, plain, url() and a package", () => {
  includesAll(importsOf(`@import "./theme.css";\n@import url("./x.css");\n@import "tailwindcss";\n`), ["./theme.css", "./x.css", "tailwindcss"]);
});
test("I8 a quoted path in a comment is not an import", () => {
  assert.ok(!importsOf(`// see "./nope"\nexport const x = 1;\n`).includes("./nope"));
});
test("I9 a /* inside a line comment starts no block comment", () => {
  includesAll(importsOf(`// reads docs/*.json\nimport a from "./a";\n/** doc */\nimport b from "./b";\n`), ["./a", "./b"]);
});
test("I10 a /* and a */ inside strings start and end nothing", () => {
  includesAll(importsOf(`const g = "lib/*";\nconst m = import("./c");\nconst h = "*/";\n`), ["./c"]);
});
test("I11 a // inside a string ends nothing", () => {
  includesAll(importsOf(`const s = 'a//b'; const m = import("./e");\n`), ["./e"]);
});
test("I12 an import with an attribute", () => {
  includesAll(importsOf(`import j from "./j.json" with { type: "json" };\n`), ["./j.json"]);
});
test("I13 an import inside a block comment or a template literal is not an import", () => {
  const got = importsOf(`/* import x from "./nope" */\nconst t = \`import("./nope2")\`;\nexport const y = 1;\n`);
  assert.ok(!got.includes("./nope"), JSON.stringify(got));
  assert.ok(!got.includes("./nope2"), JSON.stringify(got));
});
test("I14 the verification page's imports, its JSON ones included", () => {
  const src = readFileSync(new URL("../app/verification/page.tsx", import.meta.url), "utf8");
  includesAll(importsOf(src), ["../../lib/verification.ts", "../../docs/verification/portal-parity.json"]);
});

// ── resolveImport ─────────────────────────────────────────────────────────────

const existsIn = (...paths: string[]) => {
  const set = new Set(paths);
  return (p: string) => set.has(p);
};

test("M1 a relative specifier with its extension", () => {
  assert.equal(resolveImport(at("lib", "a.ts"), "./b.ts", existsIn(at("lib", "a.ts"), at("lib", "b.ts"))), at("lib", "b.ts"));
});
test("M2 an extension is tried when the specifier has none", () => {
  assert.equal(resolveImport(at("lib", "a.ts"), "./b", existsIn(at("lib", "a.ts"), at("lib", "b.tsx"))), at("lib", "b.tsx"));
});
test("M3 a folder resolves to its index", () => {
  assert.equal(resolveImport(at("lib", "a.ts"), "./dir", existsIn(at("lib", "a.ts"), at("lib/dir", "index.ts"))), at("lib/dir", "index.ts"));
});
test("M4 parent folders", () => {
  assert.equal(resolveImport(at("app/lab", "x.tsx"), "../../lib/c", existsIn(at("app/lab", "x.tsx"), at("lib", "c.ts"))), at("lib", "c.ts"));
});
test("M5 @/ is the repo root", () => {
  assert.equal(resolveImport(at("app", "x.tsx"), "@/lib/d", existsIn(at("app", "x.tsx"), at("lib", "d.ts"))), at("lib", "d.ts"));
});
test("M6 a package is not a repo file", () => {
  const exists = existsIn(at("lib", "a.ts"), at("lib", "b.ts"));
  for (const spec of ["react", "next/server", "@cbiolab/importer"]) assert.equal(resolveImport(at("lib", "a.ts"), spec, exists), null, spec);
});
test("M7 a missing file resolves to null", () => {
  assert.equal(resolveImport(at("lib", "a.ts"), "./missing", existsIn()), null);
});

// ── affectedBy ────────────────────────────────────────────────────────────────

test("A1 a page's import changed affects that page", () => {
  const files = { [at("app/lab", "page.tsx")]: `import Panel from "./panel";\n`, [at("app/lab", "panel.tsx")]: STUB };
  assert.deepEqual(affectedBy([at("app/lab", "panel.tsx")], files), { routes: ["/lab"], kinds: [] });
});

test("A2 the root layout's import affects every page", () => {
  const files = {
    [at("app", "layout.tsx")]: `import "./globals.css";\n`,
    "app/globals.css": "body { margin: 0; }\n",
    [at("app", "page.tsx")]: STUB,
    [at("app/lab", "page.tsx")]: STUB,
  };
  assert.deepEqual(affectedBy(["app/globals.css"], files).routes, ["/", "/lab"]);
});

test("A3 a folder's layout affects only the pages under it", () => {
  const files = {
    [at("app/lab", "layout.tsx")]: `import { Menu } from "../_ui/menu";\n`,
    [at("app/lab", "page.tsx")]: STUB,
    [at("app/_ui", "menu.tsx")]: STUB,
    [at("app/rationale", "page.tsx")]: STUB,
  };
  assert.deepEqual(affectedBy([at("app/_ui", "menu.tsx")], files).routes, ["/lab"]);
});

test("A4 a shared file reached from two kinds affects both", () => {
  const files = {
    [at("lib/views/plot", "figure.ts")]: `import { axis } from "../../chart/axis.ts";\n`,
    [at("lib/views/survival", "figure.ts")]: `import { axis } from "../../chart/axis.ts";\n`,
    [at("lib/chart", "axis.ts")]: STUB,
  };
  assert.deepEqual(affectedBy([at("lib/chart", "axis.ts")], files).kinds, ["plot", "survival"]);
});

test("A5 a kind's page file reaches its imports", () => {
  const files = { [at("app/lab/kinds", "hla.tsx")]: `import { X } from "../../_ui/x";\n`, [at("app/_ui", "x.tsx")]: STUB };
  assert.ok(affectedBy([at("app/_ui", "x.tsx")], files).kinds.includes("hla"));
});

test("A6 a registry in lib/views belongs to no kind", () => {
  const files = { [at("lib/views", "index.ts")]: `import { run } from "./plot/run.ts";\n`, [at("lib/views/plot", "run.ts")]: STUB };
  assert.deepEqual(affectedBy([at("lib/views", "index.ts")], files).kinds, []);
});

test("A7 an import cycle is followed once, without hanging", () => {
  const files = {
    [at("lib", "a.ts")]: `import { b } from "./b";\nexport const a = 1;\n`,
    [at("lib", "b.ts")]: `import { a } from "./a";\nexport const b = 1;\n`,
    [at("app", "page.tsx")]: `import { a } from "../lib/a";\n`,
  };
  assert.deepEqual(affectedBy([at("lib", "b.ts")], files).routes, ["/"]);
});

test("A8 files outside app/ and lib/ affect nothing", () => {
  const files = { [at("app/lab", "page.tsx")]: `import Panel from "./panel";\n`, [at("app/lab", "panel.tsx")]: STUB, [at("lib/views/plot", "run.ts")]: STUB };
  assert.deepEqual(affectedBy([at("docs", "UI.md"), at("test", "x.test.ts")], files), { routes: [], kinds: [] });
});

test("A9 an API route is not a page", () => {
  const files = { [at("app/api/x", "route.ts")]: `import { q } from "../../../lib/q";\n`, [at("lib", "q.ts")]: STUB };
  assert.deepEqual(affectedBy([at("lib", "q.ts")], files).routes, []);
});

test("A10 a dynamic route is named with its segment", () => {
  const files = { [at("app/campaign/[id]", "page.tsx")]: `import { A } from "../../_c/a";\n`, [at("app/_c", "a.tsx")]: STUB };
  assert.deepEqual(affectedBy([at("app/_c", "a.tsx")], files).routes, ["/campaign/[id]"]);
});

test("A11 a changed file in a kind's folder affects that kind though nothing imports it", () => {
  const files = { [at("lib/views/plot", "run.ts")]: STUB };
  assert.deepEqual(affectedBy([at("lib/views/plot", "run.ts")], files).kinds, ["plot"]);
});

test("A12 an @/ import is followed", () => {
  const files = { [at("app/x", "page.tsx")]: `import { y } from "@/lib/y";\n`, [at("lib", "y.ts")]: STUB };
  assert.deepEqual(affectedBy([at("lib", "y.ts")], files).routes, ["/x"]);
});

// ── withImported ──────────────────────────────────────────────────────────────

// a fake repo outside `files`: read gives a file's text, or null when it is not there; every call is recorded
const repo = (texts: Record<string, string>) => {
  const calls: string[] = [];
  const read = (p: string) => { calls.push(p); return Object.prototype.hasOwnProperty.call(texts, p) ? texts[p] : null; };
  return { calls, read };
};

test("W1 a JSON file a page imports is added, and changing it affects the page", () => {
  const files = { [at("app/v", "page.tsx")]: `import a from "../../docs/a.json" with { type: "json" };\n` };
  const result = withImported(files, repo({ [at("docs", "a.json")]: "{}" }).read);
  assert.ok(at("docs", "a.json") in result, JSON.stringify(Object.keys(result)));
  assert.deepEqual(affectedBy([at("docs", "a.json")], result).routes, ["/v"]);
});

test("W2 code files outside the sources are followed through their own imports", () => {
  const files = {
    [at("app/p", "page.tsx")]: `import { a } from "../../lib/a";\n`,
    [at("lib", "a.ts")]: `import { t } from "../mcp/t.ts";\nexport const a = t;\n`,
  };
  const result = withImported(files, repo({
    [at("mcp", "t.ts")]: `import { x } from "../packages/q/x.ts";\nexport const t = x;\n`,
    [at("packages/q", "x.ts")]: STUB,
  }).read);
  assert.ok(at("mcp", "t.ts") in result, JSON.stringify(Object.keys(result)));
  assert.ok(at("packages/q", "x.ts") in result, JSON.stringify(Object.keys(result)));
  assert.deepEqual(affectedBy([at("packages/q", "x.ts")], result).routes, ["/p"]);
});

test("W3 an import of a file that is not there is not added, and does not throw", () => {
  const files = { [at("app/v", "page.tsx")]: `import { m } from "./missing";\n` };
  const result = withImported(files, repo({}).read);
  assert.deepEqual(Object.keys(result).sort(), Object.keys(files).sort());
});

test("W4 a package is never read", () => {
  const files = { [at("app/v", "page.tsx")]: `import React from "react";\nimport x from "@cbiolab/importer";\n` };
  const r = repo({});
  withImported(files, r.read);
  const bad = r.calls.filter((p) => p.startsWith("react") || p.startsWith("@cbiolab"));
  assert.deepEqual(bad, []);
});

test("W5 every input entry is kept with its text, and the input is not mutated", () => {
  const files = {
    [at("app/v", "page.tsx")]: `import a from "../../docs/a.json" with { type: "json" };\nimport { b } from "../../lib/b";\n`,
    [at("lib", "b.ts")]: STUB,
    "app/globals.css": "body { margin: 0; }\n",
  };
  const before = structuredClone(files);
  const result = withImported(files, repo({ [at("docs", "a.json")]: "{}" }).read);
  for (const [p, src] of Object.entries(before)) assert.equal(result[p], src, p);
  assert.deepEqual(files, before);
});

test("W6 an import cycle outside the sources is followed once, both files added", () => {
  const files = { [at("lib", "s.ts")]: `import { a } from "../x/a";\n` };
  const result = withImported(files, repo({
    [at("x", "a.ts")]: `import { b } from "./b";\nexport const a = 1;\n`,
    [at("x", "b.ts")]: `import { a } from "./a";\nexport const b = 1;\n`,
  }).read);
  assert.ok(at("x", "a.ts") in result, JSON.stringify(Object.keys(result)));
  assert.ok(at("x", "b.ts") in result, JSON.stringify(Object.keys(result)));
});

// ── pickShots ─────────────────────────────────────────────────────────────────

type Example = { name: string; path: string; kinds: string[]; snapshot: boolean };
type Page = { name: string; path: string; route: string };
const plan = (o: {
  declared?: { name: string; target: string }[]; routes?: string[]; kinds?: string[];
  pages?: Page[]; examples?: Example[]; limit?: number;
}) => pickShots({
  declared: o.declared ?? [], routes: o.routes ?? [], kinds: o.kinds ?? [],
  pages: o.pages ?? [], examples: o.examples ?? [], limit: o.limit ?? 10,
});
const ex = (name: string, kinds: string[], snapshot: boolean): Example => ({ name, path: "/lab?example=" + name, kinds, snapshot });
const LAB_A: Page = { name: "lab-a", path: "/lab?tab=1", route: "/lab" };
const LAB_B: Page = { name: "lab-b", path: "/lab?tab=2", route: "/lab" };
const RAT: Page = { name: "rat", path: "/rationale", route: "/rationale" };

test("P1 nothing to shoot", () => {
  assert.deepEqual(plan({}), { shots: [], notShot: [] });
});

test("P2 a declared shot is planned, citing the Screenshots section", () => {
  const r = plan({ declared: [{ name: "pr-a", target: "/x" }] });
  assert.equal(r.shots.length, 1);
  assert.equal(r.shots[0].name, "pr-a");
  assert.equal(r.shots[0].path, "/x");
  assert.match(r.shots[0].why, /Screenshots/);
});

test("P3 an affected route takes every page shot tagged with it, and no other", () => {
  const r = plan({ routes: ["/lab"], pages: [LAB_A, LAB_B, RAT] });
  assert.deepEqual(r.shots.map((s) => s.name), ["lab-a", "lab-b"]);
  for (const s of r.shots) assert.ok(s.why.includes("/lab"), s.why);
});

test("P4 a route with no page shot is shot at its own path", () => {
  const r = plan({ routes: ["/datasets"], pages: [LAB_A, RAT] });
  assert.equal(r.shots.length, 1);
  assert.equal(r.shots[0].name, "datasets");
  assert.equal(r.shots[0].path, "/datasets");
});

test("P5 a dynamic route with no page shot is not shot, and says it needs an id", () => {
  const r = plan({ routes: ["/campaign/[id]"] });
  assert.deepEqual(r.shots, []);
  assert.ok(r.notShot.some((n) => n.what === "/campaign/[id]" && /needs an id/.test(n.reason)), JSON.stringify(r.notShot));
});

test("P6 the root route with no page shot is the home shot", () => {
  const r = plan({ routes: ["/"] });
  assert.equal(r.shots.length, 1);
  assert.equal(r.shots[0].name, "home");
  assert.equal(r.shots[0].path, "/");
});

test("P7 a kind is shot through its snapshot example", () => {
  const r = plan({ kinds: ["plot"], examples: [ex("e1", ["compare"], true), ex("e2", ["plot"], false), ex("e3", ["plot"], true)] });
  assert.deepEqual(r.shots.map((s) => s.name), ["e3"]);
  assert.ok(r.shots[0].why.includes("plot"), r.shots[0].why);
});

test("P8 with no snapshot example, the kind's first example", () => {
  const r = plan({ kinds: ["plot"], examples: [ex("e2", ["plot"], false), ex("e4", ["plot"], false)] });
  assert.deepEqual(r.shots.map((s) => s.name), ["e2"]);
});

test("P9 one example covering two kinds is shot once", () => {
  const r = plan({ kinds: ["plot", "survival"], examples: [ex("e5", ["plot", "survival"], true)] });
  assert.deepEqual(r.shots.map((s) => s.name), ["e5"]);
});

test("P10 a kind with no example is listed as not shot", () => {
  const r = plan({ kinds: ["nokind"] });
  assert.deepEqual(r.shots, []);
  assert.ok(r.notShot.some((n) => n.what === "nokind" && /no gallery example/.test(n.reason)), JSON.stringify(r.notShot));
});

test("P11 past the limit, the rest are listed as not shot with the limit named", () => {
  const r = plan({ limit: 2, routes: ["/lab"], kinds: ["plot"], pages: [LAB_A, LAB_B], examples: [ex("ex-plot", ["plot"], true)] });
  assert.deepEqual(r.shots.map((s) => s.name), ["lab-a", "lab-b"]);
  assert.ok(r.notShot.some((n) => /plot/.test(n.what) && /limit of 2/.test(n.reason)), JSON.stringify(r.notShot));
});

test("P12 a path both declared and picked is shot once, under the declared name", () => {
  const r = plan({ declared: [{ name: "pr-tab", target: "/lab?tab=1" }], routes: ["/lab"], pages: [LAB_A] });
  const at = r.shots.filter((s) => s.path === "/lab?tab=1");
  assert.equal(at.length, 1);
  assert.equal(at[0].name, "pr-tab");
});

test("P13 the limit counts picked shots only, never declared ones", () => {
  const declared = [{ name: "pr-a", target: "/a" }, { name: "pr-b", target: "/b" }, { name: "pr-c", target: "/c" }];
  const r = plan({ limit: 1, declared, routes: ["/lab"], pages: [LAB_A, LAB_B] });
  assert.deepEqual(r.shots.map((s) => s.name), ["pr-a", "pr-b", "pr-c", "lab-a"]);
  assert.ok(r.notShot.some((n) => /lab-b/.test(n.what) && /limit of 1/.test(n.reason)), JSON.stringify(r.notShot));
});

test("P14 declared first, then page shots by sorted route, then examples by sorted kind", () => {
  const r = plan({
    declared: [{ name: "pr-d", target: "/d" }],
    routes: ["/rationale", "/lab"],
    kinds: ["survival", "plot"],
    pages: [RAT, LAB_A],
    examples: [ex("e-surv", ["survival"], true), ex("e-plot", ["plot"], true)],
  });
  assert.deepEqual(r.shots.map((s) => s.name), ["pr-d", "lab-a", "rat", "e-plot", "e-surv"]);
});

test("P15 a page shot with a setup is not the same shot as its bare path", () => {
  const labA: Page = { name: "lab-a", path: "/lab?tab=x", route: "/lab" };
  const labB: Page & { setup: () => Promise<void> } = { name: "lab-b", path: "/lab?tab=x", route: "/lab", setup: async () => {} };
  const r = plan({ declared: [{ name: "pr-x", target: "/lab?tab=x" }], routes: ["/lab"], pages: [labA, labB], limit: 10 });
  assert.deepEqual(r.shots.map((s) => s.name), ["pr-x", "lab-b"]);
});

// ── studiesNamed ──────────────────────────────────────────────────────────────

const KNOWN = ["msk_chord_2024", "brca_tcga", "brca_tcga_pan_can_atlas_2018", "cbiolab_peer_fixture", "secret_study"];

test("S1 a study in a query value", () => {
  assert.deepEqual(studiesNamed("/portal/results?study=msk_chord_2024&genes=KRAS", KNOWN), ["msk_chord_2024"]);
});
test("S2 a comma-separated list", () => {
  assert.deepEqual(studiesNamed("/x?studies=brca_tcga,secret_study", KNOWN), ["brca_tcga", "secret_study"]);
});
test("S3 a percent-encoded list", () => {
  assert.deepEqual(studiesNamed("/x?cancer_study_list=brca_tcga%2Csecret_study", KNOWN), ["brca_tcga", "secret_study"]);
});
test("S4 inside a compressed document", () => {
  assert.deepEqual(studiesNamed("/lab?doc=" + encodeUrlJson({ study: "secret_study", views: [] }), KNOWN), ["secret_study"]);
});
test("S5 inside a plain base64url document", () => {
  const plain = Buffer.from(JSON.stringify({ study: ["msk_chord_2024"] })).toString("base64url");
  assert.deepEqual(studiesNamed("/lab?doc=" + plain, KNOWN), ["msk_chord_2024"]);
});
test("S6 whole ids only: a longer id does not name its prefix", () => {
  assert.deepEqual(studiesNamed("/x?study=brca_tcga_pan_can_atlas_2018", KNOWN), ["brca_tcga_pan_can_atlas_2018"]);
});
test("S7 an id after a colon", () => {
  assert.deepEqual(studiesNamed("/x?study=b:cbiolab_peer_fixture", KNOWN), ["cbiolab_peer_fixture"]);
});
test("S8 an unknown id names nothing", () => {
  assert.deepEqual(studiesNamed("/x?study=unknown_one", KNOWN), []);
});
test("S9 an id in a path segment", () => {
  assert.deepEqual(studiesNamed("/patient/secret_study/P-1", KNOWN), ["secret_study"]);
});
test("S10 a value that is not a document does not throw", () => {
  assert.deepEqual(studiesNamed("/x?doc=not-a-document", KNOWN), []);
});
test("S11 a document in a parameter other than doc", () => {
  assert.deepEqual(studiesNamed("/x?filters=" + encodeUrlJson([{ study: "secret_study" }]), KNOWN), ["secret_study"]);
});

// ── shotRefusal ───────────────────────────────────────────────────────────────

test("B1 a path naming only allowed studies is not refused", () => {
  assert.equal(shotRefusal("/x?studies=brca_tcga,msk_chord_2024", KNOWN, new Set(["brca_tcga", "msk_chord_2024"])), null);
});
test("B2 a path naming a study that is not allowed is refused by name", () => {
  const reason = shotRefusal("/x?study=secret_study", KNOWN, new Set(["brca_tcga"]));
  assert.ok(reason !== null);
  assert.ok(reason.includes("secret_study"), reason);
  assert.match(reason, /public/);
});
test("B3 a path naming no study is not refused", () => {
  assert.equal(shotRefusal("/lab?tab=analysis", KNOWN, new Set(["brca_tcga"])), null);
});
test("B4 an unresolved stored link is refused", () => {
  const reason = shotRefusal("/lab?s=AbCdEf", KNOWN, new Set(["brca_tcga"]));
  assert.ok(reason !== null);
  assert.match(reason, /stored link/);
});

// ── resolveStoredLink ─────────────────────────────────────────────────────────

const fakeRead = (answer: () => Promise<Record<string, string> | null>) => {
  const calls: string[] = [];
  const read = (id: string) => { calls.push(id); return answer(); };
  return { calls, read };
};
const parse = (path: string) => new URL(path, "http://shot.invalid");

test("L1 a path with no s parameter is returned unread", async () => {
  const f = fakeRead(async () => ({ doc: "1.xyz" }));
  assert.deepEqual(await resolveStoredLink("/lab?tab=analysis", f.read), { path: "/lab?tab=analysis" });
  assert.deepEqual(f.calls, []);
});

test("L2 the stored parameters replace s", async () => {
  const f = fakeRead(async () => ({ doc: "1.xyz" }));
  const r = await resolveStoredLink("/lab?s=ID&tab=analysis", f.read);
  assert.ok("path" in r, JSON.stringify(r));
  const u = parse(r.path);
  assert.equal(u.pathname, "/lab");
  assert.equal(u.searchParams.has("s"), false);
  assert.equal(u.searchParams.get("tab"), "analysis");
  assert.equal(u.searchParams.get("doc"), "1.xyz");
  assert.deepEqual(f.calls, ["ID"]);
});

test("L3 a stored parameter wins over the one in the path", async () => {
  const f = fakeRead(async () => ({ tab: "explore" }));
  const r = await resolveStoredLink("/lab?s=ID&tab=analysis", f.read);
  assert.ok("path" in r, JSON.stringify(r));
  assert.equal(parse(r.path).searchParams.get("tab"), "explore");
});

test("L4 a stored link that is not found is refused", async () => {
  const r = await resolveStoredLink("/lab?s=ID", fakeRead(async () => null).read);
  assert.ok("refused" in r, JSON.stringify(r));
  assert.match(r.refused, /stored link/);
});

test("L5 a read that fails is a refusal, not a throw", async () => {
  const rejecting = await resolveStoredLink("/lab?s=ID", fakeRead(async () => { throw new Error("down"); }).read);
  assert.ok("refused" in rejecting, JSON.stringify(rejecting));
  assert.match(rejecting.refused, /stored link/);
  const throwing = await resolveStoredLink("/lab?s=ID", () => { throw new Error("down"); });
  assert.ok("refused" in throwing, JSON.stringify(throwing));
  assert.match(throwing.refused, /stored link/);
});

test("L6 the hash is kept", async () => {
  const r = await resolveStoredLink("/lab?s=ID#frag", fakeRead(async () => ({ doc: "1.xyz" })).read);
  assert.ok("path" in r, JSON.stringify(r));
  assert.equal(parse(r.path).hash, "#frag");
});
