-- Who may read an aggregate-only study at patient level (lib/study-access-store.ts): a group named for
-- the study by an administrator, from /admin. Its members are whoever the group's own admins put in it
-- (0005), so a grant trusts them with the study; a deleted group takes its grants with it.
--
-- study_access_log records every grant and withdrawal made from /admin, with the group's name as it was.
--
-- Applied by `npm run db:migrate` (lib/migrate.ts), after 0013. Re-runnable.

create table if not exists study_access (
  study text not null check (study ~ '^[A-Za-z0-9._-]{1,120}$'),
  group_id uuid not null references user_group (id) on delete cascade,
  granted_by uuid references app_user (id),
  granted_at timestamptz not null default now(),
  primary key (study, group_id)
);
create index if not exists study_access_group_idx on study_access (group_id);

create table if not exists study_access_log (
  id bigint generated always as identity primary key,
  study text not null,
  -- no reference: the log outlives the group
  group_id uuid not null,
  group_name text not null,
  granted boolean not null,
  changed_at timestamptz not null default now(),
  changed_by uuid references app_user (id)
);

grant select, insert, delete on study_access to cohort_lab_app;
-- append-only for the app: it may read it back for /admin, never change it
grant select, insert on study_access_log to cohort_lab_app;
