# Parity comparison — Home › Query page (no spec file yet)

- **Date:** 2026-12-15; design review added 2026-12-17 (§7)
- **cBioLab:** master `c80a8aa`
- **Legacy:** cbioportal-frontend master `704c8ba` (2026-12-15)
- **Method:** code reading only. Neither app was run and no screenshots were taken. The legacy side uses the frontend's default server config; cbioportal.org's own config (blurb, quick select buttons, example study queries, gene lists, Quick Search, OQL wizard) was not read.
- **Code paths (cBioLab):** `app/_home/HomePage.tsx`, `app/_home/query-flow.tsx`, `app/_studies/study-chooser.tsx`, `app/_studies/study-list.tsx`, `app/_studies/study-actions.tsx`, `app/_genes/GeneQueryDialog.tsx`, `app/portal/query-editor.tsx`, `app/portal/query-options.tsx`, `lib/query-options.ts`, `lib/legacy-link.ts`
- **Code paths (legacy):** `src/pages/home/HomePage.tsx`, `src/shared/components/query/` (`QueryContainer`, `CancerStudySelector`, `studyList/StudyList`, `StudySearch`, `DataTypeFilter`, `QuickSelectButtons`, `StudySelectorStats`, `GeneSetSelector`, `QueryStore`, `QueryStoreUtils`), `src/shared/components/GeneSelectionBox/`, `src/shared/components/rightbar/RightBar.tsx`, `src/appShell/App/PortalHeader.tsx`, `src/routes.tsx`

The legacy spec has no file for the home and query page, so this is not scored ID by ID like the other scorecards here. It compares the two pages area by area, using the same verdicts (see [README](README.md)), and ends with an ordered plan to sign off. Tracking issue: #518. Parent goal: #515.

The plan was built as draft pull requests #520 and #523–#532, then reviewed from screenshots of both versions. That review changed several steps; §7 records what was picked, and it wins wherever it differs from §3 to §5.

---

## 1. Summary

cBioLab's home page already follows today's main workflow: choose studies, then Query By Gene or Explore Selected Studies. The profile and case set step (parity item 167) matches closely.

The two biggest gaps:

- **Where the query form lives.** Legacy replaces the study list with the query form on the same page. cBioLab opens the form in a dialog over the list.
- **Where Submit goes.** cBioLab opens its own Results page (`/portal/results`), which also limits a query to 12 genes. Legacy has no fixed gene limit, only the genes × samples limit.

## 2. What already matches

- ✅ **Flow:** choose studies, then Query By Gene or Explore Selected Studies; both disabled until a study is selected (`query-flow.tsx`).
- ✅ **Selection count:** "N studies selected" with Deselect all (`SelectionStats` in `study-chooser.tsx`), though it counts patients, not samples (see §3).
- ✅ **Select Genomic Profiles / Select Patient/Case Set:** same labels and rules (radios when a study has several profiles of a kind, z-score thresholds under mRNA and protein, data types across studies, User-defined Case List by sample or patient ID) and the legacy error wording for custom case lists (`query-options.tsx`, parity item 167).
- ✅ **Submit checks copied word for word:** cross-study EXP and PROT refusals, "Please select one or more molecular profiles.", the genes × samples product limit message, and the mixed hg19/hg38 warning (`lib/query-options.ts`).
- 🟡 **Gene entry:** OQL accepted, symbols checked as typed, aliases swapped for the official symbol in one click; the messages differ (see §4).
- ✅ **Modify query:** the Results page reopens the form with its studies, profiles, case set and genes.

## 3. Layout and look

