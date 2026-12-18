# The homepage

What the homepage offers and the components it shares.

## Choosing studies and querying

**The homepage (`/`, `app/_home/`)** — cBioPortal's, in its words and with its sample counts
(`lib/study-selection-stats.ts`): choose studies, then **Query By Gene** (the gene query dialog,
whose Submit Query opens the Results page) OR **Explore Selected Studies** (the lab's Explore,
`/lab?tab=explore&study=a,b`). Its gene box refuses Submit in the portal's words (`lib/gene-validation.ts`:
invalid symbols, invalid OQL, an empty box), and each line of its check pane fixes its own symbols
in a click (a symbol not found removed, an alias or an ambiguous one replaced by the symbol picked), and one study's
OQL naming data the study lacks is refused in the portal's words (`resolveQuery`). The pages it
opens are cBioLab's; their "Open in cBioPortal" button opens the same query and tab on today's
cBioPortal for comparison (`lib/legacy-link.ts`). The homepage takes the query cBioPortal's Study
View hands over in localStorage (`legacyStudySubmission`, read once and removed: its studies added to
the selection, its filtered samples the form's user-defined case list; `lib/legacy-submission.ts`),
for a deployment that serves both on one domain. It wears the portal's frame (`lib/portal-frame.ts`,
`app/_home/portal-frame.tsx`): a `HOMEPAGE_BLURB` and, on cbioportal.org, its AACR GENIE notice, in
one column (no Example Queries). Every page wears cBioPortal's header (`app/_ui/site-header.tsx`):
its logo and links on the portal at `PORTAL_URL`. Only with labs on do its light/dark switch, Copy link,
a local instance's "import data" and the sign-in show, and cBioLab's own pages and tools (Saved work,
Clear cache) join it on a line of their own (`lib/labs.ts`: `?labs=on`, kept in the browser's
localStorage, `?labs=off` to undo); `?saved=` opens the saved-work manager either way. The homepage
also wears the portal's look (`data-look="portal"` on `<html>` while it shows; the
`:root[data-look=portal]` block at the end of `app/globals.css`: Helvetica Neue, `#3786c2`, white,
the light blue cancer type list), each colour a `light-dark()` pair so the page still goes dark.
One study chooser serves it, Explore's picker and
the Results page's "Modify query" (`app/_studies/study-chooser.tsx`: cancer types, search, the
data Filters — on the homepage the portal's "Data type" filter in their place, its counts each
study's sample lists as cBioPortal's backend counts them (`lib/study-list.ts` `dataTypesSql`,
`lib/data-type-filter.ts`) — the deployment's quick select buttons (`lib/quick-select.ts`, cbioportal.org's by default), select all, rows with their quick-jump icons in `study-actions.tsx`;
on the homepage every row is drawn in one plain list (no priority groups or cancer type headings:
the #518 design review), the count under the list opens the selected studies
alone, and a row's icons are the portal's (`PortalRowActions`): its description, PubMed and its
summary, which is the lab's Explore of that study; every chooser's search reads cBioPortal's syntax — words that must all match,
`or`, `-word`, `"phrases"` — over each study's name, id and description, and its cancer type
(`lib/study-search.ts`), with the portal's example queries beside it on the homepage),
and one gene editor serves every gene entry (`app/_genes/GeneQueryDialog.tsx`: `GeneQueryEditor`,
in the dialog or in place).
