// Enrichment view: every gene's alteration frequency, compared between cohorts
import type { ViewResult, ViewResultOf } from "../../types.ts";
import { type EnrichAlteration, enrichEventsAlteredSql, enrichEventsPanelProfiledSql, enrichEventsWesSql } from "../../federation-views.ts";
import { ALTERATION_EVENTS, MUTATION_UNIT_LIST, type AlterationEvent, normalizeEvents, eventsWord, mutationTypeFilter, mutationUnitsWord } from "../../alteration-events.ts";
import { fisherExact, chiSquareTest, benjaminiHochberg } from "../../stats.ts";
import type { ViewRun } from "../run.ts";
import { overLimit, cytobands, answering, refuse, niceCeil, askEachSite, allRowsWithin, ALL_ROWS_MAX_BYTES } from "../shared.ts";
import { fmtMb } from "../../chart/format.ts";
import type { EnrichmentView, EnrichmentGene } from "./types.ts";
import { enrichmentMethod } from "./method.ts";
import { enrichmentTally } from "./tally.ts";
import { minCount } from "../../aggregate-only.ts";
import { enrichmentRow, toColumns } from "./rows.ts";

const ENRICH_ROWS = 300;
/** the genes "Genes with highest frequency in any group" draws */
const TOP_FREQUENCY = 10;
/** the volcano's −log10 p is drawn up to here, as the portal's (CMM-VO-1) */
const VOLCANO_Y_CAP = 10;
/** each single alteration type as the event types it counts: one rule for every mode, the any-type table's */
const SINGLE_EVENTS: Record<EnrichAlteration, AlterationEvent[]> = {
  mutation: MUTATION_UNIT_LIST, cna: ["amp", "homdel"], amp: ["amp"], homdel: ["homdel"], sv: ["sv"]
};
const ALTERATION_WORD: Record<EnrichAlteration, string> = {
  mutation: "mutation", cna: "amplification or deep deletion", amp: "amplification", homdel: "deep deletion", sv: "structural variant"
};

