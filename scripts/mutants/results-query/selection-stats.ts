// Planted bugs: the study chooser's count line on the homepage, and the selected studies' summary
// over the query form, in cBioPortal's words (lib/study-selection-stats.ts; issue #518). How they are planted and run:
// scripts/check-mutants.ts.
import type { GuardCommands, Mutant } from "../types.ts";

export const guards: GuardCommands = {};

export const mutants: Mutant[] = [
  { id: "selection-stats-counts-patients", layer: "counts", guard: "unit", file: "lib/study-selection-stats.ts",
    effect: "The homepage's \"N studies selected (M samples)\" adds up the studies' patients, so a study with several samples per patient reads as smaller than cBioPortal says.",
    find: "n + (s[unit] || 0)", replace: "n + (s.patients || 0)" },
  { id: "selection-stats-counts-unlisted", layer: "counts", guard: "unit", file: "lib/study-selection-stats.ts",
    effect: "A selected id the study list does not hold (an old link's) is counted as a selected study, so the line says more studies are selected than the query will use.",
    find: "const counted = picked.length ? picked : list;", replace: "const counted = picked.length ? picked : list;\n  if (selected.length) return { studies: new Set(selected).size, noun: selected.length === 1 ? \"study\" : \"studies\", verb: \"selected\", count, unit };" },
  { id: "selection-stats-duplicates-counted", layer: "counts", guard: "unit", file: "lib/study-selection-stats.ts",
    effect: "A study selected twice (a quick select over a selection that holds it) counts its samples twice.",
    find: "[...new Set(selected)].map", replace: "selected.map" },
  // the summary over the query form once "Query By Gene" folds the list (selectedStudySummary,
  // QueryContainer.tsx selectedStudySummary): four names, "and N more", "(N total samples)"
  { id: "study-summary-five-names", layer: "counts", guard: "unit", file: "lib/study-selection-stats.ts",
    effect: "\"Selected Studies:\" writes out five studies before \"and N more\", where cBioPortal writes four.",
    find: "const SUMMARY_NAMES = 4;", replace: "const SUMMARY_NAMES = 5;" },
  { id: "study-summary-list-order", layer: "counts", guard: "unit", file: "lib/study-selection-stats.ts",
    effect: "The summary names the selected studies in the list's order rather than the order they were selected, so the first four named are not the ones cBioPortal names.",
    find: "const picked = once.map((id) => byId.get(id)).filter((s): s is Nameable => !!s);", replace: "const picked = list.filter((s) => once.includes(s.id));" },
  { id: "study-summary-one-sample-plural", layer: "counts", guard: "unit", file: "lib/study-selection-stats.ts",
    effect: "A selection of one sample reads \"(1 total samples)\" where cBioPortal writes \"(1 sample)\".",
    find: "unit: count === 1 ? \"sample\" : \"total samples\"", replace: "unit: count === 0 ? \"sample\" : \"total samples\"" },
  { id: "study-summary-unlisted-named", layer: "counts", guard: "unit", file: "lib/study-selection-stats.ts",
    effect: "A selected id the study list does not hold (an old link's) is named among the selected studies, though the query will not use it.",
    find: "const names = picked.map((s) => s.name || s.id);", replace: "const names = once.map((id) => byId.get(id)?.name || id);" },
];
