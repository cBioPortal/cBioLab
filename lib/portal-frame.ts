// The frame cBioLab borrows from today's cBioPortal: the portal's header links (on every page,
// app/_ui/site-header.tsx) and, on the public portal, the homepage's AACR GENIE notice — all
// addresses on the portal at PORTAL_URL, as cBioPortal's own pages have them (cbioportal-frontend
// PortalHeader.tsx tabs(), QueryContainer.tsx; the links cbioportal.org's /config_service shows, read 2026-12-16: R/MATLAB
// hidden, Donate shown). HOMEPAGE_BLURB is the portal's skin_blurb, as plain text (cbioportal.org's
// is empty).

export const PORTAL_DEFAULT = "https://www.cbioportal.org";

export interface PortalLink { label: string; href: string }

/** PORTAL_URL as the frame reads it: unset → cbioportal.org; anything but an http(s) URL → cbioportal.org, and why */
export function portalBase(raw: string | undefined): { base: string; error?: string } {
  const v = (raw || "").trim();
  if (!v) return { base: PORTAL_DEFAULT };
  let ok = false;
  try { ok = /^https?:$/.test(new URL(v).protocol); } catch { /* not a URL: said below */ }
  if (!ok) return { base: PORTAL_DEFAULT, error: "PORTAL_URL \"" + v.slice(0, 80) + "\" is not an http(s) address, so the portal's links go to " + PORTAL_DEFAULT };
  return { base: v.replace(/\/+$/, "") };
}

/** an address on the portal: one of its own pages ("/x") under its base, any other address as it is */
export const portalHref = (base: string, address: string): string => (/^https?:\/\//.test(address) ? address : base + address);

/** cbioportal.org itself, the public portal (its app_name public-portal): the only one with Chat, Donate and the GENIE notice */
export function isPublicPortal(base: string): boolean {
  try { return /^(www\.)?cbioportal\.org$/.test(new URL(base).hostname); } catch { return false; }
}

// PortalHeader.tsx tabs(), in its order, as cbioportal.org shows them (R/MATLAB is hidden there)
const NAV: [label: string, address: string, publicOnly?: boolean][] = [
  ["Data Sets", "/datasets"],
  ["Web API", "https://docs.cbioportal.org/web-api-and-clients/"],
  ["Tutorials/Webinars", "https://docs.cbioportal.org/user-guide/overview/"],
  ["FAQ", "https://docs.cbioportal.org/user-guide/faq/"],
  ["News", "https://docs.cbioportal.org/news/"],
  ["Visualize Your Data", "/visualize"],
  ["About", "https://about.cbioportal.org/"],
  ["Roadmap", "https://about.cbioportal.org/roadmap"],
  ["cBioPortal Installations", "/installations"],
  ["Chat", "https://chat.cbioportal.org", true],
  ["Donate", "https://docs.cbioportal.org/donate/", true],
];

export function portalNav(base: string): PortalLink[] {
  const pub = isPublicPortal(base);
  return NAV.filter(([, , only]) => !only || pub).map(([label, address]) => ({ label, href: portalHref(base, address) }));
}

/** HOMEPAGE_BLURB, the text above the chooser: none when unset */
export function homepageBlurb(raw: string | undefined): string | null {
  const t = (raw || "").trim();
  return t || null;
}