export async function runEnrichment(view: EnrichmentView, ctx: ViewRun): Promise<ViewResult> {
  const { doc, cohorts, vNames, pin } = ctx;
  if (vNames.length < 2) return refuse("enrichment", ctx, "an enrichment view compares two or more cohorts; this one draws " + vNames.length);
  { const e = overLimit("an enrichment view", 6, vNames.length); if (e) return refuse("enrichment", ctx, e.replace("at most 6", "at most 6 cohorts")); }
  const any = view.alteration === "any";
  const alteration = (any ? "mutation" : view.alteration || "mutation") as EnrichAlteration;
  if (!any && !(alteration in ALTERATION_WORD)) return refuse("enrichment", ctx, "alteration is mutation, cna, amp, homdel, sv or any; got " + JSON.stringify(view.alteration).slice(0, 30));
  if (view.events != null && !any) return refuse("enrichment", ctx, "events chooses among the types of alteration \"any\"; this view's alteration is " + JSON.stringify(view.alteration || "mutation"));
  let events: AlterationEvent[] | null = null;
  if (any) {
    events = Array.isArray(view.events) || view.events == null ? normalizeEvents(view.events ?? ALTERATION_EVENTS) : null;
    if (!events) return refuse("enrichment", ctx, "events are " + ALTERATION_EVENTS.join(", ") + "; got " + JSON.stringify(view.events).slice(0, 60));
    if (!events.length) return refuse("enrichment", ctx, "no alteration type is selected: choose at least one of " + ALTERATION_EVENTS.join(", "));
  }
  const word = events ? eventsWord(events) : ALTERATION_WORD[alteration];
  const counted = events ?? SINGLE_EVENTS[alteration];
  const measure: "driver" | "any" = view.measure === "driver" ? "driver" : "any";
  if (measure === "driver" && !pin) return refuse("enrichment", ctx, "no OncoKB annotation pin is available here, so drivers cannot be called — use measure: \"any\"");
  const minAltered = view.minAltered == null ? 5 : Math.floor(Number(view.minAltered));
  if (!(minAltered >= 1 && minAltered <= 10000)) return refuse("enrichment", ctx, "minAltered is 1 to 10000");
  const label = view.label == null ? 12 : Math.floor(Number(view.label));
  if (!(label >= 0 && label <= 40)) return refuse("enrichment", ctx, "label is 0 to 40 genes");
  const empty = vNames.filter((n) => !cohorts[n].count);
  if (empty.length) return refuse("enrichment", ctx, "nothing to compare: cohort " + empty.map((n) => "“" + n + "”").join(" and ") + (empty.length === 1 ? " is" : " are") + " empty");

  const { ok, excluded } = answering(ctx);
  if (!Object.keys(ok).length) return refuse("enrichment", ctx, "no participant can answer: " + excluded.map((e) => e.study + " is " + e.reason).join("; "));
  const perSite: { cohort: string; study: string; genes: number; wes: number | null }[] = [];
  const answers = await askEachSite(ctx, ok, (n, st, r) => Promise.all([
    r.viewAggregate("enrichment:altered:" + n, doc.cohorts[n], (c, s, d) => enrichEventsAlteredSql(c, s, d, counted, pin, measure === "driver")),
    r.viewAggregate("enrichment:panels:" + n, doc.cohorts[n], (c, s, d) => enrichEventsPanelProfiledSql(c, s, d, counted)),
    r.viewAggregate("enrichment:wes:" + n, doc.cohorts[n], (c, s, d) => enrichEventsWesSql(c, s, d, counted))
  ]));
  const aggregateOnly = new Set(Object.keys(ok).filter((st) => ok[st].instance.mode === "aggregate-only"));
  const tally = enrichmentTally(answers.map(({ cohort, study, answer: [altered, panels, wes] }) => ({ cohort, study, altered, panels, wes })), aggregateOnly);
  for (const { cohort: n, study: st, answer: [a, , w] } of answers) {
    const wn = Number(w[0]?.n || 0);
    perSite.push({ cohort: n, study: st, genes: a.length, wes: aggregateOnly.has(st) ? null : wn });
  }
  const two = vNames.length === 2;
  // every altered gene profiled in each cohort is tested, as the portal tests them, so q counts them
  // all; minAltered only decides which are listed
  const tested: EnrichmentGene[] = [];
  let untested = 0;
  for (const g of tally.genes) {
    const cells = vNames.map((n) => {
      const alt = tally.altered(n, g), profiled = tally.profiled(n, g);
      return { cohort: n, altered: alt, profiled, pct: profiled ? Math.round(1000 * alt / profiled) / 10 : null };
    });
    const total = cells.reduce((a, c) => a + c.altered, 0);
    if (!total || cells.some((c) => !c.profiled)) { untested++; continue; }
    const p = two
      ? fisherExact(cells[0].altered, cells[0].profiled - cells[0].altered, cells[1].altered, cells[1].profiled - cells[1].altered)
      : chiSquareTest(cells.map((c) => [c.altered, c.profiled - c.altered])).p;
    tested.push(enrichmentRow(g, vNames, cells.map((c) => c.altered), cells.map((c) => c.profiled), p, 1));
  }
  if (!tested.length && tally.withheld) return refuse("enrichment", ctx, tally.withheld.toLocaleString("en-US") + " altered genes, every one, have a group of too few to report in " + [...aggregateOnly].join(", ") + ", which is aggregate-only");
  if (!tested.length) return refuse("enrichment", ctx, events ? "no gene had any of " + word + " in these cohorts, profiled in each of them" : "no gene had a " + word + " in these cohorts, profiled in each of them");
  benjaminiHochberg(tested.map((g) => g.p)).forEach((q, i) => { tested[i].q = q; });
  tested.sort((a, b) => a.p - b.p || a.gene.localeCompare(b.gene));
  const alteredIn = (g: EnrichmentGene) => g.cells.reduce((a, c) => a + c.altered, 0);
  const listed = tested.filter((g) => alteredIn(g) >= minAltered);
  const hidden = tested.length - listed.length;
  const rows = listed.slice(0, ENRICH_ROWS);
  // the portal's "Genes with highest frequency in any group": every tested gene by its highest altered
  // share, the order before it (by p) kept among ties (EnrichmentsUtil compareByAlterationPercentage)
  const highest = (g: EnrichmentGene) => Math.max(...g.cells.map((c) => c.altered / c.profiled));
  const topFrequency = [...tested].sort((a, b) => highest(b) - highest(a)).slice(0, TOP_FREQUENCY);
  const bands = await cytobands(ok, listed.map((g) => g.gene));
  for (const g of listed) { const b = bands.get(g.gene); if (b) g.cytoband = b; }
  // every listed gene, for a page that draws them all (allRows), when there are more than `rows` holds
  const every = view.allRows === true && listed.length > rows.length ? allRowsWithin(toColumns(listed)) : null;
  const withAll = !!every && "all" in every;
  const labels = rows.slice(0, label).map((g) => g.gene);
  let grid: NonNullable<ViewResultOf<"enrichment">["enrichment"]>["grid"];
  if (two) {
    const lp = (p: number) => -Math.log10(Math.max(1e-300, p));
    const finite = tested.map((g) => g.log2Ratio).filter((x): x is number => x != null);
    const xMax = niceCeil(Math.max(1, ...finite.map(Math.abs)));
    // −log10 p capped at 10, as the portal's volcano (p = 0 is drawn at 10)
    const yMax = niceCeil(Math.min(VOLCANO_Y_CAP, Math.max(1, ...tested.map((g) => lp(g.p)))));
    const nx = 80, ny = 50, cells = new Map<string, number>(), unlisted = new Map<string, number>();
    const inRows = new Set(rows), isListed = new Set(listed);
    for (const g of tested.filter((x) => !inRows.has(x))) {
      const x = g.log2Ratio == null ? (g.cells[0].altered ? xMax : -xMax) : g.log2Ratio;
      const bx = Math.min(nx - 1, Math.max(0, Math.floor((x + xMax) / (2 * xMax) * nx)));
      const by = Math.min(ny - 1, Math.floor(Math.min(yMax, lp(g.p)) / yMax * ny));
      cells.set(bx + "," + by, (cells.get(bx + "," + by) || 0) + 1);
      if (!isListed.has(g)) unlisted.set(bx + "," + by, (unlisted.get(bx + "," + by) || 0) + 1);
    }
    const asCells = (m: Map<string, number>) => [...m].map(([k, c]) => { const [x, y] = k.split(",").map(Number); return [x, y, c] as [number, number, number]; });
    grid = { xMax, yMax, nx, ny, cells: asCells(cells), ...(withAll ? { unlisted: asCells(unlisted) } : {}) };
  }
  const significant = tested.filter((g) => g.q < 0.05).length;
  const test = two ? "two-sided Fisher's exact test" : "Pearson chi-squared test (altered vs not × cohort)";
  const multi = ctx.vStudies.length > 1;
  return {
    kind: "enrichment", cohorts: vNames,
    enrichment: { alteration: word, ...(events ? { events } : {}), measure, groups: vNames, tested: tested.length, untested, hidden, ...(tally.withheld ? { withheld: tally.withheld } : {}), significant, minAltered, test,
      rows, ...(every && "all" in every ? { all: every.all } : {}), topFrequency, ...(grid ? { grid } : {}), labels, ...(excluded.length ? { excluded } : {}) },
    method: enrichmentMethod({ alteration: word, measure, oncokbPin: pin, cohorts: vNames, minAltered, test, two, perSite,
      tested: tested.length, untested, hidden, results: rows.map((g) => ({ gene: g.gene, p: g.p, q: g.q })) }),
    participation: ctx.participationFor(ctx.vStudies, false),
    ...(multi ? { studies: ctx.vStudies } : {}),
    caveat: (events ? eventsCaveat(events)
      : "Every gene's " + word + " frequency in each cohort, counted in SAMPLES over the samples profiled for that gene " +
      "(a panel of its profile that lists it, each sample once, or whole-exome; an off-panel call is left out)" +
      (alteration === "mutation" ? ", uncalled mutations excluded as the portal excludes them" : alteration === "sv" ? "" : ", high-level copy number from the discrete profile only") + ". ") +
      (measure === "driver" ? "Only OncoKB drivers (" + pin + ") count. " : "") +
      tested.length.toLocaleString("en-US") + " genes tested with a " + test + "; q is Benjamini–Hochberg across all of them. " +
      (untested ? untested.toLocaleString("en-US") + " altered gene" + (untested === 1 ? " was" : "s were") + " not tested: not profiled in one of the cohorts. " : "") +
      (tally.withheld ? tally.withheld.toLocaleString("en-US") + " altered gene" + (tally.withheld === 1 ? " was" : "s were") + " not tested, and so not in q: fewer than " + minCount() + " samples altered, or not altered, in a cohort, which " + [...aggregateOnly].join(", ") + " (aggregate-only) does not report. " : "") +
      (hidden ? hidden.toLocaleString("en-US") + " tested gene" + (hidden === 1 ? " has" : "s have") + " fewer than " + minAltered + " altered samples across the cohorts and " + (hidden === 1 ? "is" : "are") + " not listed, though counted in q. " : "") +
      (withAll ? "The table and charts hold all " + listed.length.toLocaleString("en-US") + " listed genes; a drawing of this view made outside the page names the " + rows.length + " most significant and draws the rest as density. "
        : listed.length > rows.length ? (every && "tooBig" in every ? "Every listed gene would be " + fmtMb(every.tooBig) + ", past the " + fmtMb(ALL_ROWS_MAX_BYTES) + " a page's rows may hold. " : "") + "The " + rows.length + " most significant of the " + listed.length.toLocaleString("en-US") + " listed genes are in the table; the rest are drawn as density on the volcano. " : "") +
      (two ? "The log ratio is log2 of the first cohort's altered share over the second's, undefined (drawn at the edge) when either is zero. " : "") +
      "A gene enriched here is more often altered, not necessarily more important: a cohort holding hypermutated tumours (MSI-high, POLE) is enriched for mutations in almost every gene at once — exclude them in the cohort definition to see past that. " +
      (multi ? "Counts are summed across " + ctx.vStudies.length + " studies; overlap is not deduplicated. " : "") +
      (excluded.length ? "Left out: " + excluded.map((e) => e.study + " (" + e.reason + ")").join(", ") + "." : "")
  };
}

/** what alteration "any" counts, in words: only the rules of the types selected */
function eventsCaveat(events: AlterationEvent[]): string {
  const mut = mutationTypeFilter(events), units = mutationUnitsWord(events);
  const rules = [mut && "uncalled mutations excluded", (events.includes("amp") || events.includes("homdel")) && "high-level copy number only (the discrete profile)", "an off-panel call left out"]
    .filter(Boolean).join(", ");
  return "Every gene's alteration frequency in each cohort, counting " + eventsWord(events) + (units ? " (" + units + ")" : "") +
    ": a sample is altered when it has any of these in the gene (" + rules + "), and profiled when any of its panels for these types lists the gene, " +
    "or one of them is whole-exome — the portal's union of a sample's panels. " +
    (mut?.op === "all" ? "Every mutation type counts, those outside the portal's type list (5'Flank, Intron) too, as the portal's do when every mutation type is ticked. "
      : mut?.op === "not in" ? "Mutation types outside the portal's type list, and blank ones, count, as Other is ticked. " : "");
}
