// The Results page's deployment settings: the study cap and cBioPortal's cross-study expression rule.
import { test } from "node:test";
import assert from "node:assert/strict";
import { resultsMaxStudies, queryProductLimit, crossStudyExpression, expressionAcross, isExpressionProfile, queryPages, studyViewMaxSamples } from "../lib/results-settings.ts";

test("the study cap is 50 unless a positive whole number is set", () => {
  assert.equal(resultsMaxStudies({}), 50);
  assert.equal(resultsMaxStudies({ RESULTS_MAX_STUDIES: "12" }), 12);
  for (const bad of ["0", "-3", "2.5", "many"]) assert.equal(resultsMaxStudies({ RESULTS_MAX_STUDIES: bad }), 50, bad);
});

test("the gene × sample limit is cBioPortal's 1,000,000 unless a positive whole number is set", () => {
  assert.equal(queryProductLimit({}), 1_000_000);
  assert.equal(queryProductLimit({ QUERY_PRODUCT_LIMIT: "5000" }), 5000);
  for (const bad of ["0", "-3", "2.5", "many"]) assert.equal(queryProductLimit({ QUERY_PRODUCT_LIMIT: bad }), 1_000_000, bad);
});

test("expression across studies follows cBioPortal: PanCancer Atlas only, by default", () => {
  const pancan = ["brca_tcga_pan_can_atlas_2018", "luad_tcga_pan_can_atlas_2018"];
  const mixed = ["brca_tcga_pan_can_atlas_2018", "coadread_tcga_pub"];
  assert.equal(crossStudyExpression({}), "pancan");
  assert.equal(expressionAcross(pancan, "pancan"), true);
  assert.equal(expressionAcross(mixed, "pancan"), false);
  assert.equal(expressionAcross(mixed, "all"), true);
  assert.equal(expressionAcross(pancan, "none"), false);
  assert.equal(expressionAcross(["coadread_tcga_pub"], "none"), true, "one study always may");
  assert.equal(crossStudyExpression({ CROSS_STUDY_EXPRESSION: "ALL" }), "all");
  assert.equal(crossStudyExpression({ CROSS_STUDY_EXPRESSION: "sometimes" }), "pancan");
});

test("expression profiles are mRNA, microRNA and protein; copy number and methylation are not", () => {
  for (const p of ["rna_seq_v2_mrna", "rna_seq_v2_mrna_median_Zscores", "mrna", "mirna", "rppa", "protein_quantification"]) assert.equal(isExpressionProfile(p), true, p);
  for (const p of ["gistic", "log2CNA", "methylation_hm450"]) assert.equal(isExpressionProfile(p), false, p);
});

// Which pages the homepage's Submit Query and Explore Selected Studies open (issue #518).
test("A1: QUERY_PAGES unset opens cBioPortal's pages", () => {
  assert.equal(queryPages({}), "cbioportal");
});
test("A2: QUERY_PAGES=cbiolab opens cBioLab's own pages", () => {
  assert.equal(queryPages({ QUERY_PAGES: "cbiolab" }), "cbiolab");
});
test("A3: QUERY_PAGES is read case-blind and trimmed", () => {
  assert.equal(queryPages({ QUERY_PAGES: " CBIOLAB " }), "cbiolab");
});
test("A4: QUERY_PAGES=cbioportal opens cBioPortal's pages", () => {
  assert.equal(queryPages({ QUERY_PAGES: "cbioportal" }), "cbioportal");
});
test("A5: an unknown QUERY_PAGES value falls back to the default", () => {
  assert.equal(queryPages({ QUERY_PAGES: "something" }), "cbioportal");
});
test("A6: local mode with QUERY_PAGES unset opens cBioLab's pages (imported studies are not the portal's)", () => {
  assert.equal(queryPages({ CBIOLAB_LOCAL: "1" }), "cbiolab");
});
test("A7: in local mode an explicit QUERY_PAGES=cbioportal wins", () => {
  assert.equal(queryPages({ CBIOLAB_LOCAL: "1", QUERY_PAGES: "cbioportal" }), "cbioportal");
});
test("A8: an empty QUERY_PAGES is the default", () => {
  assert.equal(queryPages({ QUERY_PAGES: "" }), "cbioportal");
});

// STUDYVIEW_MAX_SAMPLES: the portal's studyview_max_samples_selected (cbioportal.org: 500000).
test("A9: the study view sample limit is 500,000 unset", () => {
  assert.equal(studyViewMaxSamples({}), 500_000);
});
test("A10: a whole number sets the study view sample limit", () => {
  assert.equal(studyViewMaxSamples({ STUDYVIEW_MAX_SAMPLES: "1000" }), 1000);
});
test("A11: 0 is no limit, the portal's own meaning", () => {
  assert.equal(studyViewMaxSamples({ STUDYVIEW_MAX_SAMPLES: "0" }), 0);
});
test("A12: a negative, fractional, non-numeric or empty value is the default", () => {
  for (const bad of ["-3", "2.5", "many", ""]) assert.equal(studyViewMaxSamples({ STUDYVIEW_MAX_SAMPLES: bad }), 500_000, JSON.stringify(bad));
});
