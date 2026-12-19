// The fixed screenshot list: a shot per page state, each tagged with the route it shows, and one per
// gallery example. `npm run visual` takes all of them; the pull request job (scripts/visual-pr.ts)
// takes the ones the files a PR changes reach (scripts/visual/select.ts pickShots), beside the ones
// the PR lists itself.
//
// A shot whose setup opens studies the path does not name says which in `studies`, so the job can
// check them against the public list as it checks a path.
import { createRequire } from "node:module";
import { EXAMPLES } from "../../lib/dsl-reference.ts";
import type { ExampleShot, PageShot } from "./select.ts";

const require = createRequire(import.meta.url);
const { pickExploreStudies } = require("../../test/e2e/helpers.cjs");

export interface Shot { name: string; path: string; setup?: (page: any) => Promise<void>; studies?: string[] }
export type FixedPage = Shot & PageShot;

export const PAGES: FixedPage[] = [
  { name: "home", path: "/", route: "/" },
  { name: "lab-explore-empty", path: "/lab?tab=explore", route: "/lab" },
  {
    name: "lab-explore-studies", path: "/lab?tab=explore", route: "/lab",
    setup: pickExploreStudies, studies: ["msk_chord_2024", "cbiolab_peer_fixture"],
  },
  { name: "lab-saved", path: "/lab?tab=cohorts", route: "/lab" },
  { name: "lab-analysis-empty", path: "/lab?tab=analysis", route: "/lab" },
  { name: "lab-examples", path: "/lab?tab=examples", route: "/lab" },
  { name: "rationale", path: "/rationale", route: "/rationale" },
  { name: "verification", path: "/verification", route: "/verification" },
  { name: "reproductions", path: "/reproductions", route: "/reproductions" },
  { name: "datasets", path: "/datasets", route: "/datasets" },
  { name: "campaign-index", path: "/campaign", route: "/campaign" },
  { name: "oncoprint-lab-chord", path: "/oncoprint-lab?preset=chord", route: "/oncoprint-lab" },
  { name: "portal-results", path: "/portal/results?study=msk_chord_2024&genes=KRAS,NRAS", route: "/portal/results" },
  { name: "portal-patient", path: "/portal/patient?study=glioma_msk_2018&patient=IM-GBM-28", route: "/portal/patient" },
];

const pad = (i: number) => String(i + 1).padStart(2, "0");

/** a shot per gallery example that a link can open (one that runs on uploads needs them imported first) */
export const EXAMPLE_SHOTS: (Shot & ExampleShot)[] = EXAMPLES.flatMap((ex, i) => ex.customData?.length ? [] : [{
  name: "example-" + pad(i),
  path: "/lab?tab=analysis&doc=" + Buffer.from(JSON.stringify(ex.doc)).toString("base64url"),
  kinds: [...new Set((ex.doc.views || []).map((v) => String(v.kind)))],
  snapshot: Boolean(ex.snapshot),
}]);
