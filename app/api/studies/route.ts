import { directConnections, withoutFailedQueries, PORTAL, PRIMARY, studiesChangeWhileRunning } from "../../../lib/ch.ts";
import { studiesFor, studyAbout, type StudyRow } from "../../../lib/study-list.ts";
import { federationPeers, peerPatientKinds, remoteStudies } from "../../../lib/federation-remote.ts";
import { instanceForStudy, restrictedByName, studyRouting } from "../../../lib/federation.ts";
import { peerForStudy } from "../../../lib/federation-remote.ts";
import { portalHold, type PortalHold } from "../../../lib/legacy-link.ts";
import type { StudyAccess } from "../../../lib/view-coverage.ts";
import { pack, throughCache, cacheVersion, resultEntry } from "../../../lib/next-cache.ts";
import { grantsUnread } from "../../../lib/study-access.ts";
import { ALL_STUDIES, withReaderAccess } from "../../../lib/study-access-store.ts";
import { connection } from "next/server";

async function allStudies(): Promise<StudyRow[]> {
  let failed = 0;
  const [per, remote] = await Promise.all([
    Promise.all(directConnections().map((c) =>
      studiesFor(c).catch(() => { failed++; return [] as StudyRow[]; }))),   // one bad peer must not empty the catalog
    remoteStudies()]);
  failed += remote.failed.length;
  // a study FEDERATION_PEERS routes to a peer is the peer's, as it is for the analysis engine
  const peerHeld = federationPeers();
  const seen = new Set<string>();
  const merged: StudyRow[] = [];
  for (const rows of [remote.rows, ...per]) for (const row of rows) {
    if (seen.has(row.id) || (row.instance !== "peer" && peerHeld.has(row.id))) continue;  // first instance wins a collision
    seen.add(row.id);
    merged.push(row);
  }
  merged.sort((a, b) => b.patients - a.patients);
  // ...but a catalog missing an instance is served, not kept for a day
  if (failed) throw new Partial(merged);
  return merged;
}
async function studiesEntry(_version: string): Promise<string> {
  "use cache: remote";
  resultEntry();
  return pack(await withoutFailedQueries(() => allStudies()));
}
/** what the reachable instances returned, when one of them did not answer */
class Partial extends Error { constructor(readonly rows: StudyRow[]) { super("an instance did not answer"); } }

export async function GET(req: Request) {
  await connection();
  try {
    // ?about=<study>: one study's name, description and PubMed id, for the Explore header; a peer's
    // study has none here (its database is not this instance's to read)
    const one = new URL(req.url).searchParams.get("about");
    if (one != null) {
      if (!/^[A-Za-z0-9._-]{1,120}$/.test(one)) return Response.json({ error: "a study id is letters, digits, '.', '_' and '-' (at most 120)" }, { status: 400 });
      const study = one;
      if (await peerForStudy(study)) return Response.json({ about: null });
      const conn = (await studyRouting()).get(study);
      if (!conn) return Response.json({ error: "Study '" + study + "' not found" }, { status: 400 });
      return Response.json({ about: await studyAbout(study, conn) });
    }
    let studies: StudyRow[];
    try { studies = await throughCache(async () => studiesEntry(await cacheVersion()), allStudies); }
    catch (e) { if (!(e instanceof Partial)) throw e; studies = e.rows; }
    // a page's assistant must not take grants that could not be read for none (lib/agent-access.ts)
    return Response.json(await withReaderAccess(req, ALL_STUDIES, async () => ({ studies: await withAccess(studies), ...(grantsUnread() ? { grantsUnread: true } : {}) })));
  } catch (e) {
    return Response.json({ error: String((e as Error)?.message || e) }, { status: 500 });
  }
}

/**
 * Each study's access (lib/view-coverage.ts), so the page offers only views it can draw, and whether
 * the portal at PORTAL_URL holds it (`portal`, lib/legacy-link.ts), so a portal page can open the
 * same page there. Read from this deployment's settings and the reader's grants on every request, outside the cache: a
 * changed setting applies at once.
 */
async function withAccess(rows: StudyRow[]): Promise<(StudyRow & { access?: StudyAccess; portal: PortalHold })[]> {
  const local = studiesChangeWhileRunning();
  return Promise.all(rows.map(async (row) => {
    const portal = portalHold(row, { portal: PORTAL, primary: PRIMARY.id, local, restricted: restrictedByName(row.id, row.name) });
    if (row.instance === "peer")
      return { ...row, portal, access: { instance: row.instanceLabel, patientLevel: false, remote: true, shares: [...peerPatientKinds(row.id)] } };
    try {
      const inst = await instanceForStudy(row.id);
      return { ...row, portal, access: { instance: inst.label, patientLevel: inst.mode === "patient-level", remote: false, shares: [], ...(inst.granted ? { granted: true } : {}) } };
    } catch { return { ...row, portal }; }   // not routed here (a collision's loser): access unknown, nothing held against it
  }));
}
