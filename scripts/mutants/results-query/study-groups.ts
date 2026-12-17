// Planted bugs: the homepage's study list grouped as cBioPortal's query page groups it — the
// deployment's priority groups first, then a heading per cancer type, each with its Select All
// (lib/study-groups.ts; issue #518). How they are planted and run: scripts/check-mutants.ts.
import type { GuardCommands, Mutant } from "../types.ts";

export const guards: GuardCommands = {};

export const mutants: Mutant[] = [
  { id: "study-groups-priority-dropped", layer: "counts", guard: "unit", file: "lib/study-groups.ts",
    effect: "The priority groups (PanCancer Studies, Pediatric Cancer Studies, …) are never drawn, so the studies the portal puts first are found only under their cancer types.",
    find: "return [...first, ...rest];", replace: "return [...rest];" },
  { id: "study-groups-priority-sorted", layer: "counts", guard: "unit", file: "lib/study-groups.ts",
    effect: "A priority group's studies are sorted by name rather than kept in the order the deployment lists them.",
    find: "studies: p.ids.map((id) => byId.get(id)).filter((s): s is T => !!s) }))", replace: "studies: p.ids.map((id) => byId.get(id)).filter((s): s is T => !!s).sort(byName) }))" },
  { id: "study-groups-empty-priority-kept", layer: "counts", guard: "unit", file: "lib/study-groups.ts",
    effect: "A priority group none of whose studies is listed (all filtered out, or not held here) is drawn as an empty heading.",
    find: ".filter((g) => g.studies.length > 0);", replace: ";" },
  { id: "study-groups-type-unsorted", layer: "counts", guard: "unit", file: "lib/study-groups.ts",
    effect: "The cancer type headings follow the order the studies arrive in, not their names, so a type is not where a reader looks for it.",
    find: "[...studies].sort(byName) })).sort(byName);", replace: "[...studies].sort(byName) }));" },
  { id: "study-groups-no-type-lost", layer: "counts", guard: "unit", file: "lib/study-groups.ts",
    effect: "A study with no cancer type is put under a heading with no name rather than under Other.",
    find: "const t = s.cancerType || \"Other\";", replace: "const t = s.cancerType || \"\";" },
  { id: "study-groups-select-all-replaces", layer: "counts", guard: "unit", file: "lib/study-groups.ts",
    effect: "A heading's Select All replaces the selection with its studies, dropping the studies already selected under other headings.",
    find: ": [...new Set([...selected, ...ids])],", replace: ": [...new Set(ids)]," },
  { id: "study-groups-partial-deselects", layer: "counts", guard: "unit", file: "lib/study-groups.ts",
    effect: "A heading whose studies are only partly selected is taken as all selected: its box is ticked and a click clears them, rather than selecting the rest.",
    find: "const all = ids.length > 0 && picked === ids.length;", replace: "const all = picked > 0;" },
  { id: "study-groups-priority-config-ignored", layer: "counts", guard: "unit", file: "lib/study-groups.ts",
    effect: "A deployment's PRIORITY_STUDIES is ignored and cbioportal.org's groups are drawn instead.",
    find: "parseQuickSelect(config?.trim() ? config : PORTAL_PRIORITY_STUDIES)", replace: "parseQuickSelect(PORTAL_PRIORITY_STUDIES)" },
];
