// Which groups may read which aggregate-only studies at patient level (db/migrations/0014_study_access.sql),
// granted and withdrawn by an administrator at /admin, and the request boundary that applies it.
//
// A group's members are managed by the group's own admins (lib/groups.ts), so granting a group trusts
// them to decide who reads the study; the report /admin shows names them.
import { dbQuery } from "./db.ts";
import { AccessError, principalFor } from "./auth.ts";
import { refreshSettings } from "./settings.ts";
import { aggregateOnlyInstances, aggregateOnlyStudies } from "./aggregate-only.ts";
import { STUDY } from "./ch.ts";
import { withGrantedStudies, withUnreadGrants } from "./study-access.ts";
import { namedIn, namesAStudy } from "./study-access-names.ts";

const STUDY_ID = /^[A-Za-z0-9._-]{1,120}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The studies a user's groups were granted; none for a disabled user. Asked on every request, so a withdrawal applies to the next one. */
export async function grantedStudies(principal: string): Promise<string[]> {
  const rows = await dbQuery<{ study: string }>(
    "select distinct a.study from study_access a join group_member m on m.group_id = a.group_id join app_user u on u.id = m.user_id" +
    " where m.user_id = $1 and u.disabled_at is null order by a.study", [principal]);
  return rows.map((r) => r.study);
}

/** Every study, for an answer that is about all of them (the study list). */
export const ALL_STUDIES = Symbol("all studies");

/**
 * Run `fn` with the access of the request's signed-in reader to the granted studies `uses` names: the
 * document, definition or parameters the answer is for. One that names no study is about the default
 * one. A study the body does not name stays aggregate-only, and so does everything when the grants
 * cannot be read.
 */
export async function withReaderAccess<T>(req: Request, uses: unknown, fn: () => Promise<T>): Promise<T> {
  const principal = principalFor(req);
  if (!principal) return fn();
  await refreshSettings();
  if (!aggregateOnlyStudies().length && !aggregateOnlyInstances().length) return fn();
  let mine: string[];
  try { mine = await grantedStudies(principal); }
  catch (e) {
    console.warn("[access] could not read study grants, so none apply:", String((e as Error)?.message || e));
    return withUnreadGrants(fn);
  }
  const open = uses === ALL_STUDIES ? mine : namesAStudy(uses) ? namedIn(uses, mine) : mine.filter((s) => s === STUDY);
  return open.length ? withGrantedStudies(open, fn) : fn();
}

export interface GroupChoice { id: string; name: string; members: number; admins: string[] }
export interface AccessReport {
  grants: { study: string; group: GroupChoice; at: string; by: string | null }[];
  /** every group of the deployment, to grant to */
  groups: GroupChoice[];
  /** the studies held to aggregates by name, to offer; a whole instance's are typed */
  studies: string[];
  log: { study: string; group: string; granted: boolean; at: string; by: string | null }[];
}

const iso = (d: Date | string) => new Date(d).toISOString();

export async function accessReport(): Promise<AccessReport> {
  await refreshSettings();
  const groups = (await dbQuery<{ id: string; name: string; members: string | number; admins: string[] | null }>(
    "select g.id, g.name, count(m.user_id) as members, array_agg(u.email order by u.email) filter (where m.role = 'admin') as admins" +
    " from user_group g left join group_member m on m.group_id = g.id left join app_user u on u.id = m.user_id group by g.id, g.name order by lower(g.name), g.id"))
    .map((r): GroupChoice => ({ id: r.id, name: r.name, members: Number(r.members), admins: r.admins ?? [] }));
  const byId = new Map(groups.map((g) => [g.id, g]));
  const grants = (await dbQuery<{ study: string; group_id: string; granted_at: Date | string; email: string | null }>(
    "select a.study, a.group_id, a.granted_at, u.email from study_access a left join app_user u on u.id = a.granted_by order by a.study, a.granted_at"))
    .flatMap((r) => { const group = byId.get(r.group_id); return group ? [{ study: r.study, group, at: iso(r.granted_at), by: r.email }] : []; });
  const log = (await dbQuery<{ study: string; group_name: string; granted: boolean; changed_at: Date | string; email: string | null }>(
    "select l.study, l.group_name, l.granted, l.changed_at, u.email from study_access_log l left join app_user u on u.id = l.changed_by order by l.id desc limit 50"))
    .map((r) => ({ study: r.study, group: r.group_name, granted: r.granted, at: iso(r.changed_at), by: r.email }));
  return { grants, groups, studies: aggregateOnlyStudies(), log };
}

/** Grant a study to a group, or withdraw it. Both are logged in the same statement; one that changes nothing is not. */
export async function setAccess(study: unknown, groupId: unknown, granted: boolean, by: string): Promise<void> {
  if (typeof study !== "string" || !STUDY_ID.test(study)) throw new Error("name a study by its id");
  const [g] = typeof groupId === "string" && UUID.test(groupId) ? await dbQuery<{ id: string }>("select id from user_group where id = $1", [groupId]) : [];
  if (!g) throw new AccessError("no such group", 404);
  const change = granted
    ? "insert into study_access (study, group_id, granted_by) values ($1, $2, $3) on conflict do nothing returning study, group_id"
    : "delete from study_access where study = $1 and group_id = $2 returning study, group_id";
  await dbQuery("with c as (" + change + ") insert into study_access_log (study, group_id, group_name, granted, changed_by)" +
    " select c.study, c.group_id, g.name, $4::boolean, $3::uuid from c join user_group g on g.id = c.group_id", [study, g.id, by, granted]);
}
