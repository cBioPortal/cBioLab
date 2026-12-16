// The portal's page frame (lib/portal-frame.ts): PORTAL_URL read as the frame's base, addresses on
// the portal, the header's links and the right column's Example Queries, as cbioportal.org draws them.
// Legacy source: cbioportal-frontend master 704c8ba —
//   src/appShell/App/PortalHeader.tsx tabs() (the header's links, each hidden by a server setting);
//   src/config/serverConfigDefaults.ts (skin_documentation_news: 'https://docs.cbioportal.org/news/';
//     config.ts 378 replaces a .md value with it);
//   src/shared/components/rightbar/RightBar.tsx getExampleSection (lines 259-339: "Example Queries",
//     ten links relative to the portal);
//   src/shared/components/query/QueryContainer.tsx (the AACR GENIE notice, shown only when
//     isPublicPortal, i.e. app_name public-portal).
// cbioportal.org's /config_service (read 2026-12-16): skin_show_r_matlab_tab: false,
// skin_show_donate_button: true, app_name: public-portal, installation_map_url set, skin_blurb: "".
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  PORTAL_DEFAULT,
  portalBase,
  portalHref,
  isPublicPortal,
  portalNav,
  portalExampleQueries,
  homepageBlurb,
} from "../lib/portal-frame.ts";

describe("portal frame: PORTAL_URL as the base", () => {
  test("B1 unset, empty or blank is the default, with no error key", () => {
    for (const raw of [undefined, "", "   "]) {
      assert.deepEqual(portalBase(raw), { base: "https://www.cbioportal.org" }, `raw ${JSON.stringify(raw)}`);
    }
  });
  test("B2 a trailing '/' is dropped, no error", () => {
    assert.deepEqual(portalBase("https://genie.cbioportal.org/"), { base: "https://genie.cbioportal.org" });
  });
  test("B3 every trailing '/' is dropped", () => {
    assert.equal(portalBase("http://localhost:8080//").base, "http://localhost:8080");
  });
  test("B4 the value is trimmed and a path is kept", () => {
    assert.equal(portalBase(" https://x.org/portal ").base, "https://x.org/portal");
  });
  test("B5 not an http(s) URL: the default, and an error naming PORTAL_URL", () => {
    for (const raw of ["ftp://x.org", "not a url"]) {
      const r = portalBase(raw);
      assert.equal(r.base, PORTAL_DEFAULT, `raw ${JSON.stringify(raw)}`);
      assert.equal(typeof r.error, "string");
      assert.match(r.error!, /PORTAL_URL/);
    }
  });
});

describe("portal frame: addresses on the portal", () => {
  test("H1 '/x' is base + '/x'", () => {
    assert.equal(portalHref("https://x.org", "/datasets"), "https://x.org/datasets");
  });
  test("H2 a base with a path keeps it", () => {
    assert.equal(portalHref("https://x.org/portal", "/study?id=a"), "https://x.org/portal/study?id=a");
  });
  test("H3 an http(s) address is unchanged", () => {
    assert.equal(portalHref("https://x.org", "https://docs.cbioportal.org/news/"), "https://docs.cbioportal.org/news/");
  });
});

describe("portal frame: the public portal", () => {
  test("P1 cbioportal.org with or without www, http or https is the public portal", () => {
    for (const base of ["https://www.cbioportal.org", "https://cbioportal.org", "http://www.cbioportal.org"]) {
      assert.equal(isPublicPortal(base), true, base);
    }
  });
  test("P2 other hosts, including look-alikes, are not", () => {
    for (const base of ["https://genie.cbioportal.org", "http://localhost:8080", "https://www.cbioportal.org.evil.com"]) {
      assert.equal(isPublicPortal(base), false, base);
    }
  });
});

