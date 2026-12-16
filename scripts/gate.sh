#!/bin/bash
# Run the full gate — build, unit tests, e2e — in THIS folder, without
# disturbing the `next dev` server that serves it.
#
# The constraint is a shared directory, not a shared folder: `next dev` owns
# `.next`, so the build here goes to `.next-gate` via NEXT_DIST_DIR and the two
# coexist. (Serving a production build from a directory that is also built in is
# what silently broke the tailnet instance three times — each build rewrote the
# chunk hashes and deleted the ones the running server still referenced.)
#
# This used to run in a sibling worktree, which cost 1.2G to solve the same
# problem a config value solves.
#
# PORT defaults to 3100 but is overridable via GATE_PORT — needed so two
# sessions gating around the same time don't kill each other's e2e server
# mid-suite (fuser -k below would otherwise hit whichever session's server got
# there first).
#
# Usage:  scripts/gate.sh   (or  GATE_PORT=4100 scripts/gate.sh)
#
# With no argument it runs every stage. CI runs it as parallel jobs, one lane each, and the lanes
# together are the whole gate:
#   scripts/gate.sh local       unit, Postgres, planted sharing bugs, the Python port (no warehouse)
#   scripts/gate.sh warehouse   the checks that query the warehouse and cbioportal.org from a script
#   scripts/gate.sh e2e         build, then the browser suite and federation against that build
#
# The warehouse and e2e lanes read a second database (connection b, CLICKHOUSE2_*): the committed
# fixture study in a private ClickHouse the gate starts itself (scripts/peer-db.ts), on a port of
# its own derived from GATE_PORT (20000 + GATE_PORT % 10000; PEER_DB_PORT overrides), and stops
# when it ends unless it was already running. Its CLICKHOUSE2_* override any in .env.local.
set -euo pipefail
cd "$(cd "$(dirname "$0")/.." && pwd)"
export NEXT_DIST_DIR=.next-gate
PORT="${GATE_PORT:-3100}"
LANE="${1:-all}"
case "$LANE" in all|local|warehouse|e2e) ;; *) echo "usage: scripts/gate.sh [local|warehouse|e2e]"; exit 2 ;; esac
# Each stage prints a summary here; under CI (GitHub Actions sets CI=true) it prints its whole log,
# which is what a failed run needs to be diagnosed from.
summary() { if [ -n "${CI:-}" ]; then cat; else "$@"; fi; }
# every "== phase ==" line carries the wall clock and the seconds since the previous phase began
T0=$(date +%s); TP=$T0
phase() { local t; t=$(date +%s); echo "== $* == [$(date +%H:%M:%S) +$((t - TP))s, total $((t - T0))s]"; TP=$t; }

# what a gate leaves running is stopped when it ends: the warehouse checks run beside e2e (WPID),
# and the peer database, if this run started it
WPID="" PEER_STARTED=""
PEER_PORT="${PEER_DB_PORT:-$((20000 + PORT % 10000))}"
cleanup() {
  if [ -n "$WPID" ]; then { pkill -P "$WPID"; kill "$WPID"; } 2>/dev/null || true; fi
  if [ -n "$PEER_STARTED" ]; then node scripts/peer-db.ts --stop --port "$PEER_PORT" || true; fi
}
trap cleanup EXIT

# the second database: the fixture study (scripts/peer-db.ts), its CLICKHOUSE2_* exported for every
# stage and server after this
peer_db() {
  phase "peer database (test/fixtures/peer-study on 127.0.0.1:$PEER_PORT)"
  curl -sf -o /dev/null --max-time 2 "http://127.0.0.1:$PEER_PORT/ping" || PEER_STARTED=1
  local envs line
  envs=$(node --env-file-if-exists=.env.local scripts/peer-db.ts --port "$PEER_PORT")
  while IFS= read -r line; do export "${line?}"; done <<<"$envs"
}

# the venv: lint runs ruff from it, and /oncoprint-lab/cli runs this interpreter and draws with
# matplotlib, so a venv without the plot extra would turn that page's "not present" note into a traceback
python_venv() {
  phase "python venv"
  # where the system Python has no ensurepip (Debian/Ubuntu without python3-venv), uv builds it,
  # seeded with the pip the install below uses
  if [ ! -d python/.venv ]; then
    python3 -m venv python/.venv 2>/dev/null || { rm -rf python/.venv; uv venv --seed -q --python python3 python/.venv; }
  fi
  python/.venv/bin/pip install -q -e 'python[plot,dev]'
}

