"use client";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { currentLinkUrlMax, linkParams, writeSearch } from "../_links/link-state.ts";
import { TAB_PARAM, readFilters, readTab, writeTab, type StudyViewTab } from "../../lib/study-view-url.ts";
import { useLinkParams } from "../_links/use-link.ts";
import { ExploreCharts } from "./explore-charts";
import { geneChartCount } from "../../lib/study-view-add-chart.ts";
import { ViolinCard } from "./explore-violin";
import { violinPairKey } from "../../lib/study-view-violin.ts";
import { chartValues } from "../../lib/explore-selection.ts";
import type { UnpackedContract } from "../../lib/oncoprint-binary.ts";
import type { AnalysisDoc, CohortDef } from "../../lib/types.ts";
import { storeCohortLists, storeDocLists } from "./id-sets-client.ts";
import { decodeUrlJson } from "../../lib/url-json.ts";
import type { SignInState } from "./list-cohort.tsx";
import { useLabTools, LAB_TOOL_NAMES } from "./agent-tools.ts";
import { AgentToolsMenu } from "../_agent/AgentToolsMenu.tsx";
import { useCustomDataState } from "./custom-data-panel.tsx";
import CustomDataDialog, { type CustomDataFocus } from "./custom-data-dialog.tsx";
import CustomDataManager from "./custom-data-panel.tsx";
import { SiteHeader } from "../_ui/site-header.tsx";
import { upgradeDocument, type DocUpgrade } from "../../lib/doc-version.ts";
import type { OnCustomData } from "./pills";
import { requestLogin, referencedDatasets, bindUploads, unresolvedUploads } from "./custom-data-client.ts";
import { useDocStore, EMPTY_DOC } from "./doc-store.ts";
import { useDocHistory } from "./use-doc-history.ts";
import { useExploreState } from "./use-explore-state.ts";
import { useStudies, useStudyCatalog, useTrackAttrs } from "./use-catalogs.ts";
import { Choice } from "../_ui/choice.tsx";
import { useExamplesUrl } from "./examples-tab.tsx";
import { useAnalysis, rerunAnalysis } from "./use-analysis.ts";
import { useQueryClient } from "@tanstack/react-query";
import { Plus, Save, Upload } from "lucide-react";
import { api } from "./api.ts";
import { useSavedArtifacts } from "./use-saved.ts";
import { useSaved, useSavedActions } from "../_saved/saved-context.tsx";
import { ExamplesTab } from "./examples-tab.tsx";
import { DrawAtWidth } from "./figure.tsx";
import { survivalSvg } from "../../lib/views/survival/figure.ts";
import { PORTAL_STUDY_VIEW_KM } from "../../lib/chart/style.ts";
import { GenesDialog, CustomDataWarning, CohortColumn, DocDialog, ViewColumn, type AnalysisCtx } from "./analysis-sections.tsx";
import { ExploreBar } from "./explore-bar.tsx";
import { StudyPicker, AddChartDialog, DerivedFacets, ClinicalFacets, GeneFacets, MutationTypeFacets, AssayFacets, AssayFreqTables, TreatmentTables, StudyBreakdown, DataTypes, AlteredGenes, EventsAndCaseLists, type ExploreCtx } from "./explore-sections.tsx";
import { cardOrders } from "../../lib/study-view-config.ts";
import { CohortEditDialog, WorkspaceDialog } from "./dialogs.tsx";
import { useViewOptions } from "./use-view-options.ts";
import { useViewEdits } from "./use-view-edits.ts";
import { useCohortEdits } from "./use-cohort-edits.ts";
import { useWorkspace } from "./use-workspace.ts";
import { useLibrary, EXAMPLES, docParam } from "./use-library.ts";
import type { DslExample } from "../../lib/dsl-reference.ts";
import { useToolActions } from "./use-tool-actions.ts";
import { AddCohortDialog, type AddCohortTarget } from "./add-cohort-dialog.tsx";
import { cellExplorerFor } from "../../lib/cell-explorer.ts";
import { Tabs, TabsList, TabsTrigger } from "../_ui/tabs";
import { ClinicalDataTab } from "./explore-clinical-tab.tsx";
import { CnSegmentsTab } from "./explore-cn-segments.tsx";
import { cnSegmentsTab } from "../../lib/study-view-cn-segments.ts";
import { Button } from "../_ui/button";
import { Input } from "../_ui/input";
import { PAGE_TAB } from "../_ui/toolbar.ts";

const TABS = ["explore", "analysis", "examples"] as const;
/** the tabs the lab's own bar shows; Examples opens from the site header, saved work from its "saved work" */
const TAB_LABELS: [typeof TABS[number], string][] = [["explore", "Explore"], ["analysis", "Analysis"]];

type SearchParams = { [key: string]: string | string[] | undefined };

/**
 * The landing tab, from the SAME search params the server rendered this route
 * with (useSearchParams, below) — not a client-only re-parse of
 * window.location. That match is what avoids a hydration mismatch: read the URL again on the client
 * (even synchronously, even before paint) and the server's HTML — rendered
 * from ?tab=analysis — no longer matches what the client says the first
 * render should be, so React discards and re-renders the whole tree, which is
 * the flash. Reading the identical resolved value on both sides sidesteps it.
 * An explicit ?tab= wins; a shared ?doc= link without one implies Analysis. The tab that was
 * "Saved" (?tab=cohorts, in links from before) is the saved-work manager now: Explore, with it open.
 */
function tabFromParams(sp: SearchParams): typeof TABS[number] {
  const wanted = typeof sp.tab === "string" ? sp.tab : null;
  if (wanted && (TABS as readonly string[]).includes(wanted)) return wanted as typeof TABS[number];
  return typeof sp.doc === "string" ? "analysis" : "explore";
}

/**
 * Says, on every visualization, whether patient-level data was involved in
 * producing it. "aggregate-only" means no participant returned an identifier —
 * the chart was built from counts computed inside each owning database.
 */

/**
 * Over a view whose answer is being recomputed. Its header and controls stay visible and usable
 * — so the reader sees the setting they just changed, and can change it again — while the figure
 * below is covered by a skeleton with a spinner: a figure still showing the previous answer
 * reads as the new one. Measures where the card's header/toolbars end rather than assuming it,
 * since every view kind lays those out differently; a card with none is covered whole.
 */
/**
 * The bar across the top of Explore in add mode: name the cohort being built, then add it to the
 * open analysis or cancel. Owns its own text, so typing re-renders only this bar.
 */
