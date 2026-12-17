"use client";
// The homepage, as cBioPortal's: choose studies, then explore them or query them by gene
// (query-flow.tsx). The selection is in the URL (?studies=a,b), so a refresh or a shared link
// lands on it. It wears the portal's frame (lib/portal-frame.ts): its header (SiteHeader, on every
// page), the deployment's blurb and, on the public portal, its AACR GENIE notice over the list. No
// right column of Example Queries (#518 design review: the page stays one column, as cBioLab's was).
import { useEffect } from "react";
import { useSearchParams } from "next/navigation";
import { SiteHeader } from "../_ui/site-header.tsx";
import { QueryFlow } from "./query-flow.tsx";
import { usePublicEnv } from "../_env/public-env-context.tsx";
import { homepageBlurb, isPublicPortal, portalBase } from "../../lib/portal-frame.ts";
import { GenieNotice } from "./portal-frame.tsx";

/** the selection written back in place: ticking studies is not a history entry */
function writeStudies(ids: string[]) {
  try { history.replaceState(null, "", ids.length ? "/?" + new URLSearchParams({ studies: ids.join(",") }).toString() : "/"); }
  catch { /* URL state is a convenience, never a failure */ }
}

export function HomePage() {
  const q = useSearchParams();
  const studies = [...new Set((q.get("studies") || q.get("study") || "").split(",").map((s) => s.trim()).filter((s) => /^[A-Za-z0-9._-]+$/.test(s)))];
  // the homepage wears cBioPortal's look (data-look on <html>, the block at the end of app/globals.css),
  // in light and in dark; the lab's pages keep their own
  useEffect(() => {
    document.documentElement.setAttribute("data-look", "portal");
    return () => document.documentElement.removeAttribute("data-look");
  }, []);
  const env = usePublicEnv();
  const { base, error } = portalBase(env.PORTAL_URL);
  const blurb = homepageBlurb(env.HOMEPAGE_BLURB);
  return <>
    <SiteHeader page="choose studies, then explore them or query them by gene" current="studies" />
    <main className="analysis-main">
      {error && <p role="alert" className="error">{error}</p>}
      {blurb && <p data-tw className="homepage-blurb m-0 mb-3 text-md">{blurb}</p>}
      <QueryFlow initial={{ studies, filters: [], query: "" }} onStudies={writeStudies} aboveList={isPublicPortal(base) ? <GenieNotice /> : undefined} />
    </main>
  </>;
}
