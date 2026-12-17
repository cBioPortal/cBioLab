# Architecture

The map of the code: what each part does, where it lives, and the one place each rule is kept.
[`CLAUDE.md`](../CLAUDE.md) indexes it, and holds the invariants that outrank it.
How each part behaves is in the document its entry links to.

## The shape of the system

Every surface reads and writes the same document; the engine owns all semantics; the warehouse is
read-only, with the annotation stores in a database of their own and the licensed one behind its own table grant; what people
keep lives in a separate, writable Postgres; another instance is reached through the federation
API, never MCP; and the DSL's documentation, agent grammar and MCP self-description all render
from one source module.

```mermaid
flowchart TB
    subgraph SURFACES["Surfaces — all speak the same document"]
        UI["Web UI — app/<br/>home · Explore · Analysis · portal pages · saved work · campaigns · admin"]
        CHAT["Browser assistants — WebMCP, lib/webmcp.ts<br/>Claude in Chrome, or the app's chat sidebar /api/chat<br/>the page's tools only: read · edit · undo"]
        MCP["MCP clients — /api/mcp, mcp/tools.ts<br/>describe_dsl · run_analysis · render_oncoprint<br/>query_cohort · campaign_*"]
        LOCAL["Local tables — CLI, python/cohortlab<br/>oncoprints from Oncoprinter-style TSVs"]
    end

    DOC[["<b>Analysis document</b> (JSON)<br/>study, cohorts by name, views<br/>shareable / re-runnable as ?doc= links"]]

    UI <--> DOC
    CHAT <--> DOC
    MCP <--> DOC

    subgraph SERVER["Server — clients never send SQL"]
        ROUTES["API routes — app/api/<br/>envelopes in lib/api-schemas.ts"]
        CACHE["Result cache — lib/next-cache.ts<br/>keyed by data version + settings"]
        RA["runAnalysis — lib/analysis.ts<br/>cohorts per study · federation by SUMMING aggregates<br/>no dedup across studies, labeled"]
        COMP["Cohort compilers<br/>lib/cohort2.ts · lib/oql.ts · lib/compiler.ts<br/><i>loud rejection of anything unanswerable</i>"]
        VIEWS["View kinds — lib/views/&lt;kind&gt;/<br/>~50 runners: compare, survival, oncoprint, plot, timeline…<br/>each with its method record"]
        RES["Resolvers — lib/federation.ts<br/>PatientLevel · Aggregate · Remote<br/>the patient-data boundary is a missing method"]
    end

    DOC --> ROUTES
    ROUTES --> CACHE --> RA
    RA --> COMP
    RA --> VIEWS
    VIEWS --> RES
    COMP -- "compiled SQL" --> RES

    subgraph DATA["Warehouse — read-only, lib/ch.ts"]
        CH[("ClickHouse<br/>cBioPortal derived tables<br/>one or two databases")]
        OKB[("annotation DB · version-pinned<br/>oncokb (license = table GRANT)<br/>variant (public sources) · sync_run")]
    end
    SYNC["Annotation sync — offline, npm run annotate<br/>packages/annotation-sync/ · one file per source<br/>the only caller of annotation services"]
    SYNC -- "diff · batch · append at a release" --> OKB
    RES --> CH
    RES -- "DRIVER joins the pin" --> OKB

    PEER["Peer cbio-lab instance<br/>/api/federation/v1/&lt;op&gt;<br/>lib/federation-api.ts · client lib/federation-remote.ts<br/>aggregates always; patient rows only where both sides allow"]
    RES <-- "HTTP, named ops — never SQL" --> PEER

    subgraph STORE["Writable store — Postgres, lib/db.ts"]
        PG[("saved cohorts + analyses · custom data<br/>stored id sets · campaigns · users + groups<br/>settings · migrations db/migrations/")]
    end
    ROUTES <--> PG
    AUTH["Sign-in — lib/auth.ts · lib/oidc.ts<br/>sharing rules — lib/access.ts"]
    AUTH --- PG

    subgraph OUT["Outputs — renderers hold zero data logic"]
        SVG["server SVG → PNG<br/>MCP, /provenance, CLI"]
        CANVAS["browser figures<br/>same SVG drawers + oncoprint canvas"]
        PY["matplotlib<br/>python/cohortlab, reads style.json"]
        PROV["Provenance + method<br/>readback · compiled SQL · sources · notebook"]
    end
    VIEWS --> SVG
    VIEWS --> CANVAS
    LOCAL --> PY
    RA --> PROV
    PROV -. "one click back to" .-> UI

    REF["lib/dsl-reference.ts<br/><b>single source of DSL truth</b>"]
    REF -- "generates docs/dsl.md<br/>(examples CI-executed)" --> DOCS["docs/dsl.md · Examples tab"]
    REF -- "grammar" --> CHAT
    REF -- "describe_dsl" --> MCP
```

## How a request is processed

