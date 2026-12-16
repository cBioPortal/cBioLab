// Planted bugs: the study chooser's count line on the homepage, in cBioPortal's words
// (lib/study-selection-stats.ts selectionStats; issue #518). How they are planted and run:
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
];
