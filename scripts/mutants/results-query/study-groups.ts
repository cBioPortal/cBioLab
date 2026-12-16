// Planted bugs: the homepage's study list's priority groups and each heading's Select All, as
// cBioPortal's query page has them (lib/study-groups.ts; issue #518); the tree itself:
// cancer-type-tree.ts. How they are planted and run: scripts/check-mutants.ts.
import type { GuardCommands, Mutant } from "../types.ts";

export const guards: GuardCommands = {};

export const mutants: Mutant[] = [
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
