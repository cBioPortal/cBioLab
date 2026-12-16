"use client";
// A Results page's query, as its link carries it: the studies (one, or several pooled), Explore's
// filters when the query came from there, the gene query (OQL), and the query page's profile and
// case-set choice (lib/query-options.ts) — read, written and checked against the page's limits here. The homepage's flow (app/_home/query-flow.tsx) asks for it; Explore
// asks for a filtered selection's genes in QueryGenesDialog, below.
import { useCallback, useState } from "react";
import { GeneQueryDialog, GeneQueryInPage } from "../_genes/GeneQueryDialog.tsx";
import type { QueryCheck } from "../../lib/gene-query.ts";
import type { Clause } from "../../lib/types";
import { encodeParam, decodeParam } from "./page-doc.ts";
import { readOptions, writeOptions, resolveQuery, queryLimitProblem, legacyQueryParams, legacyCaseIds, unmatchedCaseIdsError, CUSTOM_CASE_SET, type QueryOptions } from "../../lib/query-options.ts";
import { legacyResultsSubmit, type PortalHold } from "../../lib/legacy-link.ts";
import { QueryOptionsPanel, type QueryOptionsStatus } from "./query-options.tsx";
import { usePublicEnv } from "../_env/public-env-context.tsx";
import { queryProductLimit } from "../../lib/results-settings.ts";

/** the most genes a Results page takes: the oncoprint's rows */
export const RESULTS_MAX_GENES = 12;

/** what a Results page queries, as its link carries it; `options` null for a link that carries none (any alteration, every case) */
export interface ResultsTarget { studies: string[]; filters: Clause[]; query: string; options?: QueryOptions | null }

/** the Results page for a target: ?study= for one study, ?studies= for several, ?filters= when narrowed */
export function resultsHref(t: ResultsTarget): string {
  const p = new URLSearchParams();
  if (t.studies.length === 1) p.set("study", t.studies[0]); else p.set("studies", t.studies.join(","));
  if (t.filters.length) p.set("filters", encodeParam(t.filters));
  p.set("genes", t.query.trim());
  writeOptions(p, t.options);
  return "/portal/results?" + p.toString();
}

/** a study's own page, Explore on that study */
export function exploreHref(study: string): string {
  return "/lab?tab=explore&study=" + encodeURIComponent(study);
}

/** a Results link read back; `error` says what is wrong with one that cannot be */
export function readResultsTarget(q: URLSearchParams): ResultsTarget & { error?: string } {
  const ids = (q.get("studies") || q.get("study") || "").split(",").map((s) => s.trim()).filter(Boolean);
  const bad = ids.filter((s) => !/^[A-Za-z0-9._-]+$/.test(s));
  const raw = q.get("filters");
  const filters = raw ? decodeParam<Clause[]>(raw) : [];
  const opts = readOptions(q);
  return {
    studies: [...new Set(ids)].filter((s) => !bad.includes(s)), query: q.get("genes") || "", filters: Array.isArray(filters) ? filters : [],
    options: opts.options,
    error: bad.length ? "not a study id: " + bad.join(", ") : raw && !Array.isArray(filters) ? "this link's filters cannot be read" : opts.error ? "this link's query options cannot be read — " + opts.error : undefined,
  };
}

/** why a set of studies cannot be queried together, or null when it can */
export function studiesProblem(n: number, max: number): string | null {
  if (!n) return "choose a study";
  return n > max ? "a gene query covers at most " + max + " studies; " + n + " are selected" : null;
}

/** the ids typed into "User-defined Case List", saved as a stored id set; the portal's error for those that match no case */
async function saveCaseIds(studies: string[], ids: string[], level: "sample" | "patient"): Promise<{ set: string; n: number } | string> {
  const r = await fetch("/api/id-sets", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "User-defined Case List", level, studies, ids }) });
  const j = await r.json().catch(() => ({ error: "the case list could not be saved (" + r.status + ")" }));
  if (j.error) return "Error in custom case set: " + j.error;
  if (j.refused?.length) return "Error in custom case set: " + j.refused.map((x: { study: string; reason: string }) => x.study + " — " + x.reason).join("; ");
  if (j.unmatched) return unmatchedCaseIdsError(j.unmatchedExamples, j.unmatched, studies, level);
  return { set: j.set.id, n: j.set.count };
}