build() {
  phase "build (-> $NEXT_DIST_DIR)" && npm run build 2>&1 | summary tail -3
  # A GET route that never reads the request is prerendered at build time under Cache Components, and
  # then answers every request with what the build saw (no LOGIN_PASSWORD, no warehouse). Only these
  # routes are static on purpose; any other prerendered API response is that bug.
  local STATIC_API="api/version api/campaign/format" prerendered unexpected
  prerendered=$(cd "$NEXT_DIST_DIR/server/app" && find api -name '*.body' | sed 's/\.body$//' | sort)
  unexpected=$(comm -23 <(echo "$prerendered") <(tr ' ' '\n' <<<"$STATIC_API" | sort))
  if [ -n "$unexpected" ]; then
    echo "FAIL API routes prerendered at build time (call connection() from next/server first):"; echo "$unexpected"; exit 1
  fi
}

local_checks() {
  phase "unit"                      && npm test 2>&1 | summary grep -E "^# (tests|pass|fail)"
  phase "postgres (stores, migrations, triggers)" && npm run test:db 2>&1 | summary grep -E "^# (tests|pass|fail)"
  phase "access (planted sharing bugs)" && npm run check:access-mutants 2>&1 | summary grep -E "SURVIVED|planted access bugs"
  phase "python conformance (lib/oncoprint-*.ts vs python/cohortlab)"
  python/.venv/bin/python -m unittest discover -s python/tests -v 2>&1 | summary tail -20
}

# asserts a wall-clock budget, so it never runs beside other stages of the same gate
splitby_cost() {
  phase "splitBy cost"              && npm run check:splitby-perf 2>&1 | summary grep -E "^FAIL|checks passed|FAILED"
}

