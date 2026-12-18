"use client";
// THE study chooser, as cBioPortal's homepage has it: the cancer types down the side (each with its
// count of studies), a search and the data filters over the list, a quick select, and one row per
// study. The homepage, Explore's picker and the Results page's "Modify query" all choose studies
// with it; each says what to do with the selection itself.
import { useMemo, useState } from "react";
import { Button } from "../_ui/button";
import { CHIP } from "../_ui/toolbar.ts";
import { Choice } from "../_ui/choice.tsx";
import { StudySearch, StudyRows, filterStudies } from "./study-list.tsx";
import type { StudyInfo } from "../lab/use-catalogs.ts";
import { selectionStats, type CountUnit } from "../../lib/study-selection-stats.ts";
import { parseQuickSelect, quickSelectStudies } from "../../lib/quick-select.ts";
import { usePublicEnv } from "../_env/public-env-context.tsx";
import { DataTypeFilter } from "./data-type-filter.tsx";
import { hasDataTypes, type DataTypeId } from "../../lib/data-type-filter.ts";
import { exampleStudyQueries } from "../../lib/study-search.ts";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "../_ui/dialog";
import { cn } from "../../lib/cn";

const NO_CAPS = new Set<string>();

export function StudyChooser({ studies, loading, error, onRetry, selected, onChange, query, onQuery, caps, onCaps, actions, addAllLimit, unit, dataTypes = false, allRows = false, fill = false, className }: {
  studies: StudyInfo[];
  /** the study list is still loading: the chooser stands as a skeleton of itself */
  loading?: boolean;
  /** the study list failed to load, and how to ask again */
  error?: string | null; onRetry?: () => void;
  selected: string[]; onChange: (ids: string[]) => void;
  /** the search and the data filters, when the caller keeps them (Explore's outlive its panel) */
  query?: string; onQuery?: (q: string) => void; caps?: Set<string>; onCaps?: (next: Set<string>) => void;
  /** a row's own buttons */
  actions?: (id: string) => React.ReactNode;
  /** the most studies "add all" may select at once, when each costs something (Explore's facets) */
  addAllLimit?: number;
  /** what a row counts: samples, as cBioPortal's query page does, or patients (the default, Explore's) */
  unit?: CountUnit;
  /** cBioPortal's "Data type" filter (data-type-filter.tsx) in place of the data Filters */
  dataTypes?: boolean;
  /** every row drawn, as cBioPortal's query page lists them all, in place of the largest STUDY_ROWS_SHOWN; the homepage's list, with cBioPortal's example queries beside its search */
  allRows?: boolean;
  /** as tall as its container (which gives it a height): the list and the cancer types scroll inside it, in place of the list's own height cap */
  fill?: boolean;
  className?: string;
}) {
  const env = usePublicEnv();
  const quick = useMemo(() => parseQuickSelect(env.QUICK_SELECT_BUTTONS), [env.QUICK_SELECT_BUTTONS]);
  const examples = useMemo(() => exampleStudyQueries(env.EXAMPLE_STUDY_QUERIES), [env.EXAMPLE_STUDY_QUERIES]);
  const [ownQuery, setOwnQuery] = useState("");
  const [ownCaps, setOwnCaps] = useState<Set<string>>(() => new Set());
  const [type, setType] = useState<string | null>(null);
  const [typesTicked, setTypesTicked] = useState<DataTypeId[]>([]);
  const q = query ?? ownQuery, c = dataTypes ? NO_CAPS : caps ?? ownCaps;
  const types = useMemo(() => {
    const n = new Map<string, number>();
    for (const s of studies) n.set(s.cancerType || "Other", (n.get(s.cancerType || "Other") || 0) + 1);
    return [...n].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [studies]);
  const hits = filterStudies(studies, q, c).filter((s) => (!type || (s.cancerType || "Other") === type) && hasDataTypes(s, typesTicked));
  const union = (ids: string[]) => onChange([...new Set([...selected, ...ids])]);
  const hitIds = new Set(hits.map((h) => h.id));
  const listed = selected.filter((id) => hitIds.has(id)).length;
  const after = new Set([...selected, ...hits.map((h) => h.id)]).size;
  const over = addAllLimit != null && after > addAllLimit;
  if (error) return (
    <div data-tw role="alert" className={cn("rounded-md border border-destructive/40 bg-destructive-soft px-3 py-2.5 text-md", className)}>
      The study list could not be loaded: {error}{" "}
      {onRetry && <Button variant="link" size="inline" onClick={onRetry}>try again</Button>}
    </div>
  );
  if (loading) return <StudyChooserSkeleton className={cn(fill && "h-full overflow-hidden", className)} />;
  return (
    <div data-tw className={cn("grid min-w-0 gap-x-6 gap-y-2.5 lg:grid-cols-[15rem_minmax(0,1fr)]", fill && "grid-rows-[minmax(0,1fr)]", className)}>
      {/* the types are as tall as the list beside them (never taller, which left a gap under the list), and scroll */}
      <nav aria-label="cancer types" className="relative hidden min-w-0 lg:block lg:min-h-80">
        <div className="flex min-h-0 flex-col lg:absolute lg:inset-0">
        <div className="mb-1.5 text-sm font-semibold tracking-[0.12em] text-muted-foreground uppercase">Cancer types</div>
        <ul className="cancertypes m-0 min-h-0 flex-1 list-none overflow-y-auto p-0 pr-1">
          {[["All", studies.length] as [string, number], ...types].map(([t, n]) => {
            const on = t === "All" ? !type : type === t;
            return (
              <li key={t}>
                <button type="button" aria-pressed={on} onClick={() => setType(t === "All" ? null : t)}
                  className={cn("flex w-full items-baseline gap-2 rounded-sm border-0 bg-transparent px-2 py-1 text-left text-md hover:bg-accent",
                    on && "bg-accent font-semibold text-accent-foreground")}>
                  <span className="min-w-0 flex-1 truncate">{t}</span>
                  <span className="typecount shrink-0 text-sm text-muted-foreground tabular-nums">{n}</span>
                </button>
              </li>
            );
          })}
        </ul>
        </div>
      </nav>
      <div className={cn("min-w-0", fill && "flex min-h-0 flex-col")}>
        <StudySearch query={q} onQuery={onQuery ?? setOwnQuery} caps={c} onCaps={onCaps ?? setOwnCaps} matches={hits.length} total={studies.length}
          filter={dataTypes ? <DataTypeFilter all={studies} shown={hits} checked={typesTicked} onChecked={setTypesTicked} /> : undefined}
          examples={allRows ? examples : undefined} />
        <div className="mb-2.5 flex flex-wrap items-center gap-2">
          {/* the portal's quick select (lib/quick-select.ts), shown, as there, while no search or filter narrows the list */}
          {quick.error && <span className="text-sm text-destructive">{quick.error}</span>}
          {!q.trim() && !c.size && !typesTicked.length && quick.buttons.length > 0 && <>
            <span className="text-sm text-muted-foreground">Quick select:</span>
            {quick.buttons.map((b) => {
              const ids = quickSelectStudies(b, hits.map((h) => h.id));
              const tooMany = addAllLimit != null && ids.length > addAllLimit;
              return (
                <Button key={b.label} variant="outline" size="xs" className={CHIP} disabled={!ids.length || tooMany}
                  data-tip={!ids.length ? "none of its studies is listed here" : tooMany ? "this would select more than " + addAllLimit + " studies"
                    : (b.tip ? b.tip + " — " : "") + "selects the " + ids.length + " stud" + (ids.length === 1 ? "y" : "ies") + " listed that it names, in place of the selection"}
                  onClick={() => onChange(ids)}>{b.label}</Button>
              );
            })}
          </>}
          {/* the side list is hidden on a narrow page, so the type filter is a select there */}
          <Choice title="cancer type" className="max-w-56 lg:hidden" value={type ?? ""} onChange={(v) => setType(v || null)}
            options={[["", "all cancer types"], ...types.map(([t, n]) => [t, t + " (" + n + ")"] as const)]} />
          {type && <Button variant="link" size="inline" onClick={() => setType(null)}>showing {type} only — show all</Button>}
          <span className="flex-1" />
          <Button variant="ghost" size="xs" className={CHIP} disabled={!selected.length} onClick={() => onChange([])}>clear selection</Button>
        </div>
        <StudyRows hits={hits} selected={selected} actions={actions} unit={unit}
          all={allRows} fill={fill}
          onToggle={(id) => onChange(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id])}
          selectAll={{
            label: "Select all " + hits.length.toLocaleString() + " listed",
            checked: listed === hits.length && hits.length > 0 ? true : listed > 0 ? "indeterminate" : false,
            // ticked: every listed study is selected, and a click takes them all off again
            onChange: () => listed === hits.length ? onChange(selected.filter((id) => !hitIds.has(id))) : union(hits.map((h) => h.id)),
            disabled: listed < hits.length && over,
            title: listed < hits.length && over
              ? "select all takes at most " + addAllLimit + " studies; this would make " + after.toLocaleString() + " — narrow the search, or tick studies one by one"
              : listed === hits.length ? "deselect the " + hits.length + " studies listed" : "add the " + hits.length + " studies listed to the selection, keeping what is already selected",
          }} />
      </div>
    </div>
  );
}

