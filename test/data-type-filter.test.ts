// The study chooser's "Data type" filter (lib/data-type-filter.ts), read as cbioportal-frontend
// master 704c8ba reads it:
// - src/shared/components/query/QueryStoreUtils.ts DEFAULT_STUDY_FILTER_OPTIONS (lines 32-73): the
//   eight options and their order;
// - CancerStudySelector.tsx (187-253): an option is offered when at least one study of the whole list
//   has it; the counts are over the shown studies when fewer are shown than exist, else over every study;
// - filteredSearch/StudySearchControls.tsx getStudyCountPerFilter (a study counts when its value > 0)
//   and getSampleCountsPerFilter (the sum of the values; a missing value is 0);
// - DataTypeFilter.tsx: rows sorted once by study count desc, then sample count desc (stable, so ties
//   keep the option order); a row with 0 studies and 0 samples is disabled;
// - StudyListLogic.ts map_node_filtered_by_datatype (98-125): with options checked, a study is shown
//   only when every checked option's value is > 0; with none checked, every study.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  DATA_TYPE_OPTIONS,
  offeredDataTypes,
  dataTypeCounts,
  hasDataTypes,
  type Typed,
  type DataTypeRow,
} from "../lib/data-type-filter.ts";

const A: Typed = { id: "A", dataTypes: { sequencedSampleCount: 10, cnaSampleCount: 10, treatmentCount: 3 } };
const B: Typed = { id: "B", dataTypes: { sequencedSampleCount: 5, mrnaRnaSeqV2SampleCount: 5 } };
const C: Typed = { id: "C", dataTypes: { sequencedSampleCount: 20, cnaSampleCount: 20, rppaSampleCount: 7 } };
const D: Typed = { id: "D" };
const E: Typed = { id: "E", dataTypes: { sequencedSampleCount: 0, cnaSampleCount: 4 } };
const ALL: Typed[] = [A, B, C, D, E];

const triples = (rows: DataTypeRow[]) => rows.map((r) => [r.id, r.studies, r.samples]);

describe("data type filter: the options offered", () => {
  test("O1 eight options, ids and names in the legacy order", () => {
    assert.deepEqual(
      DATA_TYPE_OPTIONS.map((o) => [o.id, o.name]),
      [
        ["sequencedSampleCount", "Mutations"],
        ["cnaSampleCount", "CNA"],
        ["mrnaRnaSeqV2SampleCount", "RNA-Seq"],
        ["mrnaMicroarraySampleCount", "RNA (microarray)"],
        ["miRnaSampleCount", "miRNA"],
        ["rppaSampleCount", "RPPA"],
        ["massSpectrometrySampleCount", "Protein Mass-Spectrometry"],
        ["treatmentCount", "Treatment"],
      ],
    );
  });
  test("O2 offered rows sorted by studies desc, then samples desc", () => {
    assert.deepEqual(triples(offeredDataTypes(ALL)), [
      ["sequencedSampleCount", 3, 35],
      ["cnaSampleCount", 3, 34],
      ["rppaSampleCount", 1, 7],
      ["mrnaRnaSeqV2SampleCount", 1, 5],
      ["treatmentCount", 1, 3],
    ]);
  });
  test("O3 options no study has are not offered", () => {
    const ids = offeredDataTypes(ALL).map((r) => r.id);
    for (const absent of ["mrnaMicroarraySampleCount", "miRnaSampleCount", "massSpectrometrySampleCount"]) {
      assert.ok(!ids.includes(absent as DataTypeRow["id"]), absent);
    }
  });
  test("O4 equal studies and samples keep the option order", () => {
    const X: Typed = { id: "X", dataTypes: { cnaSampleCount: 5 } };
    const Y: Typed = { id: "Y", dataTypes: { sequencedSampleCount: 5 } };
    assert.deepEqual(
      offeredDataTypes([X, Y]).map((r) => r.id),
      ["sequencedSampleCount", "cnaSampleCount"],
    );
  });
  test("O5 no studies, or a study without data types, offers nothing", () => {
    assert.deepEqual(offeredDataTypes([]), []);
    assert.deepEqual(offeredDataTypes([D]), []);
  });
  test("O6 a value 0 counts for no study and adds nothing", () => {
    const seq = offeredDataTypes(ALL).find((r) => r.id === "sequencedSampleCount");
    assert.ok(seq);
    assert.equal(seq.studies, 3);
    assert.equal(seq.samples, 35);
  });
  test("O8 more studies sorts before more samples", () => {
    const P: Typed = { id: "P", dataTypes: { sequencedSampleCount: 100 } };
    const Q: Typed = { id: "Q", dataTypes: { cnaSampleCount: 1 } };
    const R: Typed = { id: "R", dataTypes: { cnaSampleCount: 1 } };
    assert.deepEqual(triples(offeredDataTypes([P, Q, R])), [
      ["cnaSampleCount", 2, 2],
      ["sequencedSampleCount", 1, 100],
    ]);
  });
});

describe("data type filter: counts over the shown studies", () => {
  test("C1 shown shorter than all: counts over shown, rows in the options' order", () => {
    assert.deepEqual(triples(dataTypeCounts(offeredDataTypes(ALL), [A], ALL)), [
      ["sequencedSampleCount", 1, 10],
      ["cnaSampleCount", 1, 10],
      ["rppaSampleCount", 0, 0],
      ["mrnaRnaSeqV2SampleCount", 0, 0],
      ["treatmentCount", 1, 3],
    ]);
  });
  test("C2 shown equal to all: the counts over all", () => {
    const options = offeredDataTypes(ALL);
    assert.deepEqual(triples(dataTypeCounts(options, ALL, ALL)), triples(options));
  });
  test("C3 an empty shown list is shorter than all: every row (0,0)", () => {
    const options = offeredDataTypes(ALL);
    assert.deepEqual(
      triples(dataTypeCounts(options, [], ALL)),
      options.map((o) => [o.id, 0, 0]),
    );
  });
  test("C4 shown not shorter than all: the counts over all", () => {
    const options = offeredDataTypes(ALL);
    assert.deepEqual(triples(dataTypeCounts(options, [...ALL, A], ALL)), triples(options));
  });
});

describe("data type filter: whether a study is shown", () => {
  test("F1 nothing checked shows every study", () => {
    assert.equal(hasDataTypes(A, []), true);
    assert.equal(hasDataTypes(D, []), true);
  });
  test("F2 a study with the checked type is shown", () => {
    assert.equal(hasDataTypes(A, ["sequencedSampleCount"]), true);
  });
  test("F3 several checked types are ANDed: A has both", () => {
    assert.equal(hasDataTypes(A, ["sequencedSampleCount", "cnaSampleCount"]), true);
  });
  test("F4 B lacks CNA: not shown", () => {
    assert.equal(hasDataTypes(B, ["sequencedSampleCount", "cnaSampleCount"]), false);
  });
  test("F5 a study without data types: not shown", () => {
    assert.equal(hasDataTypes(D, ["sequencedSampleCount"]), false);
  });
  test("F6 a value 0 is not having the type", () => {
    assert.equal(hasDataTypes(E, ["sequencedSampleCount"]), false);
  });
  test("F7 inputs are not mutated", () => {
    const all = structuredClone(ALL);
    const shown = structuredClone([A]);
    const options = offeredDataTypes(all);
    const optionsCopy = structuredClone(options);
    assert.deepEqual(all, ALL);
    dataTypeCounts(options, shown, all);
    assert.deepEqual(all, ALL);
    assert.deepEqual(shown, [A]);
    assert.deepEqual(options, optionsCopy);
  });
});
