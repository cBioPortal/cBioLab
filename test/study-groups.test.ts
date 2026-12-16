// The study list grouped as cBioPortal's query page groups it (lib/study-groups.ts).
// Legacy source: cbioportal-frontend master 704c8ba —
// - src/shared/components/query/CancerStudyTreeData.ts (constructor): priority categories, from the
//   server's priority_studies read by parseConfigFormat (the `Name#id,id;Name#…` format of the quick
//   select buttons), come first in config order, each holding its listed studies in config order (a study
//   there also stays under its cancer type); cancer types and studies are `_.sortBy(nodes, node =>
//   node.name)`: plain string order by name ("B" < "a", code units), ties keep input order.
// - StudyList.tsx renderCancerType: a heading per group with a checkbox and "Select All" / "Deselect All";
//   a group with no shown study has no heading.
// - CancerTreeCheckbox: checked when every study under it is selected, indeterminate when some are; a
//   click unchecked or indeterminate selects them all, a click checked deselects them all.
// cbioportal.org's priority_studies (/config_service, read 2026-12-16) has five groups.
// cBioLab decision: the word follows what a click does — "Deselect All" only when every study is selected.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { priorityGroups, groupCheck } from "../lib/study-groups.ts";
// the grouping itself is now the tree (lib/cancer-type-tree.ts); a study with only a cancer type is a top-level node
import { studyTree as groupStudies } from "../lib/cancer-type-tree.ts";

const PORTAL_GROUP_NAMES = [
  "PanCancer Studies",
  "Pediatric Cancer Studies",
  "Immunogenomic Studies",
  "Cell lines",
  "PreCancerous/Healthy Studies",
];

const s1 = { id: "s1", name: "Zeta", cancerType: "Breast" };
const s2 = { id: "s2", name: "alpha", cancerType: "Breast" };
const s3 = { id: "s3", name: "Beta", cancerType: "Bowel" };

const summary = (groups: { name: string; priority: boolean; studies: { id: string }[] }[]) =>
  groups.map((g) => ({ name: g.name, priority: g.priority, ids: g.studies.map((s) => s.id) }));

describe("study groups: the priority groups config", () => {
  test("P1 unset, empty or blank config reads as cbioportal.org's five groups, no error", () => {
    for (const config of [undefined, "", "  "]) {
      const r = priorityGroups(config);
      const label = `config ${JSON.stringify(config)}`;
      assert.equal(r.error, undefined, label);
      assert.equal(r.groups.length, 5, label);
      assert.deepEqual(
        r.groups.map((g) => g.name),
        PORTAL_GROUP_NAMES,
        label,
      );
      assert.deepEqual(
        r.groups[0].ids.slice(0, 3),
        ["msk_impact_50k_2026", "msk_chord_2024", "msk_impact_2017"],
        label,
      );
    }
  });
  test("P2 \"none\" gives no groups and no error", () => {
    const r = priorityGroups("none");
    assert.deepEqual(r.groups, []);
    assert.equal(r.error, undefined);
  });
  test("P3 names and comma-separated ids, entries split on ';'", () => {
    const r = priorityGroups("A#x,y;B#z");
    assert.deepEqual(r.groups, [
      { name: "A", ids: ["x", "y"] },
      { name: "B", ids: ["z"] },
    ]);
    assert.equal(r.error, undefined);
  });
  test("P4 an entry without '#' is refused: no groups and an error", () => {
    const r = priorityGroups("A#x;bad");
    assert.deepEqual(r.groups, []);
    assert.equal(typeof r.error, "string");
  });
});

describe("study groups: grouping the shown studies", () => {
  test("G1 one group per cancer type, groups and studies sorted by name in code-unit order", () => {
    assert.deepEqual(summary(groupStudies([s1, s2, s3], [])), [
      { name: "Bowel", priority: false, ids: ["s3"] },
      { name: "Breast", priority: false, ids: ["s1", "s2"] },
    ]);
  });
  test("G2 a study with no cancer type is in a group \"Other\"", () => {
    const groups = groupStudies([{ id: "n1", name: "No type" }], []);
    assert.deepEqual(summary(groups), [{ name: "Other", priority: false, ids: ["n1"] }]);
  });
  test("G3 a priority group comes first, in config order, unknown ids left out; its studies stay under their type", () => {
    const groups = summary(groupStudies([s1, s2, s3], [{ name: "P", ids: ["s2", "nope", "s1"] }]));
    assert.deepEqual(groups[0], { name: "P", priority: true, ids: ["s2", "s1"] });
    assert.deepEqual(groups.slice(1), [
      { name: "Bowel", priority: false, ids: ["s3"] },
      { name: "Breast", priority: false, ids: ["s1", "s2"] },
    ]);
  });
  test("G4 a priority group with no shown study is left out", () => {
    const groups = groupStudies([s1, s2, s3], [{ name: "Q", ids: ["s9"] }]);
    assert.ok(!groups.some((g) => g.name === "Q"));
  });
  test("G5 no shown studies gives no groups", () => {
    assert.deepEqual(groupStudies([], [{ name: "P", ids: ["s1"] }]), []);
  });
  test("G6 two studies named the same in one type keep their input order", () => {
    const a = { id: "a", name: "Same", cancerType: "Breast" };
    const b = { id: "b", name: "Same", cancerType: "Breast" };
    assert.deepEqual(summary(groupStudies([a, b], [])), [{ name: "Breast", priority: false, ids: ["a", "b"] }]);
    assert.deepEqual(summary(groupStudies([b, a], [])), [{ name: "Breast", priority: false, ids: ["b", "a"] }]);
  });
  test("G7 cancer type groups are ordered in code-unit order: \"Breast\" before \"lung\"", () => {
    const groups = groupStudies(
      [
        { id: "l", name: "L", cancerType: "lung" },
        { id: "b", name: "B", cancerType: "Breast" },
      ],
      [],
    );
    assert.deepEqual(
      groups.map((g) => g.name),
      ["Breast", "lung"],
    );
  });
});

describe("study groups: a group's checkbox", () => {
  test("K1 none selected: unchecked, \"Select All\", a click selects the group", () => {
    assert.deepEqual(groupCheck(["a", "b"], []), { checked: false, label: "Select All", next: ["a", "b"] });
  });
  test("K2 some selected: indeterminate, \"Select All\", a click adds the rest without repeating", () => {
    assert.deepEqual(groupCheck(["a", "b"], ["a"]), {
      checked: "indeterminate",
      label: "Select All",
      next: ["a", "b"],
    });
  });
  test("K3 all selected: checked, \"Deselect All\", a click removes the group and keeps the rest", () => {
    assert.deepEqual(groupCheck(["a", "b"], ["x", "a", "b"]), {
      checked: true,
      label: "Deselect All",
      next: ["x"],
    });
  });
  test("K4 selecting keeps the selection's order first, then the group's", () => {
    assert.deepEqual(groupCheck(["a", "b"], ["x"]).next, ["x", "a", "b"]);
  });
  test("K5 an empty group: unchecked, \"Select All\", the selection unchanged", () => {
    assert.deepEqual(groupCheck([], ["x"]), { checked: false, label: "Select All", next: ["x"] });
  });
});
