// The study list's priority groups and a heading's checkbox, as cBioPortal's query page has them
// (CancerStudyTreeData.ts, StudyList.tsx). PRIORITY_STUDIES is the portal's `priority_studies`, read
// as the quick select buttons are (lib/quick-select.ts); unset, cbioportal.org's. The tree they head
// is lib/cancer-type-tree.ts. A heading's checkbox is checked when all its studies are selected,
// indeterminate when some are; a click selects the rest, or, when all are, deselects them. Its word
// says which (the portal says "Deselect All" as soon as any is selected, though its click then
// selects the rest).
import { parseQuickSelect } from "./quick-select.ts";

/** cbioportal.org's priority_studies, from its /config_service, read 2026-12-16 */
export const PORTAL_PRIORITY_STUDIES =
  "PanCancer Studies#msk_impact_50k_2026,msk_chord_2024,msk_impact_2017,metastatic_solid_tumors_mich_2017,mixed_allen_2018,summit_2018,tmb_mskcc_2018,ntrk_msk_2019,msk_ch_2020,pan_origimed_2020,pancan_pcawg_2020,msk_met_2021;Pediatric Cancer Studies#pptc_2019,all_phase2_target_2018_pub,rt_target_2018_pub,wt_target_2018_pub,aml_target_2018_pub,nbl_target_2018_pub,pediatric_dkfz_2017,mixed_pipseq_2017,all_stjude_2016,all_stjude_2015,es_dfarber_broad_2014,es_iocurie_2014,mbl_pcgp,pancan_mappyacts_2022,chl_sccc_2023,pancan_pdx_uthsa_2023,lgg_ctf_synodos_2025;Immunogenomic Studies#gbm_columbia_2019,skcm_dfci_2015,skcm_mskcc_2014,mel_ucla_2016,nsclc_mskcc_2018,nsclc_mskcc_2015,tmb_mskcc_2018,ccrcc_dfci_2019,blca_iatlas_imvigor210_2017,rcc_iatlas_immotion150_2018,mel_iatlas_liu_2019,paad_iatlas_prince_2022,mel_iatlas_gide_2019,brca_iatlas_anders_2022,gbm_iatlas_prins_2019,mel_iatlas_hugo_ucla_2016,ccrcc_iatlas_choueiri_2016;Cell lines#ccle_broad_2019,cellline_ccle_broad,cellline_nci60,ccle_broad_2025,ccle_genentech_2014;PreCancerous/Healthy Studies#crc_hta11_htan_2021,ovary_geomx_gray_foundation_2024,normal_skin_fibroblast_2024,normal_skin_keratinocytes_2024,normal_skin_melanocytes_2024";

export function priorityGroups(config: string | undefined): { groups: { name: string; ids: string[] }[]; error?: string } {
  const r = parseQuickSelect(config?.trim() ? config : PORTAL_PRIORITY_STUDIES);
  // a priority group names its studies outright: a "*text*" value is an id here, as the portal's tree reads it
  const groups = r.buttons.map((b) => ({ name: b.label, ids: "ids" in b.match ? b.match.ids : ["*" + b.match.contains + "*"] }));
  return r.error ? { groups: [], error: r.error.replace("QUICK_SELECT_BUTTONS", "PRIORITY_STUDIES") } : { groups };
}

export function groupCheck(ids: string[], selected: string[]): { checked: boolean | "indeterminate"; label: "Select All" | "Deselect All"; next: string[] } {
  const picked = ids.filter((id) => selected.includes(id)).length;
  const all = ids.length > 0 && picked === ids.length;
  return {
    checked: all ? true : picked > 0 ? "indeterminate" : false,
    label: all ? "Deselect All" : "Select All",
    next: all ? selected.filter((id) => !ids.includes(id)) : [...new Set([...selected, ...ids])],
  };
}
