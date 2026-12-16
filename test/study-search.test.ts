// The study search as cBioPortal's query page reads it (lib/study-search.ts).
// Legacy source: cbioportal-frontend master 704c8ba —
// - src/shared/lib/query/QueryParser.ts parseSearchQuery (cleanUpQuery, createPhrases, createClauses,
//   addNotClause, addAndClause, createPhrase): the query is lowercased, trimmed and its whitespace runs
//   collapsed; `"` quotes a phrase (to the next `"` or the end); a `-` starting a token is a token of its
//   own and makes a NOT clause of the next token; an AND clause runs to the next "or" or "-"; an "or" that
//   is the last token is a phrase; a token's phrase is the text before its first ":".
// - src/shared/components/query/filteredSearch/Phrase.tsx StringPhrase.match: a case-insensitive substring
//   of the name, description or id; an empty or missing field never matches.
// - src/shared/lib/query/textQueryUtils.ts performSearchSingle: with no AND clause a node starts matched; a
//   matching NOT clause makes it {match:false, forced:true}; an AND clause matches when all its phrases do.
// - src/shared/components/query/StudyListLogic.ts map_node_filterBySearchText: a study is listed when, over
//   [the study, its cancer type, the root "All", its priority groups], none is a forced non-match and at
//   least one matches; a study without a cancer type has no ancestors.
// - src/config/config.ts skin_example_study_queries: one query per non-empty line, trimmed.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  parseStudySearch,
  matchNode,
  searchStudies,
  exampleStudyQueries,
  PORTAL_EXAMPLE_STUDY_QUERIES,
} from "../lib/study-search.ts";

const PORTAL_NINE = [
  "tcga pancancer atlas",
  "tcga -legacy -pancancer",
  "tcga or icgc",
  "msk-impact",
  '-"cell line"',
  "breast",
  "esophageal OR stomach",
  "prostate msk",
  "serous",
];

const and = (...phrases: string[]) => ({ kind: "and", phrases });
const not = (phrase: string) => ({ kind: "not", phrase });

const a = { id: "a", name: "Lung (TCGA)", cancerType: "Non-Small Cell Lung Cancer" };
const b = { id: "b", name: "Breast (MSK)", cancerType: "Breast Cancer" };
const c = { id: "c", name: "Zed" };
const groups = [{ name: "PanCancer Studies", ids: ["b"] }];

const ids = (studies: { id: string }[]) => studies.map((s) => s.id);

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const v of Object.values(value)) deepFreeze(v);
    Object.freeze(value);
  }
  return value;
}

describe("study search: parsing the query", () => {
  test("Q1 lowercased, trimmed, whitespace runs collapsed: one AND clause", () => {
    assert.deepEqual(parseStudySearch("  TCGA   PanCancer  "), [and("tcga", "pancancer")]);
  });
  test("Q2 a leading '-' makes a NOT clause of the next token", () => {
    assert.deepEqual(parseStudySearch("tcga -legacy -pancancer"), [
      and("tcga"),
      not("legacy"),
      not("pancancer"),
    ]);
  });
  test("Q3 \"or\" separates AND clauses", () => {
    assert.deepEqual(parseStudySearch("tcga or icgc"), [and("tcga"), and("icgc")]);
  });
  test("Q4 \"OR\" in capitals separates too (the query is lowercased)", () => {
    assert.deepEqual(parseStudySearch("esophageal OR stomach"), [and("esophageal"), and("stomach")]);
  });
  test("Q5 a '-' inside a token is not special", () => {
    assert.deepEqual(parseStudySearch("msk-impact"), [and("msk-impact")]);
  });
  test("Q6 a quoted phrase keeps its space and can be negated", () => {
    assert.deepEqual(parseStudySearch('-"cell line"'), [not("cell line")]);
  });
  test("Q7 an unclosed quote runs to the end", () => {
    assert.deepEqual(parseStudySearch('"lung adeno'), [and("lung adeno")]);
  });
  test("Q8 an \"or\" that is the last token is a phrase of its AND clause", () => {
    assert.deepEqual(parseStudySearch("breast or"), [and("breast", "or")]);
  });
  test("Q9 a '-' with nothing after it makes nothing", () => {
    assert.deepEqual(parseStudySearch("a -"), [and("a")]);
  });
  test("Q10 a '-' ends an AND clause and the next tokens start a new one", () => {
    assert.deepEqual(parseStudySearch("a or b -c d"), [and("a"), and("b"), not("c"), and("d")]);
  });
  test("Q11 a token's phrase is the text before its first ':'", () => {
    assert.deepEqual(parseStudySearch("foo:bar"), [and("foo")]);
  });
  test("Q12 an empty or blank query has no clauses", () => {
    assert.deepEqual(parseStudySearch(""), []);
    assert.deepEqual(parseStudySearch("   "), []);
  });
});

