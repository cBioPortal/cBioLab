// The homepage's frame when its queries open today's cBioPortal (QUERY_PAGES unset or cbioportal):
// the portal's header links, its right column's Example Queries and, on the public portal, its
// AACR GENIE notice — all addresses on the portal at PORTAL_URL, as cBioPortal's own homepage has
// them (cbioportal-frontend PortalHeader.tsx tabs(), RightBar.tsx getExampleSection,
// QueryContainer.tsx; the links cbioportal.org's /config_service shows, read 2026-12-16: R/MATLAB
// hidden, Donate shown). HOMEPAGE_BLURB is the portal's skin_blurb, as plain text (cbioportal.org's
// is empty).

export const PORTAL_DEFAULT = "https://www.cbioportal.org";

export interface PortalLink { label: string; href: string }

/** PORTAL_URL as the frame reads it: unset → cbioportal.org; anything but an http(s) URL → cbioportal.org, and why */
export function portalBase(raw: string | undefined): { base: string; error?: string } {
  const v = (raw || "").trim();
  if (!v) return { base: PORTAL_DEFAULT };
  let ok = false;
  try { ok = /^https?:$/.test(new URL(v).protocol); } catch { /* not a URL: said below */ }
  if (!ok) return { base: PORTAL_DEFAULT, error: "PORTAL_URL \"" + v.slice(0, 80) + "\" is not an http(s) address, so the portal's links go to " + PORTAL_DEFAULT };
  return { base: v.replace(/\/+$/, "") };
}

/** an address on the portal: one of its own pages ("/x") under its base, any other address as it is */
export const portalHref = (base: string, address: string): string => (/^https?:\/\//.test(address) ? address : base + address);

/** cbioportal.org itself, the public portal (its app_name public-portal): the only one with Chat, Donate and the GENIE notice */
export function isPublicPortal(base: string): boolean {
  try { return /^(www\.)?cbioportal\.org$/.test(new URL(base).hostname); } catch { return false; }
}

// PortalHeader.tsx tabs(), in its order, as cbioportal.org shows them (R/MATLAB is hidden there)
const NAV: [label: string, address: string, publicOnly?: boolean][] = [
  ["Data Sets", "/datasets"],
  ["Web API", "https://docs.cbioportal.org/web-api-and-clients/"],
  ["Tutorials/Webinars", "https://docs.cbioportal.org/user-guide/overview/"],
  ["FAQ", "https://docs.cbioportal.org/user-guide/faq/"],
  ["News", "https://docs.cbioportal.org/news/"],
  ["Visualize Your Data", "/visualize"],
  ["About", "https://about.cbioportal.org/"],
  ["Roadmap", "https://about.cbioportal.org/roadmap"],
  ["cBioPortal Installations", "/installations"],
  ["Chat", "https://chat.cbioportal.org", true],
  ["Donate", "https://docs.cbioportal.org/donate/", true],
];

export function portalNav(base: string): PortalLink[] {
  const pub = isPublicPortal(base);
  return NAV.filter(([, , only]) => !only || pub).map(([label, address]) => ({ label, href: portalHref(base, address) }));
}

const PAN_CAN = ["laml", "acc", "blca", "lgg", "brca", "cesc", "chol", "coadread", "dlbc", "esca", "gbm", "hnsc", "kich", "kirc", "kirp", "lihc",
  "luad", "lusc", "meso", "ov", "paad", "pcpg", "prad", "sarc", "skcm", "stad", "tgct", "thym", "thca", "ucs", "ucec", "uvm"].map((t) => t + "_tcga_pan_can_atlas_2018");

// RightBar.tsx getExampleSection, word for word and in its order
const EXAMPLES: [label: string, address: string][] = [
  ["Primary vs. metastatic prostate cancer", "/comparison/mutations?sessionId=5cf89323e4b0ab413787436c"],
  ["RAS/RAF alterations in colorectal cancer", "/results?cancer_study_list=coadread_tcga_pub&cancer_study_id=coadread_tcga_pub&genetic_profile_ids_PROFILE_MUTATION_EXTENDED=coadread_tcga_pub_mutations&genetic_profile_ids_PROFILE_COPY_NUMBER_ALTERATION=coadread_tcga_pub_gistic&Z_SCORE_THRESHOLD=2.0&case_set_id=coadread_tcga_pub_nonhypermut&gene_list=KRAS+NRAS+BRAF&gene_set_choice=user-defined-list"],
  ["BRCA1 and BRCA2 mutations in ovarian cancer", "/results/mutations?cancer_study_list=ov_tcga_pub&cancer_study_id=ov_tcga_pub&genetic_profile_ids_PROFILE_MUTATION_EXTENDED=ov_tcga_pub_mutations&Z_SCORE_THRESHOLD=2.0&case_set_id=ov_tcga_pub_3way_complete&gene_list=BRCA1+BRCA2&gene_set_choice=user-defined-list"],
  ["POLE hotspot mutations in endometrial cancer", "/results?cancer_study_list=ucec_tcga_pub&cancer_study_id=ucec_tcga_pub&genetic_profile_ids_PROFILE_MUTATION_EXTENDED=ucec_tcga_pub_mutations&Z_SCORE_THRESHOLD=2.0&RPPA_SCORE_THRESHOLD=2.0&data_priority=0&case_set_id=ucec_tcga_pub_sequenced&gene_set_choice=user-defined-list&gene_list=POLE%3A+MUT+%3D+P286+MUT+%3D+V411+MUT+%3D+L424+MUT+%3D+S297F&clinical_param_selection=null"],
  ["TP53 and MDM2/4 alterations in GBM", "/results?case_set_id=gbm_tcga_pub_sequenced&Action=Submit&genetic_profile_ids_PROFILE_MUTATION_EXTENDED=gbm_tcga_pub_mutations&genetic_profile_ids_PROFILE_COPY_NUMBER_ALTERATION=gbm_tcga_pub_cna_rae&Z_SCORE_THRESHOLD=1.0&cancer_study_list=gbm_tcga_pub&cancer_study_id=gbm_tcga_pub&gene_list=TP53+MDM2+MDM4&gene_set_choice=user-defined_list"],
  ["PTEN mutations in GBM in text format", "/results/download?case_set_id=gbm_tcga_pub_sequenced&Action=Submit&genetic_profile_ids_PROFILE_MUTATION_EXTENDED=gbm_tcga_pub_mutations&cancer_study_list=gbm_tcga_pub&cancer_study_id=gbm_tcga_pub&gene_list=PTEN&gene_set_choice=user-defined_list&transpose_matrix=on"],
  ["Patient view of an endometrial cancer case", "/patient?studyId=ucec_tcga_pub&caseId=TCGA-BK-A0CC"],
  ["All TCGA Pan-Cancer", "/study?id=" + PAN_CAN.join(",")],
  ["MSK-IMPACT clinical cohort, Zehir et al. 2017", "/study?id=msk_impact_2017"],
  ["Histone mutations across cancer types", "/study?id=5c26a970e4b05228701f9fa9"],
];

export const portalExampleQueries = (base: string): PortalLink[] => EXAMPLES.map(([label, address]) => ({ label, href: portalHref(base, address) }));

/** HOMEPAGE_BLURB, the text above the chooser: none when unset */
export function homepageBlurb(raw: string | undefined): string | null {
  const t = (raw || "").trim();
  return t || null;
}
