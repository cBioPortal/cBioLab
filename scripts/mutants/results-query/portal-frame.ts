// Planted bugs: the frame borrowed from today's cBioPortal — the portal's header links and where they
// point (lib/portal-frame.ts), and the labs switch that adds cBioLab's own (lib/labs.ts; issue #518). How they are
// planted and run: scripts/check-mutants.ts.
import type { GuardCommands, Mutant } from "../types.ts";

export const guards: GuardCommands = {};

export const mutants: Mutant[] = [
  { id: "portal-frame-links-to-cbioportal-org", layer: "counts", guard: "unit", file: "lib/portal-frame.ts",
    effect: "A deployment's PORTAL_URL is ignored by the frame: its header links open cbioportal.org, not the portal its queries go to.",
    find: "return { base: v.replace(/\\/+$/, \"\") };", replace: "return { base: PORTAL_DEFAULT };" },
  { id: "portal-frame-bad-url-silent", layer: "counts", guard: "unit", file: "lib/portal-frame.ts",
    effect: "A PORTAL_URL that is not an address is used as one, so every portal link on the homepage is broken and nothing says why.",
    find: "if (!ok) return { base: PORTAL_DEFAULT, error:", replace: "if (false) return { base: PORTAL_DEFAULT, error:" },
  { id: "portal-frame-public-by-suffix", layer: "counts", guard: "unit", file: "lib/portal-frame.ts",
    effect: "Any host ending in cbioportal.org (genie.cbioportal.org, or a look-alike) counts as the public portal, so it shows cbioportal.org's Chat, Donate and GENIE notice.",
    find: "/^(www\\.)?cbioportal\\.org$/", replace: "/cbioportal\\.org/" },
  { id: "portal-frame-relative-left-relative", layer: "counts", guard: "unit", file: "lib/portal-frame.ts",
    effect: "The portal's own pages (Data Sets, Visualize Your Data) are linked relative to cBioLab, so they open cBioLab addresses that do not exist.",
    find: "? address : base + address", replace: "? address : address" },
  { id: "labs-on-unless-off", layer: "counts", guard: "unit", file: "lib/labs.ts",
    effect: "Labs is on for every reader who never chose (and for any stored value but off), so the portal's header shows cBioLab's own pages and tools to everyone.",
    find: "value === \"on\";", replace: "value !== \"off\";" },
  { id: "labs-off-word-ignored", layer: "counts", guard: "unit", file: "lib/labs.ts",
    effect: "?labs=off is not understood, so a reader who turned labs on cannot turn it off again.",
    find: "[\"off\", \"0\", \"false\", \"no\"]", replace: "[\"0\"]" },
];