describe("study search: matching one node", () => {
  test("M1 a phrase matches a substring of the name, case-insensitively", () => {
    assert.deepEqual(matchNode(parseStudySearch("tcga"), { name: "Breast (TCGA, PanCancer)" }), {
      match: true,
      forced: false,
    });
  });
  test("M2 only NOT clauses, none matching: matched by default", () => {
    assert.deepEqual(matchNode(parseStudySearch("-legacy"), { name: "x" }), { match: true, forced: false });
  });
  test("M3 a matching NOT clause is a forced non-match", () => {
    assert.deepEqual(matchNode(parseStudySearch("-legacy"), { name: "Firehose Legacy" }), {
      match: false,
      forced: true,
    });
  });
  test("M4 an AND clause's phrases may match different fields of one node", () => {
    assert.equal(matchNode(parseStudySearch("breast tcga"), { name: "Breast", id: "brca_tcga" }).match, true);
  });
  test("M5 no phrase matching: not matched, not forced", () => {
    assert.deepEqual(matchNode(parseStudySearch("zzz"), { name: "x" }), { match: false, forced: false });
  });
  test("M6 the description is searched", () => {
    assert.equal(matchNode(parseStudySearch("impact"), { name: "x", description: "MSK-IMPACT panel" }).match, true);
  });
  test("M7 an empty or missing field never matches", () => {
    assert.equal(matchNode(parseStudySearch("x"), { name: "", description: null }).match, false);
  });
});

describe("study search: the studies a query lists", () => {
  test("S1 a blank query lists every study, in the same order", () => {
    assert.deepEqual(ids(searchStudies([b, c, a], "  ")), ["b", "c", "a"]);
  });
  test("S2 a phrase in one study's name lists that study", () => {
    assert.deepEqual(ids(searchStudies([a, b], "breast")), ["b"]);
  });
  test("S3 \"or\" lists studies matching either clause, in their order", () => {
    assert.deepEqual(ids(searchStudies([a, b], "lung or breast")), ["a", "b"]);
  });
  test("S4 a study is listed when its cancer type matches", () => {
    assert.deepEqual(ids(searchStudies([a, b], "cancer")), ["a", "b"]);
  });
  test("S5 a NOT matching a study's own name leaves it out", () => {
    assert.deepEqual(ids(searchStudies([a, b], "-msk")), ["a"]);
  });
  test("S6 a NOT matching a study's cancer type leaves it out, though its own name does not hold the phrase", () => {
    assert.deepEqual(ids(searchStudies([a, b], '-"breast cancer"')), ["a"]);
  });
  test("S7 every study's ancestors end in the root \"All\"", () => {
    assert.deepEqual(ids(searchStudies([a, b], "all")), ["a", "b"]);
  });
  test("S8 \"-all\" is a forced non-match on every typed study's root", () => {
    assert.deepEqual(ids(searchStudies([a, b], "-all")), []);
  });
  test("S9 a study without a cancer type has no ancestors: \"all\" does not list it", () => {
    assert.deepEqual(ids(searchStudies([c], "all")), []);
    assert.ok(!ids(searchStudies([a, b, c], "all")).includes("c"));
  });
  test("S10 a study is listed when a priority group holding it matches", () => {
    assert.deepEqual(ids(searchStudies([a, b], "pancancer", groups)), ["b"]);
  });
  test("S11 a NOT matching a priority group leaves its studies out", () => {
    assert.deepEqual(ids(searchStudies([a, b], "-pancancer", groups)), ["a"]);
  });
  test("S12 an AND clause's phrases must all match ONE item", () => {
    assert.deepEqual(ids(searchStudies([a, b], "lung breast")), []);
  });
  test("S13 the studies and groups given are not mutated", () => {
    const studies = [
      { id: "a", name: "Lung (TCGA)", cancerType: "Non-Small Cell Lung Cancer" },
      { id: "b", name: "Breast (MSK)", cancerType: "Breast Cancer" },
      { id: "c", name: "Zed" },
    ];
    const gs = [{ name: "PanCancer Studies", ids: ["b"] }];
    const before = structuredClone({ studies, gs });
    deepFreeze(studies);
    deepFreeze(gs);
    for (const q of ["", "breast", "-msk", "lung or breast", "pancancer", "-all"]) {
      searchStudies(studies, q, gs);
    }
    assert.deepEqual({ studies, gs }, before);
  });
});

describe("study search: the example queries", () => {
  test("E1 unset, empty or blank config reads as cbioportal.org's nine, in order", () => {
    for (const config of [undefined, "", "  "]) {
      assert.deepEqual(exampleStudyQueries(config), PORTAL_NINE, `config ${JSON.stringify(config)}`);
    }
    assert.equal(PORTAL_EXAMPLE_STUDY_QUERIES, PORTAL_NINE.join("\n"));
  });
  test("E2 \"none\" gives no example queries", () => {
    assert.deepEqual(exampleStudyQueries("none"), []);
  });
  test("E3 one query per non-empty line, trimmed", () => {
    assert.deepEqual(exampleStudyQueries("a\n\n  b c  \n"), ["a", "b c"]);
  });
});
