// Planted bugs: the study search as cBioPortal's query page reads it — words that must all match,
// "or", "-word", quoted phrases, over a study, its cancer type and its groups (lib/study-search.ts;
// issue #518). How they are planted and run: scripts/check-mutants.ts.
import type { GuardCommands, Mutant } from "../types.ts";

export const guards: GuardCommands = {};

export const mutants: Mutant[] = [
  { id: "study-search-case-sensitive", layer: "counts", guard: "unit", file: "lib/study-search.ts",
    effect: "The search is case-sensitive: \"TCGA\" finds no study whose name writes it \"TCGA\" once the query is lowercased, and lists nothing.",
    find: "!!v && v.toLowerCase().includes(p)", replace: "!!v && v.includes(p)" },
  { id: "study-search-any-word", layer: "counts", guard: "unit", file: "lib/study-search.ts",
    effect: "A study matching any one word of \"breast tcga\" is listed, rather than only one matching every word.",
    find: "else if (c.phrases.every((p) => matches(p, node))) match = true;", replace: "else if (c.phrases.some((p) => matches(p, node))) match = true;" },
  { id: "study-search-not-ignored", layer: "counts", guard: "unit", file: "lib/study-search.ts",
    effect: "\"-legacy\" leaves nothing out: the studies it should hide stay listed.",
    find: "if (matches(c.phrase, node)) return { match: false, forced: true };", replace: "if (matches(c.phrase, node)) return { match: true, forced: false };" },
  { id: "study-search-or-literal", layer: "counts", guard: "unit", file: "lib/study-search.ts",
    effect: "\"or\" is read as a word to match, so \"tcga or icgc\" lists only studies holding all three words.",
    find: "const or = t.indexOf(\"or\", i),", replace: "const or = -1 as number," },
  { id: "study-search-quotes-split", layer: "counts", guard: "unit", file: "lib/study-search.ts",
    effect: "A quoted phrase is split into words, so -\"cell line\" hides every study with \"line\" in it rather than the cell line studies.",
    find: "if (q[i] === \"\\\"\") {", replace: "if (false) {" },
  { id: "study-search-no-description", layer: "counts", guard: "unit", file: "lib/study-search.ts",
    effect: "Descriptions are not searched, so \"msk-impact\" misses a study that names its panel only there.",
    find: "has(p, n.name) || has(p, n.description) || has(p, n.id)", replace: "has(p, n.name) || has(p, n.id)" },
  { id: "study-search-type-ignored", layer: "counts", guard: "unit", file: "lib/study-search.ts",
    effect: "A study's cancer type is not searched, so \"breast\" misses a Breast study whose own name does not say breast.",
    find: "...(s.cancerType ? [{ name: s.cancerType }, { name: ROOT }] : []),", replace: "...(s.cancerType ? [{ name: ROOT }] : [])," },
  { id: "study-search-not-only-on-study", layer: "counts", guard: "unit", file: "lib/study-search.ts",
    effect: "A \"-word\" that matches a study's cancer type or group does not hide it: only its own name, id or description counts.",
    find: "if (!r.match && r.forced) return false;", replace: "if (!r.match && r.forced && n === items[0]) return false;" },
  { id: "study-search-examples-ignored", layer: "counts", guard: "unit", file: "lib/study-search.ts",
    effect: "A deployment's EXAMPLE_STUDY_QUERIES is ignored and cbioportal.org's examples are offered instead.",
    find: "const raw = config?.trim() ? config : PORTAL_EXAMPLE_STUDY_QUERIES;", replace: "const raw = PORTAL_EXAMPLE_STUDY_QUERIES;" },
];
