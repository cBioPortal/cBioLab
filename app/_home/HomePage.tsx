"use client";
// The homepage, as cBioPortal's: choose studies, then explore them or query them by gene
// (query-flow.tsx) — on today's cBioPortal, or on cBioLab's own pages, as the deployment's
// QUERY_PAGES says (lib/results-settings.ts). The selection is in the URL (?studies=a,b), so a
// refresh or a shared link lands on it. With cBioPortal's pages it wears the portal's frame
// (lib/portal-frame.ts): its header, the deployment's blurb, a right column of Example Queries and,
// on the public portal, its AACR GENIE notice over the list.
import { useSearchParams } from "next/navigation";
import { SiteHeader } from "../_ui/site-header.tsx";
import { QueryFlow } from "./query-flow.tsx";
import { usePublicEnv } from "../_env/public-env-context.tsx";
import { queryPages } from "../../lib/results-settings.ts";
import { homepageBlurb, isPublicPortal, portalBase } from "../../lib/portal-frame.ts";
import { ExampleQueries, GenieNotice } from "./portal-frame.tsx";

/** the selection written back in place: ticking studies is not a history entry */
function writeStudies(ids: string[]) {
  try { history.replaceState(null, "", ids.length ? "/?" + new URLSearchParams({ studies: ids.join(",") }).toString() : "/"); }
  catch { /* URL state is a convenience, never a failure */ }
}

export function HomePage() {
  const q = useSearchParams();
  const studies = [...new Set((q.get("studies") || q.get("study") || "").split(",").map((s) => s.trim()).filter((s) => /^[A-Za-z0-9._-]+$/.test(s)))];
  const env = usePublicEnv();
  const portal = queryPages(env) === "cbioportal";
  const flow = (aboveList?: React.ReactNode) =>
    <QueryFlow initial={{ studies, filters: [], query: "" }} onStudies={writeStudies} portal={portal} aboveList={aboveList} />;
  if (!portal) return <>
    <SiteHeader page="choose studies, then explore them or query them by gene" current="studies" />
    <main className="analysis-main">{flow()}</main>
  </>;
  const { base, error } = portalBase(env.PORTAL_URL);
  const blurb = homepageBlurb(env.HOMEPAGE_BLURB);
  return <>
    <SiteHeader page="choose studies, then explore them or query them by gene" portal={base} />
    <main className="analysis-main">
      {error && <p role="alert" className="error">{error}</p>}
      {blurb && <p data-tw className="homepage-blurb m-0 mb-3 text-md">{blurb}</p>}
      <div data-tw className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_17rem]">
        {flow(isPublicPortal(base) ? <GenieNotice /> : undefined)}
        <ExampleQueries base={base} />
      </div>
    </main>
  </>;
}