/** The chooser while the study list loads, shaped like it — the cancer types, the search row, the quick select and the rows — so the page does not jump when it lands. */
function StudyChooserSkeleton({ className }: { className?: string }) {
  const bar = (w: string, h = "h-4") => <span className={cn("skeleton block", h)} style={{ width: w }} />;
  return (
    <div data-tw role="status" aria-label="loading the study list" className={cn("grid min-w-0 gap-x-6 gap-y-2.5 lg:grid-cols-[15rem_minmax(0,1fr)]", className)}>
      <div className="hidden flex-col gap-2.5 lg:flex">
        {bar("7rem", "h-3.5")}
        {Array.from({ length: 12 }, (_, i) => <div key={i} className="flex justify-between gap-2.5 px-2 py-0.5">{bar(["70%", "55%", "80%", "60%"][i % 4])}{bar("1.5rem")}</div>)}
      </div>
      <div className="flex min-w-0 flex-col gap-2.5">
        <div className="mt-2.5 flex gap-2.5">{bar("100%", "h-8")}{bar("6rem", "h-8")}</div>
        <div className="flex items-center gap-2">{bar("5rem")}{bar("10rem", "h-6")}</div>
        <div className="flex flex-col gap-3.5 border-t pt-3">
          {Array.from({ length: 10 }, (_, i) => (
            <div key={i} className="flex items-center gap-2.5">
              {bar("1rem")}<span className="flex-1">{bar(["55%", "40%", "65%", "48%", "35%"][i % 5])}</span>{bar("8rem")}{bar("3.5rem")}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/**
 * The count line under the study list, after cBioPortal's (StudySelectorStats): "N studies
 * available (M samples, P patients)", or "N studies selected (M samples, P patients)" with Deselect
 * all; its numbers as it writes them, without separators. The portal counts samples alone; both are
 * shown here (JJ's design review, #518). With `onShow`, the "selected" line is a link to the
 * selected studies alone, as the portal's is.
 */
export function SelectionStats({ studies, selected, onClear, onShow, loading }: { studies: StudyInfo[]; selected: string[]; onClear?: () => void; onShow?: () => void; loading?: boolean }) {
  if (loading) return <span data-tw className="skeleton inline-block h-4 w-56 align-middle" role="status" aria-label="counting studies" />;
  const st = selectionStats(studies, selected, "samples");
  const pts = selectionStats(studies, selected, "patients").count;
  const words = <><strong className="tabular-nums">{st.studies}</strong> {st.noun} {st.verb} (<strong className="tabular-nums">{st.count}</strong> samples, <strong className="tabular-nums">{pts}</strong> patients)</>;
  const sum = "the sum of each " + (st.verb === "selected" ? "selected" : "listed") + " study's samples and patients; one in two studies counts twice";
  return (
    <span data-tw className="inline-flex flex-wrap items-baseline gap-x-2 text-md">
      {onShow && st.verb === "selected"
        ? <Button variant="link" size="inline" className="showselected font-normal text-foreground" data-tip={"list the selected studies alone — " + sum} onClick={onShow}><span>{words}</span></Button>
        : <span data-tip={sum}>{words}</span>}
      {onClear && st.verb === "selected" && <Button variant="link" size="inline" onClick={onClear}>Deselect all</Button>}
    </span>
  );
}

/**
 * The selected studies alone, as the portal's count opens them (CancerStudySelector's "Selected
 * Studies" window, StudyList showSelectedStudiesOnly): the studies selected when it opened stay
 * listed while their boxes are cleared, so one cleared by mistake can be ticked again; "Deselect
 * all" clears the selection and closes it.
 */
export function SelectedStudiesDialog({ open, onClose, studies, selected, onChange, unit, actions }: {
  open: boolean; onClose: () => void;
  studies: StudyInfo[]; selected: string[]; onChange: (ids: string[]) => void;
  unit?: CountUnit; actions?: (id: string) => React.ReactNode;
}) {
  // the studies as they were when it opened (the portal caches its view so they "do not disappear immediately when deselected")
  const [shown, setShown] = useState<string[]>([]);
  const [wasOpen, setWasOpen] = useState(false);
  if (open !== wasOpen) { setWasOpen(open); if (open) setShown(selected); }
  const byId = new Map(studies.map((s) => [s.id, s] as const));
  const rows = shown.map((id) => byId.get(id)).filter((s): s is StudyInfo => !!s);
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent data-tw aria-describedby={undefined} className="gap-3 sm:max-w-3xl" data-selected-studies>
        <DialogHeader><DialogTitle className="text-base">Selected Studies</DialogTitle></DialogHeader>
        <div><Button variant="link" size="inline" onClick={() => { onChange([]); onClose(); }}>Deselect all</Button></div>
        <div className="max-h-[60vh] overflow-y-auto">
          <StudyRows hits={rows} selected={selected} unit={unit} actions={actions}
            onToggle={(id) => onChange(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id])} />
        </div>
      </DialogContent>
    </Dialog>
  );
}
