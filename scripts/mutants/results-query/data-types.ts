// Planted bugs: the query page's "Data type" filter — the counts each study carries (lib/study-list.ts,
// cBioPortal's CancerStudyMapper) and the dropdown's options, counts, order and filter
// (lib/data-type-filter.ts; issue #518). How they are planted and run: scripts/check-mutants.ts.
import type { GuardCommands, Mutant } from "../types.ts";

export const guards: GuardCommands = {
  // the studies' data type counts, run on the fixture study's connection b
  "data-types": ["node", "--env-file=.env.local", "scripts/check-data-types.ts"],
};

export const mutants: Mutant[] = [
  { id: "data-types-treatment-counts-events", layer: "counts", guard: "data-types", file: "lib/study-list.ts",
    effect: "The Data type filter's Treatment counts a study's treatment events rather than its treated patients, so a study reads as having several times the treatment data the portal says.",
    find: "uniqExact(patient_unique_id) AS treatmentCount", replace: "count() AS treatmentCount" },
  { id: "data-types-list-by-prefix", layer: "counts", guard: "data-types", file: "lib/study-list.ts",
    effect: "A data type counts every sample list whose name starts with its suffix, so CNA adds the `_cnaseq` list's samples to the `_cna` list's and reads double.",
    find: "\"       countIf(sl.stable_id = concat(cs.cancer_study_identifier, \" + sq(suffix) + \")) AS \"",
    replace: "\"       countIf(startsWith(sl.stable_id, concat(cs.cancer_study_identifier, \" + sq(suffix) + \"))) AS \"" },
  { id: "data-types-any-not-every", layer: "counts", guard: "unit", file: "lib/data-type-filter.ts",
    effect: "With two data types ticked, the list shows studies with either rather than both, so \"Mutations + CNA\" keeps studies with no copy-number data.",
    find: "checked.every((id) => valueOf(study, id) > 0)", replace: "(checked.length === 0 || checked.some((id) => valueOf(study, id) > 0))" },
  { id: "data-types-counts-ignore-search", layer: "counts", guard: "unit", file: "lib/data-type-filter.ts",
    effect: "The dropdown's study and sample counts stay those of every study while a search narrows the list, so they do not say how many of the listed studies each filter would keep.",
    find: "shown.length < all.length ? shown : all", replace: "all" },
  { id: "data-types-offer-empty", layer: "counts", guard: "unit", file: "lib/data-type-filter.ts",
    effect: "Data types no study has (miRNA on a deployment without any) are offered, each a filter that would empty the list.",
    find: ".filter((r) => r.studies > 0)", replace: "" },
  { id: "data-types-sorted-by-samples", layer: "counts", guard: "unit", file: "lib/data-type-filter.ts",
    effect: "The dropdown lists data types by samples before studies, so one large study's type comes above a type most studies have.",
    find: "b.studies - a.studies || b.samples - a.samples", replace: "b.samples - a.samples || b.studies - a.studies" },
];
