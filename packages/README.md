# Packages

The tools run against a database rather than served by the app.

## How they are built and used

**Packages** (`packages/`, npm workspaces; root `package.json` `workspaces`) — what is run against a
database rather than served: `@cbiolab/importer` (a study folder into cBioPortal's tables, [LOCAL.md](../docs/LOCAL.md)),
`@cbiolab/annotation-sync` (the annotation stores, [ANNOTATION.md](../docs/ANNOTATION.md)) and `@cbiolab/clickhouse`, the HTTP client the
two share. Each ships TypeScript source (`exports` point at `src/*.ts`; Node strips types, Next
transpiles them through `transpilePackages`), has its command in `bin/` and its tests in `test/`
(`npm test` runs them; coverage counts `packages/*/src/` as an area of its own). The app's way to
ClickHouse stays `lib/ch.ts`: a package's client sends through a connection's `send` when one is
given, and `lib/import-conn.ts` gives local mode's import page one that calls `chWrite`. The app
never imports the annotation sync, and the importer only under `app/import/` and `app/api/import/`
— `test/boundary.test.ts` holds both.
