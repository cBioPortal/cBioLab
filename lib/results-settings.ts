// The Results page's deployment settings, read in the browser through the public environment
// (lib/public-env.ts): which pages the homepage's query opens, how many studies one gene query may
// cover, and when expression data may be compared across studies. Browser-safe and pure.

/**
 * Which pages the homepage's "Submit query" and "Explore selected studies" open: today's cBioPortal
 * (its Results page and Study View, at PORTAL_URL) or cBioLab's own (/portal/results and Explore).
 */
export type QueryPages = "cbioportal" | "cbiolab";

/**
 * QUERY_PAGES, "cbioportal" or "cbiolab". Unset (or anything else) it is cBioPortal's, except in
 * local mode, whose imported studies the portal does not hold.
 */
export function queryPages(env: Record<string, string | undefined>): QueryPages {
  const v = String(env.QUERY_PAGES || "").trim().toLowerCase();
  if (v === "cbiolab" || v === "cbioportal") return v;
  return env.CBIOLAB_LOCAL === "1" ? "cbiolab" : "cbioportal";
}

/** STUDYVIEW_MAX_SAMPLES unset: cbioportal.org's studyview_max_samples_selected (its /config_service, 2026-12) */
export const STUDYVIEW_MAX_SAMPLES_DEFAULT = 500_000;

/**
 * STUDYVIEW_MAX_SAMPLES, the portal's studyview_max_samples_selected: the most samples several
 * studies may hold for "Explore selected studies" to open them in its Study View. A whole number;
 * 0 is no limit, as the portal reads it; anything else is the default.
 */
export function studyViewMaxSamples(env: Record<string, string | undefined>): number {
  const raw = env.STUDYVIEW_MAX_SAMPLES;
  const n = Number(raw);
  return raw != null && raw.trim() !== "" && Number.isInteger(n) && n >= 0 ? n : STUDYVIEW_MAX_SAMPLES_DEFAULT;
}

/** RESULTS_MAX_STUDIES unset: the most studies one gene query covers */
export const RESULTS_MAX_STUDIES_DEFAULT = 50;

/** RESULTS_MAX_STUDIES, a positive whole number; anything else is the default */
export function resultsMaxStudies(env: Record<string, string | undefined>): number {
  const n = Number(env.RESULTS_MAX_STUDIES);
  return Number.isInteger(n) && n > 0 ? n : RESULTS_MAX_STUDIES_DEFAULT;
}

/** QUERY_PRODUCT_LIMIT unset: the most genes × samples one gene query covers (cBioPortal's query_product_limit default) */
export const QUERY_PRODUCT_LIMIT_DEFAULT = 1_000_000;

/** QUERY_PRODUCT_LIMIT, a positive whole number; anything else is the default */
export function queryProductLimit(env: Record<string, string | undefined>): number {
  const n = Number(env.QUERY_PRODUCT_LIMIT);
  return Number.isInteger(n) && n > 0 ? n : QUERY_PRODUCT_LIMIT_DEFAULT;
}

/**
 * When expression data may be compared across studies — cBioPortal's `enable_cross_study_expression`:
 * "all", "none", or "pancan" (every study a TCGA PanCancer Atlas study, whose expression is
 * normalised together; the rule cbioportal.org runs, and the default here).
 */
export type CrossStudyExpression = "all" | "none" | "pancan";

export function crossStudyExpression(env: Record<string, string | undefined>): CrossStudyExpression {
  const v = String(env.CROSS_STUDY_EXPRESSION || "").trim().toLowerCase();
  return v === "all" || v === "none" ? v : "pancan";
}

/** whether expression may be compared across these studies; one study always may */
export function expressionAcross(studies: string[], rule: CrossStudyExpression): boolean {
  if (studies.length <= 1 || rule === "all") return true;
  if (rule === "none") return false;
  return studies.every((s) => /pan_can_atlas/.test(s));
}

/** a profile that measures expression (mRNA, microRNA, protein), which the rule above governs */
export const isExpressionProfile = (profile: string): boolean => /mrna|rna_seq|mirna|microrna|rppa|protein/i.test(profile);

/** the same, for a profile as its study describes it (lib/profile-catalog.ts): cBioPortal's own list */
export const isExpressionType = (type: string): boolean =>
  ["MRNA_EXPRESSION", "MICRO_RNA_EXPRESSION", "RNA_EXPRESSION", "PROTEIN_LEVEL"].includes(type.toUpperCase());
