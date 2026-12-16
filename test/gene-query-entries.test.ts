// checkGeneQuery's entry limit (lib/gene-query.ts): 30 entries by default, as a cohort's OQL is
// held to; a caller that sends the query on to cBioPortal lifts it with maxEntries.
import { test } from "node:test";
import assert from "node:assert/strict";
import { checkGeneQuery } from "../lib/gene-query.ts";
import { PORTAL_GENE_LISTS } from "../lib/example-gene-lists.ts";

const genes = (n: number) => Array.from({ length: n }, (_, i) => "G" + (i + 1));

test("E1 31 bare genes are refused by default, with the limit named", () => {
  const c = checkGeneQuery(genes(31).join(" "), "oql");
  assert.equal(c.error, "a query takes at most 30 entries; this has 31");
});

test("E2 with maxEntries Infinity the same 31 genes are accepted", () => {
  const c = checkGeneQuery(genes(31).join(" "), "oql", Infinity);
  assert.equal(c.error, undefined);
  assert.equal(c.entries.length, 31);
  assert.equal(c.genes.length, 31);
});

test("E3 30 genes are within the default limit", () => {
  const c = checkGeneQuery(genes(30).join(" "), "oql");
  assert.equal(c.error, undefined);
});

test("E4 a smaller maxEntries is the limit named", () => {
  const c = checkGeneQuery(genes(5).join(" "), "oql", 4);
  assert.equal(c.error, "a query takes at most 4 entries; this has 5");
});

test("E5 the 55 genes of General: Notch signaling pass with maxEntries Infinity", () => {
  const notch = PORTAL_GENE_LISTS.find((l) => l.id === "General: Notch signaling");
  assert.ok(notch, "no Notch signaling list");
  const c = checkGeneQuery(notch.genes.join(" "), "oql", Infinity);
  assert.equal(c.error, undefined);
  assert.equal(c.genes.length, 55);
});