| Area | Legacy | cBioLab | Verdict |
|---|---|---|---|
| Header | cBioPortal logo; Data Sets, Web API, R/MATLAB, Tutorials/Webinars, FAQ, News, Visualize Your Data, About; login | "cbio-lab"; studies, examples, paper reproductions, hypothesis campaigns, how we verify, rationale; Saved work, Clear cache, light/dark switch | 🔶 |
| Above the chooser | Site blurb from config; Query and (optional) Quick Search tabs | Nothing | ❌ |
| Right column | What's New, Example Queries, Testimonials, Interactive Tours, Local Installations | None; chooser is full width | ❌ |
| Chooser heading | "Select Studies for Visualization & Analysis:" with sample counts | "Select studies to explore or query" with patient counts | 🔶 |
| Cancer type list | OncoTree hierarchy; Ctrl-click selects several; types holding selected studies are marked; matches highlighted while searching | Flat list sorted by study count; one type at a time; a dropdown on narrow screens | 🟡 |
| Search row | "Data type" dropdown, search box with a menu of example queries, Help link | Search box, "Filters" dropdown, "N of M" count | 🟡 |
| Study list | Grouped under cancer type headings, each with its own Select All; every study shown; AACR GENIE notice above | One flat table with Cancer type and Patients columns; the 200 largest shown | 🔶 |
| Study row | Name, sample count; icons for study info (description, citation), study summary, PubMed, lock for restricted studies; delete and restore for virtual studies | Name, cancer type, patient count; icons for explore, analyze, query genes, add custom data | 🔶 |
| Quick select | Buttons from server config | One built-in button, TCGA PanCancer Atlas | 🟡 |
| Show selected only | Clicking the count lists only the selected studies | None | ❌ |
| Action buttons | Two large blue buttons under the list: "Query By Gene" OR "Explore Selected Studies" | "Query by gene" and "Explore selected studies" in a sticky bar at the bottom of the card | 🟡 |
| Query form | In page: "Selected Studies: … (N total samples) [Modify]", then profiles, case set, Enter Genes, large "Submit Query" | Dialog titled "Query …" with numbered steps 1 to 3, Cancel and "Submit query" in a sticky footer | 🔶 |
| Gene box | Example gene list dropdown ("User-defined List" plus 34 lists), box with "Enter HUGO Gene Symbols, Gene Aliases, or OQL", "Hint: Learn Onco Query Language (OQL)" link | Gene and gene set search, the box, a per-line check panel, Save list, side panel with Recent, Saved and OQL help | 🔶 |
| Styles | Bootstrap 3, Helvetica Neue, primary `#3786c2`, light blue cancer type panel, white background | Tailwind and shadcn components, IBM Plex Sans and Mono, light grey page (`#eef2f5`), dark mode | 🔶 |

## 4. Behavior

| Area | Legacy | cBioLab | Verdict |
|---|---|---|---|
| Submit | `/results/oncoprint?cancer_study_list=…&case_set_id=…&profileFilter=…&gene_list=…&Action=Submit` | `/portal/results?study(ies)=…&genes=…` on cBioLab. `lib/legacy-link.ts` builds the legacy URL only for "Open in cBioPortal" and refuses a user-defined case list | 🔶 |
| Gene limit | None fixed; `query_product_limit` ÷ samples selected | 12 genes (`RESULTS_MAX_GENES`) plus the same product limit | 🔶 |
| Study limit | None on the query page; Explore refused above `studyview_max_samples_selected` samples | 50 studies per query (`RESULTS_MAX_STUDIES`); no sample limit on Explore | 🔶 |
| Explore Selected Studies | Legacy Study View (`/study?id=…`) | cBioLab Explore (`/lab?tab=explore`) | 🔶 |
| Gene validation | "Invalid gene symbols." with click-to-replace (synonym, ambiguous, not found); "Cannot validate gene symbols because of invalid OQL. Click to highlight error"; Submit refused with "Please edit the gene symbols." or "Please enter one or more gene symbols." | "X is not a gene symbol", "X is an alias of Y", a count of problems in the footer; Submit disabled with reasons on hover | 🟡 |
| Single-study OQL checks | e.g. "Mutation data query specified in OQL, but no mutation profile is available for the selected study." | Not found in the code read | ❌ |
| Study search | Clauses: OR, `-term` to exclude, quoted phrases; example queries such as `tcga -legacy -pancancer` | Plain substring match on name, id and cancer type | 🟡 |
| Data type filter | Mutations, CNA, RNA-Seq, RNA (microarray), miRNA, RPPA, Protein Mass-Spectrometry, Treatment, plus resource types; study and sample counts per option | timeline events, mRNA, protein, generic assay, OncoKB-synced, other instance; no counts | 🔶 |
| Counts | Samples | Patients | 🔶 |
| Page URL | `/` carries no selection; the Study View hands studies over in localStorage (`legacyStudySubmission`) | `/?studies=a,b` keeps the selection on refresh and in shared links; `legacyStudySubmission` not read | 🟡 |
| Old links | `/index.do`, `/cross_cancer.do`, `/results?…` and `session_id` links redirected in `routes.tsx` | Not read; only matters if cBioLab serves routes other than `/` | ❌ |
| Example queries | Right column links to classic Results queries | None | ❌ |
| Virtual studies | A signed-in user's virtual studies listed, with delete, restore and share | None | ❌ |
| Example gene lists | 34 lists, or the deployment's `query_sets_of_genes` | None; recent and saved lists in this browser instead | ❌ |
| MutSig and GISTIC pickers | Dialogs still in the code, but nothing opens them (`showMutSigPopup` and `showGisticPopup` are never set to true) | None | N/A |
| Optional features | Quick Search tab (`quick_search_enabled`) and OQL wizard (`oql_wizard_enabled`), both off by default | None | ? |