function AddCohortBar({ existing, target, ready, error, onAdd, onCancel }: {
  existing: string[]; target: string; ready: boolean; error?: string | null; onAdd: (name: string) => void; onCancel: () => void;
}) {
  const [name, setName] = useState(() => {
    for (let i = existing.length + 1; ; i++) if (!existing.includes("cohort " + i)) return "cohort " + i;
  });
  const bar = useOverBar(onCancel);
  const clash = existing.includes(name.trim());
  return (
    <div className="addcohortbar" ref={bar}>
      <strong>Adding a cohort to {target}</strong>
      <span className="meta">filter below, name it, then add it — Cancel returns to the analysis</span>
      <span className="spacer" />
      <label className="addcohortname">name
        <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} className="h-8 w-56 bg-card text-md md:text-md"
          onKeyDown={(e) => { if (e.key === "Enter" && ready && name.trim() && !clash) onAdd(name); }} />
      </label>
      <Button disabled={!ready || !name.trim() || clash} onClick={() => onAdd(name)}
        data-tip={!ready ? "select a study first" : clash ? "the analysis already has a cohort with this name" : "add this selection to " + target + " as “" + name.trim() + "”"}>
        <Plus />Add to {target}
      </Button>
      <Button variant="outline" onClick={onCancel} data-tip="close without adding (Esc)">Cancel</Button>
      {(clash || error) && <p className="error fullrow flush">{clash ? "the analysis already has a cohort named “" + name.trim() + "”" : error}</p>}
    </div>
  );
}

/** The bar across the top of Explore while it edits a saved cohort's filters: save them over it, or cancel. */
function EditCohortBar({ name, locked, ready, error, onSave, onCancel }: {
  name: string; locked: boolean; ready: boolean; error?: string | null; onSave: () => Promise<void>; onCancel: () => void;
}) {
  const [saving, setSaving] = useState(false);
  const bar = useOverBar(onCancel);
  return (
    <div className="addcohortbar" ref={bar}>
      <strong>Editing “{name}”</strong>
      <span className="meta">change its studies and filters below{locked ? " — saving unlocks it, so it follows its new definition" : ""}; its name, note and splits stay</span>
      <span className="spacer" />
      <Button disabled={!ready || saving} onClick={async () => { setSaving(true); try { await onSave(); } finally { setSaving(false); } }}
        data-tip={ready ? "save these filters over “" + name + "” in your library" : "select a study first"}>
        {saving ? <span className="spinner" /> : <Save />}Save changes
      </Button>
      <Button variant="outline" onClick={onCancel} data-tip="close without saving (Esc)">Cancel</Button>
      {error && <p className="error fullrow flush">{error}</p>}
    </div>
  );
}

/** Esc cancels a bar over Explore, and the bar tells Explore's own sticky filter bar how tall it is. */
function useOverBar(onCancel: () => void) {
  const cancel = useRef(onCancel);
  cancel.current = onCancel;
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape" && !(e.target as HTMLElement)?.closest?.("details[open]")) cancel.current(); };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, []);
  // Explore's own sticky filter bar sits just below this one; this bar can wrap, so it says how tall it is
  const bar = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = bar.current, host = el?.parentElement;
    if (!el || !host) return;
    const set = () => host.style.setProperty("--addbar-h", el.getBoundingClientRect().height + "px");
    set();
    const ro = new ResizeObserver(set);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return bar;
}

