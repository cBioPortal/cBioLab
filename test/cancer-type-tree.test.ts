// The cancer type tree as cBioPortal's query page draws it (lib/cancer-type-tree.ts).
// Legacy source: cbioportal-frontend master 704c8ba —
// - src/shared/components/query/CancerStudyTreeData.ts: each type's parent chain up to the root (id
//   "tissue", name "All"); types and studies `_.sortBy(name)` (code-unit order, ties keep input order);
//   priority categories are root children BEFORE the sorted types, in config order, each holding its
//   listed studies in config order.
// - StudyListLogic.ts FilteredCancerTreeView.getChildCancerTypes / getChildCancerStudies: a type whose
//   depth (ancestors, the root counting; top-level = 1) is below skin_query_max_tree_depth (default 3)
//   lists its own studies then its child types; a type AT that depth lists all descendant studies, flat,
//   and no child types; a type with no shown study under it is not drawn;
//   map_node_filterBySelectedCancerTypes: with types picked, only those root children are drawn.
// - CancerStudySelector.tsx CancerTypeList: the root's children with their counts of shown studies.
// - QueryStore.ts selectCancerType: a plain click picks that type alone, or clears when it is the only
//   pick; a Ctrl-click toggles it.
// cBioLab decisions: a study with no type path goes under a top-level group "Other"; a path is a list of
// type names from the top-level type down to the study's own type.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { typePath, studyTree, typeNav, pickTypes, type TypeNode } from "../lib/cancer-type-tree.ts";
import { searchStudies } from "../lib/study-search.ts";

const types = new Map<string, { name: string; parent: string }>([
  ["breast", { name: "Breast", parent: "tissue" }],
  ["brca", { name: "Invasive Breast Carcinoma", parent: "breast" }],
  ["idc", { name: "Breast Invasive Ductal Carcinoma", parent: "brca" }],
  ["idcx", { name: "IDC Subtype X", parent: "idc" }],
  ["lung", { name: "Lung", parent: "tissue" }],
  ["nsclc", { name: "Non-Small Cell Lung Cancer", parent: "lung" }],
  ["loop1", { name: "Loop", parent: "loop2" }],
  ["loop2", { name: "Loop Two", parent: "loop1" }],
]);

interface Study { id: string; name: string; typePath?: string[]; cancerType?: string }

const BREAST = "Breast";
const IBC = "Invasive Breast Carcinoma";
const IDC = "Breast Invasive Ductal Carcinoma";

const s1: Study = { id: "s1", name: "b1", typePath: [BREAST] };
const s2: Study = { id: "s2", name: "a2", typePath: [BREAST, IBC] };
const s3: Study = { id: "s3", name: "c3", typePath: [BREAST, IBC, IDC] };
const s4: Study = { id: "s4", name: "d4", typePath: [BREAST, IBC, IDC, "IDC Subtype X"] };
const s5: Study = { id: "s5", name: "e5", typePath: ["Lung", "Non-Small Cell Lung Cancer"] };
const s6: Study = { id: "s6", name: "f6" };
const ALL = [s1, s2, s3, s4, s5, s6];
const PRI = [{ name: "Pri", ids: ["s5", "zz", "s1"] }];

const names = (nodes: TypeNode<Study>[]) => nodes.map((n) => n.name);
const ids = (studies: Study[]) => studies.map((s) => s.id);
/** every node named `name`, depth-first */
function lookup(nodes: TypeNode<Study>[], name: string): TypeNode<Study>[] {
  return nodes.flatMap((n) => [...(n.name === name ? [n] : []), ...lookup(n.children, name)]);
}
function find(nodes: TypeNode<Study>[], name: string): TypeNode<Study> {
  const [hit] = lookup(nodes, name);
  assert.ok(hit, `no node named ${name}`);
  return hit;
}
function allKeys(nodes: TypeNode<Study>[]): string[] {
  return nodes.flatMap((n) => [n.key, ...allKeys(n.children)]);
}

