"use client";
// The homepage, as cBioPortal's: choose studies, then explore them or query them by gene
// (query-flow.tsx) — on today's cBioPortal, or on cBioLab's own pages, as the deployment's
// QUERY_PAGES says (lib/results-settings.ts). The selection is in the URL (?studies=a,b), so a
// refresh or a shared link lands on it. With cBioPortal's pages it wears the portal's frame
// (lib/portal-frame.ts): its header, the deployment's blurb, a right column of Example Queries and,
// on the public portal, its AACR GENIE notice over the list. A query cBioPortal's Study View hands
// over through localStorage (its Query button) is read once (lib/legacy-submission.ts).
import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { SiteHeader } from "../_ui/site-header.tsx";
import { QueryFlow } from "./query-flow.tsx";
import { usePublicEnv } from "../_env/public-env-context.tsx";
import { queryPages } from "../../lib/results-settings.ts";
import { homepageBlurb, isPublicPortal, portalBase } from "../../lib/portal-frame.ts";
import { ExampleQueries, GenieNotice } from "./portal-frame.tsx";
import { LEGACY_SUBMISSION_KEY, readLegacySubmission, type LegacySubmission } from "../../lib/legacy-submission.ts";

/** the selection written back in place: ticking studies is not a history entry */
function writeStudies(ids: string[]) {
  try { history.replaceState(null, "", ids.length ? "/?" + new URLSearchParams({ studies: ids.join(",") }).toString() : "/"); }
  catch { /* URL state is a convenience, never a failure */ }
}

/**
 * The Study View's hand-over (lib/legacy-submission.ts): read once, after the first render, and
 * removed, as the portal's QueryStore does; undefined until read. A ref keeps a second run of the
 * effect (React's development check) from reading the key it has just removed.
 */
function useStudyViewHandover(): LegacySubmission | { error: string } | null | undefined {
  const [got, setGot] = useState<LegacySubmission | { error: string } | null | undefined>(undefined);
  const read = useRef(false);
  useEffect(() => {
    if (read.current) return;
    read.current = true;
    let raw: string | null = null;
    try { raw = localStorage.getItem(LEGACY_SUBMISSION_KEY); localStorage.removeItem(LEGACY_SUBMISSION_KEY); }
    catch { /* storage refused: nothing was handed over */ }
    setGot(readLegacySubmission(raw));
  }, []);
  return got;
}

export function HomePage() {
  const q = useSearchParams();
  const linked = [...new Set((q.get("studies") || q.get("study") || "").split(",").map((s) => s.trim()).filter((s) => /^[A-Za-z0-9._-]+$/.test(s)))];
  const env = usePublicEnv();
  const portal = queryPages(env) === "cbioportal";
  const handover = useStudyViewHandover();
  const handed = handover && !("error" in handover) ? handover : null;
  // the Study View's studies are added to the address's, as the portal's setParamsFromLocalStorage adds them
  const studies = handed ? [...new Set([...linked, ...handed.studies])] : linked;
  useEffect(() => { if (handed?.studies.length) writeStudies(studies); }, [handed]);   // eslint-disable-line react-hooks/exhaustive-deps -- once, when the hand-over is read
  const unread = handover && "error" in handover ? <p role="alert" className="error">{handover.error}</p> : null;
  // started again once the hand-over is read, so the selection and the form start from it
  const flow = (aboveList?: React.ReactNode) =>
    <QueryFlow key={handed ? "handover" : "page"} initial={{ studies, filters: [], query: "", caseIds: handed?.caseIds }} onStudies={writeStudies} portal={portal} aboveList={aboveList} />;
  if (!portal) return <>
    <SiteHeader page="choose studies, then explore them or query them by gene" current="studies" />
    <main className="analysis-main">{unread}{flow()}</main>
  </>;
  const { base, error } = portalBase(env.PORTAL_URL);
  const blurb = homepageBlurb(env.HOMEPAGE_BLURB);
  return <>
    <SiteHeader page="choose studies, then explore them or query them by gene" portal={base} />
    <main className="analysis-main">
      {error && <p role="alert" className="error">{error}</p>}
      {unread}
      {blurb && <p data-tw className="homepage-blurb m-0 mb-3 text-md">{blurb}</p>}
      <div data-tw className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_17rem]">
        {flow(isPublicPortal(base) ? <GenieNotice /> : undefined)}
        <ExampleQueries base={base} />
      </div>
    </main>
  </>;
}