# The checks that query the warehouse (and cbioportal.org) from a script, without a server. They run
# outside the Next result cache and ask the same questions of the same studies over and over, so
# they share one cache of the warehouse's answers for this run (CH_RUN_CACHE, lib/ch.ts): a folder
# on disk (not /tmp, which may be memory), deleted when the lane ends. A subshell, so the variable
# never reaches the e2e server, which caches through Next and must see the database's own answers.
warehouse_checks() (
  mkdir -p .gate-cache
  # a run killed before its trap ran leaves its folder; none is read by a later run
  find .gate-cache -mindepth 1 -maxdepth 1 -mmin +720 -exec rm -rf {} +
  CH_RUN_CACHE=$(mktemp -d .gate-cache/run-XXXXXX)
  export CH_RUN_CACHE="$PWD/$CH_RUN_CACHE"
  trap 'rm -rf "$CH_RUN_CACHE"' EXIT
  phase "counts against cBioPortal" && npm run check:portal 2>&1 | summary grep -E "^FAIL|comparisons"
  phase "cohort logic"              && npm run check:cohorts 2>&1 | summary grep -E "^FAIL|cohort-logic checks"
  phase "pooled paths, independent counts" && npm run check:pooled 2>&1 | summary grep -E "^FAIL|pooled checks"
  # every gallery example run once: they run, give their pinned counts (docs:check), and their method
  # scripts reproduce them (check:methods)
  phase "examples: docs, pinned counts, method scripts" && npm run check:examples 2>&1 | summary grep -E "^FAIL|method records present|FAILED"
  phase "denominators"              && npm run check:denominators 2>&1 | summary grep -E "^FAIL|checks passed|FAILED"
  phase "gene facets"               && npm run check:genefacets 2>&1 | summary grep -E "^FAIL|checks passed|FAILED"
  phase "mutation-type tables"      && npm run check:mutationtypes 2>&1 | summary grep -E "^FAIL|checks passed|FAILED"
  phase "treatment tables"          && npm run check:treatments 2>&1 | summary grep -E "^FAIL|checks passed|FAILED"
  phase "violin tables"             && node --env-file=.env.local scripts/check-violin.ts 2>&1 | summary grep -E "^FAIL|checks passed|FAILED"
  phase "value folding"             && npm run check:values 2>&1 | summary grep -E "^FAIL|checks passed|FAILED"
  phase "oncoprint patient values"  && npm run check:oncoprint-values 2>&1 | summary grep -E "^FAIL|value checks passed|FAILED"
  phase "oncoprint mutation spectrum" && npm run check:oncoprint-spectrum 2>&1 | summary grep -E "^FAIL|spectrum checks passed|FAILED"
  phase "OncoKB by tumour type" && npm run check:oncokb-tumor-type 2>&1 | summary grep -E "^FAIL|tumour-type checks passed|FAILED"
  phase "OncoKB for structural variants" && npm run check:oncokb-sv 2>&1 | summary grep -E "^FAIL|OncoKB SV checks passed|FAILED"
  phase "OncoKB cancer gene list" && npm run check:oncokb-cancer-gene 2>&1 | summary grep -E "^FAIL|OncoKB cancer gene checks passed|FAILED"
  phase "SV calls' levels and the OncoKB sort value" && npm run check:sv-levels 2>&1 | summary grep -E "^FAIL|SV level checks passed|FAILED"
  phase "fusions on the mutations tab" && npm run check:mutation-fusions 2>&1 | summary grep -E "^FAIL|mutation fusion checks passed|FAILED"
  phase "mutation table columns"   && npm run check:mutation-columns 2>&1 | summary grep -E "^FAIL|mutation column checks passed|FAILED"
  phase "mutation tab states (empty gene, germline)" && npm run check:mutation-tab-states 2>&1 | summary grep -E "^FAIL|mutation tab state checks passed|FAILED"
  phase "germline mutation frequency" && npm run check:germline-frequency 2>&1 | summary grep -E "^FAIL|germline frequency checks passed|FAILED"
  phase "duplicate counts (mutations, structural variants)" && npm run check:table-duplicates 2>&1 | summary grep -E "^FAIL|table duplicate checks passed|FAILED"
  phase "filtered table's samples and patients" && npm run check:table-kept-units 2>&1 | summary grep -E "^FAIL|table kept unit checks passed|FAILED"
  phase "patient allele frequency"  && npm run check:patient-vaf 2>&1 | summary grep -E "^FAIL|patient VAF checks passed|FAILED"
  phase "Genomic Evolution annotation" && node --env-file=.env.local scripts/check-evolution-annotation.ts 2>&1 | summary grep -E "^FAIL|evolution annotation checks passed|FAILED"
  phase "mutation table search narrows the lollipop" && npm run check:mutation-search-lollipop 2>&1 | summary grep -E "^FAIL|mutation search lollipop checks passed|FAILED"
  phase "mutation tab driver settings" && npm run check:mutation-driver-settings 2>&1 | summary grep -E "^FAIL|mutation driver settings checks passed|FAILED"
  phase "patient structural variants" && npm run check:patient-sv 2>&1 | summary grep -E "^FAIL|patient SV checks passed|FAILED"
  phase "patient tables' Mutation Type" && npm run check:patient-tables 2>&1 | summary grep -E "^FAIL|patient table checks passed|FAILED"
  phase "hotspot drivers"           && npm run check:hotspot-drivers 2>&1 | summary grep -E "^FAIL|hotspot driver checks passed|FAILED"
  phase "Results tabs' OQL"         && npm run check:results-oql 2>&1 | summary grep -E "^FAIL|results OQL checks passed|FAILED"
  phase "study view density"         && npm run check:density 2>&1 | summary grep -E "^FAIL|all passed|failure"
  phase "study view case lists"      && npm run check:case-lists 2>&1 | summary grep -E "^FAIL|all case-list checks passed|FAILED"
  phase "query page data type counts" && npm run check:data-types 2>&1 | summary grep -E "^FAIL|all data type checks passed|FAILED"
  phase "study view conflicting levels" && npm run check:conflicting-levels 2>&1 | summary grep -E "^FAIL|all conflicting-level checks passed|FAILED"
  phase "study view chart freq"      && npm run check:chart-freq 2>&1 | summary grep -E "^FAIL|all passed|failure"
  phase "study view gene panels"     && npm run check:gene-panels 2>&1 | summary grep -E "^FAIL|all .*passed|failure"
  phase "comparison alteration types" && npm run check:enrichment-events 2>&1 | summary grep -E "^FAIL|enrichment event checks"
  phase "plot statistics"           && npm run check:plot-stats 2>&1 | summary grep -E "^FAIL|plot statistics checks passed|FAILED"
  phase "warehouse checks done ($(ls "$CH_RUN_CACHE" | wc -l) distinct statements asked)"
)

