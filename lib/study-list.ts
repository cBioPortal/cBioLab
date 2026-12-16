// The study list: one row per study an instance holds, with its counts and data capabilities.
// Read from a ClickHouse connection; /api/studies merges every connection's rows with those of
// the peers in FEDERATION_PEERS, which serve theirs through the federation API's `studies` op.
import { chQuery, type ChConn } from "./ch.ts";
import { sq } from "./compiler.ts";
import { isRestrictedStudy } from "./federation.ts";
import { syncedStudiesSql } from "./annotation-store.ts";
import type { DataTypeId } from "./data-type-filter.ts";
import { typePath } from "./cancer-type-tree.ts";

export type StudyRow = {
  id: string; name: string; cancerType: string;
  patients: number; samples: number; timelinePatients: number;
  caps: Record<string, boolean>; oncokb: boolean;
  /** its PubMed ids as the study records them (comma-separated), for the study list's PubMed link; none when it records none */
  pmid?: string | null;
  /** its type's OncoTree path, top-level type down to its own (lib/cancer-type-tree.ts); a peer's may lack it */
  typePath?: string[];
  /** its description as the study records it (HTML), which the query page's search reads and its ⓘ shows */
  description?: string | null;
  /** its count for each of the query page's data types (lib/data-type-filter.ts); a peer's may lack it */
  dataTypes?: Partial<Record<DataTypeId, number>>;
  /** which instance holds it — federation-aware catalog */
  instance: string; instanceLabel: string;
};

/** The studies one connection holds. */
export async function studiesFor(conn: ChConn): Promise<StudyRow[]> {
  const db = conn.db;
  const q = <T = Record<string, string>>(sql: string) => chQuery<T>(sql, conn);
  // the studies holding copy-number segments (the study view's CN Segments tab), from the importer's
  // one row per study's segment file rather than the segments themselves; none where the instance
  // has no such table
  const segP = q<{ id: string }>(
    "SELECT cancer_study_identifier AS id FROM " + db + ".cancer_study\n" +
    "WHERE cancer_study_id IN (SELECT cancer_study_id FROM " + db + ".copy_number_seg_file)")
    .then((x) => new Set(x.data.map((r) => r.id)), () => new Set<string>());

  const r = await q(
    "SELECT sd.cancer_study_identifier AS id, any(cs.name) AS name, any(cs.type_of_cancer_id) AS toc, any(cs.pmid) AS pmid, any(cs.description) AS description,\n" +
    "       uniqExact(sd.patient_unique_id) AS patients, uniqExact(sd.sample_unique_id) AS samples\n" +
    "FROM " + db + ".sample_derived sd\n" +
    "JOIN " + db + ".cancer_study cs ON cs.cancer_study_identifier = sd.cancer_study_identifier\n" +
    "GROUP BY id ORDER BY patients DESC");

  const ev = await q(
    "SELECT cs.cancer_study_identifier AS id, uniqExact(ce.patient_id) AS event_patients\n" +
    "FROM " + db + ".clinical_event ce\n" +
    "JOIN " + db + ".patient p ON p.internal_id = ce.patient_id\n" +
    "JOIN " + db + ".cancer_study cs ON cs.cancer_study_id = p.cancer_study_id\n" +
    "GROUP BY id");
  const evMap = new Map<string, number>(ev.data.map((x) => [x.id, Number(x.event_patients)]));

  const gp = await q<{ id: string; types: string[] }>(
    "SELECT cs.cancer_study_identifier AS id, groupUniqArray(gp.genetic_alteration_type) AS types\n" +
    "FROM " + db + ".genetic_profile gp\n" +
    "JOIN " + db + ".cancer_study cs ON cs.cancer_study_id = gp.cancer_study_id\n" +
    "GROUP BY id");
  const gpMap = new Map<string, Set<string>>(gp.data.map((x) => [x.id, new Set(x.types)]));

  const [dt, tr] = await Promise.all([q(dataTypesSql(db)), q(treatmentPatientsSql(db))]);
  const dtMap = new Map(dt.data.map((x) => [x.id, x] as const)), trMap = new Map(tr.data.map((x) => [x.id, x] as const));

  const toc = await q("SELECT type_of_cancer_id AS id, name, parent FROM " + db + ".type_of_cancer");
  const tocMap = new Map<string, string>(toc.data.map((x) => [x.id, x.name]));
  const tocTree = new Map(toc.data.map((x) => [x.id, { name: x.name, parent: x.parent }] as const));

  // OncoKB coverage is a property of the annotation store, not of this instance
  let oncokb = new Set<string>();
  try {
    const ok = await q(syncedStudiesSql("oncokb"));
    oncokb = new Set(ok.data.map((x) => x.study));
  } catch { /* store not granted here */ }

  const seg = await segP;
  return r.data.filter((x) => !isRestrictedStudy(x.id, x.name)).map((x): StudyRow => {
    const types = gpMap.get(x.id) || new Set<string>();
    return {
      id: x.id, name: x.name, pmid: x.pmid ? String(x.pmid) : null, description: x.description ? String(x.description) : null,
      cancerType: tocMap.get(x.toc) || x.toc, typePath: typePath(x.toc, tocTree),
      patients: Number(x.patients), samples: Number(x.samples),
      timelinePatients: evMap.get(x.id) || 0,
      caps: {
        mut: types.has("MUTATION_EXTENDED"), cna: types.has("COPY_NUMBER_ALTERATION"),
        sv: types.has("STRUCTURAL_VARIANT"), mrna: types.has("MRNA_EXPRESSION"),
        protein: types.has("PROTEIN_LEVEL"), ga: types.has("GENERIC_ASSAY"), seg: seg.has(x.id)
      },
      oncokb: oncokb.has(x.id),
      dataTypes: dataTypesOf(dtMap.get(x.id), trMap.get(x.id)),
      instance: conn.id, instanceLabel: conn.label
    };
  });
}