export default function AnalysisPage() {
  // Read through useLinkParams (useSearchParams, with a stored link's parameters put back:
  // app/_links), never `use(searchParams)`: every syncUrl() is a
  // history.replaceState, which hands the page a NEW searchParams promise, and
  // `use()` of an unresolved promise suspends the whole page — the layout's
  // Suspense then shows its empty fallback for React's minimum 300 ms, a white
  // flash on every click. The params only seed first-render state (the tab, a
  // ?doc= link's loading skeleton), so nothing here needs them to be reactive.
  const params = useLinkParams();
  const sp: SearchParams = Object.fromEntries(params.entries());
  // the ?doc= link as the page was opened with it: by the time the mount effect reads it, the
  // document store may already have written the URL
  const openedWith = useRef(typeof sp.doc === "string" ? sp.doc : null);
  const [tab, setTab] = useState<typeof TABS[number]>(() => tabFromParams(sp));
  /** Explore's own tabs, the portal's study view's: its charts, the Clinical Data table, CN Segments; a link's `svtab` opens one */
  const [svTab, setSvTabState] = useState<StudyViewTab>(() => readTab(new URLSearchParams(Object.entries(sp).filter(([, v]) => typeof v === "string") as [string, string][])));
  /** the tabs opened so far, kept mounted so their search, sort, page and locus survive a switch */
  const [opened, setOpened] = useState<Record<StudyViewTab, boolean>>(() => ({ summary: true, clinical: svTab === "clinical", cn: svTab === "cn" }));
  /** set when an opened document was written for an older version and has been upgraded */
  const [upgradeNote, setUpgradeNote] = useState<DocUpgrade | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  /** the view whose "+ Add cohort" dialog is open */
  const [chooser, setChooser] = useState<AddCohortTarget | null>(null);
  const [cdFocus, setCdFocus] = useState<CustomDataFocus | null>(null);
  /** the `custom` tag on a cohort's pill: that clause's upload, scoped to the clause */
  const showClauseData = (cohort?: string): OnCustomData => (attribute, leaf, negated) =>
    setCdFocus({ datasets: referencedDatasets({ a: attribute }), clause: { attribute, leaf, cohort, negated } });
  const [genesFor, setGenesFor] = useState<number | null>(null);
  const customState = useCustomDataState();
  const tabRef = useRef<string>(tabFromParams(sp));            // the tab syncUrl should record
  /** which menus (view menu, cohorts picker, ...) are open, so a menu outlives its card remounting (GearMenu) */
  const menuOpenRef = useRef(new Map<string, boolean>());
  /**
   * The document's raw JSON is a place to inspect and share what was asked, not something to
   * read while interpreting a figure — so it lives behind a button, in a dialog, rather than
   * taking up permanent width beside the results.
   */
  const docDialog = useRef<HTMLDialogElement | null>(null);
  /** whether listsOutOfLink is storing, and whether the document changed meanwhile */
  const listsStoring = useRef<null | "busy" | "again">(null);
  // the document, its views' ids and the JSON editor's text (app/lab/doc-store.ts); every new
  // document goes into the URL, so a refresh or a shared link shows exactly it
  const docs = useDocStore(EMPTY_DOC, (d, undoable) => { syncUrl(undefined, d, undoable); void listsOutOfLink(d); });
  // each change the reader makes is a browser history entry: Back, Forward, Undo and Redo step through them
  const docHistory = useDocHistory(docs, EMPTY_DOC, () => tabRef.current);
  const doc = docs.current.doc;
  // an analysis refused for want of its custom data runs once that data arrives (an import, an unlock)
  const unresolvedCount = unresolvedUploads(doc).length;
  const wasUnresolved = useRef(0);
  useEffect(() => {
    if (wasUnresolved.current > 0 && unresolvedCount === 0 && Object.keys(doc.cohorts || {}).length) { setError(null); void rerunAnalysis(queryClient); }
    wasUnresolved.current = unresolvedCount;
  }, [unresolvedCount]); // eslint-disable-line
  const docText = docs.current.text;
  /**
   * Decoded oncoprint contracts, keyed by the spec they came from rather than by view index.
   * A re-run that leaves a figure's spec unchanged does not refetch it, so keying by index and
   * clearing on every run left the header and the provenance panel permanently empty.
   */
  const [contracts, setContracts] = useState<Record<string, UnpackedContract>>({});
  // Starts true exactly when a ?doc= link means the mount effect below is about to load it — same
  // reasoning, and the same `sp` (not a client-only re-read of window.location), as tabFromParams
  // above: without this, the first render shows "Nothing here yet" for one frame before the
  // document arrives, which is the flash. The mount effect clears it, a malformed link included.
  const [linkLoading, setLinkLoading] = useState(() => typeof sp.doc === "string");
  /** the AI tools' edit being checked by the engine before it reaches the page */
  const [validating, setValidating] = useState(false);
  /** what went wrong outside the analysis itself (a refused action, a bad link); the analysis's own error is the query's */
  const [uiError, setError] = useState<string | null>(null);
  // a different document starts with nothing to apologise for
  useEffect(() => { setError(null); }, [docs.current.doc]);
  const studies = useStudies();
  const studyNames = useMemo(() => new Map(studies.map((s) => [s.id, s.name] as const)), [studies]);
  const [study, setStudy] = useState("msk_chord_2024");

  // ---- the analysis: queries keyed by what decides each answer (app/lab/use-analysis.ts) ----------
  // A document is asked about as the current version (lib/doc-version.ts) with any server-stored
  // custom data it names pinned, so a shared link reads the same version; the page then holds,
  // shows and saves that shape. Until it does, nothing is sent.
  const queryClient = useQueryClient();
  let normalized: AnalysisDoc | null = null, normalizeError: string | null = null;
  try { normalized = bindUploads(upgradeDocument(doc).doc); }
  catch (e) { normalizeError = String((e as Error)?.message || e); }
  useEffect(() => {
    // a linked document is normalized once it is loaded, not the empty one standing in for it
    if (linkLoading || !normalized || normalized === doc) return;
    const up = upgradeDocument(doc);
    if (up.upgrade) setUpgradeNote(up.upgrade);
    docs.set(normalized, { undoable: false });   // the document as opened, in the current version — not a step of the reader's
  }, [normalized, linkLoading]); // eslint-disable-line react-hooks/exhaustive-deps
  const analysis = useAnalysis(doc, docs.current.ids, docs.current.epoch, study, normalized === doc);
  const result = analysis.result;
  /** each view's id, in the document's (and so the result's) order: what a card is keyed by */
  const viewIds = docs.current.ids;
  const pendingKeys = analysis.pending;
  const busy = analysis.busy || validating || linkLoading;
  const error = uiError || normalizeError || analysis.error;
  // what the pickers offer (app/lab/use-catalogs.ts): the study's timeline and survival endpoints,
  // and the clinical attributes and profiles across the result's studies; while either is being
  // fetched a picker shows a loader, not "none". Only the Analysis tab shows those pickers, and
  // `study` is settled only once a ?doc= link has been read.
  const { cat, catLoading } = useStudyCatalog(study, tab === "analysis" && !linkLoading);
  const { trackAttrs, trackAttrsLoading } = useTrackAttrs(result);

  // Saved cohorts and analyses belong to the signed-in user (lib/auth.ts): see use-saved.ts.
  const loggedIn = customState.unlocked;
  const savedArtifacts = useSavedArtifacts(customState.user?.id ?? null);
  const { cohorts: saved, workspaces: spaces, removeWorkspace: removeSpace } = savedArtifacts;
  // What is saved never carries an inline id list: each is stored as an id set first, and the open
  // document is given the same sets, so saving it again stores nothing new (id-sets-client.ts).
  // A saved cohort names its study: one that inherited the analysis's would, in the library, take
  // whatever study the next analysis it joins uses. It is pinned to the one it was running in (a
  // template's, its parameter's current value).
  const runningStudy = (): string => {
    const s = doc.study;
    const v = typeof s === "string" && s.startsWith("$") ? doc.params?.[s.slice(1)] : s;
    return typeof v === "string" && v ? v : study;
  };
  const persist: typeof savedArtifacts.saveCohort = async (name, def, lastEval, id) => {
    const pinned: CohortDef = def.study || def.studies?.length ? def : { ...def, study: runningStudy() };
    return savedArtifacts.saveCohort(name, await storeCohortLists(pinned, name), lastEval, id);
  };
  const withListsStored = async (d: AnalysisDoc): Promise<AnalysisDoc> => {
    const c = await storeDocLists(d);
    // bookkeeping on the way to a save, not an edit the reader would undo
    if (c !== d && docs.current.doc === d) docs.set(c, { undoable: false });
    return c;
  };
  const persistSpaces = async (name: string, d: AnalysisDoc) => savedArtifacts.saveWorkspace(name, await withListsStored(d));
  /** a list entering the document is stored as an id set: the reader's own when signed in, unowned otherwise (docs/LINKS.md) */
  const storeLists = (def: CohortDef, name: string): Promise<CohortDef> => storeCohortLists(def, name);
  /**
   * A document too long for the address bar that still holds inline id lists (typed in the editor,
   * set by an agent, opened from a ?doc= link) has them stored as sets, so the document, and any
   * link made of it, names each list rather than copying it, often bringing it back under the
   * limit. Bookkeeping, not an edit to undo; a list that cannot be stored stays inline, which is valid.
   */
  const listsOutOfLink = async (d: AnalysisDoc) => {
    if (docParam(d).length <= currentLinkUrlMax()) return;
    // one at a time, so edits made while lists are stored do not store them again; the latest goes next
    if (listsStoring.current) { listsStoring.current = "again"; return; }
    listsStoring.current = "busy";
    try { await withListsStored(d); } catch { /* kept inline: the link is stored with the list in it */ }
    const again = (listsStoring.current as string | null) === "again";   // set by a call made while this one awaited
    listsStoring.current = null;
    if (again) void listsOutOfLink(docs.current.doc);
  };
  /** Saving needs the login: logged out, ask for it rather than fail. Returns true when saving may go ahead. */
  const canSave = (): boolean => {
    if (loggedIn) return true;
    if (customState.enabled) requestLogin();
    else setError("this deployment has no sign-in, so cohorts and analyses cannot be saved on it");
    return false;
  };

  // A selection (from a ?doc= link) may name studies this deployment does not hold; once the list
  // arrives, keep only what is reachable. Nothing is chosen for the reader: with no selection
  // Explore asks.
  useEffect(() => {
    if (!studies.length) return;
    const have = new Set(studies.map((s) => s.id));
    const keep = exSel.current.filter((id) => have.has(id));
    if (keep.join(",") !== exSel.current.join(",")) setExploreStudies(keep);
  }, [studies]); // eslint-disable-line

  useEffect(() => {
    // tab itself is already correct from the initial render (see initialTab()) — this
    // only needs to fetch what that landing tab needs and hydrate a shared ?doc= link.
    // A ?doc= link's study must land in exSel BEFORE fetchExplore reads it: doing
    // that fetch first sent it out scoped to the hardcoded default studies, so
    // every facet on screen — cardinality included, hence a table rendering where
    // a pie belonged — reflected the wrong population until the next click
    // quietly re-scoped everything and the shapes changed under the reader.
    try {
      const b64 = openedWith.current;
      if (b64) {
        const d = decodeUrlJson<AnalysisDoc>(b64);
        if (d.study) { setStudy(d.study); setExStudies([d.study]); exSel.current = [d.study]; }
        docs.replace(d, { undoable: false });   // the link the page opened: the first step, not a new one
        if (tabRef.current === "explore") fetchExplore();
      } else {
        // ?study=a,b opens Explore scoped to those studies (the data sets page links here)
        const only = (linkParams().get("study") || "")
          .split(",").map((x) => x.trim().replace(/[^A-Za-z0-9._-]/g, "")).filter(Boolean);
        // the filters a link carries: the page's own `filters`, or a cbioportal.org link's (lib/study-view-url.ts)
        const linked = readFilters(linkParams(), location.hash);
        const ids = only.length ? only : linked?.studies || [];
        if (ids.length) { setStudy(ids[0]); setExStudies(ids); exSel.current = ids; }
        // &custom=add opens Custom data → Add data on them (the homepage's "add custom data to" icon)
        if (only.length && linkParams().get("custom") === "add") exploreState.setCustomTab("add");
        let draft: CohortDef | undefined;
        if (linked?.all.length && ids.length) {
          draft = { ...exploreState.draftScaffold(ids), all: linked.all };
          exploreState.setCDefText(JSON.stringify(draft, null, 2));
        }
        if (linked?.refused?.length) exploreState.setExMsg("Left out of this link's filters, as Explore has no filter for them: " + linked.refused.join("; "));
        // a portal link's #filterJson is read once; from here the page's own `filters` say what is filtered
        if (/filterJson=/.test(location.hash)) history.replaceState(history.state, "", location.pathname + location.search);
        if (tabRef.current === "explore") fetchExplore(draft);
      }
    } catch (e) { setError("bad ?doc= link: " + String((e as Error)?.message || e)); }
    exploreState.urlRead.current = true;
    setLinkLoading(false);
  }, []); // eslint-disable-line

  /**
   * Keep the URL describing where you are, so a refresh (or a shared link)
   * lands on the same tab. `doc` and `tab` are written together — writing one
   * with a bare "?tab=…" would drop the other.
   */
  // The document store writes the URL too, from whatever closure set the document — during the
  // mount effect that still holds the initial tab — so the current tab is read from a ref, never
  // from the render closure, or a shared ?doc= link would record the wrong tab.
  // A document change the reader made adds a history entry (use-doc-history.ts); a tab switch, or a
  // change they did not make, rewrites the current one.
  const syncUrl = (nextTab?: string, d?: AnalysisDoc | null, push = false) => {
    try {
      const q = linkParams();
      q.set("tab", nextTab || tabRef.current);
      if (d) q.set("doc", docParam(d));
      docHistory.record("?" + q.toString(), push);
    } catch { /* URL state is a convenience, never a failure */ }
  };
  /** every tab switch goes through here so the URL cannot drift from the UI */
  const goTab = (t: typeof TABS[number]) => { tabRef.current = t; setTab(t); syncUrl(t); };

  const applyText = () => {
    try { const d = JSON.parse(docText); docs.set(d); }
    catch (e) { setError("document JSON: " + String((e as Error)?.message || e)); }
  };

  /** a cohort definition's size and readback, for previews and saving */
  const evalDef = async (name: string, def: CohortDef) => {
    const res = await api.analysis({ study, cohorts: { [name || "preview"]: def }, views: [] });
    const j = await res.json();
    if (j.error) throw new Error(j.error);
    const c = Object.values(j.cohorts)[0] as { count: number; text: string };
    return { count: c.count, text: c.text };
  };

  const openGenes = (vi: number) => setGenesFor(vi);

  // ---- the page's actions, each group in its own hook; later groups use earlier ones ----------
  const toolActions = useToolActions({ doc, docs, goTab, persistSpaces, queryClient, setError, setStudy, setValidating, study });
  const { commitDoc, proposePartition, saveAs, validateDoc } = toolActions;
  const library = useLibrary({ docs, evalDef, goTab, persist, setError, setStudy, study });
  const { analyzeExampleCohort, docLink, exEvals, exQuery, exTag, previewExample, runDocExample, saveExample, setExQuery, setExTag } = library;
  // where the gallery examples run (EXAMPLES_URL): here, or a deployment that holds their studies
  const { examplesUrl, examplesUrlError } = useExamplesUrl();
  const exampleLink = (ex: DslExample) => examplesUrl ? examplesUrl + "/lab?doc=" + docParam(ex.doc) : docLink(ex.doc);
  const workspace = useWorkspace({ canSave, doc, docs, goTab, persistSpaces, removeSpace, setError, setStudy, spaces, study,
    sharedSpaces: savedArtifacts.sharedWorkspaces,
    saveShared: async (id, name, d, version) => savedArtifacts.saveShared("workspace", id, name, await withListsStored(d), version) });
  const { sharedOpen, openShared, confirmSharedSave, analysisSaved, clearAnalysis, confirmWorkspaceSave, deleteWorkspace, openDocument, openWorkspace, openWorkspaceSave, setParam, setWsOpen, wsError, wsOpen } = workspace;
  const savedReady = loggedIn && !savedArtifacts.cohortsState.pending && !savedArtifacts.cohortsState.error;
  const cohortEdits = useCohortEdits({ doc, docs, evalOf: (n) => { const c = result?.cohorts[n]; return c ? { count: c.count, text: c.text } : null; }, persist, proposePartition, saved, savedReady, setError, setToast, storeLists, study });
  const { lockCohorts, unlockCohort, unlockAll, analysisStudies, cohortEditing, cohortFromSelection, confirmCohortEdit, featureFromSelection, featureSaved, openCohortEdit, removeCohort, removePartitionNamed, renamePartitionRow, runEdited, setCohortEditing, setPartitionDef, splitCohortBy, splitsFlat, cohortSource, updateFromSaved, cohortSaveState, saveCohortToLibrary, cohortCells, openCohortCells } = cohortEdits;
  // the studies the link opens Explore on, known from `sp` at the first render (the server's
  // included), so the study list is not drawn open for a frame before the mount effect selects them
  const [linkedStudies] = useState<string[]>(() => {
    try {
      if (typeof sp.doc === "string") { const d = decodeUrlJson<AnalysisDoc>(sp.doc).study; return d ? [d] : []; }
      return (typeof sp.study === "string" ? sp.study : "").split(",").map((x) => x.trim().replace(/[^A-Za-z0-9._-]/g, "")).filter(Boolean);
    } catch { return []; }
  });
  const exploreState = useExploreState({ linkedStudies, addCohortToView: (...a) => addCohortToView(...a), analysisStudies, canSave, doc, docs, evalDef, featureSaved, goTab, persist, proposePartition, runEdited, setError, setStudy, setToast, study });
  const { openEditCohort, saveEditedCohort, setAddChartOpen, addClause, addDraftToAnalysis, addMode, analyzeDraft, barDef, clearDraft, closeAddCohort, exMsg, exSel, exStudies, explore, exploreBusy, fetchExplore, geneCharts, mutationTypeCharts, drivers, setDrivers, openAddCohort, openCustomManager, parseDraft, removeDraftClause, setExStudies, setExploreStudies, visibleClinical } = exploreState;
  // The saved-work manager, opened over this page, opens what is chosen in it here, in place
  const savedWork = useSaved();
  /** one of the reader's saved cohorts open in Explore to change its filters; false while their list has not arrived */
  const editSavedCohort = (id: string): boolean => {
    const own = Object.entries(saved).find(([, c]) => c.id === id);
    if (own) openEditCohort({ id, name: own[0], def: own[1].def });
    return !!own;
  };
  const hasSegments = cnSegmentsTab(studies.filter((s) => exStudies.includes(s.id)));
  // Clinical Data needs a selected sample; CN Segments a selected study with segments (at 0 samples
  // too, as the portal's); a new set of studies opens on Summary again
  const hasSamples = !!explore && (explore.totals?.samples ?? 0) > 0;
  const studyKey = exStudies.join(",");
  /** the tab shown, in the URL as the portal keeps it in its path (docs/LINKS.md: through writeSearch) */
  const setSvTab = (t: StudyViewTab) => {
    setSvTabState(t);
    if (t !== "summary") setOpened((o) => o[t] ? o : { ...o, [t]: true });
    if (addMode) return;
    const q = linkParams();
    const v = writeTab(t);
    if ((q.get(TAB_PARAM) || null) === v) return;
    if (v) q.set(TAB_PARAM, v); else q.delete(TAB_PARAM);
    writeSearch("?" + q.toString());
  };
  // Back and Forward (the document's undo steps) carry the tab their entry was written with
  useEffect(() => {
    const onPop = () => {
      const t = readTab(linkParams());
      setSvTabState(t);
      if (t !== "summary") setOpened((o) => o[t] ? o : { ...o, [t]: true });
    };
    addEventListener("popstate", onPop);
    return () => removeEventListener("popstate", onPop);
  }, []);
  // a tab the selection no longer offers falls back to Summary, in the URL too: Clinical Data at 0
  // samples, CN Segments once the selected studies are known to hold no segments
  const studiesKnown = exStudies.length > 0 && exStudies.every((id) => studies.some((s) => s.id === id));
  useEffect(() => {
    if (addMode) return;
    if ((svTab === "clinical" && explore && !hasSamples) || (svTab === "cn" && studiesKnown && !hasSegments)) setSvTab("summary");
  }, [explore, hasSamples, studiesKnown, hasSegments, addMode]);   // eslint-disable-line react-hooks/exhaustive-deps -- reacts to the selection only
  // a new set of studies opens on Summary, with fresh tabs; the studies a link opens with are not a
  // change, nor are the ones Explore holds while it edits or adds a cohort (they come back after)
  const lastStudies = useRef<string | null>(null);
  useEffect(() => {
    if (addMode) return;
    const prev = lastStudies.current;
    lastStudies.current = studyKey;
    if (prev && prev !== studyKey) { setSvTab("summary"); setOpened({ summary: true, clinical: false, cn: false }); }
  }, [studyKey, addMode]);   // eslint-disable-line react-hooks/exhaustive-deps -- reacts to the studies only
  const shownTab: StudyViewTab = (svTab === "clinical" && !hasSamples) || (svTab === "cn" && !hasSegments) ? "summary" : svTab;
  // the tabs' props, kept while the selection and the charts stay the same
  const tabSelection = useMemo(() => { const d = barDef(); return d ? { def: d, study: exSel.current[0] } : null; },
    [explore, studyKey]);   // eslint-disable-line react-hooks/exhaustive-deps -- barDef reads the applied draft, which changes with explore
  const chartList = explore ? (visibleClinical(explore.clinical || []) as { attribute: string; displayName?: string; priority?: number; description?: string }[])
    .map((c) => ({ attribute: c.attribute, name: c.displayName || c.attribute, priority: Number(c.priority) || 0, ...(c.description ? { description: c.description } : {}) })) : [];
  const chartListKey = JSON.stringify(chartList);
  const tabCharts = useMemo(() => chartList, [chartListKey]);   // eslint-disable-line react-hooks/exhaustive-deps -- keyed on its own JSON
  useSavedActions({ openDoc: openDocument, openShared, showClauseData, onDataChanged: () => fetchExplore(), editCohort: editSavedCohort, studies: () => exStudies });
  // links into it: ?tab=cohorts (the lab's Saved tab, before the manager) opens it; ?shared=<id> opens
  // that shared analysis, and ?editCohort=<id> that saved cohort in Explore, once the list holding it has arrived
  const sharedParam = useRef(typeof sp.shared === "string" ? sp.shared : null);
  const editParam = useRef(typeof sp.editCohort === "string" ? sp.editCohort : null);
  useEffect(() => {
    if (!editParam.current || !editSavedCohort(editParam.current)) return;
    editParam.current = null;
    const u = new URL(location.href);
    u.searchParams.delete("editCohort");
    history.replaceState(history.state, "", u.pathname + u.search + u.hash);
  }, [saved]); // eslint-disable-line react-hooks/exhaustive-deps -- the param is read once, when the list holding it arrives
  useEffect(() => { if (sp.tab === "cohorts") savedWork.open("cohorts"); }, []); // eslint-disable-line react-hooks/exhaustive-deps -- once, as the page opens
  useEffect(() => {
    const id = sharedParam.current;
    if (!id || !savedArtifacts.sharedWorkspaces.some((x) => x.id === id)) return;
    sharedParam.current = null;
    openShared(id);
  }, [savedArtifacts.sharedWorkspaces]); // eslint-disable-line react-hooks/exhaustive-deps -- openShared reads the same list
  const openTab = (t: typeof TABS[number]) => { goTab(t); if (t === "explore" && !explore) fetchExplore(); };
  const viewOptions = useViewOptions({ cat, catLoading, doc, explore, exploreBusy, result, trackAttrs, trackAttrsLoading, studies });
  const { VIEW_KINDS, assayOptions, attrsLoading, cantDrawCohort, catalogAttrs, contProfile, drawsOwnHead, geneChoices, numericAttrs, profileOptions, profileCatalog, viewAttrs, viewEvents, viewGenes } = viewOptions;
  const viewEdits = useViewEdits({ VIEW_KINDS, assayOptions, busy, cantDrawCohort, catalogAttrs, contProfile, doc, docs, numericAttrs, profileOptions, result, setChooser, setToast, study, viewAttrs, viewEvents, viewGenes, viewIds });
  const { addCohortToView, addView, cohortChoice, docView, emptyViewHint, maxCohortsOf, moveView, ocView, openCohortChooser, patchView, removeView, setViewAttrs, setViewCohorts, setViewGenes, updateView, updateViewLocal, viewTitle } = viewEdits;

  // ---- what the sections read ------------------------------------------------------------
  /** what Explore's sections read and the edits they can make (app/lab/explore-sections.tsx) */
  const exploreCtx: ExploreCtx = { ...exploreState, menuStore: menuOpenRef.current, showClauseData, studies };
  /** what every view card reads and the edits it can make (app/lab/view-cards.tsx) */
  const viewCtx = { VIEW_KINDS, docHistory, study, assayOptions, attrsLoading, busy, cat, catLoading, catalogAttrs, cohortChoice, cohortFromSelection, contracts, doc, docView, drawsOwnHead, explore, featureFromSelection, maxCohortsOf, menuOpenRef, moveView, ocView, openCohortChooser, openGenes, patchView, pendingKeys, profileOptions, profileCatalog, removeView, setContracts, setViewAttrs, setViewCohorts, trackAttrs, trackAttrsLoading, updateView, updateViewLocal, viewEvents, viewIds };
  /** what the Analysis tab's sections read and the actions they take (app/lab/analysis-sections.tsx) */
  const analysisCtx: AnalysisCtx = { lockCohorts, unlockCohort, unlockAll, canSave, analysisStudies, requestLogin, signIn: (!customState.enabled ? "off" : !loggedIn ? "locked" : "ready") as SignInState, VIEW_KINDS, addView, docHistory, applyText, busy, catalogAttrs, clearAnalysis, doc, docDialog, docText, docs, explore, fetchExplore, cohortCells, cohortSaveState, cohortSource, openCohortCells, emptyViewHint, genesFor, goTab, loggedIn, menuOpenRef, moveView, openCohortChooser, openCohortEdit, openCustomManager, openWorkspaceSave, removeCohort, removePartitionNamed, removeView, renamePartitionRow, result, saveCohortToLibrary, saved, setCdFocus, setGenesFor, setPartitionDef, setUpgradeNote, setViewGenes, showClauseData, spaces, splitCohortBy, splitsFlat, studyNames, tab, updateFromSaved, upgradeNote, viewCtx, viewIds, viewTitle };
  // what the page offers the researcher's AI assistant (app/lab/agent-tools.ts), current every render
  const webmcp = useLabTools({
    doc, result, busy, error, tab, study, savedAs: analysisSaved ? doc.title || null : null,
    validate: validateDoc, proposePartition, commit: commitDoc, goTab: (t) => t === "saved" ? savedWork.open("cohorts") : goTab(t as typeof TABS[number]),
    runExample: runDocExample, examplesElsewhere: examplesUrl, exampleLink, save: saveAs, link: docLink,
    exploreStudies: exSel.current, draft: parseDraft(), explore, exploreBusy,
    setExploreStudies, addClause, removeDraftClause, clearDraft, analyzeDraft,
    saveDraft: async (name: string) => {
      const def = barDef();
      if (!def) throw new Error("select at least one study first");
      const ev = await evalDef(name, def);
      await persist(name, def, ev);
      return { count: ev.count };
    },
    savedCohorts: saved, savedAnalyses: spaces, openSaved: openWorkspace
  });

  return (
    <>
      <SiteHeader page="analysis documents — cohorts and views over one declarative object"
        current={tab === "examples" ? tab : undefined}
        onLink={(l) => l === "examples" ? (openTab(l), true) : false}>
        <AgentToolsMenu page="analysis" tools={LAB_TOOL_NAMES} webmcp={webmcp}
          intro="Your AI assistant — Claude in the Chrome sidebar — can read and edit this analysis with these tools. Every edit is run by the engine first and reaches the page only if it is accepted; analysis_undo reverts the assistant's edits." />
      </SiteHeader>
      <main className="analysis-main">
        {/* Suggestions for every view's gene editor: the most-altered genes this
            exploration found. Typing any symbol is still allowed — the list is a
            shortcut, not a whitelist. */}
        <datalist id="view-genes">
          {geneChoices().map(g => <option key={g} value={g} />)}
        </datalist>
        {/* One popup shared by every gene-bearing view — a modal rather than a
            dropdown, because picking several genes is a task you settle into,
            and a menu that closes on an outside click fights that. */}
        {wsOpen && <WorkspaceDialog doc={doc} saved={doc.title ? spaces[doc.title] : undefined} busy={busy}
          shared={sharedOpen} onSaveShared={confirmSharedSave}
          unusedParams={result?.unusedParams} error={wsError} onParam={setParam}
          onDelete={() => deleteWorkspace(doc.title!)} onSave={confirmWorkspaceSave} onClose={() => setWsOpen(false)} />}
        {cohortEditing != null && <CohortEditDialog name={cohortEditing}
          taken={(n) => !!doc.cohorts?.[n]} onSave={confirmCohortEdit} onClose={() => setCohortEditing(null)} />}
        <GenesDialog ctx={analysisCtx} />
        {/* a click on the open tab still writes it to the URL */}
        <Tabs value={tab} className="mb-4" onValueChange={(v) => openTab(v as typeof TABS[number])}>
          <TabsList variant="line" aria-label="lab sections" className="w-full justify-start gap-1.5 border-b border-border p-0 group-data-[orientation=horizontal]/tabs:h-auto">
            {TAB_LABELS.map(([t, label]) => <TabsTrigger key={t} value={t} onClick={() => { if (t === tab) openTab(t); }}
              className={PAGE_TAB}>{label}</TabsTrigger>)}
          </TabsList>
        </Tabs>
        {error && <div className="error">{error}</div>}
        <CustomDataWarning ctx={analysisCtx} />

        {/* ================= Explore tab ================= */}
        {(tab === "explore" || addMode) && <div className={addMode ? "exploremodal" : undefined}
          role={addMode ? "dialog" : undefined} aria-modal={addMode ? true : undefined}
          aria-label={addMode ? (addMode.target ? "add a cohort to " + addMode.target.title : "edit the saved cohort " + addMode.editing.name) : undefined}>
          {addMode?.editing && <EditCohortBar name={addMode.editing.name} locked={!!addMode.editing.def.lock} ready={exStudies.length > 0} error={exMsg}
            onSave={async () => { const r = await saveEditedCohort(); if (r) savedWork.open("cohorts", "Saved changes to “" + r.name + "” — " + r.count.toLocaleString() + " patients."); }}
            onCancel={closeAddCohort} />}
          {addMode?.target && <AddCohortBar existing={Object.keys(doc.cohorts || {})} target={addMode.target.title} ready={exStudies.length > 0} error={exMsg}
            onAdd={addDraftToAnalysis} onCancel={closeAddCohort} />}
          <StudyPicker ctx={exploreCtx} />
          {/* Underneath study selection, and only present once there's something to
              show — Analyze lives in the studies card above regardless of whether any
              filters exist, so this block's whole job now is the filters themselves. */}
          <ExploreBar ctx={exploreCtx} />
          {/* the portal's study view tabs: Clinical Data only while the selection holds a sample,
              CN Segments whenever a selected study holds segments */}
          {!addMode && explore && exStudies.length > 0 && <Tabs value={shownTab} className="mb-3"
            onValueChange={(v) => setSvTab(v as StudyViewTab)}>
            <TabsList variant="line" aria-label="study view sections" className="w-full justify-start gap-1.5 border-b border-border p-0 group-data-[orientation=horizontal]/tabs:h-auto">
              <TabsTrigger value="summary" className={PAGE_TAB}>Summary</TabsTrigger>
              {hasSamples && <TabsTrigger value="clinical" className={PAGE_TAB}>Clinical Data</TabsTrigger>}
              {hasSegments && <TabsTrigger value="cn" className={PAGE_TAB}>CN Segments</TabsTrigger>}
            </TabsList>
          </Tabs>}
          {!addMode && explore && exStudies.length > 0 && opened.clinical &&
            <div hidden={shownTab !== "clinical"}><ClinicalDataTab selection={tabSelection} studies={exStudies} charts={tabCharts} active={shownTab === "clinical"}
              onColumns={() => { exploreState.setChartMenuColumns(true); exploreState.setChartTab("clinical"); exploreState.setAddChartOpen(true); }} /></div>}
          {!addMode && explore && exStudies.length > 0 && hasSegments && opened.cn &&
            <div hidden={shownTab !== "cn"}><CnSegmentsTab selection={tabSelection} selected={explore.totals?.samples ?? 0} active={shownTab === "cn"} /></div>}
          {/* A facet click starts a recount, and a second click before it lands
              would race it — so the facets themselves greyscale until it does.
              The study picker above stays live: choosing studies is a staged,
              separately-submitted action, not an immediate filter. */}
          <div className={exploreBusy ? "busy" : undefined} aria-busy={exploreBusy}
            hidden={!addMode && !!explore && exStudies.length > 0 && shownTab !== "summary"}>
          {exStudies.length === 0 && <div className="card"><p className="note t-md flush">
            Choose one or more studies above to explore.</p></div>}
          {/* first load: placeholders shaped like the facet grid, so it does not jump when it lands */}
          {!explore && exStudies.length > 0 && <div className="facetgrid" aria-label="building study facets…">
            {Array.from({ length: 8 }).map((_, i) => <div key={i} className="skeleton skeleton-facet" />)}
          </div>}
          {/* Clinical/gene-status/derived-timeline filter builders used to sit here as
              three permanent cards, pushing the facet grid below the fold before you'd
              touched any of them. One button, one modal with a tab per kind instead. */}
          {explore && (
            <div className="row mb-4">
              <Button variant="outline" size="sm" onClick={() => setAddChartOpen(true)}><Plus />Add chart</Button>
              <Button variant="outline" size="sm" data-tip="upload your own annotations and chart, filter and analyse them like clinical attributes"
                onClick={() => openCustomManager(customState.unlocked && customState.datasets.length ? "manage" : "add")}>
                <Upload />Custom data{customState.datasets.length ? " (" + customState.datasets.length + ")" : ""}</Button>
              {(() => {
                // the grid draws the checked charts only, so say how many of the attributes that is
                const shown = visibleClinical(explore.clinical || []).length, all = (explore.clinical || []).length;
                return shown < all && <span className="meta" data-charted={shown + "/" + all}>
                  {shown} of {all.toLocaleString()} clinical attributes charted — the rest are in Add chart</span>;
              })()}
              {(() => {
                const n = geneChartCount({ genes: geneCharts, kinds: exploreState.geneKinds, types: mutationTypeCharts });
                return n > 0 && <span className="meta">{n} gene chart{n === 1 ? "" : "s"}</span>;
              })()}
              {(() => {
                // drivers only where every selected study has OncoKB calls here; the server refuses the rest too
                const without = exStudies.filter((id) => studies.find((x) => x.id === id)?.oncokb === false);
                return <Choice value={drivers ? "drivers" : "all"} onChange={(v) => setDrivers(v === "drivers")} className="driverchoice ml-auto"
                  disabled={!drivers && without.length > 0}
                  title={without.length ? "drivers only needs OncoKB driver calls, which " + without.join(", ") + (without.length === 1 ? " does" : " do") + " not have on this deployment"
                    : "count every alteration in the gene tables and gene charts, or only those OncoKB calls drivers; a click then selects the same"}
                  options={[["all", "Alterations: all"], ["drivers", "Alterations: OncoKB drivers only"]]} />;
              })()}
            </div>
          )}
          <AddChartDialog ctx={exploreCtx} />
          <DerivedFacets ctx={exploreCtx} />
          {explore && explore.draftCount === 0 && (
            <div className="card nosamples" data-empty-selection>
              <p>The filters you have selected have filtered out all the samples in this study; because of this, no data visualizations are shown.</p>
              <p>You can remove filters in the header of this page to widen your search criteria and add samples back to your results.</p>
            </div>
          )}
          {explore && explore.draftCount !== 0 && <>
            {/* every card's place by the portal's priorities, clinical and other kinds together (STS-LY-3) */}
            <style>{cardOrders(explore.clinical || []).map((c) => ".facetgrid > " + c.selector + " { order: " + c.order + "; }").join("\n")}</style>
            <div className="facetgrid">
              <ExploreCharts studies={explore.studies && explore.studies.length ? explore.studies : [explore.study]} selection={() => tabSelection} draft={parseDraft()}
                attrs={explore.clinical || []}
                endpoints={(() => {
                  // an endpoint is a <X>_MONTHS with its <X>_STATUS, the survival view's own convention
                  const names = new Set((explore.clinical || []).map((c: any) => c.attribute));
                  const eps = [...names].filter((a) => /_MONTHS$/.test(a) && names.has(a.replace(/_MONTHS$/, "_STATUS"))).map((a) => a.replace(/_MONTHS$/, ""));
                  return eps.sort((a, b) => (a === "OS" ? -1 : b === "OS" ? 1 : a.localeCompare(b)));
                })()}
                addClauses={exploreState.addDensitySelection} km={(curves) => <DrawAtWidth min={320} draw={(width) => survivalSvg({ kind: "survival", curves: curves as any }, { width }, PORTAL_STUDY_VIEW_KM)} deps={[curves]} />}
                density={exploreState.chartChecked("genomic|density")} pairs={exploreState.xyCharts} onRemovePair={exploreState.removeXyChart}
                onClearDensity={exploreState.clearDensitySelection} />
              {(explore.violinFacets || []).filter((f) => exploreState.violinCharts.some((p) => violinPairKey(p) === violinPairKey(f))).map((f) => (
                <ViolinCard key={violinPairKey(f)} facet={f} selected={(chartValues(parseDraft(), f.categorical) || []).map(String)}
                  nameOf={(a) => (explore.clinical || []).find((c: any) => c.attribute === a)?.displayName || a}
                  onToggle={(v) => exploreState.togglePieValue(f.categorical, v)} onRemove={() => exploreState.removeViolinChart(f)} />
              ))}
              <ClinicalFacets ctx={exploreCtx} />
              {/* Charted genes (added from "+ Add chart" > Gene status) — one tile per
                  gene per alteration type, the same tile shape a clinical attribute gets,
                  so a chart you configured actually reaches this grid rather than only
                  living inside the dialog that configured it. */}
              <GeneFacets ctx={exploreCtx} />
              <MutationTypeFacets ctx={exploreCtx} />
              <AssayFacets ctx={exploreCtx} />
              <AssayFreqTables ctx={exploreCtx} />
              <TreatmentTables ctx={exploreCtx} />
              <StudyBreakdown ctx={exploreCtx} />
              {exploreState.chartChecked("genomic|datatypes") && <DataTypes ctx={exploreCtx} />}
              <AlteredGenes ctx={exploreCtx} />
              <EventsAndCaseLists ctx={exploreCtx} />
            </div>
          </>}
          </div>
        </div>}

        {/* ================= Examples tab ================= */}
        {tab === "examples" && <ExamplesTab tag={exTag} onTag={setExTag} query={exQuery} onQuery={setExQuery} busy={busy}
          cohorts={{ examples: EXAMPLES, evals: exEvals, study, canSave: loggedIn, onPreview: (ex) => void previewExample(ex), onAnalyze: analyzeExampleCohort,
            onSave: (ex) => { if (canSave()) void saveExample(ex); } }}
          onRun={runDocExample} link={exampleLink} elsewhere={examplesUrl} elsewhereError={examplesUrlError} onError={setError} />}

        {/* ================= Analysis tab ================= */}
        {tab === "analysis" && <div className="ana-grid">
          <CohortColumn ctx={analysisCtx} />
          <DocDialog ctx={analysisCtx} />
          <ViewColumn ctx={analysisCtx} />
        </div>}
      </main>
      <AddCohortDialog target={chooser}
        analysis={Object.entries(doc.cohorts || {}).map(([name, def]) => ({ name, def, count: result?.cohorts[name]?.count ?? null,
          views: (doc.views || []).filter((v: any) => Array.isArray(v.cohorts) && v.cohorts.includes(name)).map((v: any) => viewTitle(v.kind)) }))}
        library={{
          saved: !customState.enabled ? "off" : !loggedIn ? "locked"
            : savedArtifacts.cohortsState.pending ? "loading" : savedArtifacts.cohortsState.error ? "error" : "ready",
          savedError: savedArtifacts.cohortsState.error,
          cohorts: Object.entries(saved).map(([name, x]) => ({ id: x.id, name, def: x.def, savedAt: x.savedAt })),
        }}
        onAdd={(name, def) => { if (chooser) addCohortToView(chooser, name, def); }}
        studies={analysisStudies()}
        storeLists={storeLists}
        onExplore={() => { if (!chooser) return; const t = chooser; setChooser(null); openAddCohort(t); }}
        onLogin={requestLogin}
        cells={cellExplorerFor(doc.study || study)}
        onClose={() => setChooser(null)} />
      {toast && <div className="toast" role="status"><button type="button" data-tip="dismiss" onClick={() => setToast(null)}>{toast}</button></div>}
      <CustomDataManager tab={exploreState.customTab} setTab={exploreState.setCustomTab} studies={exStudies} onChanged={() => fetchExplore()} />
      <CustomDataDialog focus={cdFocus} onClose={() => setCdFocus(null)}
        bindings={doc.uploads || []}
        onRepin={(as, version) => {
          const d = { ...doc, uploads: (doc.uploads || []).map((b) => b.as === as ? { ...b, version } : b) };
          docs.set(d);
        }}
        onManage={openCustomManager} />
    </>
  );
}