/** the ids typed into "User-defined Case List" as the samples they name, "study:sample", for cBioPortal's link (lib/query-options.ts legacyCaseIds); the portal's error for those that match no case */
async function caseIdSamples(studies: string[], ids: string[], level: "sample" | "patient"): Promise<{ caseIds: string[] } | string> {
  const r = await fetch("/api/custom-data/resolve", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ studies, level, ids }) });
  const j = await r.json().catch(() => ({ error: "the case list could not be checked (" + r.status + ")" }));
  if (j.error) return "Error in custom case set: " + j.error;
  const c = legacyCaseIds(ids, j, studies, level);
  return "error" in c ? c.error : c;
}

/** a form posted to cBioPortal's /results, as the portal takes a query too long for a link (lib/legacy-link.ts legacyResultsSubmit) */
function post(action: string, fields: [string, string][]) {
  const form = document.createElement("form");
  form.method = "POST";
  form.action = action;
  form.hidden = true;
  for (const [name, value] of fields) {
    const input = document.createElement("input");
    input.type = "hidden";
    input.name = name;
    input.value = value;
    form.append(input);
  }
  document.body.append(form);
  form.submit();
}

/**
 * "Query genes": the gene query dialog for a set of studies (and the filters that narrow them, when
 * there are any), with the query page's profile and case-set choice above the genes, whose "Submit
 * query" opens their Results page — cBioLab's, or, given `portal`, today's cBioPortal's, without
 * this Results page's 12-gene limit or the editor's 30 entries (the genes × samples limit remains). The homepage, its rows' icons, the Results page's "Modify
 * query" and Explore all ask for genes with it; the Results page's "Edit genes" asks for genes alone
 * (`options: false`), keeping the page's choice.
 */
export function QueryGenesDialog({ target, names, onClose, options = true, portal }: QueryGenesProps & {
  /** study names by id, for the title */
  names: Map<string, string>;
  onClose: () => void;
}) {
  const [chosen, setChosen] = useState<QueryOptionsStatus | null>(null);
  const form = useQueryGenes({ target, options, portal }, chosen, setChosen);
  const n = target?.studies.length || 0;
  const what = n === 1 ? names.get(target!.studies[0]) || target!.studies[0] : n + " studies";
  return (
    <GeneQueryDialog open={!!target} onOpenChange={(o) => { if (!o) { setChosen(null); onClose(); } }} title={target?.title || "Query " + what} {...form} />
  );
}

/**
 * The same query in the page (the homepage after "Query By Gene", as cBioPortal's query page): the
 * profiles, the case set and the genes under the selected studies, and a large Submit Query.
 */
export function QueryGenesForm({ target, options = true, portal, onDraft }: QueryGenesProps & {
  target: NonNullable<QueryGenesProps["target"]>;
  /** the genes as typed, so the page can start the form from them again */
  onDraft?: (text: string) => void;
}) {
  const [chosen, setChosen] = useState<QueryOptionsStatus | null>(null);
  return <GeneQueryInPage {...useQueryGenes({ target, options, portal }, chosen, setChosen)} onDraft={onDraft} />;
}

interface QueryGenesProps {
  /** what to query; `query` is the text the form starts from (the Results page's own, when modifying); `title` replaces "Query …";
   *  `caseIds` a user-defined case list the form starts with (the Study View's hand-over, lib/legacy-submission.ts) */
  target: (Omit<ResultsTarget, "query"> & { query?: string; title?: string; caseIds?: string }) | null;
  /** offer the profile and case-set choice */
  options?: boolean;
  /** submit to cBioPortal's Results page (lib/results-settings.ts queryPages): whether it holds each study, by id */
  portal?: Record<string, PortalHold | undefined>;
}

