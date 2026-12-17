"use client";
// Explore's bar of filters: how many there are and match, saving them, each as a pill, and what an
// aggregate-only study leaves out of the charts below it.
import StudyViewPills from "./study-view-pills";
import { chartNames } from "../../lib/study-view-pills.ts";
import { densityChartName, densityChartsShown } from "../../lib/study-view-density.ts";
import { SaveCohortDialog, SaveFeatureDialog } from "./dialogs.tsx";
import { Save, Tag, X } from "lucide-react";
import { Button } from "../_ui/button";
import type { ExploreCtx } from "./explore-sections.tsx";

export function ExploreBar({ ctx }: { ctx: ExploreCtx }) {
  const { addMode, applyOrSay, clearDraft, confirmSave, exMsg, exStudies, explore, exploreBusy, openSaveDialog, parseDraft, removeDraftClause, saveDraftAsFeature, confirmSaveFeature, saving, setSaving, savingFeature, setSavingFeature, showClauseData } = ctx;
  const withheld = explore?.withheld != null && <p className="note flush mt-1.5" data-withheld>
    {(exStudies.length === 1 ? "This study answers" : "A selected study answers") + " with aggregates only: a group of fewer than " + explore.withheld + " is not shown, and a selection that small is refused."}</p>;
  const granted = exStudies.filter((id) => ctx.studies.find((s) => s.id === id)?.access?.granted);
  const open = granted.length > 0 && <p className="note flush mt-1.5" data-granted>
    {"You see the patients of " + granted.join(", ") + " through your group's access. Others opening your link see aggregates only, and the page's assistants cannot read " + (granted.length === 1 ? "it." : "them.")}</p>;
  return <>
    {(() => {
      const d = parseDraft();
      const clauses = d && Array.isArray(d.all) ? d.all.length : 0;
      // with no filters there is no bar, but a chart menu's refusal ("Could not compare: …") and what is withheld still show
      if (!clauses) return <>{exMsg && !addMode ? <p className="note exmsg">{exMsg}</p> : null}{withheld}{open}</>;
      const ready = exStudies.length > 0;
      return (
        <div className="card exbar">
          <div className="row center g5">
            <strong className="t-md">{clauses + (clauses === 1 ? " filter" : " filters")}</strong>
            <span className="meta">
              {explore && explore.draftCount != null
                ? "· " + explore.draftCount.toLocaleString() + " patients match"
                : "· counting…"}
            </span>
            {exploreBusy && <span className="spinner" />}
            <span className="spacer" />
            {/* Naming is asked for on demand rather than sitting in the bar:
                Analyze needs no name, so a permanent field implied one was
                required for both. */}
            {/* editing a saved cohort, its bar above saves the filters over it */}
            {!addMode?.editing && <>
              <Button variant="outline" size="sm" onClick={openSaveDialog} disabled={!ready}
                data-tip={ready ? "keep this definition on the Saved tab without running anything" : "select a study first"}>
                <Save />Save as a Cohort
              </Button>
              <Button variant="outline" size="sm" onClick={saveDraftAsFeature} disabled={!ready}
                data-tip={ready ? "freeze who matches these filters into a yes/no custom attribute you can chart, split and filter on" : "select a study first"}>
                <Tag />Save as feature
              </Button>
            </>}
            <Button variant="ghost" size="sm" onClick={clearDraft} data-tip="remove every filter, keeping the studies"><X />Clear All Filters</Button>
          </div>
          <div className="row mt-1.5">
            {(() => {
              const dr = parseDraft();
              if (!dr) return null;
              // the answer's chart names, else the vocabulary's: with no sample left the answer has no charts
              const nameOf = chartNames(explore?.clinical || [], ctx.exploring.vocab.current.attrs);
              // a density drag's ranges have no pill only while its chart is drawn to show them (STV-FB-3b)
              // with no sample left the page draws no chart, so every drag's ranges are pills again
              const drawn = new Set(explore?.draftCount === 0 ? [] : densityChartsShown((explore?.clinical || []).map((c) => c.attribute),
                ctx.chartChecked("genomic|density"), ctx.xyCharts).map((d) => densityChartName(d.pair)));
              return <StudyViewPills draft={dr} labelOf={nameOf} apply={applyOrSay} onIntervalEdited={ctx.addBinEdges}
                onRemoveClause={removeDraftClause} onCustomData={showClauseData()} drawnDensity={drawn} />;
            })()}
          </div>
          {exMsg && <p className="note flush mt-1.5">{exMsg}</p>}
          {withheld}
          {open}
          {!!explore?.unknownAttributes?.length && <p className="error flush mt-1.5" data-unknown-attrs>
            {explore.unknownAttributes.map((a) => "The clinical attribute " + a + " is not available for " + (exStudies.length === 1 ? "this study" : "these studies")).join(". ")}
            {" — a filter on it selects nobody; remove its pill."}</p>}
          {saving != null && <SaveCohortDialog initial={saving} onSave={confirmSave} onClose={() => setSaving(null)}
            meta={clauses + (clauses === 1 ? " filter" : " filters") + " on " + exStudies.length + " stud" + (exStudies.length === 1 ? "y" : "ies")} />}
          {savingFeature != null && <SaveFeatureDialog initial={savingFeature} onSave={confirmSaveFeature} onClose={() => setSavingFeature(null)}
            meta={clauses + (clauses === 1 ? " filter" : " filters") + " on " + exStudies.length + " stud" + (exStudies.length === 1 ? "y" : "ies")} />}
        </div>
      );
    })()}
  </>;
}
