// Planted bugs: the homepage's Submit query and Explore selected studies on today's cBioPortal
// (lib/legacy-link.ts legacyResultsSubmit, legacyStudyView; lib/query-options.ts legacyCaseIds;
// issue #518). How they are planted and run: scripts/check-mutants.ts.
import type { GuardCommands, Mutant } from "../types.ts";

export const guards: GuardCommands = {};

export const mutants: Mutant[] = [
  { id: "legacy-submit-never-posts", layer: "cohorts", guard: "unit", file: "lib/legacy-link.ts",
    effect: "A query whose user-defined case list makes a link past 8,000 characters goes out as that link anyway, which browsers and servers cut, so cBioPortal opens it with part of the case list or not at all.",
    find: "if (href.length <= LEGACY_URL_MAX) return { method: \"GET\"", replace: "if (true) return { method: \"GET\"" },
  { id: "legacy-study-view-limit-one-study", layer: "cohorts", guard: "unit", file: "lib/legacy-link.ts",
    effect: "Explore selected studies refuses one large study (over cBioPortal's studyview_max_samples_selected), which the portal opens; it limits several studies only.",
    find: "if (max !== 0 && studies.length > 1 && samples > max)", replace: "if (max !== 0 && samples > max)" },
  { id: "legacy-case-ids-first-sample-only", layer: "cohorts", guard: "unit", file: "lib/query-options.ts",
    effect: "A user-defined case list typed by patient ID sends only each patient's first sample to cBioPortal, so a patient's metastasis or second sample is left out of the query.",
    find: ": h.samples || []) out.add", replace: ": (h.samples || []).slice(0, 1)) out.add" },
  { id: "legacy-case-ids-comma-joined", layer: "cohorts", guard: "unit", file: "lib/query-options.ts",
    effect: "A user-defined case list goes to cBioPortal comma-joined, which its case_ids reads as one unknown sample, so the query covers none of the typed cases.",
    find: "params.push([\"case_ids\", caseIds!.join(\"+\")]);", replace: "params.push([\"case_ids\", caseIds!.join(\",\")]);" },
  { id: "fold-case-rows-one-sample-per-patient", layer: "cohorts", guard: "unit", file: "lib/custom-data-server.ts",
    effect: "A patient matched by ID carries only its first sample, so the samples sent to cBioPortal for a patient-ID case list miss the rest.",
    find: "    else if (!list[0].samples!.includes(sample)) list[0].samples!.push(sample);\n", replace: "\n" },
  { id: "query-pages-default-cbiolab", layer: "cohorts", guard: "unit", file: "lib/results-settings.ts",
    effect: "A deployment that sets no QUERY_PAGES opens cBioLab's own Results page, with its 12-gene limit, instead of cBioPortal's.",
    find: "return env.CBIOLAB_LOCAL === \"1\" ? \"cbiolab\" : \"cbioportal\";", replace: "return \"cbiolab\";" },
];
