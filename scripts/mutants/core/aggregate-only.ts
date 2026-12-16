// Planted bugs: what a study held as aggregate-only may answer (lib/aggregate-only.ts). How they are planted and run: scripts/check-mutants.ts.
import type { GuardCommands, Mutant } from "../types.ts";

export const guards: GuardCommands = {
  // whole analyses, on a stand-in database
  "aggregate-only-views": ["node", "--test", "test/aggregate-only-views.test.ts"],
};

export const mutants: Mutant[] = [
  { id: "aggregate-only-pool-remainder", layer: "statistics", guard: "unit", file: "lib/aggregate-only.ts",
    effect: "One small value is left out alone, so the total less the values listed gives it.",
    find: "while (n < min && k < sorted.length)", replace: "while (false)" },
  { id: "aggregate-only-type-profiled", layer: "statistics", guard: "unit", file: "lib/aggregate-only.ts",
    effect: "A type profiled in five patients says five.",
    find: "profiled: isSmall(r.profiled, min) ? null : r.profiled", replace: "profiled: r.profiled" },
  { id: "aggregate-only-no-rule-runs", layer: "statistics", guard: "unit", file: "lib/aggregate-only.ts",
    effect: "A query no rule covers is sent for an aggregate-only study.",
    find: "if (!RULES.some(([re]) => re.test(label)))", replace: "if (false)" },
  { id: "aggregate-only-pool-arm", layer: "cohorts", guard: "unit", file: "lib/analysis.ts",
    effect: "splitBy draws an arm for a pool of small values.",
    find: ".filter(([v]) => !isPooledLabel(v))", replace: "" },
  { id: "aggregate-only-unaltered", layer: "statistics", guard: "unit", file: "lib/explore-withhold.ts",
    effect: "A gene altered in all but three of the profiled says so.",
    find: " && ok(g.profiled - (g.alteredOnPanel ?? g.altered))", replace: "" },
  { id: "aggregate-only-withheld-share", layer: "statistics", guard: "unit", file: "lib/explore-withhold.ts",
    effect: "A chart's shares are of the values it names, so one of two sexes reads as everyone.",
    find: "...(gone && !isSmall(gone, min) ? { withheld: gone } : {}),", replace: "" },
  { id: "aggregate-only-identifier", layer: "cohorts", guard: "unit", file: "lib/aggregate-only.ts",
    effect: "A cohort clause names another id of a patient.",
    find: "if (isIdentifierAttribute(attribute) && isAggregateOnly(study, db)) throw", replace: "if (false) throw" },
  { id: "aggregate-only-enrichment-zero", layer: "statistics", guard: "aggregate-only-views", file: "lib/views/enrichment/tally.ts",
    effect: "A gene altered in too few to say is tested as altered in nobody.",
    find: "if (alt === null || (", replace: "if ((" },
  { id: "aggregate-only-lollipop-rest", layer: "statistics", guard: "aggregate-only-views", file: "lib/lollipop-withhold.ts",
    effect: "A gene's rare changes are the pairs less those drawn.",
    find: "while (codons.length && small(", replace: "while (false && small(" },
  { id: "aggregate-only-download-raw", layer: "statistics", guard: "aggregate-only-views", file: "lib/method-data.ts",
    effect: "A view's data file holds the small counts the view withheld, or runs a query it was refused.",
    find: "const held = isAggregateOnly(study, conn.db);", replace: "const held = false;" },
  { id: "aggregate-only-explored-beside", layer: "counts", guard: "unit", file: "lib/explore-withhold.ts",
    effect: "Explore adds an aggregate-only study to an ordinary one, and the sum gives its small counts.",
    find: "if (held) throw new WithheldError(held.study", replace: "if (false) throw new WithheldError(held!.study" },
];
