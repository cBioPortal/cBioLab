# Cell Explorer and single-cell summaries

Links to and from cell-explorer.cbioportal.org, and the datasets built from its data.

## Links

**Cell Explorer links** (`lib/cell-explorer.ts` browser-safe, `lib/cell-explorer-server.ts`,
`POST /api/cell-explorer`) — a cohort's patients opened as a donor filter on a study's
cell-explorer.cbioportal.org dataset (the cohort menu), and a Cell Explorer link or donor ids
back into a `patientList` cohort ("+ Add cohort" → From Cell Explorer). The study→dataset
registry is `CELL_EXPLORER_DATASETS`. Both directions name patients, so both answer only from a
patient-level instance. A link names only the donors Cell Explorer's catalog lists for the dataset.

## Summaries as custom datasets

**Single-cell summaries for any Cell Explorer dataset** — `scripts/gen-singlecell-summary.py`:
`propose <slug> <study>` drafts a config (patient and sample columns, the crosswalk to the study's
ids — direct or through a sample attribute — and candidate label and score columns, dropping columns
that never vary within a sample); `build <config>` writes per-patient and per-sample custom datasets
(label shares, mean scores). Reviewed configs live in `scripts/singlecell/`. Paper-specific design
(a sorting correction, site pooling, cut-offs) stays a dataset's own script, as SPECTRUM's does.
