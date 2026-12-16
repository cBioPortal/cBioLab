// The selected studies' summary over the in-page query form (lib/study-selection-stats.ts
// selectedStudySummary). Cited to cbioportal-frontend master 704c8ba:
// src/shared/components/query/QueryContainer.tsx `selectedStudySummary` (lines 72-118) —
// `LIMIT = 4`; the names of `store.selectableSelectedStudies` (QueryStore.ts 1605: the selected
// ids the study list holds, in SELECTION order, deduplicated with `_.uniq`, line 336), the first 4
// written out, the rest behind "and N more" (a tooltip lists their names); then
// "(<b>COUNT</b> sample)" when COUNT === 1, otherwise "(<b>COUNT</b> total samples)" — COUNT 0
// included. COUNT is `profiledSamplesCount.all`; cBioLab sums each listed selected study's samples.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { selectedStudySummary, type Nameable } from "../lib/study-selection-stats.ts";

const study = (id: string, samples: number, name = `${id} name`, patients = 1): Nameable => ({ id, name, samples, patients });
const LIST: Nameable[] = [study("A", 10), study("B", 20)];
const FIVE: Nameable[] = [study("S1", 1), study("S2", 2), study("S3", 3), study("S4", 4), study("S5", 5)];
const SIX: Nameable[] = [...FIVE, study("S6", 6)];

describe("selectedStudySummary", () => {
  test("U1: nothing selected: no names, count 0, \"total samples\"", () => {
    assert.deepEqual(selectedStudySummary(LIST, []), { shown: [], more: [], count: 0, unit: "total samples" });
  });
  test("U2: one study selected: its name, its samples, \"total samples\"", () => {
    assert.deepEqual(selectedStudySummary(LIST, ["A"]), { shown: ["A name"], more: [], count: 10, unit: "total samples" });
  });
  test("U3: names follow the selection order, not the list order; samples summed", () => {
    const r = selectedStudySummary(LIST, ["B", "A"]);
    assert.deepEqual(r.shown, ["B name", "A name"]);
    assert.equal(r.count, 30);
  });
  test("U4: five selected: the first four in selection order shown, the fifth behind \"more\"", () => {
    const r = selectedStudySummary(FIVE, ["S3", "S1", "S5", "S2", "S4"]);
    assert.deepEqual(r.shown, ["S3 name", "S1 name", "S5 name", "S2 name"]);
    assert.deepEqual(r.more, ["S4 name"]);
  });
  test("U5: six selected: four shown, two more", () => {
    const r = selectedStudySummary(SIX, ["S1", "S2", "S3", "S4", "S5", "S6"]);
    assert.equal(r.shown.length, 4);
    assert.equal(r.more.length, 2);
  });
  test("U6: exactly four selected: all four shown, none more", () => {
    const r = selectedStudySummary(FIVE, ["S1", "S2", "S3", "S4"]);
    assert.equal(r.shown.length, 4);
    assert.deepEqual(r.more, []);
  });
  test("U7: a selected id the list lacks is not named and counts for nothing", () => {
    const r = selectedStudySummary(LIST, ["A", "nope"]);
    assert.deepEqual(r.shown, ["A name"]);
    assert.equal(r.count, 10);
  });
  test("U8: a duplicated selected id is named once and counted once", () => {
    const r = selectedStudySummary(LIST, ["A", "A"]);
    assert.deepEqual(r.shown, ["A name"]);
    assert.equal(r.count, 10);
  });
  test("U9: exactly one sample: \"sample\"", () => {
    const r = selectedStudySummary([study("X", 1)], ["X"]);
    assert.equal(r.count, 1);
    assert.equal(r.unit, "sample");
  });
  test("U10: zero samples: \"total samples\"", () => {
    const r = selectedStudySummary([study("X", 0)], ["X"]);
    assert.equal(r.count, 0);
    assert.equal(r.unit, "total samples");
  });
  test("U11: one sample summed over two studies (1 + 0): \"sample\"", () => {
    const r = selectedStudySummary([study("X", 1), study("Y", 0)], ["X", "Y"]);
    assert.equal(r.count, 1);
    assert.equal(r.unit, "sample");
  });
  test("U12: a study whose name is empty is shown by its id", () => {
    const r = selectedStudySummary([study("noname_id", 3, "")], ["noname_id"]);
    assert.deepEqual(r.shown, ["noname_id"]);
  });
  test("U13: the input arrays are not mutated", () => {
    const list = [study("B", 20), study("A", 10), study("C", 5)];
    const selected = ["C", "A", "A", "nope", "B"];
    const listCopy = structuredClone(list);
    const selectedCopy = [...selected];
    selectedStudySummary(list, selected);
    assert.deepEqual(list, listCopy);
    assert.deepEqual(selected, selectedCopy);
  });
});
