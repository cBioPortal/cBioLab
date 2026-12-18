// The gene symbol validator's messages and the Submit refusals in cBioPortal's own words
// (lib/gene-validation.ts), written from the step-4 spec's tables: cbioportal-frontend 704c8ba
// GeneSymbolValidatorMessage.tsx (V and T rows) and QueryStore.submitError (P rows); R rows are
// cBioLab's removal of a "not found" symbol's whole entry.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { checkGeneQuery } from "../lib/gene-query.ts";
import type { GeneCheck } from "../lib/genes.ts";
import {
  legacyGeneValidation, suggestionTip, legacyGeneProblem, removeSymbol, type GeneValidation,
} from "../lib/gene-validation.ts";

const INVALID_OQL_MESSAGE = "Cannot validate gene symbols because of invalid OQL.";

const gene = (symbol: string): GeneCheck => ({ symbol, status: "gene" });
const unknown = (symbol: string): GeneCheck => ({ symbol, status: "unknown" });
const alias = (symbol: string, hugo: string[]): GeneCheck => ({ symbol, status: "alias", hugo });
const checksOf = (...cs: GeneCheck[]) => new Map(cs.map((c) => [c.symbol, c]));
const validate = (text: string, checks: Map<string, GeneCheck>, pending = false, failed = false) =>
  legacyGeneValidation(checkGeneQuery(text, "oql"), checks, pending, failed);

describe("legacyGeneValidation: the legacy component's order of checks", () => {
  test("V1 a malformed entry: invalid OQL, at its entry", () => {
    assert.deepEqual(validate("TP53: FOO(", checksOf(gene("TP53"))), { state: "oql", message: INVALID_OQL_MESSAGE, entry: 0 });
  });
  test("V2 the entry is the index of the first malformed entry", () => {
    const v = validate("KRAS\nTP53: MUT=(", checksOf(gene("KRAS"), gene("TP53")));
    assert.equal(v.state, "oql");
    assert.equal((v as Extract<GeneValidation, { state: "oql" }>).entry, 1);
  });
  test("V3 invalid OQL is checked before pending and unknown symbols", () => {
    const v = validate("NOTAGENE\nTP53: FOO(", checksOf(unknown("NOTAGENE"), gene("TP53")), true, false);
    assert.equal(v.state, "oql");
  });
  test("V4 an OQL command this engine refuses (GAIN, HETLOSS, GERMLINE, SOMATIC) is not invalid OQL to the portal", () => {
    for (const command of ["GAIN", "HETLOSS", "GERMLINE", "SOMATIC"]) {
      const v = validate("KRAS: " + command, checksOf(gene("KRAS")));
      assert.notEqual(v.state, "oql", command);
      assert.equal(v.state, "valid", command);
    }
  });
  test("V5 an empty or whitespace-only query is empty", () => {
    assert.deepEqual(validate("", new Map()), { state: "empty" });
    assert.deepEqual(validate("   \n  \t ", new Map()), { state: "empty" });
  });
  test("V6 pending: validating", () => {
    assert.deepEqual(validate("TP53", checksOf(gene("TP53")), true, false), { state: "validating", message: "Validating gene symbols..." });
  });
  test("V7 failed, not pending: failed", () => {
    assert.deepEqual(validate("TP53", checksOf(gene("TP53")), false, true), { state: "failed", message: "Unable to validate gene symbols." });
  });
  test("V8 pending is checked before failed", () => {
    assert.equal(validate("TP53", checksOf(gene("TP53")), true, true).state, "validating");
  });
  test("V9 an unknown symbol: invalid, with an empty suggestion", () => {
    assert.deepEqual(validate("TP53 NOTAGENE", checksOf(gene("TP53"), unknown("NOTAGENE"))), {
      state: "invalid", message: "Invalid gene symbols.", tip: "Please edit the gene symbols.", suggestions: [{ alias: "NOTAGENE", genes: [] }],
    });
  });
  test("V10 an alias of one gene suggests that gene", () => {
    const v = validate("P53", checksOf(alias("P53", ["TP53"])));
    assert.equal(v.state, "invalid");
    assert.deepEqual((v as Extract<GeneValidation, { state: "invalid" }>).suggestions, [{ alias: "P53", genes: ["TP53"] }]);
  });
  test("V11 an ambiguous alias suggests every gene it stands for", () => {
    const v = validate("AMB", checksOf(alias("AMB", ["G1", "G2"])));
    assert.equal(v.state, "invalid");
    assert.deepEqual((v as Extract<GeneValidation, { state: "invalid" }>).suggestions, [{ alias: "AMB", genes: ["G1", "G2"] }]);
  });
  test("V12 suggestions come in query order", () => {
    const v = validate("X1 TP53 X2", checksOf(gene("TP53"), alias("X2", ["Y"]), unknown("X1")));
    assert.equal(v.state, "invalid");
    assert.deepEqual((v as Extract<GeneValidation, { state: "invalid" }>).suggestions, [{ alias: "X1", genes: [] }, { alias: "X2", genes: ["Y"] }]);
  });
  test("V13 every symbol a gene: valid", () => {
    assert.deepEqual(validate("TP53 KRAS", checksOf(gene("TP53"), gene("KRAS"))),
      { state: "valid", message: "All gene symbols are valid.", tip: "You can now submit the list." });
  });
  test("V14 a lower-case symbol is read by its upper-cased check", () => {
    assert.equal(validate("tp53", checksOf(gene("TP53"))).state, "valid");
  });
  test("V15 a symbol with no check in the map is no problem", () => {
    const v = validate("TP53 KRAS", checksOf(gene("TP53")), false, false);
    assert.equal(v.state, "valid");
  });
});

