// Planted bugs: the query form's example gene lists (lib/example-gene-lists.ts; issue #518). How
// they are planted and run: scripts/check-mutants.ts.
import type { GuardCommands, Mutant } from "../types.ts";

export const guards: GuardCommands = {};

export const mutants: Mutant[] = [
  { id: "example-gene-lists-bad-config-silent", layer: "cohorts", guard: "unit", file: "lib/example-gene-lists.ts",
    effect: "A deployment whose QUERY_SETS_OF_GENES cannot be read shows cBioPortal's lists without saying its own were ignored.",
    find: "return { lists: PORTAL_GENE_LISTS, error: \"QUERY_SETS_OF_GENES is not JSON (\" + String((e as Error).message) + \")\" };",
    replace: "return { lists: PORTAL_GENE_LISTS };" },
  { id: "example-gene-lists-count-wrong", layer: "cohorts", guard: "unit", file: "lib/example-gene-lists.ts",
    effect: "A list's label counts one gene too few, so \"(55 genes)\" reads as 54 and differs from the portal's.",
    find: "l.id + \" (\" + l.genes.length + \" genes)\"", replace: "l.id + \" (\" + (l.genes.length - 1) + \" genes)\"" },
  { id: "example-gene-lists-loose-match", layer: "cohorts", guard: "unit", file: "lib/example-gene-lists.ts",
    effect: "A list edited by a gene still shows the list's name, so the reader believes the query is the example's.",
    find: "o.value && o.value === query", replace: "o.value && query.startsWith(o.value)" },
];
