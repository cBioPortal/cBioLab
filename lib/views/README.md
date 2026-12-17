# View kinds

What a kind is written as, and what table and patient views share. The diagram and the steps for adding
a kind are in [ARCHITECTURE.md](../../docs/ARCHITECTURE.md), "What a view kind is made of".

## A kind

**View kinds** — **each kind is a folder, `lib/views/<kind>/`, plus one page file,
`app/lab/kinds/<kind>.tsx`, and a line in each of four registries.** The folder holds `types.ts`
(the kind's spec and result fields: it adds its entry to `ViewSpecs`, `ViewResultFields` and
`ViewResultMain` in `lib/types.ts` by `declare module`), `run.ts` (the runner), `sql.ts` (its
queries; `test/boundary.test.ts` sweeps every kind's), `method.ts` (its method record, invariant
12), `figure.ts` (its SVG), `kind.ts` (its descriptor: figure, title, results text, help,
federation need, marks — `ViewKindDef` in `lib/views/kind-def.ts`) and `doc.ts` (its part of the DSL
reference: its row of the Views table, its agent-grammar entry, its phrase in MCP `run_analysis`'s
description and its own gallery examples, one marked as its view snapshot case —
`KindDoc` in `lib/views/kind-doc.ts`; never add a kind's text to `lib/dsl-reference.ts` itself). A kind with more to explain than that has a `README.md` in its folder; read it before
changing the kind, and write one rather than adding the kind's own story to this file or to ARCHITECTURE.md. The page file is its
`KindUi` (`app/lab/kinds/kind-ui.ts`): its add-view dialog entry, the category it is listed under
(`VIEW_CATEGORIES`, the dialog's sidebar; `app/lab/add-view-dialog.tsx`) and why it is disabled, the view a new
one starts from, how many cohorts it draws, and its card — the shared card
(`app/lab/kind-cards.tsx`) with its subtitle, controls and body, or a `Card` of its own. The
registries are `lib/views/index.ts` (runners), `lib/views/kinds.ts` (descriptors),
`lib/views/docs.ts` (DSL reference) and `app/lab/kinds/index.ts` (page files); each is typed by `ViewKind`, the `View` union's kinds, so
a kind missing from any of them does not compile, and everything else (`lib/view-svg.ts`,
`lib/result-text.ts`, `VIEW_HELP`, `viewNeed`, the add menu, the cards) reads them. A runner gets
the run's context (`ViewRun` in `lib/views/run.ts`: the document, evaluated cohorts, resolvers,
the view's cohorts and studies) and returns its result; `lib/views/shared.ts` holds what several
runners use (`overLimit`, `answering`, `refuse`, `askEachSite`). A result is a `ViewResult`, a
union over kinds: the common fields (`ViewResultCommon`) plus its kind's own, so checking `kind`
narrows it and reading another kind's field does not compile. A drawn result (no `error`, not
`empty`) carries its kind's main field (a runner's success path must fill it), and `isDrawn(v)` is
the check after which that field is read without `!`; a figure takes `DrawnResultOf<"<kind>">`. A
refusal or error for a kind known only at run time is `plainResult(kind, {…})`. Kinds registered
through `drawn()` have their figure drawn from the result and a throw reported as the view's
error. **Kinds never import each other:** a kind's files import only one another and the shared
modules (`lib/views/`: run, shared, rows, covariates, kind-def, text; `lib/figures/`;
`app/lab/kinds/`: kind-ui, parts) — `local/kind-boundary` in `eslint.config.mjs` enforces it, and
only the registries list every kind; what two kinds need moves into a shared module, listed there.

## View aggregates

**View aggregates** — most view kinds after the first few (`genome`, `pathways`, `enrichment`, …)
query through the resolvers' `viewAggregate`/`viewAggregateMany`/`viewMeta`, whose SQL lives in
**`lib/federation-views.ts`** (re-exported by `lib/federation.ts`, so the boundary suite sweeps
it). Every local participant has those methods, a remote peer does not, so such a view is not
drawn over a peer's studies (`lib/view-coverage.ts`, invariant 10 in CLAUDE.md).
Figures: **`lib/views/<kind>/figure.ts`**, drawn through the kind's descriptor (`kind.ts`, listed in
`lib/views/kinds.ts`) by **`lib/view-svg.ts`**; what several figures share is in `lib/figures/`; all
browser-safe, laid out with **`lib/chart/`** (see "Figures share one layout kit" in docs/UI.md); cards:
`app/lab/kinds/<kind>.tsx`.

## Table views

**Table views** (`table`, `mutations`, `sv`, `timeline`'s patient list, `alterations`' list and three tables, `datafiles`' case table and files, and any later view that lists rows) — **every one must
support the same five things: pagination, search over its text, a filter per column (text
conditions or a value list for text, a range for numbers), sorting, and a CSV download of every
row kept — plus choosing the columns shown.** Don't build these per view: a table supplies only a
`RowSource` (its `rows` CTE and how each column reads off it, beside the table, e.g.
`lib/mutation-table.ts`) and **`lib/table-query.ts`** does the rest in the database (validation,
search, filters, sort, page, counts, a column's values for its filter). The query
(`columns`/`search`/`filters`/`sort`, type `TableQuery`) is part of the view's spec — the page is
not. The rows name patients, so they run only through `PatientLevelResolver.rowsPage`/
`rowsCounts`/`rowsValues`/`rowsRank` (asserted in `test/boundary.test.ts`); `lib/views/rows.ts`'s
`runRows` groups parts per database and pages across them; with one database it asks for the page
beside the counts, and its counts can summarise columns over every row (`summarize`: a range or
the distinct values), which the mutations view's default columns read instead of a statement each. UI: **`app/_table/DataTable.tsx`**;
`POST /api/view-page` (a page, or a column's values) and `POST /api/table` (the CSV) serve every
table view. A view holding several tables (`alterations`, `datafiles`) names one with `table` in those
requests (`RunOpts.table`), and `pagedTable()` in `lib/views/rows.ts` picks it from the result.

## Patient views

**Patient views** — views that show one patient of a cohort at a time (`timeline`, `alterations`)
share a navigator, **`app/lab/patient-nav.tsx`** (‹ prev / next ›, the List/Search dialog, ← / →),
stepping by the result's `position` (`listPosition()` in `lib/views/rows.ts`). Their queries name a
patient, so they run only through `PatientLevelResolver`. Each has a `README.md` in its folder.
