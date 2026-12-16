"use client";
// cBioPortal's homepage flow: choose studies, then explore them (the lab's Explore, scoped to them)
// or query them by gene (the gene query dialog, whose "Submit Query" opens the Results page), in
// cBioPortal's words and with its sample counts (StudySelectorStats, QueryContainer). With
// `portal` (the homepage, when the deployment's QUERY_PAGES is cBioPortal's: lib/results-settings.ts)
// both open today's cBioPortal instead — its Study View and its Results page (lib/legacy-link.ts).
// The homepage holds it full width and keeps the selection in its URL; the Results page's "Modify
// query" opens it in a dialog with what the page queried, the gene dialog starting from the page's
// genes, and without the way into Explore.
import { useState } from "react";
import { BookOpen, Dna, LayoutDashboard } from "lucide-react";
import { Button } from "../_ui/button";
import { StudyChooser, SelectionStats } from "../_studies/study-chooser.tsx";
import { StudyRowActions } from "../_studies/study-actions.tsx";
import { useStudyList } from "../lab/use-catalogs.ts";
import { usePublicEnv } from "../_env/public-env-context.tsx";
import CohortPills from "../lab/pills.tsx";
import { QueryGenesDialog, studiesProblem, type ResultsTarget } from "../portal/query-editor.tsx";
import { encodeParam } from "../portal/page-doc.ts";
import { resultsMaxStudies, studyViewMaxSamples } from "../../lib/results-settings.ts";
import { legacyStudyView, type PortalHold } from "../../lib/legacy-link.ts";
import { DOC_VERSION } from "../../lib/doc-version.ts";
import { cn } from "../../lib/cn";

/** the lab's Explore, scoped to these studies */
export const exploreHref = (studies: string[]): string => "/lab?" + new URLSearchParams({ tab: "explore", study: studies.join(",") }).toString();
/** a fresh analysis of all of one study, the document the lab's own "analyze" starts */
const analyzeHref = (id: string): string => "/lab?" + new URLSearchParams({ tab: "analysis",
  doc: encodeParam({ dsl: DOC_VERSION, study: id, cohorts: { ["all of " + id]: { study: id, all: [] } }, views: [] }) }).toString();
/** Explore on one study with Custom data → Add data open (the lab reads `custom=add`) */
const addDataHref = (id: string): string => "/lab?" + new URLSearchParams({ tab: "explore", study: id, custom: "add" }).toString();

/** cBioPortal's words while no study is selected (QueryContainer), and where its Help link goes (CancerStudySelector) */
const NO_STUDY = "Please select at least one study above";
const HOMEPAGE_HELP = "https://docs.cbioportal.org/user-guide/by-page/#homepage";

const sameStudies = (a: string[], b: string[]) => a.length === b.length && a.every((s) => b.includes(s));

/** why cBioPortal cannot be asked about these studies yet, or at all: the list is loading or failed, a study is not in it, or the portal does not hold one */
function portalProblem(ids: string[], held: Record<string, PortalHold | undefined>, loading: boolean, error: string | null): string | null {
  for (const id of ids) {
    const h = held[id];
    if (!h) return loading ? "waiting for the study list, which says whether cBioPortal holds the selected studies"
      : error ? "the study list could not be loaded, so whether cBioPortal holds the selected studies is not known" : id + " is not a study this site lists";
    if ("why" in h) return h.why;
  }
  return null;
}

