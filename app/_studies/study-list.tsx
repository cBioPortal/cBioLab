"use client";
// The study list's parts — a search in cBioPortal's syntax (lib/study-search.ts) with the data filters beside it,
// and one row per study under a "select all", or under group headings — that the study chooser (study-chooser.tsx) puts
// together for every page that asks for studies.
import { ChevronDown, ListFilter } from "lucide-react";
import { Checkbox } from "../_ui/checkbox";
import { Button } from "../_ui/button";
import { Input } from "../_ui/input";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "../_ui/dropdown-menu";
import { cn } from "../../lib/cn";
import type { StudyInfo } from "../lab/use-catalogs.ts";
import type { CountUnit } from "../../lib/study-selection-stats.ts";
import { groupCheck, type StudyGroup } from "../../lib/study-groups.ts";
import { searchStudies } from "../../lib/study-search.ts";

/** the capability filters, each a test on a study row */
export const STUDY_CAPS: [string, string, (s: StudyInfo) => boolean][] = [
  ["timeline", "timeline events", (s) => s.timelinePatients > 0],
  ["mrna", "mRNA", (s) => !!s.caps?.mrna],
  ["protein", "protein", (s) => !!s.caps?.protein],
  ["ga", "generic assay", (s) => !!s.caps?.ga],
  ["oncokb", "OncoKB-synced", (s) => !!s.oncokb],
  ["peer", "other instance", (s) => !!s.instance && s.instance !== "a"],
];

/** the most rows drawn; the rest are counted and the search narrows them */
export const STUDY_ROWS_SHOWN = 200;

/** the studies the search (cBioPortal's syntax: lib/study-search.ts) and the data filters list; `groups`, the priority groups a search also matches */
export function filterStudies(studies: StudyInfo[], query: string, caps: Set<string>, groups?: { name: string; ids: string[] }[]): StudyInfo[] {
  return searchStudies(studies, query, groups).filter((s) => STUDY_CAPS.every(([k, , pred]) => !caps.has(k) || pred(s)));
}

/** what the search box takes, in its tip */
const SEARCH_TIP = "searches each study's name, id and description, its cancer type and its group: every word must match; \"or\" between alternatives; -word leaves out what matches; \"quoted phrase\" as one";

/** the search box, the data filters (a dropdown beside it, or the caller's `filter` in its place) and the count; `children` are the caller's own controls */
export function StudySearch({ query, onQuery, caps, onCaps, matches, total, filter, examples, children }: {
  query: string; onQuery: (q: string) => void; caps: Set<string>; onCaps: (next: Set<string>) => void;
  matches: number; total: number; filter?: React.ReactNode;
  /** cBioPortal's example queries, a menu beside the box (its StudySearch); one picked replaces the search, as there */
  examples?: string[];
  children?: React.ReactNode;
}) {
  const toggle = (k: string) => { const n = new Set(caps); if (n.has(k)) n.delete(k); else n.add(k); onCaps(n); };
  return (
    <div className="row g5 center mt-2.5 mb-2.5">
      <span className="flex min-w-64 flex-1">
        <Input placeholder={examples ? "Search..." : "search name, id, cancer type or description…"} value={query} onChange={(e) => onQuery(e.target.value)} aria-label="search studies"
          data-tip={SEARCH_TIP} className={cn("h-8 flex-1 text-md md:text-md", examples && "rounded-r-none")} />
        {examples && <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="sm" className="examplequeries h-8 rounded-l-none border-l-0 px-2" aria-label="example queries" data-tip="example queries">
              <ChevronDown className="opacity-60" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-56">
            <DropdownMenuLabel className="text-xs text-muted-foreground">Example queries</DropdownMenuLabel>
            {examples.length
              ? examples.map((x) => <DropdownMenuItem key={x} onSelect={() => onQuery(x)}>{x}</DropdownMenuItem>)
              : <DropdownMenuItem disabled>This deployment offers none</DropdownMenuItem>}
          </DropdownMenuContent>
        </DropdownMenu>}
      </span>
      {filter ?? <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="outline" size="sm" className={cn("h-8 gap-1.5 font-normal", caps.size > 0 && "border-primary text-accent-foreground")}
            data-tip="show only studies that hold a kind of data">
            <ListFilter />Filters{caps.size > 0 && <span className="tabular-nums">({caps.size})</span>}<ChevronDown className="opacity-60" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="min-w-52">
          <DropdownMenuLabel className="text-xs text-muted-foreground">Studies with</DropdownMenuLabel>
          {STUDY_CAPS.map(([k, label]) => (
            // stays open, so several can be ticked in one go
            <DropdownMenuCheckboxItem key={k} checked={caps.has(k)} onSelect={(e) => e.preventDefault()} onCheckedChange={() => toggle(k)}>
              {label}
            </DropdownMenuCheckboxItem>
          ))}
          {caps.size > 0 && <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => onCaps(new Set())}>clear filters</DropdownMenuItem>
          </>}
        </DropdownMenuContent>
      </DropdownMenu>}
      <span className="meta">{matches.toLocaleString()} of {total.toLocaleString()}</span>
      {children}
    </div>
  );
}