describe("cancer type tree: a type's path", () => {
  test("P1 a deep type's path runs from its top-level type down to itself", () => {
    assert.deepEqual(typePath("idcx", types), [BREAST, IBC, IDC, "IDC Subtype X"]);
  });
  test("P2 a top-level type's path is itself", () => {
    assert.deepEqual(typePath("breast", types), [BREAST]);
  });
  test("P3 an unknown type has an empty path", () => {
    assert.deepEqual(typePath("nope", types), []);
  });
  test("P4 a parent cycle stops at a type already seen", () => {
    assert.deepEqual(typePath("loop1", types), ["Loop Two", "Loop"]);
  });
  test("P5 a parent missing from the map ends the path", () => {
    const m = new Map([["x", { name: "X", parent: "gone" }]]);
    assert.deepEqual(typePath("x", m), ["X"]);
  });
});

describe("cancer type tree: the tree", () => {
  test("T1 root children sorted by name, \"Other\" for a study with no type, depth 1, not priority", () => {
    const roots = studyTree(ALL, []);
    assert.deepEqual(names(roots), [BREAST, "Lung", "Other"]);
    for (const r of roots) {
      assert.equal(r.priority, false, r.name);
      assert.equal(r.depth, 1, r.name);
    }
  });
  test("T2 a depth-1 type lists its own studies then its child types", () => {
    const breast = find(studyTree(ALL, []), BREAST);
    assert.deepEqual(ids(breast.studies), ["s1"]);
    assert.deepEqual(names(breast.children), [IBC]);
    assert.equal(breast.children[0].depth, 2);
  });
  test("T3 a depth-2 type lists its own studies then its child types", () => {
    const ibc = find(studyTree(ALL, []), IBC);
    assert.deepEqual(ids(ibc.studies), ["s2"]);
    assert.deepEqual(names(ibc.children), [IDC]);
    assert.equal(ibc.children[0].depth, 3);
  });
  test("T4 a type at the max depth lists every descendant study, flat, and no child types", () => {
    const idc = find(studyTree(ALL, []), IDC);
    assert.equal(idc.depth, 3);
    assert.deepEqual(ids(idc.studies), ["s3", "s4"]);
    assert.deepEqual(idc.children, []);
  });
  test("T5 a node's `all` is every study under it, sorted by name", () => {
    const breast = find(studyTree(ALL, []), BREAST);
    assert.deepEqual(ids(breast.all), ["s2", "s1", "s3", "s4"]);
  });
  test("T6 maxDepth 1: a top-level type lists all its studies sorted by name, no child types", () => {
    const breast = find(studyTree(ALL, [], { maxDepth: 1 }), BREAST);
    assert.deepEqual(ids(breast.studies), ["s2", "s1", "s3", "s4"]);
    assert.deepEqual(breast.children, []);
  });
  test("T7 a priority group comes first, its shown studies in config order; they stay under their types", () => {
    const roots = studyTree(ALL, PRI);
    const pri = roots[0];
    assert.equal(pri.name, "Pri");
    assert.equal(pri.priority, true);
    assert.equal(pri.depth, 1);
    assert.deepEqual(ids(pri.studies), ["s5", "s1"]);
    assert.equal(pri.children.length, 0);
    assert.deepEqual(ids(pri.all), ["s5", "s1"]);
    const rest = roots.slice(1);
    assert.deepEqual(names(rest), [BREAST, "Lung", "Other"]);
    for (const r of rest) {
      assert.equal(r.priority, false, r.name);
      assert.equal(r.depth, 1, r.name);
    }
    assert.ok(ids(find(rest, BREAST).studies).includes("s1"));
    assert.ok(ids(find(rest, "Lung").all).includes("s5"));
  });
  test("T8 a priority group none of whose studies is shown is not drawn", () => {
    const roots = studyTree([s1, s2], [{ name: "Q", ids: ["s5", "zz"] }]);
    assert.deepEqual(names(roots), [BREAST]);
  });
  test("T9 types without shown studies are not drawn", () => {
    assert.deepEqual(names(studyTree([s5], [])), ["Lung"]);
  });
  test("T10 only [\"Lung\"]: just the Lung node and its children", () => {
    const roots = studyTree(ALL, PRI, { only: ["Lung"] });
    assert.deepEqual(names(roots), ["Lung"]);
    assert.deepEqual(names(roots[0].children), ["Non-Small Cell Lung Cancer"]);
    assert.deepEqual(ids(roots[0].all), ["s5"]);
  });
  test("T11 only [\"Pri\"]: just the priority group", () => {
    const roots = studyTree(ALL, PRI, { only: ["Pri"] });
    assert.deepEqual(names(roots), ["Pri"]);
    assert.equal(roots[0].priority, true);
  });
  test("T12 keys are unique across the tree, even for a priority group named like a type", () => {
    const roots = studyTree(ALL, [...PRI, { name: BREAST, ids: ["s3"] }]);
    const keys = allKeys(roots);
    assert.equal(new Set(keys).size, keys.length);
    assert.deepEqual(names(roots).slice(0, 3), ["Pri", BREAST, BREAST]);
  });
  test("T13 a study with no typePath but a cancerType goes under that top-level type", () => {
    const g: Study = { id: "g1", name: "g", cancerType: "Glioma" };
    const roots = studyTree([g], []);
    assert.deepEqual(names(roots), ["Glioma"]);
    assert.equal(roots[0].depth, 1);
    assert.deepEqual(ids(roots[0].all), ["g1"]);
  });
  test("T14 child types sort in code-unit order: \"Alpha\" before \"zeta\"", () => {
    const z: Study = { id: "z", name: "z", typePath: ["P", "zeta"] };
    const a: Study = { id: "a", name: "a", typePath: ["P", "Alpha"] };
    const p = find(studyTree([z, a], []), "P");
    assert.deepEqual(names(p.children), ["Alpha", "zeta"]);
  });
});