# the browser suite against the build, then federation; sets RC rather than stopping at a failure
e2e() {
  phase "e2e"
  fuser -k $PORT/tcp >/dev/null 2>&1 || true
  sleep 2
  # the development sign-in for this run: saved cohorts and analyses need someone signed in (lib/auth.ts)
  export AUTH_DEV_LOGIN=1
  # and no Postgres: saved cohorts and custom data go to the server's own in-memory Postgres
  # (lib/db.ts), so a gate run starts empty and never writes to the real database. An empty value
  # is kept by Next (it does not overwrite a variable that is already set from .env.local), and
  # lib/db.ts treats it as unset.
  # The homepage's query opens cBioLab's own Results page here (QUERY_PAGES): the suite checks those
  # pages through it. Its way to cBioPortal is checked below, on a server of its own.
  (DATABASE_URL= SUPABASE_DB_URL= QUERY_PAGES=cbiolab npm start -- -p $PORT >/tmp/gate-server-$PORT.log 2>&1 &)
  for _ in $(seq 1 40); do curl -sf -o /dev/null --max-time 5 "http://127.0.0.1:$PORT/lab" && break; sleep 3; done
  set +e; E2E_PORT=$PORT E2E_LOGIN_EMAIL=e2e@gate.test node e2e.cjs; RC=$?; set -e
  fuser -k $PORT/tcp >/dev/null 2>&1 || true
  # Patient-level federation: the same build restarted with its second database (the fixture study)
  # served to itself as a simulated peer through its own federation API (lib/loopback-peer.ts), both
  # sides' rules allowing timelines and alterations.
  phase "e2e: federation (simulated peer)"
  sleep 2
  (DATABASE_URL= SUPABASE_DB_URL= PORT=$PORT LOOPBACK_PEER=b FEDERATION_DISCLOSE_PATIENTS='*:timeline+alterations+oncoprint' FEDERATION_ACCEPT_PATIENT_LEVEL='*:timeline+alterations+oncoprint' \
    npm start -- -p $PORT >/tmp/gate-server-fed-$PORT.log 2>&1 &)
  for _ in $(seq 1 40); do curl -sf -o /dev/null --max-time 5 "http://127.0.0.1:$PORT/lab" && break; sleep 3; done
  set +e; E2E_PORT=$PORT node scripts/e2e-federation.cjs; FRC=$?; set -e
  fuser -k $PORT/tcp >/dev/null 2>&1 || true
  [ $RC -eq 0 ] && RC=$FRC
  # The homepage's query on today's cBioPortal (QUERY_PAGES=cbioportal): the same build restarted, its
  # Study View limit low enough to refuse two studies; the portal's pages are answered in the browser.
  phase "e2e: the homepage's query on cBioPortal"
  sleep 2
  (DATABASE_URL= SUPABASE_DB_URL= QUERY_PAGES=cbioportal STUDYVIEW_MAX_SAMPLES=1000 npm start -- -p $PORT >/tmp/gate-server-query-$PORT.log 2>&1 &)
  for _ in $(seq 1 40); do curl -sf -o /dev/null --max-time 5 "http://127.0.0.1:$PORT/lab" && break; sleep 3; done
  set +e; E2E_PORT=$PORT node scripts/e2e-query-pages.cjs; QRC=$?; set -e
  fuser -k $PORT/tcp >/dev/null 2>&1 || true
  [ $RC -eq 0 ] && RC=$QRC
  return 0
}

phase "$(git branch --show-current 2>/dev/null || echo detached) @ $(git rev-parse --short HEAD)$([ -n "$(git status --porcelain)" ] && echo ' + uncommitted changes') [$LANE]"
RC=0
case "$LANE" in
  local)     python_venv; local_checks ;;
  warehouse) peer_db; splitby_cost; warehouse_checks ;;
  e2e)       python_venv; peer_db; build; e2e ;;
  all)
    python_venv
    # CI runs lint as a job of its own
    if [ -z "${GATE_SKIP_LINT:-}" ]; then phase "lint (eslint, knip, ruff)" && npm run lint 2>&1 | summary tail -15; fi
    build
    local_checks
    peer_db
    splitby_cost
    # The warehouse checks mostly wait on the network, so by default they run beside e2e, which
    # mostly waits on the browser: several minutes less for a little more memory at peak. Their
    # ClickHouse concurrency is halved (lib/ch.ts) so the two together stay near what one process
    # alone may have in flight. GATE_SERIAL=1 runs them first instead, where the box has no room.
    if [ -n "${GATE_SERIAL:-}" ]; then
      warehouse_checks
      e2e
    else
      WLOG=/tmp/gate-warehouse-$PORT.log
      phase "warehouse checks: started beside e2e, reported after it (log: $WLOG)"
      (CLICKHOUSE_MAX_INFLIGHT=4 warehouse_checks >"$WLOG" 2>&1) & WPID=$!
      e2e
      phase "warehouse checks (ran beside e2e)"
      set +e; wait $WPID; WRC=$?; set -e
      cat "$WLOG"
      [ $RC -eq 0 ] && RC=$WRC
    fi
    ;;
esac
phase "done"
exit $RC
