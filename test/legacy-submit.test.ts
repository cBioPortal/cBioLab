// The home page's Explore Selected Studies and Submit Query on cBioPortal (lib/legacy-link.ts
// legacyStudyView, legacyResultsSubmit; issue #518). Each case is a row of the spec, cited to the
// legacy source: cbioportal-frontend src/shared/api/urls.ts getStudySummaryUrlParams (Study View's
// `study?id=a,b`), QueryContainer.tsx sampleLimitedReached and its tooltips (the sample limit, only
// with more than one study, strictly greater, 0 = none), QueryStoreUtils.ts currentQueryParams and
// createQueryStore.ts (the `results/oncoprint` URL and its parameters), and the backend's
// IndexPageController / HttpRequestUtils.getPostData (POST /results when the URL would be too long).
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { legacyStudyView, legacyResultsSubmit, LEGACY_URL_MAX, type PortalHold } from "../lib/legacy-link.ts";

const P = "https://www.cbioportal.org";
const on: PortalHold = { portal: P };
const held = (...ids: string[]): Record<string, PortalHold | undefined> => Object.fromEntries(ids.map((i) => [i, on]));
const href = (l: { href: string | null; tip: string }) => { assert.ok(l.href, l.tip); return new URL(l.href); };

type Submit = ReturnType<typeof legacyResultsSubmit>;
const get = (s: Submit) => {
  assert.ok("method" in s && s.method === "GET", JSON.stringify(s));
  return new URL((s as { href: string }).href);
};
const why = (s: Submit) => {
  assert.ok("why" in s, JSON.stringify(s));
  return (s as { why: string }).why;
};

describe("Explore Selected Studies: cBioPortal's Study View", () => {
  test("B1: one study opens /study?id=<study>, and the tip names the portal", () => {
    const l = legacyStudyView(["brca_tcga"], held("brca_tcga"), 1108, 500_000);
    assert.equal(l.href, P + "/study?id=brca_tcga");
    assert.match(l.tip, /Open summary of selected studies/);
    assert.match(l.tip, /www\.cbioportal\.org/);
  });
  test("B2: several studies are one id parameter, comma-joined", () => {
    const u = href(legacyStudyView(["a", "b"], held("a", "b"), 10, 500_000));
    assert.equal(u.origin + u.pathname, P + "/study");
    assert.equal(u.searchParams.get("id"), "a,b");
    assert.match(u.search, /id=a%2Cb/);
  });
  test("B3: a portal URL with a trailing slash gives no double slash", () => {
    const l = legacyStudyView(["s"], { s: { portal: "https://p.org/" } }, 10, 500_000);
    assert.ok(l.href, l.tip);
    assert.ok(l.href.startsWith("https://p.org/study?id="), l.href);
    assert.ok(!l.href.includes("//study"), l.href);
    assert.equal(new URL(l.href).searchParams.get("id"), "s");
  });
  test("B4: no study selected is refused with the portal's tooltip", () => {
    const l = legacyStudyView([], {}, 0, 500_000);
    assert.equal(l.href, null);
    assert.equal(l.tip, "Please select at least one study above");
  });
  test("B5: a study whose hold is not known yet waits for the study list", () => {
    const l = legacyStudyView(["a", "b"], { a: on, b: undefined }, 10, 500_000);
    assert.equal(l.href, null);
    assert.match(l.tip, /wait/i);
    assert.match(l.tip, /stud(y|ies) list|list of studies/i);
  });
  test("B6: a study the portal does not hold refuses with that study's reason, exactly", () => {
    const w = "x is held by Peer, a federation peer, which cbioportal.org does not serve";
    const l = legacyStudyView(["a", "x"], { a: on, x: { why: w } }, 10, 500_000);
    assert.equal(l.href, null);
    assert.equal(l.tip, w);
  });
  test("B7: more than one study and more samples than the limit is refused, the limit unformatted", () => {
    const l = legacyStudyView(["a", "b"], held("a", "b"), 600_001, 500_000);
    assert.equal(l.href, null);
    assert.equal(l.tip, "Too many samples selected for study summary (limit: 500000)");
  });
  test("B8: exactly the limit is allowed (the limit is strictly greater)", () => {
    assert.ok(legacyStudyView(["a", "b"], held("a", "b"), 500_000, 500_000).href);
  });
  test("B9: one study is never limited", () => {
    assert.ok(legacyStudyView(["a"], held("a"), 600_001, 500_000).href);
  });
  test("B10: a limit of 0 is no limit", () => {
    assert.ok(legacyStudyView(["a", "b"], held("a", "b"), 1e9, 0).href);
  });
});

