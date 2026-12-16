/**
 * Live check: the query page's "Data type" counts (lib/study-list.ts dataTypesSql,
 * treatmentPatientsSql), run against the fixture study's ClickHouse (connection b,
 * `cbiolab_peer_fixture`).
 *
 * cBioPortal's backend counts a study's samples for each data type as the size of its sample list
 * with that suffix (CancerStudyMapper.xml getCancerStudiesMetadata: `_sequenced`, `_cna`,
 * `_rna_seq_v2_mrna`, `_mrna`, `_microrna`, `_rppa`, `_protein_quantification`), and Treatment as
 * its patients with a Treatment event. The fixture has the importer's standard lists — `_all`,
 * `_sequenced`, `_sv`, `_cnaseq`, `_cna`, every sample each — and the three-sample
 * `cbiolab_peer_fixture_subset`; no expression, miRNA, RPPA or mass-spectrometry list; and treatment
 * events for the patients in data_timeline_treatment.txt. `_cnaseq` and `_sv` must not count as CNA or
 * anything else, and `_subset` as nothing.
 *
 * Run: node --env-file=.env.local scripts/check-data-types.ts
 * (connection b is `npm run peer-db`: export the CLICKHOUSE2_* lines it prints)
 */
import { readFileSync } from "node:fs";
import { connById, chQuery } from "../lib/ch.ts";
import { studiesFor } from "../lib/study-list.ts";

const STUDY = "cbiolab_peer_fixture";

const conn = connById("b");
if (!conn) {
  console.log("FAIL connection b (CLICKHOUSE2_*) is not configured.\n" +
    "  Start the fixture database with `npm run peer-db` (or node --env-file=.env.local scripts/peer-db.ts)\n" +
    "  and export the CLICKHOUSE2_* lines it prints, then run this again.");
  process.exit(1);
}

let failures = 0;
const ok = (name: string, pass: boolean, detail = "") => {
  console.log(`${pass ? "PASS" : "FAIL"} ${name}${detail ? "  [" + detail + "]" : ""}`);
  if (!pass) failures++;
};

// The expected counts come from the fixture's own files, not from the database under test.
const read = (f: string) => readFileSync(new URL("../test/fixtures/peer-study/" + f, import.meta.url), "utf8")
  .split("\n").filter((l) => l && !l.startsWith("#")).map((l) => l.split("\t"));
const samples = read("data_clinical_sample.txt").filter((r) => r[0] !== "SAMPLE_ID").length;
const treated = new Set(read("data_timeline_treatment.txt").slice(1).filter((r) => /^treatment$/i.test(r[3] || "")).map((r) => r[0])).size;

try {
  // the lists as the database holds them, so a failure says which are there
  const lists = await chQuery<{ stable_id: string; n: string }>(
    "SELECT sl.stable_id, count() AS n FROM " + conn.db + ".sample_list sl JOIN " + conn.db + ".sample_list_list sll ON sll.list_id = sl.list_id\n" +
    "JOIN " + conn.db + ".cancer_study cs ON cs.cancer_study_id = sl.cancer_study_id WHERE cs.cancer_study_identifier = '" + STUDY + "' GROUP BY sl.stable_id ORDER BY sl.stable_id", conn);
  const held = lists.data.map((l) => l.stable_id.replace(STUDY, "") + "=" + l.n).join(", ");

  const row = (await studiesFor(conn)).find((s) => s.id === STUDY);
  const dt = row?.dataTypes || {};
  const show = JSON.stringify(dt);
  ok("the fixture files read", samples === 59 && treated > 0 && treated < 53, `${samples} samples, ${treated} treated patients`);
  ok(`Mutations: the _sequenced list's ${samples} samples`, dt.sequencedSampleCount === samples, show + " · lists " + held);
  ok(`CNA: the _cna list's ${samples} samples (not _cnaseq's added to it)`, dt.cnaSampleCount === samples, show);
  ok("no RNA-Seq, microarray, miRNA, RPPA or mass-spectrometry list: each 0",
    dt.mrnaRnaSeqV2SampleCount === 0 && dt.mrnaMicroarraySampleCount === 0 && dt.miRnaSampleCount === 0 &&
    dt.rppaSampleCount === 0 && dt.massSpectrometrySampleCount === 0, show);
  ok(`Treatment: the ${treated} patients with a Treatment event (patients, not events or samples)`, dt.treatmentCount === treated, show);
} catch (e) {
  ok("the data type counts query", false, String((e as Error).message ?? e).split("\n")[0].slice(0, 300));
}

console.log(failures ? `\n${failures} data type check(s) FAILED` : "\nall data type checks passed");
process.exit(failures ? 1 : 0);
