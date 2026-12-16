// The study chooser's "Data type" filter, as cBioPortal's query page has it: its eight data types
// (QueryStoreUtils.ts DEFAULT_STUDY_FILTER_OPTIONS), each offered when some study has it, with the
// studies that have it and their samples (StudySearchControls.tsx getStudyCountPerFilter /
// getSampleCountsPerFilter) counted over the studies shown, or every study when none is hidden
// (CancerStudySelector.tsx computeCountsForFilterOptions); a study passes when it has every checked
// type (StudyListLogic.ts map_node_filtered_by_datatype). A study's counts are the backend's
// (lib/study-list.ts, from cBioPortal's CancerStudyMapper): its sample lists' sizes, and for
// Treatment its patients with treatment events — so that column sums patients, as the portal's does.

export type DataTypeId = "sequencedSampleCount" | "cnaSampleCount" | "mrnaRnaSeqV2SampleCount" | "mrnaMicroarraySampleCount"
  | "miRnaSampleCount" | "rppaSampleCount" | "massSpectrometrySampleCount" | "treatmentCount";

export interface DataTypeOption { id: DataTypeId; name: string }

export const DATA_TYPE_OPTIONS: DataTypeOption[] = [
  { id: "sequencedSampleCount", name: "Mutations" },
  { id: "cnaSampleCount", name: "CNA" },
  { id: "mrnaRnaSeqV2SampleCount", name: "RNA-Seq" },
  { id: "mrnaMicroarraySampleCount", name: "RNA (microarray)" },
  { id: "miRnaSampleCount", name: "miRNA" },
  { id: "rppaSampleCount", name: "RPPA" },
  { id: "massSpectrometrySampleCount", name: "Protein Mass-Spectrometry" },
  { id: "treatmentCount", name: "Treatment" },
];

/** a study as the filter reads it: its count for each data type (a missing one is 0) */
export interface Typed { id: string; dataTypes?: Partial<Record<DataTypeId, number>> }

export interface DataTypeRow extends DataTypeOption { studies: number; samples: number }

const valueOf = (s: Typed, id: DataTypeId): number => s.dataTypes?.[id] || 0;

const count = (options: DataTypeOption[], studies: Typed[]): DataTypeRow[] => options.map((o) => ({
  ...o,
  studies: studies.filter((s) => valueOf(s, o.id) > 0).length,
  samples: studies.reduce((n, s) => n + valueOf(s, o.id), 0),
}));

/** the data types some study has, with their counts over every study, most studies first (then most samples) */
export function offeredDataTypes(all: Typed[]): DataTypeRow[] {
  return count(DATA_TYPE_OPTIONS, all).filter((r) => r.studies > 0)
    .sort((a, b) => b.studies - a.studies || b.samples - a.samples);
}

/** the options' counts over the studies shown, or over every study when none is hidden */
export function dataTypeCounts(options: DataTypeOption[], shown: Typed[], all: Typed[]): DataTypeRow[] {
  return count(options, shown.length < all.length ? shown : all);
}

/** whether the study has every checked data type */
export const hasDataTypes = (study: Typed, checked: DataTypeId[]): boolean => checked.every((id) => valueOf(study, id) > 0);
