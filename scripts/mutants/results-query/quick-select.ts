// Planted bugs: the study chooser's quick select buttons, as cBioPortal's skin_quick_select_buttons
// (lib/quick-select.ts; issue #518). How they are planted and run: scripts/check-mutants.ts.
import type { GuardCommands, Mutant } from "../types.ts";

export const guards: GuardCommands = {};

export const mutants: Mutant[] = [
  { id: "quick-select-wildcard-as-id", layer: "cohorts", guard: "unit", file: "lib/quick-select.ts",
    effect: "\"TCGA PanCancer Atlas Studies\" (*pan_can_atlas*) is read as one study id, so the button selects nothing.",
    find: "values.length === 1 && /^\\*.*\\*$/.test(values[0])", replace: "values.length === 1 && /^\\*.*\\*$/.test(values[0]) && false" },
  { id: "quick-select-tooltip-in-label", layer: "cohorts", guard: "unit", file: "lib/quick-select.ts",
    effect: "A button's tooltip is read as part of its label, so the curated set's button says its whole description.",
    find: "const [label, tip] = name.split(\"|\");", replace: "const label = name, tip = \"\";" },
  { id: "quick-select-unlisted-ids-kept", layer: "cohorts", guard: "unit", file: "lib/quick-select.ts",
    effect: "A curated button selects ids this deployment does not list, so the selection names studies no query can read.",
    find: ": listed.filter((id) => m.ids.includes(id));", replace: ": m.ids;" },
];
