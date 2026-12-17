# The result cache

How results are cached, and what a cached function must do. CLAUDE.md invariant 11 is the rule.

## How it works

**The result cache** (`lib/next-cache.ts`; Next 16 Cache Components, `'use cache: remote'`) —
CLAUDE.md invariant 11. On Vercel it is Runtime Cache, shared by every function instance;
elsewhere it is process memory. Analyses, oncoprint contracts, Explore, the study catalog and the
study list all go through it, from the web routes, `/api/mcp` and chat alike.
- **A deploy clears it** (Next keys every entry by deployment), a data import or OncoKB release
  does too (`dataVersion()` is an argument of every cached function), and entries regenerate
  after a day.
- **Only a returned value is stored.** A refusal, a partial answer (an instance that did not
  reply) or an abandoned query must THROW, or it is served to everyone for a day.
- **Read through `throughCache(cached, direct)`.** A production build replaces the message of
  anything thrown inside a cached function, so when the cached call throws the direct one runs
  and reports the real error. It also covers a cache that cannot be read.
- **An administrator clears it, and changes federation settings, at `/admin`** (the users in
  `ADMIN_EMAILS`; account menu → Admin). `lib/settings.ts`: an `app_setting` row overrides the
  environment variable of the same name for every process within seconds; federation code reads
  those settings through `setting(name)`, never `process.env`. `cacheVersion()` (data version plus
  the settings' fingerprint, which includes the last clear) is every cached entry's key argument —
  cohort locks keep `dataVersion()` alone. Database addresses and credentials are never editable.
  The same page grants aggregate-only studies to groups (`lib/study-access-store.ts`); an answer
  under a grant skips this cache.
- **`RESULT_CACHE=off` turns it off.** `throughCache` then runs the direct call on every request,
  so a server answers everything cold — for measuring what a first reader waits for. Without a
  cache handler configured (anywhere but Vercel), the cache is the Node process's own LRU
  (`cacheMaxMemorySize`, 50 MB unless `RESULT_CACHE_MB` says otherwise): lost on restart, and not
  shared between replicas.
- **Arguments are the key.** A cached function takes only serializable arguments and computes
  everything else itself; a function passed in cannot be called. Anything that changes the
  answer must be an argument.
- Entries are gzipped JSON as base64 text (`pack`): Runtime Cache refuses items over 2 MB, and
  has handed typed arrays back corrupted.
- `next/cache` exists only under Next, so the stdio MCP server, CLI and tests run the engine
  uncached; `registerTools` takes the engine to use.