describe("cancer type tree: the side list", () => {
  test("N1 the root's children in tree order, each with its count of shown studies", () => {
    assert.deepEqual(typeNav(ALL, PRI), [
      { name: "Pri", priority: true, count: 2, holds: false },
      { name: BREAST, priority: false, count: 4, holds: false },
      { name: "Lung", priority: false, count: 1, holds: false },
      { name: "Other", priority: false, count: 1, holds: false },
    ]);
  });
  test("N2 nothing shown: an empty list", () => {
    assert.deepEqual(typeNav([], []), []);
  });
  test("N3 a type holding a selected study is marked, and a priority group holding it too", () => {
    assert.deepEqual(typeNav(ALL, PRI, ["s5"]).filter((n) => n.holds).map((n) => n.name), ["Pri", "Lung"]);
  });
});

describe("cancer type tree: picking types in the side list", () => {
  test("K1 a click with nothing picked picks that type", () => {
    assert.deepEqual(pickTypes([], "Lung", false), ["Lung"]);
  });
  test("K2 a click on the only picked type clears the pick", () => {
    assert.deepEqual(pickTypes(["Lung"], "Lung", false), []);
  });
  test("K3 a click on one of several picked types picks it alone", () => {
    assert.deepEqual(pickTypes(["Lung", "Breast"], "Lung", false), ["Lung"]);
  });
  test("K4 a Ctrl-click adds an unpicked type", () => {
    assert.deepEqual(pickTypes(["Lung"], "Breast", true), ["Lung", "Breast"]);
  });
  test("K5 a Ctrl-click removes a picked type", () => {
    assert.deepEqual(pickTypes(["Lung", "Breast"], "Lung", true), ["Breast"]);
  });
});

describe("cancer type tree: search over a study's whole path", () => {
  test("S1 an ancestor type below the top matches", () => {
    assert.deepEqual(ids(searchStudies([s4, s5], "ductal")), ["s4"]);
  });
  test("S2 a negated phrase excludes studies with that type anywhere on the path", () => {
    assert.deepEqual(ids(searchStudies([s4, s5], "-\"invasive breast\"")), ["s5"]);
  });
  test("S3 a study with no type has no root \"All\" to match", () => {
    assert.deepEqual(ids(searchStudies([s6], "all")), []);
  });
  test("S4 an empty typePath falls back to the cancerType", () => {
    const g: Study = { id: "g", name: "g", typePath: [], cancerType: "Glioma" };
    assert.deepEqual(ids(searchStudies([g], "glioma")), ["g"]);
  });
});

describe("cancer type tree: inputs", () => {
  test("X1 studyTree and typeNav do not mutate their inputs", () => {
    const shown = [...ALL];
    const priority = PRI.map((p) => ({ ...p, ids: [...p.ids] }));
    const before = structuredClone({ shown, priority });
    studyTree(shown, priority);
    studyTree(shown, priority, { only: ["Breast"], maxDepth: 1 });
    typeNav(shown, priority);
    assert.deepEqual({ shown, priority }, before);
    assert.deepEqual(shown.map((s) => s.id), ["s1", "s2", "s3", "s4", "s5", "s6"]);
  });
});
