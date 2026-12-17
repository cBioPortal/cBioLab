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
cBioPortal for comparison (`lib/legacy-link.ts`). One study chooser serves it, Explore's picker and
the Results page's "Modify query" (`app/_studies/study-chooser.tsx`: cancer types, search, the
data Filters, the deployment's quick select buttons (`lib/quick-select.ts`, cbioportal.org's by default), select all, rows with their quick-jump icons in `study-actions.tsx`),
and one gene editor serves every gene entry (`app/_genes/GeneQueryDialog.tsx`: `GeneQueryEditor`,
in the dialog or in place).
