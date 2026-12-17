"use client";
// The part of cBioPortal's homepage around its query that cBioLab keeps (lib/portal-frame.ts): the
// public portal's AACR GENIE notice over the study list (QueryContainer.tsx), word for word. Its
// right column of Example Queries (RightBar.tsx) is left out (#518 design review).
import { Info } from "lucide-react";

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
