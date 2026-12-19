# Testing

What each suite checks, how to run it, and how the gate and CI put them together.
[`CLAUDE.md`](../CLAUDE.md) holds the rules; this is the detail behind them.

## While iterating

- **`npm test`** — unit suites, no database needed (the patient-data boundary, the stats used by
  federated views, cohort-definition semantics, clinical-course semantics, and the SVG figure
  renderers, plots, gene tracks, template parameters, the panel-aware denominator, and the
  property tests of `test/properties.test.ts`).
- **`npm run test:db`** (~15 s, in `scripts/gate.sh`) runs the stores' Postgres SQL,
  `db/migrations`, their runner and their triggers on an in-process Postgres (PGlite,
  `test/postgres.db-test.ts`), and the stored-id-set request boundary on it
  (`test/request-boundary.db-test.ts`: reading a request's sets, saving a pasted list, locking
  cohorts, against a stand-in warehouse that records which instance each statement and id table
  went to). A store promise belongs in `test/support/store-contracts.ts`, which runs there and on
  `lib/db.ts`'s own fallback. Stored links and id lists: [LINKS.md](LINKS.md), "Testing it" — which
  layer each suite covers, and the e2e helpers (`linkMax`, `holdLinks`, `failStore`) that steer a
  page's links without touching the server.
- **`npm run test:python`** — the Python port's suite (below).
- **`npx eslint <files you touched>`** — the full `npm run lint` takes ~2 min.
- `npm run report:coverage && npm run check:coverage` — the unit suites' coverage and its rules (below).
- **`E2E_PORT=<your next dev port> E2E_ONLY=<areas> node e2e.cjs`** — only the e2e areas you are
  working on (file names in `test/e2e/`, e.g. `view-kinds,riskmodel`), against your running `next dev`.
  The whole suite runs in the gate.

## Writing the tests for a change

The gates below can tell that code ran, not that anything checked what it computed: a line a test
merely passes through counts as covered, and SQL counts as covered when a test matches its text.
A portal comparison over real data agrees on the cases the data happens to hold, which are
ordinarily the common ones. So the tests for a change that computes something a reader sees are
written this way.

1. **The spec is a table, written before the code.** For a parity change, read the legacy
   function itself (cbioportal-frontend, oncoprintjs, the backend), not a summary of it, and list
   each of its branches as input → expected output, citing the source line. Add the inputs that
   find edges: none, one, all equal, mixed types, missing, unparseable, ties, the limits. For a
   change of cBioLab's own, the table states the rule the same way. The table goes in the PR
   description, so a reviewer checks it against the source rather than against the code.
2. **The tests come from the table, and fail first.** Each row is a test, run against the code
   before the change and seen to fail where the behaviour changes. A test derived from the
   implementation checks the implementation against itself.
3. **The tests are written without the implementation in view.** When an agent writes the code, a
   separate agent writes the tests from the table and the legacy source alone, so the tests do not
   inherit the code's assumptions.
4. **The data is asked what it holds.** For each rule, query the warehouse for the value shapes
   that actually occur (non-numbers in a NUMBER attribute, an attribute typed differently across
   studies, a patient with dozens of samples) and add a row for each shape the table lacks.
