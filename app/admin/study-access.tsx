"use client";
// /admin's grants: which groups read which aggregate-only studies at patient level
// (lib/study-access-store.ts, app/api/admin/access/route.ts).
import { useCallback, useEffect, useState } from "react";
import { Loader2, Plus, X } from "lucide-react";
import { Button } from "../_ui/button";
import { Input } from "../_ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../_ui/select";
import { ErrorAlert } from "../_ui/error-alert.tsx";
import { TB } from "../_ui/toolbar.ts";
import type { AccessReport, GroupChoice } from "../../lib/study-access-store.ts";

async function call(body?: object): Promise<AccessReport> {
  const r = await fetch("/api/admin/access", body && { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({ error: "the server answered " + r.status }));
  if (!r.ok || j.error) throw new Error(j.error || "the server answered " + r.status);
  return j;
}

const people = (g: GroupChoice) => g.members + (g.members === 1 ? " member" : " members") + ", managed by " + (g.admins.join(", ") || "nobody");

export function StudyAccess() {
  const [report, setReport] = useState<AccessReport | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [study, setStudy] = useState("");
  const [group, setGroup] = useState("");

  const run = useCallback(async (body?: object) => {
    setBusy(true); setErr(null);
    try { setReport(await call(body)); return true; }
    catch (e) { setErr(String((e as Error).message || e)); return false; }
    finally { setBusy(false); }
  }, []);
  useEffect(() => { void run(); }, [run]);

  const grant = async () => {
    const g = report?.groups.find((x) => x.id === group);
    if (!g || !confirm("Let “" + g.name + "” (" + people(g) + ") read the patients of " + study.trim() + "? Whoever the group's admins add later can read them too.")) return;
    if (await run({ action: "grant", study: study.trim(), group })) { setStudy(""); setGroup(""); }
  };

  return (
    <section className="admin-section" aria-labelledby="access-h">
      <h2 id="access-h">Patient-level access</h2>
      <p>
        A group named here reads an aggregate-only study as if it were an ordinary one, in this app, while signed in. Everyone
        else, the MCP tools and other instances still get aggregates only. A group&apos;s own admins decide who is in it, so a grant trusts them with the study.
      </p>
      {err && <ErrorAlert>{err}</ErrorAlert>}
      {!report && !err && <p className="meta"><Loader2 className="inline size-4 animate-spin" /> loading…</p>}
      {report && <>
        {report.grants.length === 0 ? <p className="meta">No group has been granted a study.</p> : (
          <table className="admin-table" data-grants>
            <thead><tr><th scope="col">study</th><th scope="col">group</th><th scope="col">granted</th><th scope="col"><span className="sr-only">withdraw</span></th></tr></thead>
            <tbody>
              {report.grants.map((a) => (
                <tr key={a.study + " " + a.group.id}>
                  <td><code>{a.study}</code></td>
                  <td>{a.group.name}<div className="meta">{people(a.group)}</div></td>
                  <td className="meta">{new Date(a.at).toLocaleString()}{a.by && " by " + a.by}</td>
                  <td><Button variant="ghost" size="sm" className={TB} disabled={busy} aria-label={"withdraw " + a.study + " from " + a.group.name}
                    onClick={() => void run({ action: "withdraw", study: a.study, group: a.group.id })}><X />withdraw</Button></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {report.groups.length === 0 ? <p className="meta">There are no groups yet. Anyone signed in can create one from their saved work.</p> : (
          <form className="mt-3 flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); void grant(); }}>
            <Input value={study} onChange={(e) => setStudy(e.target.value)} list="aggregate-only-studies" aria-label="study" placeholder="study id" className="h-8 w-72 font-mono text-sm" />
            <datalist id="aggregate-only-studies">{report.studies.map((s) => <option key={s} value={s} />)}</datalist>
            <Select value={group} onValueChange={setGroup}>
              <SelectTrigger size="sm" className="min-w-60" aria-label="group"><SelectValue placeholder="group" /></SelectTrigger>
              <SelectContent>{report.groups.map((g) => <SelectItem key={g.id} value={g.id}>{g.name} ({people(g)})</SelectItem>)}</SelectContent>
            </Select>
            <Button type="submit" size="sm" className={TB} disabled={busy || !study.trim() || !group}
              data-tip={!study.trim() || !group ? "name a study and a group first" : "let this group read the study's patients"}>
              {busy ? <Loader2 className="animate-spin" /> : <Plus />}grant</Button>
          </form>
        )}
        {report.log.length > 0 && <details className="mt-3">
          <summary>Recent changes</summary>
          <ul className="meta">{report.log.map((l, i) => <li key={i}>{new Date(l.at).toLocaleString()}: {l.by ?? "someone"} {l.granted ? "granted" : "withdrew"} <code>{l.study}</code> {l.granted ? "to" : "from"} {l.group}</li>)}</ul>
        </details>}
      </>}
    </section>
  );
}
