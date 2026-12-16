# The homepage

What the homepage offers and the components it shares.

## Choosing studies and querying

**The homepage (`/`, `app/_home/`)** — cBioPortal's: choose studies, then **Explore selected
studies** (the lab's Explore, `/lab?tab=explore&study=a,b`) or **Query by gene** (the gene query
dialog, whose Submit opens the Results page). One study chooser serves it, Explore's picker and
the Results page's "Modify query" (`app/_studies/study-chooser.tsx`: cancer types, search, the
data Filters, quick select, select all, rows with their quick-jump icons in `study-actions.tsx`),
and one gene editor serves every gene entry (`app/_genes/GeneQueryDialog.tsx`: `GeneQueryEditor`,
in the dialog or in place).
