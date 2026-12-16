"use client";
// A study row's quick jumps, as the portal's study list has them: explore this study, start an
// analysis of all of it, query it by gene, add custom data to it. Each acts on that study alone,
// whatever is ticked; a click on one never ticks the row. Explore runs them in place, the homepage
// links to them — the same icons either way. When the homepage's queries open cBioPortal, its rows
// carry the portal's own icons instead (PortalRowActions).
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { BookOpen, Dna, Info, PieChart } from "lucide-react";
import { Button } from "../_ui/button";
import { api } from "../lab/api.ts";
import { descriptionParts } from "../../lib/study-view-header.ts";
import { cn } from "../../lib/cn";

/** what one icon does: a click, or a link */
export interface RowAct { title: string; onClick?: () => void; href?: string }
export interface RowActs { explore: RowAct; analyze?: RowAct; query?: RowAct; addData: RowAct }

const ICON = "text-muted-foreground hover:text-accent-foreground [&_svg]:size-3.5 [&_svg]:fill-current";
const ICON_LINE = "text-muted-foreground hover:text-accent-foreground [&_svg]:size-3.5";

const ICONS = {
  explore: <svg viewBox="0 0 16 16" aria-hidden><path d="M7.25 1.54A6.5 6.5 0 1 0 14.46 8.75H7.25Z" /><path d="M8.75.04v6.71h6.71A6.5 6.5 0 0 0 8.75.04Z" /></svg>,
  analyze: <svg viewBox="0 0 16 16" aria-hidden><path d="M1.5 1v13.5H15V13H3V1Z" /><path d="M4.5 8h2v4h-2ZM8 5h2v7H8ZM11.5 2.5h2V12h-2Z" /></svg>,
  query: <Dna />,
  addData: <svg viewBox="0 0 16 16" aria-hidden><path d="M8 1c-3.6 0-6.5 1.1-6.5 2.5v9C1.5 13.9 4.4 15 8 15c.4 0 .8 0 1.2-.04a4.5 4.5 0 0 1-.9-1.48H8c-3.1 0-5-.9-5-1.48V9.9c1.2.65 3 1.03 5 1.08.05-.5.17-.98.36-1.43C5 9.5 3 8.6 3 8V5.4C4.2 6 6 6.5 8 6.5s3.8-.5 5-1.1V8a4.5 4.5 0 0 1 1.5.5v-5C14.5 2.1 11.6 1 8 1Zm0 4C5 5 3 4.1 3 3.5S5 2 8 2s5 .9 5 1.5S11 5 8 5Z" /><path d="M12 9.5a.75.75 0 0 1 .75.75v1.5h1.5a.75.75 0 0 1 0 1.5h-1.5v1.5a.75.75 0 0 1-1.5 0v-1.5h-1.5a.75.75 0 0 1 0-1.5h1.5v-1.5A.75.75 0 0 1 12 9.5Z" /></svg>,
};
const LABEL: Record<keyof RowActs, string> = { explore: "explore", analyze: "analyze", query: "query genes in", addData: "add custom data to" };

export function StudyRowActions({ id, acts }: { id: string; acts: RowActs }) {
  const order: (keyof RowActs)[] = ["explore", "analyze", "query", "addData"];
  return (
    <span className="studyacts">
      {order.map((k) => {
        const a = acts[k];
        if (!a) return null;
        const cls = cn(ICON, k === "query" && "[&_svg]:fill-none");
        // inside the row's <label>, so a click must not reach it and tick the row
        if (a.href) return (
          <Button key={k} asChild variant="ghost" size="icon-xs" className={cls}>
            <a href={a.href} data-tip={a.title} aria-label={LABEL[k] + " " + id} onClick={(e) => e.stopPropagation()}>{ICONS[k]}</a>
          </Button>
        );
        return (
          <Button key={k} variant="ghost" size="icon-xs" className={cls} data-tip={a.title} aria-label={LABEL[k] + " " + id}
            onClick={(e) => { e.preventDefault(); e.stopPropagation(); a.onClick?.(); }}>{ICONS[k]}</Button>
        );
      })}
    </span>
  );
}

/** the study's description, read when first asked for (on hover or focus) and kept */
function useAbout(id: string, want: boolean) {
  return useQuery({
    queryKey: ["study-about", id],
    enabled: want,
    staleTime: Infinity,
    queryFn: async ({ signal }) => {
      const j = await (await api.studyAbout(id, { signal })).json();
      if (j.error) throw new Error(j.error);
      return j.about as { name: string; description: string; pmid: string | null } | null;
    },
  });
}

/**
 * A study row's icons as cBioPortal's query page has them (StudyList renderStudyLinks): ⓘ the
 * study's description, the book to its PubMed record (drawn without a link when it has none, as the
 * portal draws it), and the pie to its summary on the portal (its Study View, `summary`). The
 * portal's lock is not drawn: a study the reader may not open is not listed here at all.
 */
export function PortalRowActions({ s, summary }: { s: { id: string; name: string; pmid?: string | null }; summary: { href: string | null; tip: string } }) {
  const [want, setWant] = useState(false);
  const about = useAbout(s.id, want);
  const desc = about.data ? descriptionParts(about.data.description).map((p) => p.text).join("").replace(/\s+/g, " ").trim() : "";
  const infoTip = !want || about.isPending ? "reading " + s.name + "'s description…"
    : about.isError ? s.name + "'s description could not be read: " + String((about.error as Error)?.message || about.error)
    : desc || s.name + " has no description";
  const pmid = (s.pmid || "").trim();
  const stop = (e: React.MouseEvent) => e.stopPropagation();
  return (
    <span className="studyacts portalacts">
      <Button variant="ghost" size="icon-xs" className={ICON_LINE} data-tip={infoTip} aria-label={"study info for " + s.name}
        onPointerEnter={() => setWant(true)} onFocus={() => setWant(true)} onClick={(e) => { e.preventDefault(); stop(e); setWant(true); }}><Info /></Button>
      {pmid
        ? <Button asChild variant="ghost" size="icon-xs" className={ICON_LINE}>
            <a href={"https://www.ncbi.nlm.nih.gov/pubmed/" + pmid} target="_blank" rel="noreferrer" data-tip="PubMed" aria-label={"Open " + s.name + " in PubMed"} onClick={stop}><BookOpen /></a>
          </Button>
        : <Button variant="ghost" size="icon-xs" className={ICON_LINE} disabled data-tip={s.name + " has no PubMed id"} aria-label={"Open " + s.name + " in PubMed"}><BookOpen /></Button>}
      {summary.href
        ? <Button asChild variant="ghost" size="icon-xs" className={ICON_LINE}>
            <a href={summary.href} data-tip="View clinical and genomic data of this study" aria-label={"study summary of " + s.name} onClick={stop}><PieChart /></a>
          </Button>
        : <Button variant="ghost" size="icon-xs" className={ICON_LINE} disabled data-tip={summary.tip} aria-label={"study summary of " + s.name}><PieChart /></Button>}
    </span>
  );
}