export function QueryFlow({ initial, onStudies, explore = true, portal = false, className }: {
  initial: ResultsTarget;
  /** "Submit Query" and "Explore Selected Studies" open cBioPortal's Results page and Study View */
  portal?: boolean;
  /** offer "Explore Selected Studies" beside "Query By Gene" */
  explore?: boolean;
  /** the selection as it changes, for a page that keeps it in its URL */
  onStudies?: (ids: string[]) => void;
  className?: string;
}) {
  const { studies, loading, error, retry } = useStudyList();
  const env = usePublicEnv();
  const max = resultsMaxStudies(env);
  const [chosen, setChosen] = useState<string[]>(initial.studies);
  const [filters, setFilters] = useState(initial.filters);
  // the dialog's studies: the selection (the bar's button) or one study (a row's icon)
  const [asking, setAsking] = useState<(Omit<ResultsTarget, "query"> & { query?: string; title?: string }) | null>(null);
  const choose = (ids: string[]) => { setChosen(ids); onStudies?.(ids); };
  const names = new Map(studies.map((s) => [s.id, s.name] as const));
  // with cBioPortal's pages: whether it holds each study (a study the list lacks is not known yet), and its limits rather than this deployment's Results page's
  const held: Record<string, PortalHold | undefined> | undefined = portal ? Object.fromEntries(studies.map((s) => [s.id, s.portal])) : undefined;
  const heldWhy = held ? portalProblem(chosen, held, loading, error) : null;
  const queryWhy = !chosen.length ? NO_STUDY : held ? heldWhy : studiesProblem(chosen.length, max);
  const samples = chosen.reduce((n, id) => n + (studies.find((s) => s.id === id)?.samples || 0), 0);
  const portalExplore = held && chosen.length ? (heldWhy ? { href: null, tip: heldWhy } : legacyStudyView(chosen, held, samples, studyViewMaxSamples(env))) : null;
  const exploreTo = portalExplore ? portalExplore.href : chosen.length ? exploreHref(chosen) : null;
  const exploreWhy = !chosen.length ? NO_STUDY : portalExplore ? portalExplore.tip
    : "Open summary of selected studies in Explore" + (filters.length ? " (the filters do not carry over)" : "");

  return (
    <section data-tw className={cn("rounded-lg border bg-card px-4.5 py-4", className)} aria-label="choose studies">
      <QueryGenesDialog target={asking} names={names} onClose={() => setAsking(null)} portal={held} />
      <div className="mb-2.5 flex flex-wrap items-baseline justify-between gap-2.5">
        <h2 className="m-0 text-lg font-semibold">Select Studies for Visualization &amp; Analysis:</h2>
        <SelectionStats studies={studies} selected={chosen} loading={loading} onClear={() => choose([])} />
        <a className="ml-auto text-md text-link underline" href={HOMEPAGE_HELP} target="_blank" rel="noreferrer">Help <BookOpen className="inline size-3.5 align-[-0.1em]" aria-hidden="true" /></a>
      </div>
      {filters.length > 0 && (
        <div className="mb-2.5 flex flex-wrap items-center gap-2 text-sm">
          <span className="font-semibold tracking-[0.12em] text-muted-foreground uppercase">Filters</span>
          <CohortPills def={{ all: filters }} onRemoveClause={(i) => setFilters((f) => f.filter((_, j) => j !== i))} />
        </div>
      )}
      <StudyChooser studies={studies} loading={loading} error={error} onRetry={retry} selected={chosen} onChange={choose} unit="samples"
        actions={(id) => <StudyRowActions id={id} acts={{
          explore: { title: "explore " + id + " — its summary, on its own", href: exploreHref([id]) },
          analyze: { title: "start an analysis of all of " + id, href: analyzeHref(id) },
          query: { title: "query " + id + " alone", onClick: () => setAsking({ studies: [id], filters: [] }) },
          addData: { title: "explore " + id + " and add custom data to it", href: addDataHref(id) },
        }} />} />
      {/* the count on the left, the two ways on centred on the bar (a third, empty column balances the count) */}
      <div className="sticky bottom-0 z-10 -mx-4.5 -mb-4 mt-4 grid grid-cols-1 items-center gap-2.5 rounded-b-lg border-t bg-card px-4.5 py-3 sm:grid-cols-[1fr_auto_1fr]">
        <span className="justify-self-center sm:justify-self-start"><SelectionStats studies={studies} selected={chosen} loading={loading} /></span>
        <div className="flex flex-wrap justify-center gap-2.5">
          <Button className="querybygene" disabled={!!queryWhy} data-tip={queryWhy || "Continue to query configuration"}
            onClick={() => setAsking({ studies: chosen, filters, query: initial.query,
              // the page's own profiles and case set, while it is the same studies being queried
              options: sameStudies(chosen, initial.studies) ? initial.options : undefined })}><Dna />Query By Gene</Button>
          {explore && <span className="self-center text-md">OR</span>}
          {explore && <Button className="exploreselected" disabled={!exploreTo} asChild={!!exploreTo} data-tip={exploreWhy}>
            {exploreTo ? <a href={exploreTo}><LayoutDashboard />Explore Selected Studies</a> : <><LayoutDashboard />Explore Selected Studies</>}
          </Button>}
        </div>
        <span aria-hidden="true" />
      </div>
    </section>
  );
}
