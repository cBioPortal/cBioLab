// Planted bugs: the query page's gene messages and single-study OQL refusals in cBioPortal's words
// (lib/gene-validation.ts, lib/query-options.ts resolveQuery; issue #518). How they are planted and
// run: scripts/check-mutants.ts.
import type { GuardCommands, Mutant } from "../types.ts";

export const guards: GuardCommands = {};

export const mutants: Mutant[] = [
  { id: "gene-validation-refusal-is-invalid-oql", layer: "cohorts", guard: "unit", file: "lib/gene-validation.ts",
    effect: "A query with GAIN (which cBioPortal reads) is called invalid OQL, so its symbols are never checked and the reader is sent to look for a syntax error that is not there.",
    find: "check.entries.findIndex((e) => e.error && !isRefusedOql(e.error))", replace: "check.entries.findIndex((e) => e.error)" },
  { id: "gene-validation-alias-accepted", layer: "cohorts", guard: "unit", file: "lib/gene-validation.ts",
    effect: "An alias (P53) passes as a valid symbol, so the query goes to cBioPortal with a symbol its own query page would have stopped.",
    find: "    else if (c?.status === \"alias\") suggestions.push", replace: "    else if (c?.status === \"alias-never\") suggestions.push" },
  { id: "gene-validation-remove-leaves-oql", layer: "cohorts", guard: "unit", file: "lib/gene-validation.ts",
    effect: "Removing a symbol not found leaves its alterations behind (\"FOO: MUT\" becomes \": MUT\"), so the query no longer parses.",
    find: "    .replace(new RegExp(\"(^|[\\\\s,;\\\\[])\" + s + \"\\\\s*:[^;\\\\n,]*\", \"gim\"), \"$1\")\n", replace: "\n" },
  { id: "single-study-oql-check-skipped", layer: "cohorts", guard: "unit", file: "lib/query-options.ts",
    effect: "One study's query for mutations in a study without a mutation profile goes through, and every patient reads as unaltered instead of the query being refused.",
    find: "const missing = MISSING_FOR_OQL.find(([k]) => typed.has(k) && !held.has(k));", replace: "const missing = MISSING_FOR_OQL.find(([k]) => typed.has(k) && held.has(k) && false);" },
  { id: "single-study-oql-check-entry-order", layer: "cohorts", guard: "unit", file: "lib/query-options.ts",
    effect: "With several kinds missing, the refusal names the last kind in the portal's order instead of the first, so it differs from cBioPortal's message.",
    find: "const missing = MISSING_FOR_OQL.find(", replace: "const missing = [...MISSING_FOR_OQL].reverse().find(" },
];