An analysis request, from the page to the SQL and back to each view's card and figure: where
cohort SQL is compiled (`lib/cohort2.ts`), where each view's queries are built (its `sql.ts`, or
`lib/federation.ts` / `lib/federation-views.ts`), and where JSX and figures come from (`app/lab/`
for JSX; each kind's `figure.ts` for an SVG string).

![How an analysis request is processed](diagrams/analysis-request.png)

The oncoprint takes a second request: the analysis run returns only its spec, and the card fetches
the contract from `/api/oncoprint` as binary and draws it on a canvas.

![How an oncoprint is drawn on the analysis page](diagrams/oncoprint-request.png)

## What a view kind is made of

The files a kind is written as, the four registries that list it, the shared code that reads them,
and the checks that fail when a piece is missing. [`lib/views/README.md`](../lib/views/README.md) says
the same in prose.

![What a view kind is made of](diagrams/view-kind.png)

Adding a kind, beyond its folder and page file: a line in each registry; a case in
`test/boundary.test.ts`'s `BUILDERS` for each builder in its `sql.ts`; a gallery example marked
`snapshot` with its answers recorded (`RECORD_SNAPSHOTS=1`); `test/snapshots/kinds.json` updated
(`UPDATE_SNAPSHOTS=1 node --test test/view-kinds.test.ts`); `npm run docs:gen`, then
`npm run docs:counts` for its examples; and, when its method script reads a file, that file rebuilt
in `lib/method-data.ts`. No gallery tag may be a kind's name. `lib/views/diffexpr/` has every piece,
so it is a good kind to read first.

The diagrams are drawn from HTML in `docs/diagrams/`: edit the HTML, run
`node scripts/render-diagrams.cjs`, and commit both. `test/diagrams.test.ts` fails when a diagram
names a path or a name the code no longer has, and when the view-kind diagram's files or registries
no longer match the kind folders and the maps keyed by `ViewKind`.

## The parts

**What an entry here says:** what the part is responsible for, where it lives, what it may and may not
depend on, and the rule it is the one place for — in a few lines. How a feature behaves, its controls,
wording, limits and settings go in the document the entry points to, or in a `README.md` beside the
code. A change that alters only what a reader of the page sees does not touch this file.

### The engine

- **Cohort compilers** — `lib/cohort2.ts` compiles a cohort definition to SQL; `lib/oql.ts` is its OQL
  subset, whose `DRIVER` joins the version-pinned OncoKB store; `lib/compiler.ts` is the timeline
  sub-DSL, with the observability and prior-treatment guards.
- **`lib/analysis.ts`** — `runAnalysis(doc)` evaluates the cohorts per study, federates by
  study-qualified ids, and hands each view to its kind's runner.
- **The document** ([DOCUMENT.md](DOCUMENT.md)) — each step that prepares a document has one home:
  `lib/params.ts` substitutes template parameters, `lib/doc-version.ts` upgrades an older document,
  `lib/cohort-partitions.ts` expands a cohort's splits into ordinary child cohorts
  (`lib/partition-arms.ts` is the browser-safe half).
- **Shared definitions** — `lib/event-names.ts` is the only place timeline event names are normalized,
  and `lib/treatment-lines.ts` the only definition of a treatment line. Don't fork either.
- **`lib/explore.ts`** — faceted study exploration, single and federated.
- **`lib/dsl-reference.ts`** — the single source of the DSL's documentation, agent grammar and MCP
  self-description; each kind's part comes from its own `doc.ts`.
- **The result cache** ([CACHE.md](CACHE.md)) — `lib/next-cache.ts`. Analyses, oncoprint contracts,
  Explore and the study lists are read through `throughCache`, from every surface. Only a returned value
  is stored, and a cached function's arguments are its key.
- **Method records and provenance** ([PROVENANCE.md](PROVENANCE.md)) — `lib/method.ts` records how a
  view's numbers were computed, with a script that recomputes them; `lib/provenance.ts` lists each
  result's sources. `lib/build-info.ts` names the build.

### Views and figures

- **View kinds** ([lib/views/README.md](../lib/views/README.md)) — a kind is a folder
  `lib/views/<kind>/`, a page file `app/lab/kinds/<kind>.tsx`, and a line in each of four registries;
  everything else reads the registries. **Kinds never import each other** (`local/kind-boundary`): what
  two need moves into a shared module. A kind with more to explain has a `README.md` in its folder.
- **View aggregates** — `lib/federation-views.ts` holds the SQL behind the resolvers' `viewAggregate`
  and `viewMeta`. Remote peers lack those methods, so such a view is not drawn over a peer's studies
  (`lib/view-coverage.ts`).
- **Table views** — a view that lists rows supplies only a `RowSource`; `lib/table-query.ts` does
  search, filters, sorting, paging and the CSV in the database, and `app/_table/DataTable.tsx` draws it.
- **Patient views** — share the navigator `app/lab/patient-nav.tsx`. Their queries name a patient, so
  they run only through `PatientLevelResolver`.
- **Figures** — `lib/view-svg.ts` draws every kind through its descriptor, for the page and for MCP
  alike; shared drawing is in `lib/figures/`, and layout in `lib/chart/` ([UI.md](UI.md)).
- **The oncoprint** ([ONCOPRINT.md](ONCOPRINT.md)) — `lib/oncoprint.ts` fetches the rows,
  `lib/oncoprint-assemble.ts` turns them into the render contract, pure. The renderers (server SVG,
  browser canvas, Python) hold no data logic and take every visual decision from
  `lib/oncoprint-style.ts`.

### Data sources

- **Resolvers** ([DATA-BOUNDARY.md](DATA-BOUNDARY.md)) — `lib/federation.ts`. What a participant may
  answer is which methods its resolver has. `lib/ch.ts` is the app's only way to ClickHouse.
- **Federation** — `lib/federation-api.ts` answers peers at `/api/federation/v1/<op>` and
  `lib/federation-remote.ts` is its client; it is never served over MCP. Patient-level rows cross only
  for the studies and kinds both sides' rules allow (`lib/disclosure.ts`).
- **Annotation stores** ([ANNOTATION.md](ANNOTATION.md)) — the app never calls an annotation service:
  `packages/annotation-sync/` fills version-pinned stores offline, and `lib/annotation.ts` reads them at
  a pin.
- **Custom data** ([STORE.md](STORE.md)) — `lib/custom-data.ts` merges uploads into the clinical tables
  for one request. **Every read of `clinical_data_derived` or `clinical_attribute_meta` goes through its
  `clinicalTable` / `clinicalMetaTable`**; a reader that names the table silently ignores uploads.
- **Packages** ([packages/README.md](../packages/README.md)) — the importer, the annotation sync and
  their ClickHouse client. The app never imports the sync, and the importer only for local mode's import
  page ([LOCAL.md](LOCAL.md)); `test/boundary.test.ts` holds both.
- **Cell Explorer** ([CELL-EXPLORER.md](CELL-EXPLORER.md)) — `lib/cell-explorer.ts` and its server half
  link cohorts to single-cell datasets and back. Both directions name patients, so only a patient-level
  instance answers.

### What people keep

- **The writable store** ([STORE.md](STORE.md)) — `lib/db.ts` is the only Postgres client;
  `lib/migrate.ts` applies `db/migrations/`. The app connects as a role granted only what it does.
- **People and sharing** ([STORE.md](STORE.md)) — `lib/auth.ts` and `lib/oidc.ts` sign people in,
  `lib/users.ts` and `lib/groups.ts` hold them. **`lib/access.ts` is the one place the sharing rules
  live**; both stores call it, never a rule of their own.
- **Stored id lists and links** ([LINKS.md](LINKS.md)) — `lib/id-set-store.ts` and `lib/link-store.ts`
  are the only modules touching their tables. Both are read by id by anyone holding it, and their
  contents never change.
- **Settings** — `lib/settings.ts` lets an administrator override federation settings at run time, so
  federation code reads them through `setting(name)`, never `process.env`. A setting reaches the browser
  only through `lib/public-env.ts` ([ENVIRONMENT.md](ENVIRONMENT.md)).
- **Hypothesis campaigns** ([CAMPAIGNS.md](CAMPAIGNS.md)) — `lib/hypothesis.ts` is the pure logic and
  `lib/campaign.ts` the ledger and procedure. The engine never calls a model, and a locked campaign is
  immutable in the database.

### The pages

- **The lab** ([app/lab/README.md](../app/lab/README.md)) — `app/lab/page.tsx` holds its own state and
  wires the rest; each group of actions is a hook, and `app/lab/doc-store.ts` is the one way to change
  the document.
- **Requests** — pages call the server through `app/lab/api.ts`, never a bare `fetch`; page and route
  share the envelope in `lib/api-schemas.ts`. Sign-in and custom data go through
  `app/lab/custom-data-client.ts`, which `api.ts` itself imports.
- **A page's address** ([LINKS.md](LINKS.md)) — read through `linkParams()` and written through
  `writeSearch()` (`app/_links/`), never `location.search` or `history` directly; `lib/url-json.ts` is
  how JSON is written in a URL.
- **The homepage** ([app/_home/README.md](../app/_home/README.md)) — `app/_home/`. Its study chooser
  (`app/_studies/study-chooser.tsx`) and gene editor (`app/_genes/GeneQueryDialog.tsx`) are the only
  ones; Explore and the Results page use them too.
- **The portal pages** — `app/portal/`. Their views are rebuilt from the query; the URL carries only how
  they differ from the defaults (`page-changes.ts`).
- **The saved-work manager** ([app/_saved/README.md](../app/_saved/README.md)) — `app/_saved/`, the only
  place saved things are listed and managed, opened over any page.

### Agents

- **WebMCP** ([app/_agent/README.md](../app/_agent/README.md)) — `lib/webmcp.ts` publishes each page's
  tools to an assistant in the browser. An edit reaches the page only if the engine accepts it.
- **The chat sidebar** — `app/_agent/ChatSidebar.tsx` and `/api/chat`: the app's only model call, and
  just another WebMCP client. Never give it a private way in.
- **`mcp/tools.ts`** — the MCP registry. Its oncoprints are images of the server SVG, not a third
  renderer.