/** the query form's props for the gene editor, in a dialog or the page: its options above, what they refuse, and where Submit goes */
function useQueryGenes({ target, options = true, portal }: QueryGenesProps, chosen: QueryOptionsStatus | null, setChosen: (s: QueryOptionsStatus) => void) {
  const onOptions = useCallback((s: QueryOptionsStatus) => setChosen(s), [setChosen]);
  const narrowed = target?.filters.length ? "The query keeps the " + target.filters.length + " filter" + (target.filters.length === 1 ? "" : "s") + " on them." : "";
  const away = portal && target ? leaving(target.studies, portal) : "";
  const exploreHref = target ? "/lab?" + new URLSearchParams({ tab: "explore", study: target.studies.join(",") }).toString() : "/lab";
  const limit = queryProductLimit(usePublicEnv());
  const submit = async (text: string, entries: string[], genes: number): Promise<string | void> => {
    if (!target) return;
    let picked: QueryOptions | null | undefined = target.options;
    if (options) {
      if (!chosen?.options) return "the profiles and case sets are still loading";
      picked = chosen.options;
      // what the Results page would refuse of these genes with this choice (the portal's submitError), said before leaving
      const r = resolveQuery(picked, entries, target.studies.length, new Set(chosen.held), chosen.expression);
      if (r.error) return r.error;
      const big = queryLimitProblem(genes, chosen.samples, limit);
      if (big) return big;
      if (picked.caseSet === CUSTOM_CASE_SET && !chosen.customIds) return "Please enter at least one ID in your custom case set.";
      if (portal) return toPortal(text, entries, picked, chosen);
      if (picked.caseSet === CUSTOM_CASE_SET) {
        const saved = await saveCaseIds(target.studies, chosen.customIds!.ids, chosen.customIds!.level);
        if (typeof saved === "string") return saved;
        picked = { ...picked, cases: { set: saved.set, level: chosen.customIds!.level, n: saved.n } };
      }
    }
    window.location.assign(resultsHref({ studies: target.studies, filters: target.filters, query: text, options: picked }));
    // the page is leaving: keep the dialog as it is until it has
    return new Promise<void>(() => {});
  };
  // the query as cBioPortal's own query page submits it: its parameters, a user-defined list's samples, a link or a post
  const toPortal = async (text: string, entries: string[], picked: QueryOptions, chosen: QueryOptionsStatus): Promise<string | void> => {
    if (!target || !portal) return;
    if (target.filters.length) return "cBioPortal's query page has no filters like these, so its Results page would open a different set of samples";
    let caseIds: string[] | undefined;
    if (picked.caseSet === CUSTOM_CASE_SET) {
      const c = await caseIdSamples(target.studies, chosen.customIds!.ids, chosen.customIds!.level);
      if (typeof c === "string") return c;
      caseIds = c.caseIds;
    }
    const params = legacyQueryParams(picked, chosen.data, target.studies, entries, caseIds);
    if (!params || "why" in params) return params ? params.why : "the profiles and case sets are still loading";
    const s = legacyResultsSubmit({ studies: target.studies, query: text, params: params.params }, portal);
    if ("why" in s) return s.why;
    if (s.method === "GET") window.location.assign(s.href); else post(s.action, s.fields);
    return new Promise<void>(() => {});
  };
  return {
    mode: "oql" as const, value: target?.query || "",
    max: portal ? Infinity : RESULTS_MAX_GENES, applyLabel: "Submit Query",
    description: [narrowed, away].filter(Boolean).join(" "),
    above: options && target ? <QueryOptionsPanel studies={target.studies} filtered={target.filters.length > 0} initial={target.options || null}
      initialIds={target.caseIds} exploreHref={exploreHref} onChange={onOptions} /> : undefined,
    blockers: options ? chosen?.problems || [] : [], waiting: options && (!chosen || chosen.pending), portalReads: !!portal,
    refuse: options && chosen?.options && target ? (entries: string[]) => resolveQuery(chosen.options!, entries, target.studies.length, new Set(chosen.held), chosen.expression).error || null : undefined,
    onApply: (text: string, c: QueryCheck) => submit(text, c.entries.map((e) => e.text), c.genes.length),
  };
}

/** the dialog's word on where Submit goes, when it is cBioPortal */
function leaving(studies: string[], portal: Record<string, PortalHold | undefined>): string {
  const h = studies.map((s) => portal[s]).find((x): x is { portal: string } => !!x && "portal" in x);
  return h ? "Submit Query opens the Results page on cBioPortal (" + h.portal.replace(/^https?:\/\//, "").replace(/\/+$/, "") + ")." : "";
}
