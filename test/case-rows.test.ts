// A pasted case list's rows from sample_derived, folded by the id they were matched on
// (lib/custom-data-server.ts foldCaseRows; issue #518). At patient level each patient carries all of
// its samples, which the portal's Results link names in its place (cbioportal-frontend QueryStore.ts
// asyncCustomCaseSet resolves patients to their samples; setParamsFromUrl: "url always contains
// sample IDs").
import { test } from "node:test";
import assert from "node:assert/strict";

// lib/custom-data-server.ts imports server modules (ClickHouse, auth, federation); loaded the way
// test/support/view-snapshots.ts loads it.
const { foldCaseRows } = await import("../lib/custom-data-server.ts");

test("E1: sample level: keyed study\\tsample, one case with its patient", () => {
  const m = foldCaseRows([["s", "P1", "P1-T"]], "sample");
  assert.deepEqual([...m.keys()], ["s\tP1-T"]);
  assert.deepEqual(m.get("s\tP1-T"), [{ study: "s", patient: "P1", sample: "P1-T" }]);
});

test("E2: patient level: keyed study\\tpatient, one case carrying every sample", () => {
  const m = foldCaseRows([["s", "P2", "P2-T"], ["s", "P2", "P2-M"]], "patient");
  assert.deepEqual([...m.keys()], ["s\tP2"]);
  assert.deepEqual(m.get("s\tP2"), [{ study: "s", patient: "P2", samples: ["P2-T", "P2-M"] }]);
});

test("E3: patient level: the same patient id in two studies is two keys, each with its own samples", () => {
  const m = foldCaseRows([["a", "P", "A-T"], ["b", "P", "B-T"], ["a", "P", "A-M"]], "patient");
  assert.equal(m.size, 2);
  assert.deepEqual(m.get("a\tP"), [{ study: "a", patient: "P", samples: ["A-T", "A-M"] }]);
  assert.deepEqual(m.get("b\tP"), [{ study: "b", patient: "P", samples: ["B-T"] }]);
});

test("E4: patient level: a duplicate row lists its sample once", () => {
  const m = foldCaseRows([["s", "P2", "P2-T"], ["s", "P2", "P2-T"], ["s", "P2", "P2-M"]], "patient");
  assert.deepEqual(m.get("s\tP2"), [{ study: "s", patient: "P2", samples: ["P2-T", "P2-M"] }]);
});

test("E5: no rows, an empty map", () => {
  assert.equal(foldCaseRows([], "sample").size, 0);
  assert.equal(foldCaseRows([], "patient").size, 0);
});
