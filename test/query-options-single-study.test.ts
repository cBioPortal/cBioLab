// resolveQuery's single-study refusal of an OQL command whose data the study lacks, in the portal's
// words (cbioportal-frontend 704c8ba QueryStore.submitError, StoreUtils.getAlterationTypesInOql),
// written from the step-4 spec's Q rows.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { resolveQuery, EVERY_STUDY, type ProfileKind, type QueryOptions } from "../lib/query-options.ts";

const MUT = "Mutation data query specified in OQL, but no mutation profile is available for the selected study.";
const SV = "Structural variant data query specified in OQL, but no structural variant profile is available for the selected study.";
const CNA = "CNA data query specified in OQL, but no CNA profile is available in the selected study.";
const EXP = "mRNA expression data query specified in OQL, but no mRNA profile is available in the selected study.";
const PROT = "Protein level data query specified in OQL, but no protein level profile is available in the selected study.";
const MESSAGES = [MUT, SV, CNA, EXP, PROT];

const opts = (profiles: QueryOptions["profiles"] = { mut: "s_mutations" }): QueryOptions => ({ profiles, z: "2.0", rppaZ: "2.0", caseSet: "s_all" });
const kinds = (...k: ProfileKind[]) => new Set<ProfileKind>(k);

describe("one study: an OQL command whose data the study holds no profile of", () => {
  test("Q1 MUT without a mutation profile", () => {
    assert.equal(resolveQuery(opts(), ["KRAS: MUT"], 1, kinds("cna")).error, MUT);
  });
  test("Q2 FUSION without a structural variant profile", () => {
    assert.equal(resolveQuery(opts(), ["ALK: FUSION"], 1, kinds("mut", "cna")).error, SV);
  });
  test("Q3 AMP without a CNA profile", () => {
    assert.equal(resolveQuery(opts(), ["MYC: AMP"], 1, kinds("mut")).error, CNA);
  });
  test("Q4 EXP without an mRNA profile", () => {
    assert.equal(resolveQuery(opts(), ["MYC: EXP>2"], 1, kinds("mut")).error, EXP);
  });
  test("Q5 PROT without a protein level profile", () => {
    assert.equal(resolveQuery(opts(), ["EGFR: PROT>2"], 1, kinds("mut")).error, PROT);
  });
  test("Q6 several missing: the first in the legacy order MUT, SV, CNA, EXP, PROT", () => {
    assert.equal(resolveQuery(opts(), ["KRAS: MUT", "MYC: AMP"], 1, kinds()).error, MUT);
  });
  test("Q7 the order is by kind, not by entry", () => {
    assert.equal(resolveQuery(opts(), ["MYC: AMP", "KRAS: MUT"], 1, kinds("sv")).error, MUT);
  });
  test("Q8 the profile is held: no error", () => {
    assert.equal(resolveQuery(opts(), ["KRAS: MUT"], 1, kinds("mut")).error, undefined);
  });
  test("Q9 a bare gene names no command", () => {
    const error = resolveQuery(opts({ cna: "s_gistic" }), ["KRAS"], 1, kinds("cna")).error;
    assert.ok(!MESSAGES.includes(error!), String(error));
  });
  test("Q10 the check is for one study only", () => {
    const error = resolveQuery(opts({ mut: EVERY_STUDY }), ["KRAS: MUT"], 2, kinds("cna")).error;
    assert.ok(!MESSAGES.includes(error!), String(error));
  });
  test("Q11 TRUNC is a mutation command", () => {
    assert.equal(resolveQuery(opts(), ["TP53: TRUNC"], 1, kinds("cna")).error, MUT);
  });
  test("Q12 no profile chosen: no error from resolveQuery (the empty choice is refused elsewhere, first)", () => {
    assert.equal(resolveQuery(opts({}), ["KRAS: MUT"], 1, kinds("cna")).error, undefined);
  });
});
