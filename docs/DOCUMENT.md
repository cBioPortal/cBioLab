# The document: parameters, splits, versions and shared definitions

How the engine reads the parts of an Analysis document that are not views. The language itself is
[dsl.md](dsl.md); what its words mean is [DOMAIN.md](DOMAIN.md).

## Cohort clauses

`lib/cohort2.ts` compiles `{all:[clause]}`, where a clause is a leaf, `{any:[leaf]}` or `{not:…}` of
either. The leaf kinds (the `Leaf` union in `lib/types.ts`) are `oql`, `clinical`, `event` (the v1
timeline sub-DSL, `lib/compiler.ts`), `treatment`, `derived`, `profiled`, `sampleList`, `patientList`,
`caseList`, `genomicData`, `genericAssay`, `proteinPosition`, `upload` and `split`, plus the deprecated
`alteration`, which becomes OQL.

## Template parameters

**`lib/params.ts`** — template parameters. A value that is EXACTLY `"$name"` is replaced by
`doc.params.name`; no interpolation, no expressions, no chaining, keys never substituted. The
resolved document is an ordinary one, so everything downstream stays as strictly typed as
before (`AnalysisDoc` = resolved, `TemplateDoc` = as authored). `runAnalysis` is the boundary.
Also `parameterize()`, the one-click lift of study + a shared gene list.

## Splits

**Splits** (`cohorts[name].splits`, and `arms[i].splits` to nest) — a cohort divided into child
cohorts that are disjoint and add up to it, for comparison. Stored as a tree on the cohort; the
engine and page work on a flat form keyed `"<cohort> / <split>"` (`flattenSplits` /
`unflattenSplits` / `editSplits` in **`lib/partition-arms.ts`**, browser-safe, which also builds
and edits arms and holds the value-ranking rule shared with `splitBy`). **`lib/cohort-partitions.ts`**
expands each split into ordinary child cohorts (`"<cohort> / <split> / <arm>"`, each `extends` its
parent) before `extends` resolves: arms are a first-match-wins decision chain, and an arm's condition
must be decidable first (OQL → profiled for that gene and type, panel-aware; clinical → a value is
recorded), else the patient goes to a named "Not profiled" / "No … recorded" child, never to
wild-type or Other. `runAnalysis` counts every child and reports `result.splits[...].conserved`; a
view's `cohorts` chooses what it draws (`expandSplits`): a cohort's name is the whole cohort, a
split's name its arms, an arm's name that arm. `proposePartition`
(`POST /api/partition`) writes arms from the data as explicit clauses, so the document alone decides
the children. UI: `app/lab/partitions.tsx`, the cohort card's menu, Explore charts' menus.

## Document versions

**Document versions** — **`lib/doc-version.ts`** is THE place an older document is brought up to
date. Documents carry `"dsl": DOC_VERSION`; one with an older version (or none) is upgraded where it
enters — the page on `run()`, the engine in `runAnalysis` — and `result.upgraded` / the page's note
say what changed; one for a NEWER version is refused, because an older engine would silently ignore
what it does not know. A change to the document's shape, or to what an unchanged document means,
bumps DOC_VERSION and adds an upgrade step there; never re-interpret an old shape anywhere else.

## Event names

**`lib/event-names.ts`** — **THE only place timeline event names are normalized.** Case-fold and
trim, nothing else; measured to be complete for event types and attribute keys (zero residual
collisions). Folds are disclosed in the caveat, never silent. Do not fork it. Every timeline
match in SQL — event type, attribute key, attribute value — goes through its `foldedEqualsSql` /
`foldedInSql`, which fold column and literal with the same SQL function.

## Treatment lines

**`lib/treatment-lines.ts`** — **THE definition of a treatment line**, shared by the `sequence`
view, the DSL's "Treatment line (derived)" (and MCP `derive_treatment_lines`) and the `lines`
derived metric: systemic-therapy records (class = SUBTYPE, else TREATMENT_TYPE, on
`SYSTEMIC_LINE_CLASSES`) grouped by the gap rule. Never build lines anywhere else;
`test/treatment-lines.test.ts` asserts every caller's line-building SQL is identical.