describe("Submit Query: cBioPortal's Results page", () => {
  const q = (studies: string[], query: string, params: [string, string][] = []) => ({ studies, query, params });

  test("C1: one study: GET results/oncoprint with the study, the query page's parameters and the genes", () => {
    const params: [string, string][] = [["profileFilter", "mutations,gistic"], ["case_set_id", "brca_tcga_cnaseq"]];
    const u = get(legacyResultsSubmit(q(["brca_tcga"], "KRAS: MUT\nBRAF", params), held("brca_tcga")));
    assert.equal(u.origin + u.pathname, P + "/results/oncoprint");
    assert.equal(u.searchParams.get("cancer_study_list"), "brca_tcga");
    assert.equal(u.searchParams.get("profileFilter"), "mutations,gistic");
    assert.equal(u.searchParams.get("case_set_id"), "brca_tcga_cnaseq");
    assert.equal(u.searchParams.get("gene_list"), "KRAS: MUT\nBRAF");
    // spaces as %20, never "+", which the portal's case_ids reads as a separator
    assert.ok(!u.search.includes("+"), u.search);
    assert.match(u.search, /KRAS%3A%20MUT/);
    assert.deepEqual([...u.searchParams.keys()], ["cancer_study_list", "profileFilter", "case_set_id", "gene_list"]);
  });
  test("C2: several studies are cancer_study_list=a,b", () => {
    const u = get(legacyResultsSubmit(q(["a", "b"], "TP53", [["case_set_id", "all"]]), held("a", "b")));
    assert.equal(u.searchParams.get("cancer_study_list"), "a,b");
  });
  test("C3: the query is trimmed", () => {
    const u = get(legacyResultsSubmit(q(["s"], "  TP53 \n"), held("s")));
    assert.equal(u.searchParams.get("gene_list"), "TP53");
  });
  test("C4: a user-defined case list: case_set_id=-1 and case_ids with its + encoded as %2B", () => {
    const u = get(legacyResultsSubmit(q(["a", "b"], "TP53", [["case_set_id", "-1"], ["case_ids", "a:S1+b:S2"]]), held("a", "b")));
    assert.equal(u.searchParams.get("case_set_id"), "-1");
    assert.equal(u.searchParams.get("case_ids"), "a:S1+b:S2");
    assert.match(u.search, /%2B/);
    assert.ok(!u.search.includes("+"), u.search);
  });
  test("C5: no gene limit: 40 genes still GET", () => {
    const genes = Array.from({ length: 40 }, (_, i) => "GENE" + (i + 1));
    const s = legacyResultsSubmit(q(["s"], genes.join("\n")), held("s"));
    const u = get(s);
    assert.equal(u.searchParams.get("gene_list"), genes.join("\n"));
  });
  test("C6: a URL past LEGACY_URL_MAX is POSTed to <portal>/results with the same ordered fields", () => {
    const ids = Array.from({ length: 600 }, (_, i) => "brca_tcga:TCGA-AA-" + String(i).padStart(4, "0") + "-01");
    const caseIds = ids.join("+");
    assert.ok(caseIds.length > LEGACY_URL_MAX, "the fixture is long enough");
    const params: [string, string][] = [["profileFilter", "mutations"], ["case_set_id", "-1"], ["case_ids", caseIds]];
    const s = legacyResultsSubmit(q(["brca_tcga"], "TP53\nKRAS", params), held("brca_tcga"));
    assert.ok("method" in s && s.method === "POST", JSON.stringify(s).slice(0, 300));
    const post = s as { method: "POST"; action: string; fields: [string, string][]; tip: string };
    assert.equal(post.action, P + "/results");
    assert.deepEqual(post.fields, [["cancer_study_list", "brca_tcga"], ...params, ["gene_list", "TP53\nKRAS"]]);
    assert.match(post.tip, /post/i);
  });
  test("C7: a study whose hold is not known yet waits for the study list", () => {
    const w = why(legacyResultsSubmit(q(["a", "b"], "TP53"), { a: on, b: undefined }));
    assert.match(w, /wait/i);
    assert.match(w, /stud(y|ies) list|list of studies/i);
  });
  test("C8: a study the portal does not hold refuses with that study's reason", () => {
    const W = "x is a local import, which cbioportal.org does not hold";
    assert.deepEqual(legacyResultsSubmit(q(["a", "x"], "TP53"), { a: on, x: { why: W } }), { why: W });
  });
  test("C9: no study selected is refused", () => {
    assert.equal(typeof why(legacyResultsSubmit(q([], "TP53"), {})), "string");
  });
  test("C10: no genes, no Submit", () => {
    for (const query of ["", "   \n  "]) assert.equal(typeof why(legacyResultsSubmit(q(["s"], query), held("s"))), "string", JSON.stringify(query));
  });
});