/**
 * Each study's counts for the query page's "Data type" filter, as cBioPortal's backend computes them
 * (cbioportal src/main/resources/mappers/clickhouse/cancerstudy/CancerStudyMapper.xml,
 * getCancerStudiesMetadata): the size of the study's sample list named by each suffix — `_sequenced`,
 * `_cna`, `_rna_seq_v2_mrna`, `_mrna`, `_microrna`, `_rppa`, `_protein_quantification` — and, for
 * Treatment, its patients with a Treatment event. A study without such a list counts 0.
 */
export const DATA_TYPE_LISTS: [DataTypeId, string][] = [
  ["sequencedSampleCount", "_sequenced"], ["cnaSampleCount", "_cna"], ["mrnaRnaSeqV2SampleCount", "_rna_seq_v2_mrna"],
  ["mrnaMicroarraySampleCount", "_mrna"], ["miRnaSampleCount", "_microrna"], ["rppaSampleCount", "_rppa"],
  ["massSpectrometrySampleCount", "_protein_quantification"],
];

/** the studies' sample-list sizes for each data type, by study (a study with none of these lists has no row) */
export function dataTypesSql(db: string): string {
  return "SELECT cs.cancer_study_identifier AS id,\n" +
    DATA_TYPE_LISTS.map(([id, suffix]) => "       countIf(sl.stable_id = concat(cs.cancer_study_identifier, " + sq(suffix) + ")) AS " + id).join(",\n") + "\n" +
    "FROM " + db + ".sample_list_list sll\n" +
    "JOIN " + db + ".sample_list sl ON sll.list_id = sl.list_id\n" +
    "JOIN " + db + ".cancer_study cs ON sl.cancer_study_id = cs.cancer_study_id\n" +
    "GROUP BY id";
}

/** the studies' patients with a Treatment event, by study */
export function treatmentPatientsSql(db: string): string {
  return "SELECT cancer_study_identifier AS id, uniqExact(patient_unique_id) AS treatmentCount\n" +
    "FROM " + db + ".clinical_event_data_derived\n" +
    "WHERE event_type IN ('Treatment', 'TREATMENT')\n" +
    "GROUP BY id";
}

function dataTypesOf(lists: Record<string, string> | undefined, treatment: Record<string, string> | undefined): Partial<Record<DataTypeId, number>> {
  const out: Partial<Record<DataTypeId, number>> = {};
  for (const [id] of DATA_TYPE_LISTS) out[id] = Number(lists?.[id] || 0);
  out.treatmentCount = Number(treatment?.treatmentCount || 0);
  return out;
}

/** A study's own words for the Explore header (study-header-cases.md): its name, description and PubMed id; null when this connection does not hold it. */
export async function studyAbout(study: string, conn: ChConn): Promise<{ name: string; description: string; pmid: string | null } | null> {
  const r = await chQuery<Record<string, string | null>>(
    "SELECT name, description, pmid FROM " + conn.db + ".cancer_study WHERE cancer_study_identifier = " + sq(study), conn);
  const a = r.data[0];
  return a ? { name: String(a.name ?? ""), description: String(a.description ?? ""), pmid: a.pmid ? String(a.pmid) : null } : null;
}