function StudyName({ s }: { s: StudyInfo }) {
  return (
    <span className="studyname">
      <strong>{s.name}</strong>
      {s.instance && s.instance !== "a" && <span className="peerbadge" data-tip={"held by the federated peer " + s.instanceLabel}>⧉ {s.instanceLabel}</span>}
    </span>
  );
}

/** the list's "select all": every study listed, or none of them; disabled with the reason when it may not */
export interface SelectAll { checked: boolean | "indeterminate"; onChange: () => void; label: string; disabled?: boolean; title?: string }

/**
 * One row per matching study, a checkbox each, in one grid so every column lines up; the header row
 * holds "select all" over the rows listed. `actions` draws a row's own buttons (the quick jumps),
 * which act on that study alone. With `groups` (lib/study-groups.ts) the rows go under their group's
 * heading, each with its own Select All, and every one is drawn (cBioPortal's query page lists them
 * all); without, the STUDY_ROWS_SHOWN largest.
 */
export function StudyRows({ hits, selected, onToggle, selectAll, actions, unit = "patients", groups, onSelect }: {
  hits: StudyInfo[];
  /** the count column: samples, written as cBioPortal's query page writes them (no separators), or patients */
  unit?: CountUnit;
  selected: string[]; onToggle: (id: string) => void;
  selectAll?: SelectAll;
  actions?: (id: string) => React.ReactNode;
  /** the rows under group headings, and what a heading's Select All makes the selection */
  groups?: StudyGroup<StudyInfo>[]; onSelect?: (ids: string[]) => void;
}) {
  const row = (s: StudyInfo, key = s.id) => <StudyRow key={key} s={s} unit={unit} on={selected.includes(s.id)} onToggle={onToggle} actions={actions} />;
  return <>
    <div className="scrollbox studylist">
      {hits.length > 0 && (
        <div className="study-row study-head pb-2">
          {selectAll
            ? <label className="contents cursor-pointer" data-tip={selectAll.title}>
                <Checkbox checked={selectAll.checked} disabled={selectAll.disabled} onCheckedChange={selectAll.onChange} aria-label={selectAll.label} data-tip={selectAll.title} />
                <span className="normal-case tracking-normal text-sm">{selectAll.label}</span>
              </label>
            : <><span /><span /></>}
          <span>Cancer type</span><span className="pts">{unit === "samples" ? "Samples" : "Patients"}</span><span />
        </div>
      )}
      {groups
        ? groups.map((g) => {
            const ids = g.studies.map((s) => s.id);
            const c = groupCheck(ids, selected);
            return (
              <div key={(g.priority ? "p:" : "t:") + g.name} role="group" aria-label={g.name} className="contents">
                <label className={cn("study-row study-group", g.priority && "priority")} data-tip={(c.label === "Select All" ? "select the " : "deselect the ") + ids.length + " stud" + (ids.length === 1 ? "y" : "ies") + " under " + g.name}>
                  <Checkbox checked={c.checked} onCheckedChange={() => onSelect?.(c.next)} aria-label={c.label + " " + g.name} />
                  <span className="groupname"><span>{g.name}</span><span className="selectall">{c.label}</span></span>
                </label>
                {g.studies.map((s) => row(s, g.name + "/" + s.id))}
              </div>
            );
          })
        : hits.slice(0, STUDY_ROWS_SHOWN).map((s) => row(s))}
      {!groups && hits.length > STUDY_ROWS_SHOWN &&
        <p className="note studylist-note">Showing the {STUDY_ROWS_SHOWN} largest of {hits.length.toLocaleString()} matches — refine the search.</p>}
    </div>
  </>;
}

function StudyRow({ s, unit, on, onToggle, actions }: { s: StudyInfo; unit: CountUnit; on: boolean; onToggle: (id: string) => void; actions?: (id: string) => React.ReactNode }) {
  return (
    <label data-tip={s.name + " (" + s.id + ")"} className={"study-row" + (on ? " sel" : "")}>
      <Checkbox checked={on} onCheckedChange={() => onToggle(s.id)} aria-label={"stage " + s.name} />
      <StudyName s={s} />
      <span className="meta">{s.cancerType}</span>
      <span className="meta pts">{unit === "samples" ? String(s.samples) : s.patients.toLocaleString()}</span>
      {actions ? actions(s.id) : <span />}
    </label>
  );
}