cBioLab has things legacy lacks: the selection kept in the URL, gene set search, per-line OQL meanings, recent and saved gene lists, and the analyze and add-data row icons. These can stay, but the analyze and add-data icons lead into cBioLab-only pages and need a decision for a public rollout.

## 5. Plan

In order, smallest high-value first. Items 1 and 2 let the query page roll out on its own and roll back; items 3 to 8 cover most of what a daily user would notice. Sizes are rough: S under a day, M a few days, L a week or more.

- [ ] **1. Submit to legacy Results (M).** Submit Query opens `/results/oncoprint` with `cancer_study_list`, `case_set_id`, `profileFilter` and `gene_list`, behind a deployment setting so it can be switched back. A user-defined case list goes out as `case_set_id=-1` with `case_ids`. Lift the 12-gene limit in this mode and keep only the product limit. Files: `app/portal/query-editor.tsx`, `lib/legacy-link.ts`, `lib/query-options.ts`, `lib/results-settings.ts`.
- [ ] **2. Explore to legacy Study View (S).** Explore Selected Studies opens `/study?id=…` in the same mode, refused above `studyview_max_samples_selected` with the legacy tooltip. Files: `app/_home/query-flow.tsx`.
- [ ] **3. Legacy words and counts (S).** "Select Studies for Visualization & Analysis:", sample counts, "Query By Gene" OR "Explore Selected Studies", "Submit Query", "Enter HUGO Gene Symbols, Gene Aliases, or OQL", the OQL hint link, a Help link. Files: `query-flow.tsx`, `study-chooser.tsx`, `study-list.tsx`, `GeneQueryDialog.tsx`.
- [ ] **4. Gene messages and refusals (S–M).** *Design review: the portal's validator line is not used; each line of cBioLab's check pane gets its own fix buttons instead (§7).* "Invalid gene symbols." with click-to-replace, the invalid-OQL message, "Please edit the gene symbols.", and the single-study "… specified in OQL, but no … profile is available" checks. Files: `GeneQueryDialog.tsx`, `lib/gene-query.ts`, `lib/query-options.ts`.
- [ ] ~~**5. Example gene lists (S).**~~ *Dropped in the design review (§7).* A dropdown above the gene box: "User-defined List" plus the legacy 34 lists, or a deployment's own. Files: `GeneQueryDialog.tsx`, a new example gene lists module in `lib/`.
- [ ] **6. Quick select from config (S).** Buttons from deployment config, set to cbioportal.org's. Files: `study-chooser.tsx`, `app/_env`.
- [ ] **7. Portal page frame (M).** *Changed in the design review: the header on every page, dark mode kept, no right column, cBioLab's links behind a labs flag (§7).* cBioPortal header and logo, site blurb, AACR GENIE notice, a right column with Example Queries; hide Saved work, Clear cache and the dark mode switch on this deployment. Files: `app/_home/HomePage.tsx`, `app/_ui/site-header.tsx`, a new right-column component.
- [ ] ~~**8. Query form in the page (M).**~~ *Dropped in the design review: the form stays in a larger dialog (§7).* After Query By Gene, fold the list into "Selected Studies: … (N total samples) [Modify]" and show profiles, case set and genes below with a large Submit Query. `GeneQueryEditor` already works outside a dialog. Files: `query-flow.tsx`, `app/portal/query-editor.tsx`, `GeneQueryDialog.tsx`.
- [ ] **9. Data type filter (M).** Legacy options with study and sample counts. Files: `study-list.tsx`, `app/api/studies`.
- [ ] **10. Study list and rows (M).** Grouped under cancer type headings with a Select All each, every study shown, show-selected-only from the count, legacy row icons (info, study summary, PubMed, lock). Files: `study-list.tsx`, `app/_studies/study-actions.tsx`, `app/api/studies`.
- [ ] **11. Search syntax (M).** OR, `-term`, quoted phrases, and the example query menu. Files: `study-list.tsx`, a small parser in `lib`.
- [ ] ~~**12. Cancer type tree (M).**~~ *Dropped in the design review: the cancer types stay flat (§7).* OncoTree hierarchy, Ctrl-click for several, marks on types holding selected studies. Files: `study-chooser.tsx`, `app/api/studies`.
- [ ] **13. Look (M).** *Changed in the design review: with a dark version (§7).* Helvetica Neue, `#3786c2` buttons, white background and the light blue cancer type panel, scoped to this page. Files: `app/globals.css` and the components above.
- [ ] **14. Study View hand-over (S).** Read `legacyStudySubmission` from localStorage so the legacy Study View's Query button still works when both run on one domain. Files: `app/_home/HomePage.tsx`.
- [ ] **15. Old links (M).** `/index.do`, `/cross_cancer.do` and legacy query URLs, only if cBioLab serves more than `/`. Files: a new redirect route, `lib/legacy-link.ts`.
- [ ] **16. Virtual studies (L).** A signed-in user's virtual studies in the list, with delete, restore and share; depends on sign-in and the session service. Files: `study-list.tsx`, a new API route.

