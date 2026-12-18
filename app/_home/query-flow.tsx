"use client";
// cBioPortal's homepage flow: choose studies, then explore them (the lab's Explore, scoped to them)
// or query them by gene (the gene query dialog, whose "Submit Query" opens the Results page), in
// cBioPortal's words and with its sample counts (StudySelectorStats, QueryContainer). The
// homepage holds it full width and keeps the selection in its URL; the Results page's "Modify
// query" opens it in a dialog with what the page queried, the gene dialog starting from the page's
// genes, and without the way into Explore. The list is one plain list with every study drawn (JJ's
// design review, #518: no priority groups or cancer type headings), its count opens the selected studies alone, and a row's icons are the
// portal's own: its description, its PubMed record and its summary, which is this study in the lab's
// Explore.
import { useState } from "react";
import { BookOpen, Dna, LayoutDashboard } from "lucide-react";
import { Button } from "../_ui/button";
import { StudyChooser, SelectionStats, SelectedStudiesDialog } from "../_studies/study-chooser.tsx";
import { PortalRowActions } from "../_studies/study-actions.tsx";
import { useStudyList } from "../lab/use-catalogs.ts";
import { usePublicEnv } from "../_env/public-env-context.tsx";
import CohortPills from "../lab/pills.tsx";
import { QueryGenesDialog, studiesProblem, type ResultsTarget } from "../portal/query-editor.tsx";
import { resultsMaxStudies } from "../../lib/results-settings.ts";
import { cn } from "../../lib/cn";

/** the lab's Explore, scoped to these studies */
export const exploreHref = (studies: string[]): string => "/lab?" + new URLSearchParams({ tab: "explore", study: studies.join(",") }).toString();

/** cBioPortal's words while no study is selected (QueryContainer), and where its Help link goes (CancerStudySelector) */
const NO_STUDY = "Please select at least one study above";
const HOMEPAGE_HELP = "https://docs.cbioportal.org/user-guide/by-page/#homepage";

/** the card's height when it fills the window: the window less the header, the page's padding and the build stamp, never under the least that shows a few rows */
const FILL_H = "flex h-[calc(100dvh-9rem)] min-h-[34rem] flex-col";

const sameStudies = (a: string[], b: string[]) => a.length === b.length && a.every((s) => b.includes(s));

export function QueryFlow({ initial, onStudies, explore = true, aboveList, fill = false, className }: {
  /** where it starts; `caseIds`: a user-defined case list the form starts with (the Study View's hand-over) */
  initial: ResultsTarget & { caseIds?: string };
  /** a notice above the study list (the portal's aboveStudyListBlurb: its AACR GENIE pointer) */
  aboveList?: React.ReactNode;
  /** offer "Explore Selected Studies" beside "Query By Gene" */
  explore?: boolean;
  /** the selection as it changes, for a page that keeps it in its URL */
  onStudies?: (ids: string[]) => void;
  /** as tall as the window (never under FILL_H's minimum): the list and the cancer types scroll inside the card, the bar stays at its foot */
  fill?: boolean;
  className?: string;
}) {
  const { studies, loading, error, retry } = useStudyList();
  const max = resultsMaxStudies(usePublicEnv());
  const [chosen, setChosen] = useState<string[]>(initial.studies);
  const [filters, setFilters] = useState(initial.filters);
  // the gene query dialog's studies: the selection, from the bar's button
  const [asking, setAsking] = useState<(Omit<ResultsTarget, "query"> & { query?: string; title?: string; caseIds?: string }) | null>(null);
  // the selected studies alone, opened from the count (cBioPortal's "Selected Studies" window)
  const [showSelected, setShowSelected] = useState(false);
  const choose = (ids: string[]) => { setChosen(ids); onStudies?.(ids); };
  const names = new Map(studies.map((s) => [s.id, s.name] as const));
  const queryWhy = !chosen.length ? NO_STUDY : studiesProblem(chosen.length, max);
  const exploreWhy = !chosen.length ? NO_STUDY : "Open summary of selected studies in Explore" + (filters.length ? " (the filters do not carry over)" : "");

  // a row's icons, the portal's own: its description, its PubMed record, and its summary (here, the lab's Explore of it)
  const byId = new Map(studies.map((s) => [s.id, s] as const));
  const rowActions = (id: string) => <PortalRowActions s={byId.get(id) || { id, name: id }} summary={exploreHref([id])} />;
  // the page's own profiles and case set, and the hand-over's case list, while it is the same studies
  // being queried as when it started (the homepage's `initial` follows its address, which follows the selection)
  const [started] = useState(initial.studies);
  const same = sameStudies(chosen, started);

  return (
    <section data-tw className={cn("query-box rounded-lg border bg-card px-4.5 py-4", fill && FILL_H, className)} aria-label="choose studies">
      <QueryGenesDialog target={asking} names={names} onClose={() => setAsking(null)} />
      <div className="mb-2.5 flex flex-wrap items-baseline justify-between gap-2.5">
        <h2 className="m-0 text-lg font-semibold">Select Studies for Visualization &amp; Analysis:</h2>
        <a className="ml-auto text-md text-link underline" href={HOMEPAGE_HELP} target="_blank" rel="noreferrer">Help <BookOpen className="inline size-3.5 align-[-0.1em]" aria-hidden="true" /></a>
      </div>
      {filters.length > 0 && (
        <div className="mb-2.5 flex flex-wrap items-center gap-2 text-sm">
          <span className="font-semibold tracking-[0.12em] text-muted-foreground uppercase">Filters</span>
          <CohortPills def={{ all: filters }} onRemoveClause={(i) => setFilters((f) => f.filter((_, j) => j !== i))} />
        </div>
      )}
      {aboveList}
      <StudyChooser studies={studies} loading={loading} error={error} onRetry={retry} selected={chosen} onChange={choose} unit="samples" dataTypes allRows fill={fill}
        className={fill ? "min-h-0 flex-1" : undefined} actions={rowActions} />
      <SelectedStudiesDialog open={showSelected} onClose={() => setShowSelected(false)} studies={studies} selected={chosen} onChange={choose}
        unit="samples" actions={rowActions} />
      {/* the count (once, under the list), on the left, the two ways on centred on the bar (a third, empty column balances the count) */}
      <div className="sticky bottom-0 z-10 -mx-4.5 -mb-4 mt-4 grid shrink-0 grid-cols-1 items-center gap-2.5 rounded-b-lg border-t bg-card px-4.5 py-3 sm:grid-cols-[1fr_auto_1fr]">
        <span className="justify-self-center sm:justify-self-start"><SelectionStats studies={studies} selected={chosen} loading={loading} onClear={() => choose([])} onShow={() => setShowSelected(true)} /></span>
        <div className="flex flex-wrap justify-center gap-2.5">
          <Button className="querybygene" disabled={!!queryWhy} data-tip={queryWhy || "Continue to query configuration"}
            onClick={() => setAsking({ studies: chosen, filters, query: initial.query,
              options: same ? initial.options : undefined, caseIds: same ? initial.caseIds : undefined })}><Dna />Query By Gene</Button>
          {explore && <span className="self-center text-md">OR</span>}
          {explore && <Button variant="outline" className="exploreselected" disabled={!chosen.length} asChild={!!chosen.length} data-tip={exploreWhy}>
            {chosen.length ? <a href={exploreHref(chosen)}><LayoutDashboard />Explore Selected Studies</a> : <><LayoutDashboard />Explore Selected Studies</>}
          </Button>}
        </div>
        <span aria-hidden="true" />
      </div>
    </section>
  );
}
