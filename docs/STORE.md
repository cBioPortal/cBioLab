# Saved data, sign-in and sharing

What people keep, who they are, and who may read what they keep. [ARCHITECTURE.md](ARCHITECTURE.md) says where
these parts sit; the settings are in [ENVIRONMENT.md](ENVIRONMENT.md).

## The writable store

**The writable store** (`lib/db.ts`, the only Postgres client): saved cohorts and analyses,
campaigns and custom data. `DATABASE_URL` (or its older name `SUPABASE_DB_URL`) names the
Postgres; without one, outside Vercel production, `lib/db.ts` runs an in-process Postgres
(PGlite) itself — in `.data/pglite` under `next dev`, in memory otherwise (so every gate run
starts empty) — so there is one SQL path and no second, hand-written store to keep in step.
**Migrations** are `db/migrations/*.sql`, applied in name order by **`lib/migrate.ts`**, which
records each in `schema_migrations`; every migration must stay re-runnable (`if not exists`,
`drop trigger if exists`). A configured database is migrated only by `npm run db:migrate`
(`npm run db:status` lists applied and pending), never by the app — run it before deploying
code that needs a new migration. The in-process database migrates itself on first use.
**Two roles:** the app connects as `cohort_lab_app` (`0009_app_role.sql`), granted per table only
what the app does — no truncate, no DDL, no delete of a stored version, insert-only access logs —
and migrations run as the tables' owner (`MIGRATION_DATABASE_URL`). A new table needs its grant in
its migration (`test:db` refuses one without). The tests' stores run as that role too, so a
statement it was not granted fails there. The same migration takes every table away from
Supabase's REST API roles (`anon`, `authenticated`), which Supabase grants by default.

## Signing in

**Signing in** (`lib/auth.ts`, the header's Sign in) guards custom data, saved
cohorts/analyses (`/api/artifacts`) and campaign changes; exploring, analyses, `?doc=` links and
MCP need none. A deployment has ONE way in: an OpenID Connect provider (`lib/oidc.ts`;
`AUTH_OIDC_ISSUER`/`_CLIENT_ID`/`_CLIENT_SECRET`, optional `AUTH_OIDC_LABEL`, `AUTH_URL` behind a
proxy — Google on Vercel, MSK's Keycloak realm `msk` on the private cluster), and/or the
development sign-in (`AUTH_DEV_LOGIN=1`: any email, no password; refused on Vercel production;
what `scripts/gate.sh` and session dev servers use). A session is an httpOnly cookie signed with
`AUTH_SESSION_SECRET` naming the user; stores decide by that user's id. **People** are
`lib/users.ts` (`db/migrations/0004_users.sql`): a sign-in is found by provider + subject, and
joins an existing user (e.g. one added by email) only through a provider-VERIFIED email. Rows
from before accounts have no owner and are seen by nobody until `npm run db:claim-legacy --
<email>` gives them to someone. The OIDC flow is tested end to end against a stand-in provider
(`test/oidc.test.ts`).

## Sharing and groups

**Sharing** (`lib/access.ts` — THE place the rules live; `db/migrations/0005_sharing.sql`): a saved
cohort, analysis or custom dataset has an owner and a sharing — `visibility` private | group |
public (everyone signed in to the deployment), ONE `group_id`, and `group_can_edit`. The owner
alone deletes or reshares, and only with a group they belong to; a stale edit is refused (409,
`saved_artifacts.version`). Lists filter in SQL (`readableWhere`), single items in code
(`canRead`/`canWrite`/`canShare`); both stores call it, never a rule of their own. Sharing an
analysis wider than a custom dataset it pins returns `warnings` naming the dataset — patient-level
data is never shared but by its own owner, explicitly. **Groups** (`lib/groups.ts`) are run by
their admins (always at least one); people are added by email, signed in yet or not, found by
name or email prefix among those who have signed in (`searchUsers`, `GET /api/users?q=`); deleting
a group makes what it shared private. The access matrix is in `test/support/store-contracts.ts`
(`sharingContract`), and `npm run check:access-mutants` (a gate stage) plants six sharing bugs
into a copy of `lib/access.ts` and requires each to fail it. A change to the rules updates both.
On the page, the reader's OWN items stay keyed by name (`use-saved.ts`); others' come separately,
keyed by id, since two people may use one name. UI: `app/lab/share-dialog.tsx` (owner only; from
the saved-work manager's badges), its "Shared with you" sections and its Groups tab.
Opening someone else's analysis
gives a working copy that remembers its source (`use-workspace.ts` `sharedOpen`); where the group
may edit, the workspace dialog's "Save to theirs" saves back from the version opened.

## Custom data

**Custom data** — a researcher's uploaded annotations, named `custom:<dataset>/<COLUMN>` and
usable anywhere a clinical attribute is, stored on the server only (the browser keeps
nothing — `app/lab/custom-data-client.ts` attaches references). **`lib/custom-data.ts`**: for
each request `clinicalTable(db, attrs)` / `clinicalMetaTable(db)` merge the named datasets into the clinical
tables as ClickHouse external tables. **Every read of `clinical_data_derived` or
`clinical_attribute_meta` goes through those two functions** — a new reader that names the
table directly silently ignores uploads. `attrs` is what the statement reads ("all" only when it
truly reads every attribute), so a statement about built-in attributes gets the plain table and
ships nothing. `lib/custom-data-server.ts` is the request boundary (patient-level studies only,
id matching, "save as feature" membership). Results that use uploads bypass the shared cache;
a document naming an upload the request lacks is refused (`assertCustomDataPresent`).
**Server-stored custom data** (`lib/custom-store.ts`, the only module touching its tables):
enabled only where the deployment signs people in, each dataset its saver's. A document pins
what it uses as `uploads: [{as, dataset, version}]` (added by the page on run); requests send
`customRefs` and the server loads the pinned, immutable version.