Left out: the MutSig and GISTIC pickers, which legacy no longer opens.

## 6. Not checked

- The look, from running both apps side by side. Needed before sign-off.
- cbioportal.org's own server config.
- Virtual studies, sign-in and restricted-study locks, which need a backend and a login.

## 7. Design review (2026-12-17)

JJ compared screenshots of cBioLab before the rewrite (master `493a139`) and after it (the top of the stack, #532), in light and dark, and picked screen by screen. The principles behind the picks:

- **cBioLab before the rewrite is the base.** The portal's words, counts and controls are brought in where they help a portal user; its layout is not copied for its own sake.
- **Dark mode stays.** Every page, the portal-styled homepage included, follows the reader's light or dark choice.
- **One column.** No examples sidebar (Example Queries or a right column).
- **The OQL help stays as cBioLab had it**, not grown to fill the page.
- **cBioPortal's header on every page.** cBioLab's own pages and tools are reached through a labs flag.
- **UI pull requests carry screenshots**, so a page signed off here is reviewed by eye before it changes.

What was picked, by screen:

| Screen | Picked | Pull request |
|---|---|---|
| Header | cBioPortal's logo and menu, on every page (After). The light/dark switch, Copy link, import data (local) and sign-in show only with labs on; without it the page follows the system's light or dark | #526 |
| cBioLab's own links | Hidden by default. `?labs=on` shows them on a line under the header and is kept in the browser's localStorage; `?labs=off` turns it off (a small labs module that #526 adds) | #526 |
| Homepage | No Example Queries column (Before); the blurb and the AACR GENIE notice (After) | #526 |
| Cancer types | No nested OncoTree tree (Before): a flat side list; the study list itself is one plain list, with no priority group or cancer type headings, every study drawn | #528 |
| Action buttons | Before styles: Query By Gene solid, Explore Selected Studies outlined; the portal's words kept | #531 |
| Study list | The selection count once, just under the list (Before), in samples and patients; both quick select buttons, the portal's icons on each row, the Data type filter (After) | #520, #524, #527, #528 |
| Gene form | The modal dialog (Before), made larger; no "Selected Studies: … Modify" line, no example gene list ("User-defined List") dropdown, no OQL hint link | #520, #525 |
| Gene check pane | cBioLab's pane (Before), with buttons on each line: Remove for a symbol not found, Use for each choice of an alias or ambiguous symbol; no portal validator line | #520 |
| OQL help | cBioLab's (Before) | #525 |
| Look | The portal's colours and type on the homepage (After), with a dark version | #531 |

Effect on the plan in §5:

- Steps 5, 8 and 12 are dropped. #523 and #530 changed nothing after the review and are closed; #524 now sits on #520 and #531 on #529.
- Steps 4, 7 and 13 are changed as the table says.
- Steps 1–3, 6, 9–11 and 14 stand as built.

Settled after the review (JJ, 2026-12-17):

- **The count shows once, under the list**, in samples and patients; the count beside the chooser's heading is gone (#520).
- **The study list is one plain list.** The priority groups and cancer type headings are dropped, with `PRIORITY_STUDIES`; the search no longer matches groups (#528, #529).
- **cBioLab's own header tools need the labs flag:** the light/dark switch, Copy link, import data and sign-in (#526).

## Sign-off

Comparison and plan reviewed by: (name, date)
