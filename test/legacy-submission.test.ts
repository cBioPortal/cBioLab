// The Study View's hand-over to the query page, as cBioPortal's query page reads it (lib/legacy-submission.ts).
// Legacy source: cbioportal-frontend master 704c8ba —
// - src/pages/studyView/StudyViewUtils.tsx submitToPage: writes localStorage.legacyStudySubmission =
//   JSON.stringify(formOps) and opens "/" (no genes) or "/results" (genes).
// - src/pages/studyView/StudyViewPageStore.ts (around submitToPage(url, formOps, '_blank')): formOps holds
//   cancer_study_list (comma-joined study ids), and either case_set_id '-1' with case_ids ("study:sample"
//   joined by "+") when the charts are filtered, or case_set_id '<study>_all' / 'all'; with genes also
//   Action: 'Submit' and gene_list.
// - src/shared/components/query/QueryStore.ts initialize: reads the key, removes it, and
//   setParamsFromLocalStorage(JSON.parse(raw)), throwing when it cannot be parsed or set;
//   setParamsFromLocalStorage: when case_ids is given and case_set_id == CUSTOM_CASE_LIST_ID (-1, loose
//   equality, so "-1" and -1 both) the case set becomes the user-defined list by sample, its text case_ids
//   with every "+" turned into a newline; every id of cancer_study_list.split(',') that is not the string
//   "null" is selected. Nothing else in the object is read.
// cBioLab decisions: a study id is kept only if it matches /^[A-Za-z0-9._-]+$/ after trimming; duplicates
// are dropped, first occurrence kept; an error is returned (never thrown) so the page can say it.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readLegacySubmission, LEGACY_SUBMISSION_KEY } from "../lib/legacy-submission.ts";

const ERROR_PREFIX = "The query handed over by the Study View could not be read";

const read = (obj: unknown) => readLegacySubmission(JSON.stringify(obj));

function assertError(result: unknown, input: string) {
  assert.ok(result !== null && typeof result === "object", `expected an error object for ${input}`);
  const { error } = result as { error?: unknown };
  assert.equal(typeof error, "string", `expected an error string for ${input}`);
  assert.ok(
    (error as string).startsWith(ERROR_PREFIX),
    `error for ${input} should start with "${ERROR_PREFIX}", got: ${String(error)}`,
  );
}

describe("readLegacySubmission: what the Study View handed over", () => {
  test("R0 the localStorage key is legacyStudySubmission", () => {
    assert.equal(LEGACY_SUBMISSION_KEY, "legacyStudySubmission");
  });

  test("R1 nothing stored (null) is null", () => {
    assert.equal(readLegacySubmission(null), null);
  });

  test("R2 an empty string is null", () => {
    assert.equal(readLegacySubmission(""), null);
  });

  test("R3 cancer_study_list is split on commas, in order", () => {
    assert.deepEqual(read({ cancer_study_list: "a,b" }), { studies: ["a", "b"] });
  });

  test('R4 the id "null" is skipped', () => {
    assert.deepEqual(read({ cancer_study_list: "a,null,b" }), { studies: ["a", "b"] });
  });

  test("R5 a repeated study is kept once, at its first place", () => {
    assert.deepEqual(read({ cancer_study_list: "a,b,a" }), { studies: ["a", "b"] });
  });

  test("R6 ids are trimmed and an id with other characters is dropped", () => {
    assert.deepEqual(read({ cancer_study_list: " a , <x>,b" }), { studies: ["a", "b"] });
  });

  test('R7 case_set_id "-1" with case_ids gives a case list, "+" turned into newlines', () => {
    assert.deepEqual(read({ cancer_study_list: "a,b", case_set_id: "-1", case_ids: "a:s1+a:s2+b:s3" }), {
      studies: ["a", "b"],
      caseIds: "a:s1\na:s2\nb:s3",
    });
  });

  test("R8 case_set_id -1 as a number is the same as the string", () => {
    assert.deepEqual(read({ cancer_study_list: "a,b", case_set_id: -1, case_ids: "a:s1+a:s2+b:s3" }), {
      studies: ["a", "b"],
      caseIds: "a:s1\na:s2\nb:s3",
    });
  });

  test("R9 case_ids is ignored when the case set is not the custom one", () => {
    assert.deepEqual(read({ cancer_study_list: "a", case_set_id: "a_all", case_ids: "a:s1" }), {
      studies: ["a"],
    });
  });

  test("R10 a custom case set without case_ids, or with empty case_ids, gives no case list", () => {
    assert.deepEqual(read({ cancer_study_list: "a", case_set_id: "-1" }), { studies: ["a"] });
    assert.deepEqual(read({ cancer_study_list: "a", case_set_id: "-1", case_ids: "" }), { studies: ["a"] });
  });

  test("R13 no cancer_study_list gives no studies but keeps the case list", () => {
    assert.deepEqual(read({ case_set_id: "-1", case_ids: "a:s1" }), { studies: [], caseIds: "a:s1" });
  });

  test("R14 Action and gene_list are not read here", () => {
    assert.deepEqual(read({ cancer_study_list: "a", Action: "Submit", gene_list: "TP53" }), {
      studies: ["a"],
    });
  });
});

describe("readLegacySubmission: what cannot be read is an error, never a throw", () => {
  test("R11 text that is not JSON is an error", () => {
    assertError(readLegacySubmission("{"), "{");
  });

  test("R12 JSON that is not an object is an error", () => {
    for (const raw of ["null", "5", "[1]", '"text"']) {
      assertError(readLegacySubmission(raw), raw);
    }
  });

  test("R15 a cancer_study_list that is not a string is an error", () => {
    assertError(read({ cancer_study_list: ["a"] }), '{"cancer_study_list":["a"]}');
  });
});
