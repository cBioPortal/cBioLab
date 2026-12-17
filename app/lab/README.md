# The lab page

How the Explore, Analysis and Examples page is put together.

## The page and its hooks

**`app/lab/page.tsx`** — the app: Explore (study checkboxes + facets) / Analysis / Examples (from
the site header). Tabs move out into their own components as they are untangled
(`examples-tab.tsx`), and each view's card (`view-cards.tsx`: its kind's
own or the shared one, from `app/lab/kinds/`) reads the page through one `ViewCtx`; Explore's sections (study picker, bar,
add-chart dialog, facet cards) are `explore-sections.tsx`, reading Explore's state and actions
from `use-explore-state.ts` (the draft, the selection, add-cohort mode) through `ExploreCtx`; the
Analysis tab's cohort column, view column, document and genes dialogs are `analysis-sections.tsx`,
through one `AnalysisCtx`. The page itself holds only its own state and wires the rest: its
actions are hooks, called in dependency order — `use-tool-actions.ts` (what the AI tools do to
the document), `use-library.ts` (the Examples tab), `use-workspace.ts`,
`use-cohort-edits.ts`, `use-explore-state.ts`, `use-view-options.ts` (what building a view
offers), `use-view-edits.ts`; the AI tools' bridge is `useLabTools` in `agent-tools.ts`. A new
action goes in the hook for its kind, not in the page. State that must outlive a tab switch
lives in those hooks, not in the tabs, since a tab unmounts when left. Server state goes through React Query, as analyses do
(`use-analysis.ts`): saved cohorts and analyses are `use-saved.ts`, Explore's facets
`use-explore.ts` (keyed by everything that decides the answer, so a superseded request is
cancelled and can never land; `e2e-lab-races.cjs` holds requests to prove it).

## Cohorts on the analysis page

**Cohorts on the analysis page** — the page shows the document's cohort store as a summary
("Cohorts in this analysis": size, studies, which views draw each). Since DSL 2.5 a view without
a `cohorts` list is empty and the page shows it waiting for one; cohorts come in through a view's
"+ Add cohort" (`app/lab/add-cohort-dialog.tsx`: the analysis's own, the library, or Explore in
add mode, which returns the selection to that view).

## Requests

**Requests from the pages** go through **`app/lab/api.ts`** (`api.analysis`, `api.explore`,
`api.oncoprint`, …), never a bare `fetch`: each takes its endpoint's envelope type from
**`lib/api-schemas.ts`** and attaches the uploads its body uses (`withCustomData`). The routes
parse the same envelope (`parseBody`), so a change to either side is a type error in the other.
An envelope checks only the route's own parameters (which view, which page, which uploads) and
passes the document, definition or spec it carries to the engine — don't grow it into a second
schema of the DSL. A new endpoint the pages call gets an envelope and an `api` function. The one
exception is the sign-in and custom-data endpoints (`/api/auth*`, `/api/custom-data/*`): they
belong to `app/lab/custom-data-client.ts`, which owns that state and which `api.ts` itself
imports, so it calls them directly — through it, never from a component.

## Where the examples run

**Where the examples run** — the gallery examples are written for the public warehouse's studies
(and their counts are pinned to it), so an instance on another database sets `EXAMPLES_URL`
(`lib/site.ts`, a public environment variable) to a deployment that holds them. The Examples tab then says so, and Run opens a "you are leaving this
site" dialog and the example on that deployment, in a new tab; the assistant's
`analysis_load_example` returns that link instead of loading it. Unset, examples run in place.
