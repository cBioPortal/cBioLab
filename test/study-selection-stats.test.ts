// The study chooser's count line (lib/study-selection-stats.ts selectionStats). Cited to
// cbioportal-frontend master 704c8ba: StudySelectorStats.tsx (the words) and QueryStore.ts
// lines 1198-1204 (sampleCountForSelectedStudies / sampleCountForAllStudies sum allSampleCount
// over the *selectable* studies, so a selected id the list does not hold counts for nothing).
// With no selectable selected study: "N studies available (M samples)" — "studies" even for 1.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { selectionStats, type Countable } from "../lib/study-selection-stats.ts";

const study = (id: string, samples: number, patients: number): Countable => ({ id, samples, patients });
const LIST: Countable[] = [study("a", 10, 4), study("b", 20, 7), study("c", 5, 5)];

// The fields a row names, read off the result, so a row that omits one does not assert it.
const pick = <T extends object, K extends keyof T>(o: T, keys: K[]): Pick<T, K> =>
  Object.fromEntries(keys.map((k) => [k, o[k]])) as Pick<T, K>;

describe("selectionStats", () => {
  test("S1: nothing selected, samples: every study available, summed samples", () => {
    assert.deepEqual(selectionStats(LIST, [], "samples"), { studies: 3, noun: "studies", verb: "available", count: 35, unit: "samples" });
  });
  test("S2: nothing selected, patients: summed patients", () => {
    assert.deepEqual(selectionStats(LIST, [], "patients"), { studies: 3, noun: "studies", verb: "available", count: 16, unit: "patients" });
  });
  test("S3: one study selected: singular noun, its samples", () => {
    const r = selectionStats(LIST, ["b"], "samples");
    assert.deepEqual(pick(r, ["studies", "noun", "verb", "count"]), { studies: 1, noun: "study", verb: "selected", count: 20 });
  });
  test("S4: two studies selected: plural noun, their samples summed", () => {
    const r = selectionStats(LIST, ["a", "c"], "samples");
    assert.deepEqual(pick(r, ["studies", "noun", "verb", "count"]), { studies: 2, noun: "studies", verb: "selected", count: 15 });
  });
  test("S5: two studies selected, patients: their patients summed", () => {
    assert.equal(selectionStats(LIST, ["a", "c"], "patients").count, 9);
  });
  test("S6: a selected id the list does not hold counts for nothing", () => {
    const r = selectionStats(LIST, ["a", "zzz"], "samples");
    assert.deepEqual(pick(r, ["studies", "noun", "verb", "count"]), { studies: 1, noun: "study", verb: "selected", count: 10 });
  });
  test("S7: only unlisted ids selected is treated as nothing selected", () => {
    const r = selectionStats(LIST, ["zzz"], "samples");
    assert.deepEqual(pick(r, ["studies", "noun", "verb", "count"]), { studies: 3, noun: "studies", verb: "available", count: 35 });
  });
  test("S8: a duplicated selected id is one study, counted once", () => {
    const r = selectionStats(LIST, ["a", "a"], "samples");
    assert.deepEqual(pick(r, ["studies", "noun", "count"]), { studies: 1, noun: "study", count: 10 });
  });
  test("S9: one study, nothing selected: legacy writes \"1 studies available\"", () => {
    const r = selectionStats([study("a", 10, 4)], [], "samples");
    assert.deepEqual(pick(r, ["studies", "noun", "verb", "count"]), { studies: 1, noun: "studies", verb: "available", count: 10 });
  });
  test("S10: an empty list, nothing selected: zero studies available", () => {
    const r = selectionStats([], [], "samples");
    assert.deepEqual(pick(r, ["studies", "noun", "verb", "count"]), { studies: 0, noun: "studies", verb: "available", count: 0 });
  });
  test("S11: a selection before the list has loaded counts for nothing", () => {
    const r = selectionStats([], ["a"], "samples");
    assert.deepEqual(pick(r, ["studies", "noun", "verb", "count"]), { studies: 0, noun: "studies", verb: "available", count: 0 });
  });
  test("S12: a sample shared by two studies is not deduplicated across them (invariant 3)", () => {
    const r = selectionStats([study("x", 100, 100), study("y", 50, 50)], ["x", "y"], "samples");
    assert.equal(r.count, 150);
  });
  test("S13: the order of the selection is irrelevant", () => {
    const r = selectionStats(LIST, ["c", "a"], "samples");
    assert.deepEqual(pick(r, ["count", "studies"]), { count: 15, studies: 2 });
  });
});
