# Aggregate-only studies: what is promised

This is the specification. Where the code and this page disagree, one of them is a bug: fix it, never
the wording to match. `test/aggregate-only-spec.test.ts` fails when a guarantee has no test or no code
behind it, or when a rule the tests name is missing here.

[DATA-BOUNDARY.md](DATA-BOUNDARY.md) is the wider rule: patient-level data never leaves its database
except to someone entitled to it. This page is what that means for a study of this deployment's own
databases that is **held to aggregates**.

## Words

| word | meaning here |
|---|---|
| **aggregate-only study** | one named in `AGGREGATE_ONLY_STUDIES`, or on a connection named in `AGGREGATE_ONLY_INSTANCES`. Any other study is **ordinary** |
| **M** | the minimum, `AGGREGATE_ONLY_MIN_COUNT`: 10 unless set. A value that is not a whole number of 1 or more is read as 10 |
| **small** | a count from 1 to M−1, of patients or of samples, whichever the count is of. Zero is not small, and may be said |
| **answer** | everything one request returns: numbers, figures, captions, the method record, data files, error text |
| **withheld** | left out, pooled with others, or refused; never changed to another number |
| **granted reader** | a signed-in member of a group an administrator granted the study to |

**A federation peer is called aggregate-only too, and promises less.** A peer's studies give no patient
ids (A1), but have no minimum unless the peer itself holds the study as aggregate-only. To apply
this page to a study, the deployment whose database holds it must set it: naming a peer's study in this
deployment's settings withholds none of its counts.

## Guarantees

For every reader of an aggregate-only study who is not a granted reader.

### A1. No patient or sample is named

No answer holds a patient or sample id, or a row for one patient. No query sent for the study holds a
list of ids. A view that needs them is refused, or leaves the study out and names it
(`lib/view-coverage.ts` says which).

- Code: `lib/federation.ts` `AggregateResolver`; `lib/federation.ts` `carriesPatientIds`; `lib/view-coverage.ts`
- Tests: `test/boundary.test.ts` "structurally has no members()", "refuses to compile SQL embedding patient ids"

### A2. Identifier attributes are not there

