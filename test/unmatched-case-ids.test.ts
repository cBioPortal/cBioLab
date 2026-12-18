// The query page's error for user-defined case list ids that name no case (lib/query-options.ts
// unmatchedCaseIdsError), in cbioportal-frontend's words: QueryStore.ts invokeCustomCaseSetLater.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { unmatchedCaseIdsError } from "../lib/query-options.ts";

describe("unmatchedCaseIdsError", () => {
  test("D11: one study, one sample", () => {
    assert.equal(unmatchedCaseIdsError(["brca_tcga:NOT-A-SAMPLE"], 1, ["brca_tcga"], "sample"), "Invalid sample for the selected cancer study: NOT-A-SAMPLE");
  });
  test("D12: one study, two patients", () => {
    assert.equal(unmatchedCaseIdsError(["s:A", "s:B"], 2, ["s"], "patient"), "Invalid patients for the selected cancer study: A, B");
  });
  test("D13: several studies, one sample; and several, plural", () => {
    assert.equal(unmatchedCaseIdsError(["a:X"], 1, ["a", "b"], "sample"), "Invalid (study, sample) pair: (a, X)");
    assert.equal(unmatchedCaseIdsError(["a:X", "b:Y"], 2, ["a", "b"], "patient"), "Invalid (study, patient) pairs: (a, X), (b, Y)");
  });
  test("D14: more unmatched than the examples shown", () => {
    assert.equal(unmatchedCaseIdsError(["s:A", "s:B"], 7, ["s"], "sample"), "Invalid samples for the selected cancer study: A, B and 5 more");
  });
});
