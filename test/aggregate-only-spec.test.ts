// docs/AGGREGATE-ONLY.md is the specification of aggregate-only studies, and is held to the code and
// the tests: each guarantee names code that exists and tests that exist, and no rule these tests name
// is missing from it.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";

const read = (path: string) => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const exists = (path: string) => existsSync(new URL("../" + path, import.meta.url));
const spec = read("docs/AGGREGATE-ONLY.md");

/** the files whose every rule is one of the specification's */
const OWN = readdirSync(new URL(".", import.meta.url)).filter((f) => /^(aggregate-only|explore-withhold|study-access).*test\.ts$/.test(f) && f !== "aggregate-only-spec.test.ts").map((f) => "test/" + f);

/** the titles of a file's tests and groups */
const titles = (path: string) => [...read(path).matchAll(/\b(?:test|describe)\(\s*(["'`])((?:\\.|(?!\1)[^\\])*)\1/g)].map((m) => m[2]);
/** the rules a title starts with: "R4 …", "N2, N3 …" */
const rulesOf = (path: string) => new Set(titles(path).flatMap((t) => (/^[A-Z]\d+(?:,? (?:and )?[A-Z]\d+)*(?![\w-])/.exec(t)?.[0] ?? "").match(/[A-Z]\d+/g) ?? []));

interface Guarantee { id: string; code: { path: string; names: string[] }[]; tests: { path: string; rules: string[]; quoted: string[] }[] }
const line = (block: string, kind: string) => new RegExp("^- " + kind + ": (.+)$", "m").exec(block)?.[1] ?? "";
const guarantees: Guarantee[] = spec.split(/^#{2,3} /m).filter((b) => /^A\d+\. /.test(b)).map((b) => ({
  id: /^A\d+/.exec(b)![0],
  code: line(b, "Code").split("; ").filter(Boolean).map((c) => { const [path, ...names] = [...c.matchAll(/`([^`]+)`/g)].map((m) => m[1]); return { path, names }; }),
  tests: line(b, "Tests").split("; ").filter(Boolean).map((c) => ({ path: /`([^`]+)`/.exec(c)?.[1] ?? "", quoted: [...c.matchAll(/"([^"]+)"/g)].map((m) => m[1]),
    rules: c.replace(/`[^`]*`|"[^"]*"/g, "").match(/[A-Z]\d+/g) ?? [] })),
}));

describe("docs/AGGREGATE-ONLY.md", () => {
  test("its guarantees are numbered in order, each once", () => {
    assert.ok(guarantees.length > 0);
    assert.deepEqual(guarantees.map((g) => g.id), guarantees.map((_, i) => "A" + (i + 1)));
  });
  for (const g of guarantees) test(g.id + " names code and tests that exist", () => {
    assert.ok(g.code.length, g.id + " names no code");
    assert.ok(g.tests.length, g.id + " names no test");
    for (const c of g.code) {
      assert.ok(exists(c.path), g.id + ": " + c.path + " does not exist");
      for (const n of c.names) assert.ok(read(c.path).includes(n), g.id + ": " + c.path + " has no " + n);
    }
    for (const t of g.tests) {
      assert.ok(exists(t.path), g.id + ": " + t.path + " does not exist");
      assert.ok(t.rules.length + t.quoted.length, g.id + ": which of " + t.path + "'s tests?");
      const has = rulesOf(t.path), all = titles(t.path);
      for (const r of t.rules) assert.ok(has.has(r), g.id + ": no test in " + t.path + " is titled " + r);
      for (const q of t.quoted) assert.ok(all.some((x) => x.includes(q)), g.id + ": no test in " + t.path + " is titled \"" + q + "\"");
    }
  });
  test("every rule the tests name belongs to a guarantee", () => {
    const cited = new Set(guarantees.flatMap((g) => g.tests.flatMap((t) => t.rules.map((r) => t.path + " " + r))));
    assert.deepEqual(OWN.flatMap((f) => [...rulesOf(f)].map((r) => f + " " + r)).filter((r) => !cited.has(r)), []);
  });
  test("a page that cites a guarantee cites one there is", () => {
    const ids = new Set(guarantees.map((g) => g.id));
    assert.deepEqual([...spec.matchAll(/\((A\d+)\)/g)].map((m) => m[1]).filter((id) => !ids.has(id)), []);
  });
});