describe("portal frame: the header's links", () => {
  test("N1 the default portal's labels, in order, without R/MATLAB", () => {
    assert.deepEqual(
      portalNav(PORTAL_DEFAULT).map((l) => l.label),
      [
        "Data Sets",
        "Web API",
        "Tutorials/Webinars",
        "FAQ",
        "News",
        "Visualize Your Data",
        "About",
        "Roadmap",
        "cBioPortal Installations",
        "Chat",
        "Donate",
      ],
    );
  });
  test("N2 the default portal's hrefs", () => {
    const href = new Map(portalNav(PORTAL_DEFAULT).map((l) => [l.label, l.href]));
    const expected: [string, string][] = [
      ["Data Sets", "https://www.cbioportal.org/datasets"],
      ["Web API", "https://docs.cbioportal.org/web-api-and-clients/"],
      ["Tutorials/Webinars", "https://docs.cbioportal.org/user-guide/overview/"],
      ["FAQ", "https://docs.cbioportal.org/user-guide/faq/"],
      ["News", "https://docs.cbioportal.org/news/"],
      ["Visualize Your Data", "https://www.cbioportal.org/visualize"],
      ["About", "https://about.cbioportal.org/"],
      ["Roadmap", "https://about.cbioportal.org/roadmap"],
      ["cBioPortal Installations", "https://www.cbioportal.org/installations"],
      ["Chat", "https://chat.cbioportal.org"],
      ["Donate", "https://docs.cbioportal.org/donate/"],
    ];
    for (const [label, h] of expected) assert.equal(href.get(label), h, label);
  });
  test("N3 another portal: no Chat, no Donate, Data Sets on that portal", () => {
    const nav = portalNav("https://genie.cbioportal.org");
    const labels = nav.map((l) => l.label);
    assert.ok(!labels.includes("Chat"));
    assert.ok(!labels.includes("Donate"));
    assert.equal(nav.find((l) => l.label === "Data Sets")?.href, "https://genie.cbioportal.org/datasets");
  });
});

describe("portal frame: Example Queries", () => {
  test("E1 the default portal's labels, in order", () => {
    assert.deepEqual(
      portalExampleQueries(PORTAL_DEFAULT).map((l) => l.label),
      [
        "Primary vs. metastatic prostate cancer",
        "RAS/RAF alterations in colorectal cancer",
        "BRCA1 and BRCA2 mutations in ovarian cancer",
        "POLE hotspot mutations in endometrial cancer",
        "TP53 and MDM2/4 alterations in GBM",
        "PTEN mutations in GBM in text format",
        "Patient view of an endometrial cancer case",
        "All TCGA Pan-Cancer",
        "MSK-IMPACT clinical cohort, Zehir et al. 2017",
        "Histone mutations across cancer types",
      ],
    );
  });
  test("E2 the default portal's hrefs", () => {
    const qs = portalExampleQueries(PORTAL_DEFAULT);
    for (const q of qs) assert.ok(q.href.startsWith("https://www.cbioportal.org/"), q.href);
    assert.equal(qs[0].href, "https://www.cbioportal.org/comparison/mutations?sessionId=5cf89323e4b0ab413787436c");
    const href = (label: string) => qs.find((q) => q.label === label)?.href;
    assert.equal(href("MSK-IMPACT clinical cohort, Zehir et al. 2017"), "https://www.cbioportal.org/study?id=msk_impact_2017");
    assert.equal(
      href("Patient view of an endometrial cancer case"),
      "https://www.cbioportal.org/patient?studyId=ucec_tcga_pub&caseId=TCGA-BK-A0CC",
    );
    const pan = href("All TCGA Pan-Cancer");
    const prefix = "https://www.cbioportal.org/study?id=";
    assert.ok(pan?.startsWith(prefix), String(pan));
    const ids = pan!.slice(prefix.length).split(",");
    assert.equal(ids.length, 32);
    for (const id of ids) assert.ok(id.includes("pan_can_atlas_2018"), id);
  });
  test("E3 another portal's Example Queries are on that portal", () => {
    for (const q of portalExampleQueries("http://localhost:8080")) {
      assert.ok(q.href.startsWith("http://localhost:8080/"), q.href);
    }
  });
});

describe("portal frame: HOMEPAGE_BLURB", () => {
  test("T1 unset, empty or blank is null", () => {
    for (const raw of [undefined, "", "  \n "]) assert.equal(homepageBlurb(raw), null, JSON.stringify(raw));
  });
  test("T2 text is trimmed", () => {
    assert.equal(homepageBlurb("  Hello portal. "), "Hello portal.");
  });
});
