# The oncoprint: from spec to figure

The modules behind the oncoprint, and the renderers that share its contract.

## The modules

**`lib/oncoprint.ts`** — spec → rows (ClickHouse fetch); **`lib/oncoprint-assemble.ts`** — rows →
render contract, pure (bitmask cells, NOT_PROFILED=-1, panel-aware denominators, staircase +
declarative `sort`, clinical tracks incl. numeric heat, `heatmap` molecular tracks incl. synthetic
`VAF`). `lib/oncoprint-local.ts` builds assembler input from Oncoprinter-style TSVs;
`lib/oncoprint-binary.ts` is the OPB1 wire format. Renderers are dumb and share
**`lib/oncoprint-style.ts`** (THE visual decisions: palette, glyph bands, mutation priority, legend,
`cellLayers`) and **`lib/oncoprint-lod.ts`** (level-of-detail bucketing): `lib/oncoprint-svg.ts`
(server SVG: web app, `/provenance`, CLI), `app/_oncoprint/` (browser canvas + the shared `OncoprintFigure`),
`python/cohortlab` (numpy/matplotlib,
reads the generated `style.json`; `npm run style:gen`, drift fails `npm test`).
`scripts/oncoprint-cli.ts` and `python -m cohortlab` wrap all of this for local tables, and
`/oncoprint-lab/import` does the same in the browser (`POST /api/oncoprint/local`).
`lib/oncoprint-cluster.ts` orders columns by a Ward dendrogram for the `cluster:<profile>`
sort key; `lib/oncoprint-detail.ts` answers one column at a time for tooltips. **`lib/view-svg.ts`** — the same contract for every other view kind: it draws
each kind's figure through its descriptor (`lib/views/kinds.ts`); used by the page (drawn in the browser) and by MCP `run_analysis`
for its figures (the oncoprint's image included).
