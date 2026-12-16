// A user-defined case list on cBioPortal's Results page (lib/query-options.ts legacyCaseIds,
// unmatchedCaseIdsError, legacyQueryParams' caseIds; issue #518). Cited to cbioportal-frontend:
// QueryStoreUtils.ts currentQueryParams (case_set_id "-1", case_ids `study:sample` joined by "+",
// after profileFilter and case_set_id), QueryStore.ts setParamsFromUrl ("url always contains sample
// IDs") and asyncCustomCaseSet (a patient stands for all of its samples; the invalid-id messages).
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { legacyQueryParams, legacyCaseIds, unmatchedCaseIdsError, CUSTOM_CASE_SET, type CaseSetInfo, type QueryOptions } from "../lib/query-options.ts";
import type { ProfileInfo } from "../lib/profile-catalog.ts";

// brca_tcga, as test/query-options.test.ts builds it
const prof = (profile: string, type: string, extra: Partial<ProfileInfo> = {}): ProfileInfo =>
  ({ profile, type, datatype: "Z-SCORE", name: profile, order: 0, study: "brca_tcga", ...extra });
const BRCA: ProfileInfo[] = [
  prof("rppa", "PROTEIN_LEVEL", { analysis: false }), prof("rppa_Zscores", "PROTEIN_LEVEL"),
  prof("protein_quantification_zscores", "PROTEIN_LEVEL"),
  prof("gistic", "COPY_NUMBER_ALTERATION", { datatype: "DISCRETE" }), prof("linear_CNA", "COPY_NUMBER_ALTERATION", { analysis: false }),
  prof("mutations", "MUTATION_EXTENDED", { datatype: "MAF" }),
  prof("methylation_hm450", "METHYLATION", { analysis: false }),
  prof("rna_seq_v2_mrna_median_Zscores", "MRNA_EXPRESSION"), prof("mrna_median_Zscores", "MRNA_EXPRESSION"),
  prof("phosphoprotein_quantification", "GENERIC_ASSAY"),
];
const list = (id: string, category: string, samples: number, study = "brca_tcga", name = id): CaseSetInfo => ({ id, study, name, description: name + " (" + samples + ")", category, samples });
const BRCA_LISTS = [
  list("brca_tcga_all", "all_cases_in_study", 1108, "brca_tcga", "All samples"),
  list("brca_tcga_cnaseq", "all_cases_with_mutation_and_cna_data", 963, "brca_tcga", "Samples with mutation and CNA data"),
  list("brca_tcga_sequenced", "all_cases_with_mutation_data", 982, "brca_tcga", "Samples with mutation data"),
];
const opts = (profiles: QueryOptions["profiles"], extra: Partial<QueryOptions> = {}): QueryOptions => ({ profiles, z: "2.0", rppaZ: "2.0", caseSet: "brca_tcga_all", ...extra });
const data = { profiles: BRCA, caseSets: BRCA_LISTS };
const custom = (profiles: QueryOptions["profiles"], extra: Partial<QueryOptions> = {}) => opts(profiles, { caseSet: CUSTOM_CASE_SET, ...extra });
const params = (r: ReturnType<typeof legacyQueryParams>) => { assert.ok(r && "params" in r, JSON.stringify(r)); return (r as { params: [string, string][] }).params; };

describe("legacyQueryParams with the case ids", () => {
  test("D1: a user-defined list without its ids is still refused", () => {
    const r = legacyQueryParams(custom({ mut: "mutations" }), data, ["brca_tcga"], ["TP53"]) as { why: string };
    assert.match(r.why, /user-defined case list/);
  });
  test("D2: an empty id list is refused as D1", () => {
    const r = legacyQueryParams(custom({ mut: "mutations" }), data, ["brca_tcga"], ["TP53"], []) as { why: string };
    assert.match(r.why, /user-defined case list/);
  });
  test("D3: case_set_id -1 and case_ids joined by +, after profileFilter", () => {
    const p = params(legacyQueryParams(custom({ mut: "mutations" }), data, ["brca_tcga"], ["TP53"], ["brca_tcga:S1", "brca_tcga:S2"]));
    assert.deepEqual(p, [["profileFilter", "mutations"], ["case_set_id", "-1"], ["case_ids", "brca_tcga:S1+brca_tcga:S2"]]);
  });
  test("D4: the z-score threshold comes after case_ids", () => {
    const p = params(legacyQueryParams(custom({ mut: "mutations", mrna: "mrna_median_Zscores" }, { z: "1.5" }), data, ["brca_tcga"], ["TP53"], ["brca_tcga:S1", "brca_tcga:S2"]));
    const keys = p.map(([k]) => k);
    assert.deepEqual(keys.slice(0, 3), ["profileFilter", "case_set_id", "case_ids"]);
    assert.deepEqual(p[1], ["case_set_id", "-1"]);
    assert.deepEqual(p[2], ["case_ids", "brca_tcga:S1+brca_tcga:S2"]);
    const z = keys.indexOf("Z_SCORE_THRESHOLD");
    assert.ok(z > keys.indexOf("case_ids"), keys.join(","));
    assert.equal(p[z][1], "1.5");
  });
  test("D5: a named case set ignores the ids", () => {
    const p = params(legacyQueryParams(opts({ mut: "mutations" }, { caseSet: "brca_tcga_sequenced" }), data, ["brca_tcga"], ["TP53"], ["brca_tcga:S1"]));
    assert.deepEqual(p.find(([k]) => k === "case_set_id"), ["case_set_id", "brca_tcga_sequenced"]);
    assert.equal(p.find(([k]) => k === "case_ids"), undefined);
  });
});

