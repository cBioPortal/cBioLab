// The query page's example gene lists (lib/example-gene-lists.ts): the legacy portal's 34 default
// lists (cbioportal-frontend gene_lists.ts), a deployment's own lists from QUERY_SETS_OF_GENES,
// the dropdown's options and which one a query selects.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  PORTAL_GENE_LISTS, exampleGeneLists, USER_DEFINED_LIST, geneListOptions, selectedGeneList,
} from "../lib/example-gene-lists.ts";

const byId = (id: string) => {
  const l = PORTAL_GENE_LISTS.find((x) => x.id === id);
  assert.ok(l, `no list "${id}"`);
  return l;
};

describe("example gene lists: the portal's defaults", () => {
  test("L1 there are exactly 34 lists", () => {
    assert.equal(PORTAL_GENE_LISTS.length, 34);
  });
  test("L2 the first list is Prostate Cancer: AR Signaling, in the legacy order", () => {
    assert.deepEqual(PORTAL_GENE_LISTS[0], {
      id: "Prostate Cancer: AR Signaling",
      genes: ["SOX9", "RAN", "TNK2", "EP300", "PXN", "NCOA2", "AR", "NRIP1", "NCOR1", "NCOR2"],
    });
  });
  test("L3 the last list is General: TGF-β Pathway, with 43 genes", () => {
    const last = PORTAL_GENE_LISTS[PORTAL_GENE_LISTS.length - 1];
    assert.equal(last.id, "General: TGF-β Pathway");
    assert.equal(last.genes.length, 43);
  });
  test("L4 the gene counts of Notch signaling, RTK-RAS and Cell Cycle Control", () => {
    assert.equal(byId("General: Notch signaling").genes.length, 55);
    assert.equal(byId("General: RTK-RAS - TCGA PanCan Pathways").genes.length, 39);
    assert.equal(byId("General: Cell Cycle Control").genes.length, 34);
  });
  test("L5 every list has an id and genes that are symbols, and no id repeats", () => {
    for (const l of PORTAL_GENE_LISTS) {
      assert.equal(typeof l.id, "string");
      assert.ok(l.id.length > 0, "empty id");
      assert.ok(l.genes.length >= 1, `"${l.id}" has no genes`);
      for (const g of l.genes) {
        assert.equal(typeof g, "string");
        assert.match(g, /^[A-Z0-9]\S*$/, `"${l.id}" has gene ${JSON.stringify(g)}`);
      }
    }
    const ids = PORTAL_GENE_LISTS.map((l) => l.id);
    assert.equal(new Set(ids).size, ids.length);
  });
});

describe("example gene lists: a deployment's QUERY_SETS_OF_GENES", () => {
  test("L6 unset, empty or blank gives the portal's lists and no error", () => {
    for (const config of [undefined, "", "   "]) {
      const r = exampleGeneLists(config);
      assert.deepEqual(r, { lists: PORTAL_GENE_LISTS });
      assert.ok(!("error" in r), `error key for ${JSON.stringify(config)}`);
    }
  });
  test("L7 a JSON array of lists replaces the defaults", () => {
    const r = exampleGeneLists('[{"id":"Mine","genes":["TP53","KRAS"]}]');
    assert.deepEqual(r, { lists: [{ id: "Mine", genes: ["TP53", "KRAS"] }] });
    assert.ok(!("error" in r));
  });
  test("L8 genes are trimmed", () => {
    const r = exampleGeneLists('[{"id":"Mine","genes":[" TP53 "]}]');
    assert.deepEqual(r.lists, [{ id: "Mine", genes: ["TP53"] }]);
    assert.equal(r.error, undefined);
  });
  test("L9 text that is not JSON falls back to the defaults, and says so", () => {
    const r = exampleGeneLists("not json");
    assert.deepEqual(r.lists, PORTAL_GENE_LISTS);
    assert.equal(typeof r.error, "string");
    assert.ok(r.error!.startsWith("QUERY_SETS_OF_GENES is not JSON"), String(r.error));
  });
  test("L10 a JSON object rather than an array falls back, naming a JSON array", () => {
    const r = exampleGeneLists('{"id":"x","genes":["A"]}');
    assert.deepEqual(r.lists, PORTAL_GENE_LISTS);
    assert.match(r.error!, /JSON array/);
  });
  test("L11 a list with no genes falls back, with an error", () => {
    const r = exampleGeneLists('[{"id":"x","genes":[]}]');
    assert.deepEqual(r.lists, PORTAL_GENE_LISTS);
    assert.equal(typeof r.error, "string");
    assert.ok(r.error!.length > 0);
  });
  test("L12 a list with no id, or a gene that is not a string, falls back, with an error", () => {
    for (const config of ['[{"genes":["A"]}]', '[{"id":"x","genes":[1]}]']) {
      const r = exampleGeneLists(config);
      assert.deepEqual(r.lists, PORTAL_GENE_LISTS, config);
      assert.equal(typeof r.error, "string", config);
      assert.ok(r.error!.length > 0, config);
    }
  });
  test("L13 an empty array is a deployment choosing no lists", () => {
    const r = exampleGeneLists("[]");
    assert.deepEqual(r, { lists: [] });
    assert.ok(!("error" in r));
  });
});

const O1_LISTS = [{ id: "A", genes: ["X", "Y"] }, { id: "B", genes: ["Z"] }];

describe("example gene lists: the dropdown", () => {
  test("O1 User-defined List first, then each list with its gene count, valued by its genes", () => {
    assert.equal(USER_DEFINED_LIST, "User-defined List");
    assert.deepEqual(geneListOptions(O1_LISTS), [
      { label: "User-defined List", value: "" },
      { label: "A (2 genes)", value: "X Y" },
      { label: "B (1 genes)", value: "Z" },
    ]);
  });
  test("O2 no lists leaves only User-defined List", () => {
    assert.deepEqual(geneListOptions([]), [{ label: "User-defined List", value: "" }]);
  });
  test("O3 the portal's lists give 35 options", () => {
    const o = geneListOptions(PORTAL_GENE_LISTS);
    assert.equal(o.length, 35);
    assert.deepEqual(o[1], {
      label: "Prostate Cancer: AR Signaling (10 genes)",
      value: "SOX9 RAN TNK2 EP300 PXN NCOA2 AR NRIP1 NCOR1 NCOR2",
    });
  });
});

describe("example gene lists: which option a query selects", () => {
  const options = geneListOptions(O1_LISTS);
  test("S1 a query equal to a list's genes selects that list", () => {
    assert.equal(selectedGeneList(options, "X Y"), "X Y");
  });
  test("S2 an edited query selects User-defined List", () => {
    assert.equal(selectedGeneList(options, "X Y Q"), "");
  });
  test("S3 an empty query selects User-defined List", () => {
    assert.equal(selectedGeneList(options, ""), "");
  });
  test("S4 only an exact match selects a list (two spaces do not)", () => {
    assert.equal(selectedGeneList(options, "X  Y"), "");
  });
});
