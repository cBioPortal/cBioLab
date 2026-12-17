# Provenance, method records and build identity

How a result says where its numbers came from (CLAUDE.md invariants 2 and 12).

## Sources and queries

**Provenance** (`lib/provenance.ts`) — every result lists its `sources`: each database and
federation peer, with what a peer reports about itself in every answer (name, build, each study's
import date), and each view's participation points into that list. The document panel shows each
cohort's compiled SQL, and every view shows the aggregate queries that produced its numbers
(resolvers log what they run; a peer returns its own log, marked as having executed there).

## Method records and notebooks

**Method records** (`lib/method.ts`) — CLAUDE.md invariant 12. A view's result carries each step
from its queries' rows to its numbers, built from the values that computation used, plus a Python
script that recomputes the numbers with standard libraries; `check:methods` re-runs them
([`docs/TESTING.md`](TESTING.md)). Numbers and settings in a record's text come from variables or
named constants, never typed in. **A record's script is also a notebook**: the panel's "download
as notebook" posts the document to `POST /api/analysis/notebook`, which re-runs it, rebuilds the
files the script reads from the view's own recorded queries (`lib/method-data.ts` — the same code
`check:methods` runs, so the export is what was checked; no SQL is ever accepted from a caller)
and assembles the `.ipynb` (`lib/method-notebook.ts`). A view with rows from a federated peer is
refused (403) and the notebook is capped at `NOTEBOOK_MAX_BYTES` (413). A new view kind whose
script reads a file needs its rebuild in `methodFiles`, or the notebook says the file is missing.

## The build

**Every build knows its commit.** `next.config.mjs` stamps it as `GIT_COMMIT`: Vercel's
`VERCEL_GIT_COMMIT_SHA`, else a `GIT_COMMIT` passed in (the Docker image takes it as a build
argument — `.git` is not in its context — and CI passes `github.sha`), else `git rev-parse HEAD`
with `+dirty` for a changed tree; `next dev` says `dev`. `lib/build-info.ts` reads it; every page's
footer shows it, linked to the commit, and `GET /api/version` returns it. A build that could find
no commit (a hand-run `docker build` without `--build-arg GIT_COMMIT=…`) reads "unknown", never
blank.