describe("suggestionTip: the RenderSuggestion titles", () => {
  test("T1 not found", () => {
    assert.equal(suggestionTip({ alias: "X", genes: [] }), "Could not find gene symbol. Click to remove it from the gene list.");
  });
  test("T2 a synonym of one gene", () => {
    assert.equal(suggestionTip({ alias: "P53", genes: ["TP53"] }), "'P53' is a synonym for 'TP53'. Click here to replace it with the official symbol.");
  });
  test("T3 ambiguous", () => {
    assert.equal(suggestionTip({ alias: "AMB", genes: ["G1", "G2"] }), "Ambiguous gene symbol. Click on one of the alternatives to replace it.");
  });
});

describe("legacyGeneProblem: what stops Submit", () => {
  test("P1 invalid OQL", () => {
    assert.equal(legacyGeneProblem({ state: "oql", message: INVALID_OQL_MESSAGE, entry: 0 }), "Cannot validate gene symbols because of invalid OQL.");
  });
  test("P2 empty", () => {
    assert.equal(legacyGeneProblem({ state: "empty" }), "Please enter one or more gene symbols.");
  });
  test("P3 invalid symbols", () => {
    assert.equal(legacyGeneProblem({ state: "invalid", message: "Invalid gene symbols.", tip: "Please edit the gene symbols.", suggestions: [{ alias: "X", genes: [] }] }),
      "Please edit the gene symbols.");
  });
  test("P4 validation failed", () => {
    assert.equal(legacyGeneProblem({ state: "failed", message: "Unable to validate gene symbols." }), "Unable to validate gene symbols.");
  });
  test("P5 validating stops nothing", () => {
    assert.equal(legacyGeneProblem({ state: "validating", message: "Validating gene symbols..." }), null);
  });
  test("P6 valid stops nothing", () => {
    assert.equal(legacyGeneProblem({ state: "valid", message: "All gene symbols are valid.", tip: "You can now submit the list." }), null);
  });
});

describe("removeSymbol: a not-found bubble's click removes the whole entry naming it", () => {
  test("R1 space-separated", () => {
    assert.equal(removeSymbol("TP53 FOO KRAS", "FOO"), "TP53 KRAS");
  });
  test("R2 line-separated", () => {
    assert.equal(removeSymbol("TP53\nFOO\nKRAS", "FOO"), "TP53\nKRAS");
  });
  test("R3 the entry's OQL goes with it", () => {
    assert.equal(removeSymbol("FOO: MUT\nKRAS", "FOO"), "KRAS");
  });
  test("R4 semicolon-separated entries", () => {
    assert.equal(removeSymbol("TP53; FOO: AMP; KRAS", "FOO"), "TP53; KRAS");
  });
  test("R5 case-insensitive", () => {
    assert.equal(removeSymbol("foo KRAS", "FOO"), "KRAS");
  });
  test("R6 whole words only", () => {
    assert.equal(removeSymbol("FOOBAR FOO", "FOO"), "FOOBAR");
  });
  test("R7 the only entry", () => {
    assert.equal(removeSymbol("FOO", "FOO"), "");
  });
  test("R8 comma-separated", () => {
    assert.equal(removeSymbol("TP53, FOO, KRAS", "FOO"), "TP53, KRAS");
  });
  test("R9 other entries' OQL is untouched", () => {
    assert.equal(removeSymbol("BRAF: V600E\nFOO", "FOO"), "BRAF: V600E");
  });
  test("R10 a hyphenated symbol is not the symbol", () => {
    assert.equal(removeSymbol("MYC-AS1 MYC", "MYC"), "MYC-AS1");
  });
});