type Hit = { study: string; patient: string; sample?: string; samples?: string[] };
const resolved = (matches: Hit[][], unmatched = 0, refused: { study: string; reason: string }[] = []) => ({ matches, unmatched, refused });
const ids = (r: ReturnType<typeof legacyCaseIds>) => { assert.ok("caseIds" in r, JSON.stringify(r)); return r.caseIds; };
const error = (r: ReturnType<typeof legacyCaseIds>) => { assert.ok("error" in r, JSON.stringify(r)); return r.error; };

describe("legacyCaseIds: the resolved ids as the portal's sample ids", () => {
  test("D6: sample level, each id matched once: study:sample in input order", () => {
    const r = legacyCaseIds(["s:S2", "s:S1", "s:S3"], resolved([
      [{ study: "s", patient: "P2", sample: "S2" }], [{ study: "s", patient: "P1", sample: "S1" }], [{ study: "s", patient: "P3", sample: "S3" }],
    ]), ["s"], "sample");
    assert.deepEqual(ids(r), ["s:S2", "s:S1", "s:S3"]);
  });
  test("D7: patient level: every sample of each patient", () => {
    const r = legacyCaseIds(["s:P1", "s:P2"], resolved([
      [{ study: "s", patient: "P1", samples: ["P1-T"] }], [{ study: "s", patient: "P2", samples: ["P2-T", "P2-M"] }],
    ]), ["s"], "patient");
    assert.deepEqual(ids(r), ["s:P1-T", "s:P2-T", "s:P2-M"]);
  });
  test("D8: a sample reached twice is listed once", () => {
    const r = legacyCaseIds(["s:S1", "s:S1"], resolved([
      [{ study: "s", patient: "P1", sample: "S1" }], [{ study: "s", patient: "P1", sample: "S1" }],
    ]), ["s"], "sample");
    assert.deepEqual(ids(r), ["s:S1"]);
  });
  test("D9: a bare id matched in two studies is both", () => {
    const r = legacyCaseIds(["X"], resolved([
      [{ study: "a", patient: "PX", sample: "X" }, { study: "b", patient: "PX", sample: "X" }],
    ]), ["a", "b"], "sample");
    assert.deepEqual(ids(r), ["a:X", "b:X"]);
  });
  test("D10: a refused study is an error naming it and why", () => {
    const r = legacyCaseIds(["s:S1"], resolved([[{ study: "s", patient: "P1", sample: "S1" }]], 0, [{ study: "x", reason: "not available here" }]), ["s", "x"], "sample");
    assert.deepEqual(r, { error: "Error in custom case set: x — not available here" });
  });
  test("D11: one study, one unmatched sample: the id without its study", () => {
    const r = legacyCaseIds(["brca_tcga:NOT-A-SAMPLE"], resolved([[]], 1), ["brca_tcga"], "sample");
    assert.deepEqual(r, { error: "Invalid sample for the selected cancer study: NOT-A-SAMPLE" });
  });
  test("D12: one study, two unmatched patients: plural", () => {
    const r = legacyCaseIds(["s:A", "s:B"], resolved([[], []], 2), ["s"], "patient");
    assert.equal(error(r), "Invalid patients for the selected cancer study: A, B");
  });
  test("D13: several studies: (study, id) pairs", () => {
    const r = legacyCaseIds(["a:X", "b:S1"], resolved([[], [{ study: "b", patient: "P1", sample: "S1" }]], 1), ["a", "b"], "sample");
    assert.equal(error(r), "Invalid (study, sample) pair: (a, X)");
  });
  test("D14: past 20 unmatched, the first 20 then how many more", () => {
    const all = Array.from({ length: 25 }, (_, i) => "s:U" + (i + 1));
    const r = legacyCaseIds(all, resolved(all.map(() => []), 25), ["s"], "sample");
    const shown = all.slice(0, 20).map((i) => i.slice(2)).join(", ");
    assert.equal(error(r), "Invalid samples for the selected cancer study: " + shown + " and 5 more");
  });
  test("D15: a matched patient without samples contributes nothing; nothing at all is an error", () => {
    const some = legacyCaseIds(["s:P1", "s:P2"], resolved([
      [{ study: "s", patient: "P1" }], [{ study: "s", patient: "P2", samples: ["P2-T"] }],
    ]), ["s"], "patient");
    assert.deepEqual(ids(some), ["s:P2-T"]);
    const none = legacyCaseIds(["s:P1"], resolved([[{ study: "s", patient: "P1" }]]), ["s"], "patient");
    assert.deepEqual(none, { error: "Please enter at least one ID in your custom case set." });
  });
});

describe("unmatchedCaseIdsError (D11–D14, and the stored-set path)", () => {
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