5. **What computes is run, and a planted bug proves the test.** Logic in SQL is run against the
   fixture study ([below](#the-second-database-is-a-committed-fixture-study)), never only matched
   as text, as `check:values` and `check:genefacets` run theirs. Each new rule gets planted bugs in
   a new file of its own, `scripts/mutants/<area>/<feature>.ts` (so two pull requests never append
   to the same list) that some check must catch; one that survives means the tests are
   not testing the rule.

## Coverage rules — new code is tested

CI's `coverage` job runs `npm run report:coverage` (node's coverage of `npm test`) and then
`npm run check:coverage` (`scripts/check-coverage.ts`), which fails on any of:

- **Changed lines poorly covered.** Of a PR's changed lines in `lib/` and `mcp/` (against
  `COVERAGE_BASE`, default `origin/master`; a kind's `doc.ts` is left out), at least 80% of the
  executable ones and 70% of the branches on them must run under `npm test`. A patch with fewer than
  10 of either is not held to a percentage. Lines is the stricter column here: V8 reports no branches
  inside a function that never ran, so the branch figure only speaks for code that did.
- **A new file in `lib/` or `mcp/` that no unit test loads.** Node leaves such a file out of its
  totals altogether. A file of types only never runs and is left out.
- **An area below its floor.** `test/fixtures/coverage-floor.json` holds each area's branch and
  function coverage; falling more than a quarter point below fails. When coverage rises, raise the
  floors with `UPDATE_COVERAGE_FLOOR=1 npm run check:coverage` and commit the file; lowering one is a
  decision a reviewer sees in the diff.

Code a unit test cannot reach (a ClickHouse write, a network call) is better given a seam a test
can drive than an exemption. Where it truly cannot, mark it with node's own comments,
`/* node:coverage ignore next <n> */` or a `/* node:coverage disable */` … `/* node:coverage enable */`
pair, so the exemption is in the code a reviewer reads.

## Every settled view kind is drawn by a browser check

A view kind is in some e2e area's `covers` export (`test/e2e/*.cjs`) unless it says why not: a
`preview` kind, or a provisional one whose `kind.ts` gives an `e2ePending` reason (the new kinds
whose design may still change). `test/e2e-coverage.test.ts` (in `npm test`) fails on a kind that is
neither covered nor exempt, and on one that is both. `test/e2e/view-kinds.cjs` draws each kind it
covers from its gallery snapshot example and requires every card drawn, with no error and no JS
error; an area that checks a kind more closely (`riskmodel.cjs`, the oncoprint in
`analysis-page.cjs`) covers it instead. Promoting a kind removes its exemption and adds it to a
`covers` list in the same change.

## View snapshots — every view kind's output is pinned

The view snapshot tests (`test/view-snapshots*.test.ts`, four parallel shards of
`test/support/view-snapshots.ts`; in `npm test`, no database) run one gallery example per kind
through the whole engine against warehouse answers recorded in `test/snapshots/answers/`, and
compare its compiled SQL and queries, computed result, figure and results text with
`test/snapshots/<kind>.{sql,json,svg,txt}`. A diff there is a change to review, not noise:
`UPDATE_SNAPSHOTS=1` accepts output changes, and a changed query needs
`RECORD_SNAPSHOTS=1 node --env-file=.env.local --test test/view-snapshots*.test.ts` (public
warehouse only; the answers hold public studies' patient-level rows). Calls to outside services
(Genome Nexus and UniProt, for the lollipop's transcript, domains and entry name) are replayed too,
from `test/snapshots/answers/_external-http.json`, so a case never depends on whether a service
answered in time; one with no recorded answer fails the case, and
`RECORD_HTTP=1 node --test --test-concurrency=1 test/view-snapshots*.test.ts` records just those.

The cases are the gallery examples marked `snapshot: "<name>"`: a new view kind marks its smallest
example in its `lib/views/<kind>/doc.ts` (a check fails until it does). Each case also runs with its answers
delivered in reverse, and must not change: a runner combines what it asked for after every answer
is in, in the view's order (`askEachSite` in `lib/views/shared.ts`), never inside the callback as
each one lands.

## Documented examples are executed and their counts pinned

`npm run docs:check` (a stage of `scripts/gate.sh`) notes drift between `lib/dsl-reference.ts`
and `docs/dsl.md` (pull requests don't commit `docs/dsl.md`; it is regenerated on master after
merges), and EXECUTES every documented example against the live compiler. **Every
example's cohort counts are pinned** in `test/fixtures/example-counts.json` and asserted by the
same gate, so "it still runs" is not mistaken for "it still gives the same answer". A renamed
cohort, a moved number and a pin left behind by a deleted example all fail. After an intentional
change (or a warehouse reload, or a new OncoKB pin) review what moved and re-pin with
`npm run docs:counts`.

## Method records are re-run

`npm run check:methods` (a stage of `scripts/gate.sh`, which runs it with `docs:check` off one run
of the examples: `npm run check:examples`) runs every gallery example's method script and fails on
any number the script does not reproduce, and on any view without a record that is not on its
named exempt list; it was mutation-checked to catch a real drift. The statistics themselves are
pinned against lifelines/statsmodels/scipy/gseapy by `test/*-golden.test.ts` (fixtures from
`python/golden/`, regenerated with `uv run`).

## The Python port is held to the TypeScript

The Python port is pinned by conformance tests (contract JSON, bucket codes) and golden snapshots
(`test/fixtures/oncoprint/golden.svg`, `golden-raster.npz`; `UPDATE_GOLDEN=1` to accept an
intentional change). These are real cross-language checks — `python/tests/test_cohortlab.py`'s
`Conformance` and `LevelOfDetailConformance` classes shell out to `node scripts/oncoprint-cli.ts`
and diff its output against the Python port — and `scripts/gate.sh` runs the whole Python suite
(bootstrapping `python/.venv` on first run), so a TS-only change to the assembler, LOD or binary
format fails the gate if the port drifts. The conformance tests assert `node` is on `PATH` rather
than skipping when it isn't — a missing dependency must fail loud, not silently pass.

## Browser checks (e2e)

`node e2e.cjs` — the browser checks (Playwright) against a running server. They live by area in
`test/e2e/` (one file per area, run in the order `e2e.cjs` lists); a new check goes in its area's
file. The checks that need no server (`check:examples`, `check:denominators`,
`check:genefacets`, `check:mutationtypes`, `check:treatments`, `check:values`, `check:splitby-perf`, and `scripts/check-violin.ts`, run directly) are stages of
`scripts/gate.sh` of their own, and the boundary suite is in `npm test`.

**What e2e actually proves.** It drives a local `npx next start` against the **built working
tree** — the last build — not against a commit and not against production. So: rebuild before
running it, and if the tree is dirty you are testing uncommitted code. It needs live ClickHouse
credentials for the warehouse from `.env.local`; CI writes that file from repository secrets. The
second database it reads is the fixture study (below), never a warehouse. The e2e scripts get
their browser from `e2e-browser.cjs` (Playwright is a devDependency; `CHROME_PATH` overrides the
Chromium it launches).

## The second database is a committed fixture study

Every check that reads a second database (connection b, `CLICKHOUSE2_*`) reads
**`test/fixtures/peer-study/`**, a small synthetic study (`cbiolab_peer_fixture`: 53 patients, 59
samples, patient ids `FX-P01`…`FX-P53`) in cBioPortal's study-folder format, built to hold what those
checks assert rather than whatever a real warehouse happens to contain:

- **KRAS-mutant patients** (`FX-P01`–`FX-P20`): the federation check's cohort is `KRAS: MUT` across
  msk_chord_2024 and the peer.
- **`FX-P10`, the patient the federation check opens**: mid-list (so prev / next both step to peer
  patients), a dozen mutations with allele counts (so its table sorts by VAF and pages), timeline events.
- **Timelines** (treatment and specimen events) for every patient but the structural-variant ones (`FX-P45`–`FX-P53`), and TP53-mutant and wild-type
  patients both, for the timeline, plot and oncoprint checks.
- **Two gene panels**: `FX-P31`–`FX-P40` are on `PEERFIX_NO_EGFR`, and `FX-P33`, `FX-P35`, `FX-P37` are
  EGFR-mutant there — mutated on no panel covering the gene, the case `check:genefacets` exists for, and the panels `check:gene-panels` lists in the gene tables' Freq tooltip.
  `FX-P02` is FAT1-amplified in one sample and FAT1-deleted in the other, its other case.
- **`DEAD` spelled `False`/`FALSE` and `True`/`TRUE`**, for `check:values`.
- **Two samples each for `FX-P01`–`FX-P04`**, whose values agree (`CANCER_TYPE`), differ
  (`SAMPLE_TYPE`), differ as numbers (`MUTATION_COUNT`, `FRACTION_GENOME_ALTERED`), look like
  numbers in a STRING attribute (`TUMOR_GRADE` 1 and 2), are not wholly numbers in a NUMBER one
  (`KI67_INDEX` `>90`, `high`; `PARSE_PROBE` `12abc`, `0x10`, `1,5`, `1e3`), differ only in case or
  spaces (`SITE_LABEL`) or are BOOLEAN (`FLAG_BOOL`), with patient-level `PATIENT_SCORE` and
  `PATIENT_FLAG`, for `check:oncoprint-values`: an oncoprint patient column's value.
- **Single-base substitutions of every kind** on `FX-P21`–`FX-P30` (both strands of each class, a
  second row at one locus, a DNP and an insertion, a lowercase allele, germline and UNCALLED rows,
  ref = alt), each on a gene the patient already had mutated, for `check:oncoprint-spectrum`.
- **A case list of three samples** (`cbiolab_peer_fixture_subset`: both samples of `FX-P01` and one of `FX-P02`) beside the importer's standard lists, which hold every sample, for `check:case-lists`: a list counted in samples, not patients, and one a filter can empty.
  The same lists and the treatment timeline are what `check:data-types` counts: the query page's Data type filter reads Mutations and CNA from the `_sequenced` and `_cna` lists (not `_cnaseq`), nothing for the data the fixture lacks, and Treatment as the patients with a Treatment event.
- **OncoKB calls** for its variants (`test/fixtures/peer-oncokb.tsv`, a hand-written subset of
  OncoKB's public calls; some variants are left unannotated). A peer annotates with its caller's pin,
  so they are stored under the version the app pins (`ONCOKB_PIN`, else the warehouse's latest) and
  under `fixture`.
- **OncoKB by tumour type** on `FX-P41`–`FX-P44` (EGFR rows), for `check:oncokb-tumor-type`: a sample
  with both cancer-type values blank (the portal's sample with no cancer type data: the study's type),
  one with `CANCER_TYPE` only, a patient whose two samples differ in detailed type, and on `FX-P44`
  germline rows spelled three ways, a `Fusion` row, a row with no protein change (`MUTATED`) and one
  with `Mutation_Status` `NA`. Their calls are `test/fixtures/peer-oncokb-tumor-type.tsv`, synthetic
  levels chosen so each tumour type's row is told apart from the gene-level call; a row with an
  `oncokb_version` of its own is stored under that release alone.
- **OncoKB for structural variants** on `FX-P45`–`FX-P53` (`data_sv.txt`, the study's only SV
  profile), for `check:oncokb-sv`: one SV per row of the case table — both genes (EML4-ALK, also on
  the tumour-type shapes above: a detailed type, both cancer-type values blank, `CANCER_TYPE` only,
  and a patient whose two samples differ), site1 = site2, one gene with a class OncoKB types and with
  `DEL`, `Deletion` and `NA`, a partner OncoKB curates and a pair it does not, a pair with no stored
  row (the gene-level `Fusion` fallback) and one whose pair row says Unknown against a partner's
  Oncogenic. Their calls are `test/fixtures/peer-oncokb-sv.tsv` (synthetic levels, keyed by site1 and
  site2 Entrez id, OncoKB SV type and tumour type) plus `SV`/`Fusion` rows in `peer-oncokb.tsv`; a
  row with an `oncokb_version` is stored under that release alone. These samples are on every
  profile (matrix `PEERFIX_FULL`, and `WGS` for SVs on all samples) with no mutations or copy-number
  changes, so the mutation-count and profiled tracks read as before; they have no timeline events.
  Five more SVs on the same samples serve `check:mutation-fusions` (fusions on the Mutations tab and
  its lollipop): a `GERMLINE` BRCA2 deletion (FX-P51-T1), one-gene SVs whose Protein Change reads
  "intergenic" (RB1 class `Intergenic`, SMAD4 class `NA` with event info `smad4-Intergenic`, on
  FX-P50-T1), a renamed partner (`MESDC2`, stored as MESD) with TMPRSS2 as site 2 and no OncoKB row
  of any kind (FX-P52-T1), and KIAA1549-BRAF, a fusion on site 2 of a gene with mutations (FX-P53-T1).
  `peer-oncokb-sv.tsv` also holds no-tumour-type (`''`) rows, the driver call's: EML4-ALK's, BRCA2's
  (both samples), FGFR2-FGFR2's Resistance, KIAA1549-BRAF's (Oncogenic against its Likely Oncogenic Lung Adenocarcinoma row) and
  KIF5B-RET's Likely Neutral against its Oncogenic tumour-type row, so a VUS row can show an Oncogenic
  cell and the reverse. The other genes of these SVs have no mutations, so each is a gene with
  fusions only.
- **An SV with a blank `Event_Info`** (CD74-NRG1 on FX-P52-T1, with an Oncogenic `''` row in
  `peer-oncokb-sv.tsv` and no other OncoKB row), for `check:oncokb-sv` O15: both partners are
  drivers in `driverEventSql`, OQL `FUSION_DRIVER` and the oncoprint's SV key set. The importer
  stores the blank as `NA`, so the fixture keys it `NA`; the `ifNull(…, '')` in the SV key is what
  a warehouse whose `event_info` is NULL relies on. No other check queries CD74 or NRG1.
- **Cancer Hotspots cases** on `FX-P29-T1` (`test/fixtures/peer-hotspots.tsv`, Genome Nexus's
  `hotspots` list per variant, stored in `annotation.variant` under the app's Genome Nexus pin and
  `fixture`), one mutation per case of the hotspot rule, for `check:hotspot-drivers`: a gene off the
  hotspot gene list (H3-3A, added to `PEERFIX_FULL`), each hotspot type against splice and non-splice
  mutation types (`Splice_Site`, `Splice_Region`, a lowercase `splice`, an empty type), an empty list,
  no record, an empty variant allele, a `chr10` chromosome, a germline hotspot, a hotspot OncoKB calls
  Likely Neutral, and a hotspot in a gene the sample is also deeply deleted in. No other fixture
  variant has a record, so hotspots call nothing outside `FX-P29`. The TSV's `annotation` column
  fills in the rest of some records (`canonical` transcript per gene, `transcripts[].exon`): ATM's
  three (one whose first transcript is not the canonical one), STK11 F354L and its `Splice_Site`
  X200 (a canonical transcript with no exon), NF1 R304Q (only a non-canonical transcript) and BRAF
  D594G, for the Exon column.
- **The mutation table's remaining columns**, for `check:mutation-columns` (Gene, Study of Origin,
  Cancer Type, Copy #, VS, Center, Allele Freq (N), the normal read counts, Exon, Variant Type and the
  Mutation Type label), by editing fields of existing rows only: a `Validation_Status` column (`Valid`,
  `Untested`, `Unknown`, `VALIDATED` on TP53's FX-P01/P03/P05/P07 rows, blank — stored `NA` — elsewhere);
  Center `broad.mit.edu`, `.` and blank (stored `NA`) on TP53's FX-P01/P03/P05; normal counts on TP53's
  FX-P01 (7/350), FX-P03 (1/280), FX-P07 (alt blank), FX-P09 (128/385) and FX-P10 (0/0); TP53 SP1 on
  FX-P21 with Variant_Type `snp` (lower case); and STK11 Q37* on FX-P39 typed `nonsense` (lower case),
  so sorting by the label differs from sorting by the raw type. Copy # reads the existing
  `data_cna.txt` values (Amp, Gain, Diploid, ShallowDel, DeepDel and `NA` all occur on mutated rows).
- **Germline spellings, one gene at a time**, for `check:mutation-tab-states` (the Mutations tab's
  somatic frequency): PTEN p.D92N on `FX-P12`, `FX-P13`, `FX-P14`, `FX-P15` and `FX-P17`, each that
  sample's only PTEN row, with `Mutation_Status` `Germline`, `germline`, `GERMLINE`, `Germline_LOH`
  and blank (stored `NA` by the importer, so no row has a NULL status). Each sample already had other
  mutations, so the samples with any mutation are as before. The same check runs the lollipop with
  BRCA1, a gene with no mutation, SV or panel row anywhere in the fixture: the empty-gene state.

`check:enrichment-events` runs the Genomic Alterations table's any-type SQL over a scratch copy of
the fixture's genomic tables in a database of its own (`cbiolab_check_enrichment_events_<pid>_<time>`, dropped
after), with four samples added for shapes the study does not hold: a sample whose mutation and
copy-number panels differ, a whole-exome mutation sample, mutation types outside the portal's tree
and blank, and a whole-exome row on a log2 copy-number profile. The study's own files are untouched,
so no other check's counts move. It refuses to write unless connection b is the fixture peer.

`npm run peer-db` (`scripts/peer-db.ts`) starts a private ClickHouse for it (the pinned release
`npm run local` uses, data in `CBIOLAB_PEER_DATA`, default `~/.cbiolab-peer/<port>`), imports the
study with `lib/importer`, seeds the OncoKB rows, and prints the `CLICKHOUSE2_*` lines; it is left
running, and a second run takes about a second. `scripts/gate.sh` runs it for the warehouse and e2e
lanes on a port derived from `GATE_PORT` (20000 + `GATE_PORT` % 10000, `PEER_DB_PORT` overrides), so
concurrent gates never share one, exports its `CLICKHOUSE2_*` over `.env.local`'s, and stops it at
the end if it started it. To point a dev server or a single check at it, pass those lines as
environment variables. A change to the checks' expectations of connection b is a change to the
fixture, made in the same commit.

## The gate and CI

`scripts/gate.sh` runs lint, build, unit, database, docs, method, denominator and parity stages,
the Python suite and the e2e suite. It builds to `.next-gate` (`NEXT_DIST_DIR`), so it never
touches a running `next dev`'s `.next`; `GATE_PORT` picks the port of its ephemeral server
(default 3100), so two gates on one machine don't collide.

**The warehouse checks share one run's answers.** They are scripts, outside the Next result cache,
and they ask the same questions of the same studies many times (each builds Explore for the same
few studies, often in a loop): on 2026-10-29 one CI warehouse lane sent 5,947 statements, of which
4,897 repeated one it had already sent — 77% of its ClickHouse time. The gate gives the lane a
folder (`.gate-cache/run-*`, `CH_RUN_CACHE`) where `lib/ch.ts` keeps each answer, keyed by the whole
statement, for the rest of that run, and deletes it when the lane ends; `check:mutants` does the
same for its guard runs. A failed statement is never kept. The e2e server never gets the variable:
it caches through Next.

**CI runs the gate on every PR and push to master** (`.github/workflows/verify.yml`), as parallel
jobs, one lane each (`local`, `warehouse`, `e2e`; the last two start the fixture peer database, with
the ClickHouse binary and cBioPortal's reference files cached), plus `check:mutants` after the warehouse lane,
with `RECORD=1` and `REPORT_DIR` (a folder that starts empty, so a stage that never ran leaves no
stale file), and merges the jobs' folders into the `verification-report` artifact. The planted-bug
check strips `RECORD`/`REPORT_DIR` from its guard runs, so a run against a planted bug never writes
a report.

**A Vercel preview is built only for a pull request labelled `preview-deployment`**
(`.github/workflows/preview.yml`). Adding the label deploys the head commit to the Preview
environment of each Vercel project built from this repository (`cbiolab-new`, `cbiolab-genie`,
`cohort-lab`: the workflow's matrix), and each push while the label stays deploys again; a pull
request without it gets none, since `vercel.json`, which every one of those projects reads, turns
Vercel's own Git deployments off for every branch but `master`. That includes long-lived branches
with no pull request (`demo/…` and the like): a push to one no longer deploys. A branch that should
keep deploying on every push, such as one with a Vercel branch domain, gets its own `"<branch>": true`
rule in `vercel.json`. When a preview is ready, one comment per project on the pull request (updated,
never repeated) links to it and,
when the body has a `## Preview` section naming a path in inline code (`` `/lab?tab=explore&study=…` ``),
straight to that page (`scripts/preview-comment.ts`). The gate never needs a preview: it builds and
serves its own. A pull request from a fork gets no preview, and its run says why: GitHub gives it no
secrets, and a label should not hand the Vercel token to a fork's code.

## The verification report (`/verification`)

`npm run verify` runs every stage (unit tests, `check:methods`, then the three below with
`RECORD=1`), fails on any failing check, and writes `docs/verification/*.json` — the report the
page reads, committed from a passing run. The saved copy is updated by hand; the page links to the
latest CI runs on master. The page is written for bench scientists and PIs and opens by saying what
the suite is and what it depends on (the public cbioportal.org API, the warehouse, the studies
named in the scripts).

- `check:portal` — counts, gene frequencies and filtered cohorts against cbioportal.org's public
  API, exact, no tolerance.
- `check:cohorts` — the cohort algebra (and/or/not, splits, line nesting, held-out halves) as set
  arithmetic over patient ids, and fast-check-generated definitions compared with a reference
  evaluator over the raw rows.
- `check:mutants` — plants each bug defined under `scripts/mutants/` (an area's file
  `scripts/mutants/<area>.ts`, and one file per change in `scripts/mutants/<area>/<feature>.ts`: its
  `mutants`, and the `guards` they need beyond `unit`, `cohort-logic` and `portal-parity`) into a
  temp copy and requires a check to fail; `node scripts/check-mutants.ts --list` loads and checks the
  files (unique ids, each guard defined once and every bug's guard defined) without planting. On a
  pull request CI sets `MUTANT_CHANGED` to the diff's file list and only the bugs it could affect are
  planted: those in a changed file, those whose guard's script or unit suites changed, and those an
  edited area file defines or guards. A diff touching `scripts/check-mutants.ts`,
  `scripts/mutants/types.ts`, `verify.yml` or the dependencies plants every bug. A push to master is
  selective the same way, by the push's own diff; every bug is planted once a night on master
  (`.github/workflows/planted-bugs-nightly.yml`, 03:17 UTC, or run by hand), so a test weakened far
  from the bug it guards is caught within a day, and a failing night opens or updates the issue
  "Nightly planted bugs failed". `/verification` shows the committed `docs/verification/mutants.json`,
  refreshed from a full run (`npm run verify`, or the nightly run's `planted-bugs-nightly` artifact),
  never from a partial one (whose file carries `selection`).

The first two are gate stages. A new statistic gets a row in `lib/verification.ts`
(`test/verification.test.ts` fails otherwise); new cohort or count logic should get a planted bug
that proves some check would notice it breaking. A planted bug that cannot change any result on
this warehouse (e.g. `cna >= 1`, when only ±2 is stored) proves nothing — replace it rather than
counting it.