A clinical attribute named like an identifier (`OTHER_PATIENT_ID`, `MRN`, a report's file name) is
missing from every reading of the clinical data. Naming one in a cohort, split or axis is refused.

- Code: `lib/aggregate-only.ts` `isIdentifierAttribute`, `identifierRowsOut`, `assertStatementAllowed`
- Tests: `test/aggregate-only.test.ts` R2; `test/aggregate-only-fixture.test.ts` D2

### A3. A cohort has at least M patients

A smaller one is refused by the database, whatever is asked of it. A cohort of nobody is refused in the
same words, so the refusal does not say which it was. Patients are counted here, never samples.

- Code: `lib/aggregate-only.ts` `guardCohortSql`
- Tests: `test/aggregate-only-fixture.test.ts` D1; `test/aggregate-only.test.ts` R7

### A4. No answer holds a small count

- Code: `lib/aggregate-only.ts` `withholdRows`; `lib/explore-withhold.ts` `withholdExplore`; `lib/lollipop-withhold.ts` `withholdLollipop`; `lib/views/enrichment/tally.ts` `enrichmentTally`
- Tests: `test/aggregate-only.test.ts` R4; `test/explore-withhold.test.ts` W2 W3 W4 W5; `test/aggregate-only-views.test.ts` E1 H1 H2 H3 H4; `test/aggregate-only-fixture.test.ts` D4 D5 D6

### A5. Nor can one be worked out from that answer

A total less the parts beside it is never small: when it would be, more is withheld. This covers one
answer. Two answers compared are [not covered](#not-guaranteed).

- Code: `lib/aggregate-only.ts` `poolSmall`, `dropSmall`; `lib/lollipop-withhold.ts` `withholdLollipop`
- Tests: `test/aggregate-only.test.ts` R4; `test/explore-withhold.test.ts` W2 W3; `test/aggregate-only-views.test.ts` E1 H1 H2 H3 H4; `test/aggregate-only-fixture.test.ts` D4

### A6. What is withheld is said, and never reads as zero

The reader is told that something was withheld and what the minimum is. A missing count is a dash, or
absent with a note, not 0. A statistic computed over what remains says so.

- Code: `app/lab/explore-bar.tsx` `withheld`; `app/_lollipop/AlterationGrid.tsx` `withheld`; `lib/views/enrichment/run.ts` `withheld`
- Tests: `test/aggregate-only-notices.test.ts` N1 N2 N3; `test/aggregate-only-views.test.ts` E1 H4; `test/explore-withhold.test.ts` W1

### A7. Closed until decided

A query with no rule for its small counts is refused before it is sent, so a new view answers nothing
about these studies until someone writes its rule.

- Code: `lib/aggregate-only.ts` `assertWithheld`
- Tests: `test/aggregate-only.test.ts` R4; `test/aggregate-only-views.test.ts` E3 H5

### A8. Every way of asking gives the same

The page, its figures, the method record, the data files of a view's script, the catalog, the MCP tools
and the federation API all withhold the same counts.

- Code: `lib/method-data.ts` `assertWithheld`; `lib/study-catalog.ts` `isAggregateOnly`; `mcp/tools.ts` `isAggregateOnly`; `app/api/lines/route.ts` `withheldLines`
- Tests: `test/aggregate-only.test.ts` R6; `test/aggregate-only-views.test.ts` E1 E3; `test/aggregate-only-fixture.test.ts` D5

### A9. Other studies beside it do not give it away

An analysis asks each study apart and applies M to the aggregate-only study's own counts, not to the
sum. Explore adds its studies up in one query, so it takes an aggregate-only study on its own and
refuses a selection with anything beside it.

- Code: `lib/explore-withhold.ts` `assertExploredAlone`; `lib/views/enrichment/tally.ts` `aggregateOnly`
- Tests: `test/explore-withhold.test.ts` W6; `test/explore-attributes-only-route.test.ts` W6; `test/aggregate-only-views.test.ts` E2 H5

### A10. Ordinary studies are unchanged

- Code: `lib/aggregate-only.ts` `isAggregateOnly`
- Tests: `test/aggregate-only.test.ts` R1; `test/explore-withhold.test.ts` W1; `test/aggregate-only-views.test.ts` E2 H5; `test/aggregate-only-fixture.test.ts` D3

### A11. A refusal is as narrow as it can be

A view that cannot answer is an error of its own, and those beside it answer. A cohort under M refuses
the whole document, by the cohort's name.

- Code: `lib/aggregate-only.ts` `WithheldError`, `namedRefusal`
- Tests: `test/aggregate-only.test.ts` R7

## How each part withholds

| part | what it does about a small count |
|---|---|
| gene frequencies | refuses a gene whose altered, unaltered or profiled count is small; one alteration type's is said to be unknown |
| a categorical attribute | pools the small values, with the next smallest while the pool is itself small. A pool is never an arm of a split |
| a numeric attribute | refused when too few have it; its value-by-value distribution is never given |
| survival, co-occurrence, overlap, treatment sequences | refused when a group is small |
| a plot | leaves out a scatter's thin cells and says so; refuses a small box or table cell; no density with a thin bin |
| enrichment | leaves a gene out whole when any cohort's altered, unaltered or profiled samples are small; q is over the genes tested |
| hotspots | leaves out a rare change, and whole codons while the rest would give it away; counts a codon's rare types as its commonest; refuses a gene when too few have it mutated, not mutated, mutated in the germline alone, or mutated without one of the changes drawn |
| Explore | leaves out small values, bars, genes and events, with the next smallest where the remainder would be small; gives no violins |
| catalog and `describe_study` | list only events, values and regimens that M patients have |

Every other view is refused for these studies (A7): genome, pathways, cancertypes, mutcompare, incidence,
labs and the rest on `viewAggregate`.

## Granted readers

An administrator grants a study to a user group at `/admin`. Its members then read it as an ordinary
study. **A group's own admins decide who is in it**, so a grant trusts them with the study.

### A12. Only the granted, and only what was granted

Someone signed out, outside the group or disabled gets aggregates. A grant opens its own study, in a
request that names it, and nothing else in that request.

- Code: `lib/study-access-store.ts` `withReaderAccess`; `lib/study-access.ts` `isGranted`
- Tests: `test/study-access.test.ts` G1 G2 G3 G4 G7; `test/study-access.db-test.ts` G1 G4

### A13. Routes honour a grant by name, never by default

The MCP server, the federation API and campaigns never do. Nor does anything that keeps or sends a list
of patients where others may read it: cohort locks, saved features, stored id sets, Cell Explorer links,
groups saved to cBioPortal.

- Code: `lib/study-access-store.ts` `withReaderAccess`
- Tests: `test/study-access.test.ts` G9; `test/study-access.db-test.ts` G9

### A14. Answers under a grant are never cached

- Code: `lib/next-cache.ts` `hasGrants`
- Tests: `test/study-access.test.ts` G8; `test/study-access.db-test.ts` G8

### A15. Withdrawal is immediate, and failure is closed

Grants are read on every request. When they cannot be read, nobody has one.

- Code: `lib/study-access-store.ts` `grantedStudies`, `withUnreadGrants`
- Tests: `test/study-access.db-test.ts` G5 G6; `test/study-access.test.ts` G6

### A16. Only an administrator grants, and every change is logged

- Code: `app/api/admin/access/route.ts` `requireAdmin`; `lib/study-access-store.ts` `setAccess`
- Tests: `test/study-access.db-test.ts` G10

### A17. A page's assistant does not share the grant

What an assistant reads may go to a model elsewhere, so the page's tools refuse while a granted study is
in play. They also refuse when the grants cannot be learned.

- Code: `lib/agent-access.ts` `withoutGrantedStudies`
- Tests: `test/study-access.test.ts` G11; `test/study-access.db-test.ts` G11

### A18. The reader is told

- Code: `app/lab/explore-bar.tsx` `data-granted`
- Tests: `test/aggregate-only-notices.test.ts` G12

## Not guaranteed

Known, and not stopped. Do not tell anyone these studies are safe from them.

- **Two answers compared.** Two allowed cohorts that differ by one patient give that patient away by
  subtraction. See the first open decision.
- **Ten samples may be fewer than ten patients.** See the second.
- **How many have no recorded value.** "97 profiled" beside a cohort of 100 says 3 were not measured.
- **Single values in a distribution.** A survival curve steps at each patient's own time, and a numeric
  attribute's minimum, maximum and quantiles are some patient's values. They carry no id.
- **A study's own size.** The study list gives every study's patients and samples.
- **How much was withheld.** "3 values pooled" and "12 genes not tested" are said, without the counts.
- **An identifier under an unrecognised name.** A2 goes by the attribute's name. One it misses is never
  listed value by value, since few patients share a value (A4), but a filter could still name it.
- **What a granted reader takes away.** Their downloads, and ids written in a link they share. The link
  opens as aggregates for others, but its text can be read.
- **Anything that reaches the database another way**, and an administrator who lowers M: at 1, no count
  is small.

## Open decisions

How it works today, and what is proposed. Neither is settled.

1. **Comparing answers.** Today nothing limits or records it. A limit on how alike one reader's cohorts may
   be needs every request tied to a person, and these studies answer people who are not signed in. A log
   of who asked what is the smaller step.
2. **Samples or patients.** Enrichment, a lollipop's frequencies and Explore's gene tables apply M to
   samples, as cBioPortal counts them. Ten samples can come from fewer than ten patients. Proposed: apply
   M to patients everywhere, and go on showing the sample counts.

## Adding or changing a view

1. Run its queries through the resolver (`viewAggregate`). It is refused for these studies until step 2 (A7).
2. Give each query a rule in `RULES` (`lib/aggregate-only.ts`). `pass` needs a comment saying why no
   count in it can be small.
3. List every total the answer shows, and check each against its parts (A5). Include captions, tooltips,
   the method record and the data file (A8).
4. Say what is missing, and never draw it as zero (A6).
5. If it adds studies together, withhold each study's own counts before adding (A9).
6. Test it at M−1 and M, with the answer compared whole: two inputs that differ only in a withheld number
   must give the same answer (`test/aggregate-only-views.test.ts`, "not inferable").
7. Plant a bug for each rule in `scripts/mutants/core/aggregate-only.ts`.
8. A new guarantee, or a change to one, is an edit to this page in the same pull request.
