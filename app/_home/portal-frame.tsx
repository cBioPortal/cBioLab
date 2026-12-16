"use client";
// The parts of cBioPortal's homepage around its query (lib/portal-frame.ts): the right column's
// Example Queries (RightBar.tsx), each opening on the portal, and the public portal's AACR GENIE
// notice over the study list (QueryContainer.tsx), word for word.
import { Info } from "lucide-react";
import { portalExampleQueries } from "../../lib/portal-frame.ts";

const GENIE_ABOUT = "AACR Project GENIE is a publicly accessible cancer registry of real world data assembled through data sharing between 19 leading international cancer centers. The latest data release includes sequencing data for more than 150,000 tumor samples. For a subset of these cases there is additional longitudinal clinical information available, including treatment and outcome data, as collected by the GENIE Biopharma Collaborative (BPC).";

export function GenieNotice() {
  return (
    <p className="genie-notice m-0 mb-2.5 text-md">
      Looking for <strong>AACR Project GENIE</strong>, the largest public clinicogenomic cancer dataset?{" "}
      <a className="text-link underline" href="https://genie.cbioportal.org" target="_blank" rel="noreferrer">It&apos;s available here.</a>{" "}
      <span data-tip={GENIE_ABOUT} aria-label={GENIE_ABOUT} role="img" className="inline-block align-[-0.15em] text-muted-foreground"><Info className="size-3.5" /></span>
    </p>
  );
}

export function ExampleQueries({ base }: { base: string }) {
  return (
    <aside className="example-queries rounded-lg border bg-card px-4 py-3" aria-label="Example Queries">
      <h2 className="m-0 mb-2 border-b pb-1.5 text-base font-semibold">Example Queries</h2>
      <ul className="m-0 flex list-none flex-col gap-1.5 p-0 text-md">
        {portalExampleQueries(base).map((q) => <li key={q.label}><a className="text-link underline" href={q.href}>{q.label}</a></li>)}
      </ul>
    </aside>
  );
}
