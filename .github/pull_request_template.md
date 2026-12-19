## What changes

<!-- what a reader of the result sees differently, and why -->

## The rule, case by case

<!-- For a change that computes something a reader sees (docs/TESTING.md, "Writing the tests for a
change"). For parity, every branch of the legacy function, with its source line, plus the edge
inputs: none, one, all equal, mixed types, missing, unparseable, ties, limits. Delete this section
for a change that computes nothing. -->

| Case | Input | Expected | Source | Test |
|---|---|---|---|---|
| | | | | |

## How the tests were made to bite

- [ ] Each row above is a test, seen failing on the code before this change where behaviour changes
- [ ] Tests written without the implementation in view (who or which agent wrote them)
- [ ] The warehouse asked which value shapes occur; any the table lacked are added (the query)
- [ ] Logic in SQL is run against the fixture study, not matched as text
- [ ] Planted bugs in this change's own file, `scripts/mutants/<area>/<feature>.ts`, each caught (their ids)

## Tracker

<!-- PORTAL-PARITY.md items this PR closes (quoted) and unticked sub-items to add, and each changed
     scorecard row (docs/legacy-spec/parity/NN-*.md) in full as it should read, with no tallies.
     Don't edit PORTAL-PARITY.md, the scorecards or docs/dsl.md here: all are updated on master after merge. -->

## Screenshots

<!-- The pages this PR changes, one path per line, optionally named: `Toolbar: /lab?tab=analysis`.
     Copy them from the address bar (a ?s= link from Copy link works too, if it was made on
     cbiolab.vercel.app). The visual job (.github/workflows/visual.yml) takes each before and after,
     light and dark, adds the pages and view kinds the changed files reach, and posts them in a
     comment. Public studies only (cbioportal.org's list) and the fixture study: the images are
     public. A state only a click reaches (an open dialog, a menu): attach it here by hand.
     Delete this section for a PR that changes no page. docs/UI.md, "Screenshots of a pull request". -->

## Verified

<!-- what was looked at and measured beyond the tests: counts against cbioportal.org, and for each
     difference the visual job's comment shows, whether it was meant -->
